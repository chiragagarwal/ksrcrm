require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const ExcelJS = require('exceljs');
const archiver = require('archiver');

const {
  initDb,
  all,
  get,
  run,
  transaction,
  getSetting,
  setSetting,
  getPublicSettings,
  DATA_DIR,
  DB_PATH,
  UPLOADS_DIR,
} = require('./db');
const {
  nowIso,
  normalizePhone,
  toTelUri,
  isValidPhone,
  parseCookies,
  parseWeeklyOffDays,
  sanitizeUser,
  serializeEnquiry,
} = require('./utils');

function isValidHhMm(str) {
  return typeof str === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(str.trim());
}

function parseReminderInterval(raw, fallback = 60) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const mins = parseInt(raw, 10);
  if (mins === 1) return 1;
  if (Number.isNaN(mins) || mins < 30 || mins > 1440 || mins % 30 !== 0) {
    return null;
  }
  return mins;
}
const {
  initPush,
  getPublicKey: getVapidPublicKey,
  getUserSubscriptionCount,
  notifyUser,
  notifyOwners,
  notifyOwnersAndManagers,
  sendPushToUser,
} = require('./push');
const {
  checkAndSendReminders,
  startReminderScheduler,
  stopReminderScheduler,
} = require('./reminders');
const { seedSampleData } = require('./seed');

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10) || 3000;
const AUTH_COOKIE = 'ksr_token';
const TOKEN_TTL_DAYS = 30;
const CALL_TOKEN_TTL_SECONDS = 90;
const MAX_IMAGES_PER_CATEGORY = 10;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB per image
const MAX_AUDIO_PER_CATEGORY = 10;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB per voice note

// Allowed image MIME types -> safe file extension
const ALLOWED_IMAGE_TYPES = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/heif': '.heif',
};

// Allowed audio MIME types -> safe file extension (supports Android Chrome & iPhone Safari recordings + uploads)
const ALLOWED_AUDIO_TYPES = {
  'audio/webm': '.webm',
  'video/webm': '.webm',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/3gpp': '.3gp',
  'audio/amr': '.amr',
  'audio/flac': '.flac',
};

const uploadStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    const ext = ALLOWED_IMAGE_TYPES[String(file.mimetype || '').toLowerCase()] || '.jpg';
    cb(null, `${crypto.randomUUID()}${ext}`);
  },
});

const uploadImages = multer({
  storage: uploadStorage,
  limits: {
    fileSize: MAX_IMAGE_BYTES,
    files: MAX_IMAGES_PER_CATEGORY,
  },
  fileFilter: (req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    if (!ALLOWED_IMAGE_TYPES[mime]) {
      return cb(new Error('Only image files (JPG, PNG, WEBP, GIF, HEIC) are allowed'));
    }
    cb(null, true);
  },
});

const audioStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    const baseMime = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    const ext = ALLOWED_AUDIO_TYPES[baseMime] || '.webm';
    cb(null, `voice-${crypto.randomUUID()}${ext}`);
  },
});

const uploadAudio = multer({
  storage: audioStorage,
  limits: {
    fileSize: MAX_AUDIO_BYTES,
    files: MAX_AUDIO_PER_CATEGORY,
  },
  fileFilter: (req, file, cb) => {
    const baseMime = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_AUDIO_TYPES[baseMime] && !baseMime.startsWith('audio/')) {
      return cb(new Error('Only audio files (WEBM, M4A, MP3, WAV, OGG, AAC) are allowed'));
    }
    cb(null, true);
  },
});

function safeUnlinkUpload(filename) {
  if (!filename) return;
  const safeName = path.basename(filename);
  const fullPath = path.join(UPLOADS_DIR, safeName);
  if (fs.existsSync(fullPath)) {
    try {
      fs.unlinkSync(fullPath);
    } catch (_) {}
  }
}

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(express.json({ limit: '1mb' }));

// JWT & Cookie helpers
function getJwtSecret() {
  return getSetting('jwt_secret');
}

function issueAuthCookie(res, user) {
  const token = jwt.sign(
    { sub: user.id, role: user.role },
    getJwtSecret(),
    { expiresIn: `${TOKEN_TTL_DAYS}d` }
  );
  const isProd = process.env.NODE_ENV === 'production';
  const parts = [
    `${AUTH_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${TOKEN_TTL_DAYS * 24 * 60 * 60}`,
  ];
  if (isProd) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
  return token;
}

function clearAuthCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
}

// Auth middleware
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  let token = null;

  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[AUTH_COOKIE]) {
      token = cookies[AUTH_COOKIE];
    }
  }

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const payload = jwt.verify(token, getJwtSecret());
    const user = get(
      'SELECT id, name, phone, role, preferred_lang, is_active, created_at FROM users WHERE id = ?',
      [payload.sub]
    );
    if (!user || !user.is_active) {
      clearAuthCookie(res);
      return res.status(401).json({ error: 'Account is inactive or no longer exists' });
    }
    req.user = user;
    next();
  } catch (_) {
    clearAuthCookie(res);
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

function isOwnerLike(user) {
  return Boolean(user && (user.role === 'owner' || user.role === 'admin'));
}

function requireOwner(req, res, next) {
  if (!isOwnerLike(req.user)) {
    return res.status(403).json({ error: 'Owner or admin access required' });
  }
  next();
}

function requireOwnerOrManager(req, res, next) {
  if (!req.user || (req.user.role !== 'owner' && req.user.role !== 'admin' && req.user.role !== 'manager')) {
    return res.status(403).json({ error: 'Owner, admin, or manager access required' });
  }
  next();
}

// Common enquiry/task/complaint SQL selector with joined user names + image & audio counts
const ENQUIRY_SELECT = `
  SELECT e.*,
         staff.name AS assigned_to_name,
         staff.is_active AS assigned_to_active,
         staff.preferred_lang AS assigned_to_lang,
         creator.name AS created_by_name,
         closer.name AS completed_by_name,
         proposer.name AS closure_requested_by_name,
         rejector.name AS rejected_by_name,
         snoozer.name AS snooze_requested_by_name,
         (SELECT COUNT(*) FROM enquiry_images img WHERE img.enquiry_id = e.id AND img.category = 'enquiry') AS enquiry_image_count,
         (SELECT COUNT(*) FROM enquiry_images img WHERE img.enquiry_id = e.id AND img.category = 'completion') AS completion_image_count,
         (SELECT COUNT(*) FROM enquiry_images img WHERE img.enquiry_id = e.id AND img.category = 'rejection') AS rejection_image_count,
         (SELECT COUNT(*) FROM enquiry_audio aud WHERE aud.enquiry_id = e.id AND aud.category = 'enquiry') AS enquiry_audio_count,
         (SELECT COUNT(*) FROM enquiry_audio aud WHERE aud.enquiry_id = e.id AND aud.category = 'completion') AS completion_audio_count,
         (SELECT COUNT(*) FROM enquiry_audio aud WHERE aud.enquiry_id = e.id AND aud.category = 'rejection') AS rejection_audio_count
  FROM enquiries e
  LEFT JOIN users staff ON staff.id = e.assigned_to
  LEFT JOIN users creator ON creator.id = e.created_by
  LEFT JOIN users closer ON closer.id = e.completed_by
  LEFT JOIN users proposer ON proposer.id = e.closure_requested_by
  LEFT JOIN users rejector ON rejector.id = e.rejected_by
  LEFT JOIN users snoozer ON snoozer.id = e.snooze_requested_by
`;

function itemDisplayName(row) {
  if (!row) return 'Item';
  if (row.item_type === 'task') return row.title || 'Misc Task';
  if (row.item_type === 'complaint') {
    if (row.title) return row.title;
    return row.customer_name || row.product_name || 'Complaint';
  }
  return row.customer_name || 'Enquiry';
}

function itemTypeLabelEn(itemType) {
  if (itemType === 'task') return 'Task';
  if (itemType === 'complaint') return 'Complaint';
  return 'Enquiry';
}

function itemTypeLabelHi(itemType) {
  if (itemType === 'task') return 'कार्य';
  if (itemType === 'complaint') return 'शिकायत';
  return 'इन्क्वायरी';
}

function getEnquiryById(id) {
  return get(`${ENQUIRY_SELECT} WHERE e.id = ?`, [id]);
}

function getEnquiryImages(enquiryId) {
  const rows = all(
    `SELECT img.id, img.enquiry_id, img.category, img.original_name, img.mime_type,
            img.size_bytes, img.uploaded_by, img.created_at, u.name AS uploaded_by_name
     FROM enquiry_images img
     LEFT JOIN users u ON u.id = img.uploaded_by
     WHERE img.enquiry_id = ?
     ORDER BY img.id ASC`,
    [enquiryId]
  );
  return rows.map((r) => ({
    ...r,
    url: `/api/images/${r.id}`,
  }));
}

function getEnquiryAudio(enquiryId) {
  const rows = all(
    `SELECT aud.id, aud.enquiry_id, aud.category, aud.original_name, aud.mime_type,
            aud.size_bytes, aud.duration_sec, aud.uploaded_by, aud.created_at, u.name AS uploaded_by_name
     FROM enquiry_audio aud
     LEFT JOIN users u ON u.id = aud.uploaded_by
     WHERE aud.enquiry_id = ?
     ORDER BY aud.id ASC`,
    [enquiryId]
  );
  return rows.map((r) => ({
    ...r,
    url: `/api/audio/${r.id}`,
  }));
}

function findUserByPhone(rawPhone) {
  const normalized = normalizePhone(rawPhone);
  if (!normalized) return null;
  let user = get('SELECT * FROM users WHERE phone = ?', [normalized]);
  if (user) return user;

  const digits = normalized.replace(/\D/g, '');
  if (digits.length === 10) {
    user = get("SELECT * FROM users WHERE replace(phone, '+', '') LIKE ?", [`%${digits}`]);
  }
  return user;
}

// ---------------------------------------------------------------------------
// Health & Public App Bootstrap
// ---------------------------------------------------------------------------

app.get('/api/health', (req, res) => {
  res.json({ ok: true, time: nowIso() });
});

app.get('/api/bootstrap', (req, res) => {
  const ownerRow = get("SELECT COUNT(*) AS cnt FROM users WHERE role = 'owner'");
  const hasOwner = ownerRow && ownerRow.cnt > 0;
  res.json({
    needs_setup: !hasOwner,
    settings: getPublicSettings(),
    vapid_public_key: getVapidPublicKey(),
  });
});

// ---------------------------------------------------------------------------
// Authentication (Setup & PIN Login)
// ---------------------------------------------------------------------------

app.post('/api/auth/setup', (req, res) => {
  const ownerRow = get("SELECT COUNT(*) AS cnt FROM users WHERE role = 'owner'");
  if (ownerRow && ownerRow.cnt > 0) {
    return res.status(409).json({ error: 'Business owner account is already configured' });
  }

  const name = (req.body.name || '').trim();
  const phone = normalizePhone(req.body.phone || '');
  const password = String(req.body.password || '').trim();
  const businessName = (req.body.business_name || '').trim();
  const includeSample = Boolean(req.body.include_sample);
  const lang = req.body.lang === 'hi' ? 'hi' : 'en';

  if (!name || name.length < 2) {
    return res.status(400).json({ error: 'Please enter your full name' });
  }
  if (!isValidPhone(phone)) {
    return res.status(400).json({ error: 'Please enter a valid mobile number' });
  }
  if (password.length < 4) {
    return res.status(400).json({ error: 'PIN / Password must be at least 4 characters' });
  }

  const passwordHash = bcrypt.hashSync(password, 10);
  const createdAt = nowIso();

  const result = run(
    `INSERT INTO users (name, phone, role, password_hash, preferred_lang, is_active, created_at)
     VALUES (?, ?, 'owner', ?, ?, 1, ?)`,
    [name, phone, passwordHash, lang, createdAt]
  );

  if (businessName) {
    setSetting('business_name', businessName);
  }

  const user = get(
    'SELECT id, name, phone, role, preferred_lang, is_active, created_at FROM users WHERE id = ?',
    [result.lastInsertRowid]
  );

  let sampleInfo = null;
  if (includeSample) {
    sampleInfo = seedSampleData(user.id);
  }

  const token = issueAuthCookie(res, user);
  res.status(201).json({
    user: sanitizeUser(user),
    token,
    settings: getPublicSettings(),
    sample: sampleInfo,
  });
});

app.post('/api/auth/login', (req, res) => {
  const rawPhone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '').trim();
  const lang = req.body.lang === 'hi' ? 'hi' : null;

  if (!rawPhone || !password) {
    return res.status(400).json({ error: 'Phone number and PIN/password are required' });
  }

  const user = findUserByPhone(rawPhone);
  if (!user || !user.is_active) {
    return res.status(401).json({ error: 'Invalid phone number or inactive account' });
  }

  const valid = bcrypt.compareSync(password, user.password_hash);
  if (!valid) {
    return res.status(401).json({ error: 'Incorrect PIN or password' });
  }

  if (lang && lang !== user.preferred_lang) {
    run('UPDATE users SET preferred_lang = ? WHERE id = ?', [lang, user.id]);
    user.preferred_lang = lang;
  }

  const token = issueAuthCookie(res, user);
  res.json({
    user: sanitizeUser(user),
    token,
    settings: getPublicSettings(),
  });
});

app.post('/api/auth/logout', (req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const unreadRow = get(
    'SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0',
    [req.user.id]
  );
  res.json({
    user: sanitizeUser(req.user),
    settings: getPublicSettings(),
    vapid_public_key: getVapidPublicKey(),
    unread_notifications: unreadRow ? unreadRow.cnt : 0,
    push_enabled_devices: getUserSubscriptionCount(req.user.id),
  });
});

app.patch('/api/auth/language', requireAuth, (req, res) => {
  const lang = req.body.lang === 'hi' ? 'hi' : 'en';
  run('UPDATE users SET preferred_lang = ? WHERE id = ?', [lang, req.user.id]);
  const updated = get(
    'SELECT id, name, phone, role, preferred_lang, is_active, created_at FROM users WHERE id = ?',
    [req.user.id]
  );
  res.json({ ok: true, user: sanitizeUser(updated) });
});

app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const currentPassword = String(req.body.current_password || '').trim();
  const newPassword = String(req.body.new_password || '').trim();

  if (newPassword.length < 4) {
    return res.status(400).json({ error: 'New PIN / password must be at least 4 characters' });
  }

  const fullUser = get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!bcrypt.compareSync(currentPassword, fullUser.password_hash)) {
    return res.status(400).json({ error: 'Current PIN / password is incorrect' });
  }

  run('UPDATE users SET password_hash = ? WHERE id = ?', [
    bcrypt.hashSync(newPassword, 10),
    req.user.id,
  ]);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Settings (Owner)
// ---------------------------------------------------------------------------

app.get('/api/settings', requireAuth, (req, res) => {
  res.json(getPublicSettings());
});

app.patch('/api/settings', requireAuth, requireOwner, (req, res) => {
  if (typeof req.body.business_name === 'string') {
    const clean = req.body.business_name.trim();
    if (clean) setSetting('business_name', clean);
  }
  if (req.body.reminder_interval_minutes !== undefined) {
    const mins = parseInt(req.body.reminder_interval_minutes, 10);
    if (Number.isNaN(mins) || mins < 1 || mins > 10080) {
      return res.status(400).json({ error: 'Reminder interval must be between 1 and 10080 minutes' });
    }
    setSetting('reminder_interval_minutes', String(mins));
  }
  if (req.body.silent_hours_enabled !== undefined) {
    setSetting('silent_hours_enabled', req.body.silent_hours_enabled ? '1' : '0');
  }
  if (req.body.silent_start !== undefined) {
    if (!isValidHhMm(req.body.silent_start)) {
      return res.status(400).json({ error: 'Silent start time must be HH:MM' });
    }
    setSetting('silent_start', req.body.silent_start.trim());
  }
  if (req.body.silent_end !== undefined) {
    if (!isValidHhMm(req.body.silent_end)) {
      return res.status(400).json({ error: 'Silent end time must be HH:MM' });
    }
    setSetting('silent_end', req.body.silent_end.trim());
  }
  if (req.body.storage_warning_mb !== undefined) {
    const mb = parseInt(req.body.storage_warning_mb, 10);
    if (Number.isNaN(mb) || mb < 1 || mb > 1048576) {
      return res.status(400).json({ error: 'Storage warning threshold must be between 1 and 1048576 MB' });
    }
    setSetting('storage_warning_mb', String(mb));
  }
  res.json(getPublicSettings());
});

app.post('/api/settings/load-sample', requireAuth, requireOwner, (req, res) => {
  const info = seedSampleData(req.user.id);
  res.json({ ok: true, ...info });
});

// ---------------------------------------------------------------------------
// Staff & Manager Management (Owner manages all; Manager manages sales only)
// ---------------------------------------------------------------------------

app.get('/api/staff', requireAuth, requireOwnerOrManager, (req, res) => {
  const roleFilter =
    req.user.role === 'owner'
      ? "u.role IN ('admin', 'manager', 'sales')"
      : req.user.role === 'admin'
      ? "u.role IN ('manager', 'sales')"
      : "u.role = 'sales'";
  const rows = all(
    `SELECT u.id, u.name, u.phone, u.role, u.preferred_lang, u.work_start, u.work_end, u.weekly_off_days, u.is_active, u.created_at,
            COUNT(e.id) AS total_assigned,
            SUM(CASE WHEN e.status = 'pending' THEN 1 ELSE 0 END) AS pending_count,
            SUM(CASE WHEN e.status = 'contacted' THEN 1 ELSE 0 END) AS contacted_count,
            SUM(CASE WHEN e.status = 'completed' THEN 1 ELSE 0 END) AS completed_count
     FROM users u
     LEFT JOIN enquiries e ON e.assigned_to = u.id
     WHERE ${roleFilter}
     GROUP BY u.id
     ORDER BY
       CASE u.role WHEN 'manager' THEN 0 ELSE 1 END ASC,
       u.is_active DESC,
       u.name ASC`
  );

  res.json(
    rows.map((r) => ({
      ...sanitizeUser(r),
      stats: {
        total_assigned: Number(r.total_assigned || 0),
        pending: Number(r.pending_count || 0),
        contacted: Number(r.contacted_count || 0),
        completed: Number(r.completed_count || 0),
      },
    }))
  );
});

app.post('/api/staff', requireAuth, requireOwnerOrManager, (req, res) => {
  const name = String(req.body.name || '').trim();
  const phone = normalizePhone(req.body.phone || '');
  const password = String(req.body.password || '').trim();
  const requestedRole = String(req.body.role || 'sales').trim().toLowerCase();

  if (!['sales', 'manager', 'admin'].includes(requestedRole)) {
    return res.status(400).json({ error: 'Role must be sales, manager, or admin' });
  }
  if (requestedRole === 'admin') {
    if (req.user.role !== 'owner') {
      return res.status(403).json({ error: 'Only the business owner can add admins' });
    }
    const adminCountRow = get("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'");
    if (Number(adminCountRow?.cnt || 0) >= 2) {
      return res.status(400).json({ error: 'Maximum of 2 admins allowed' });
    }
  } else if (requestedRole === 'manager' && !isOwnerLike(req.user)) {
    return res.status(403).json({ error: 'Only the business owner or admin can add managers' });
  }
  if (!name || name.length < 2) {
    return res.status(400).json({ error: 'Member name is required' });
  }
  if (!isValidPhone(phone)) {
    return res.status(400).json({ error: 'Valid mobile number is required' });
  }
  if (password.length < 4) {
    return res.status(400).json({ error: 'PIN / password must be at least 4 characters' });
  }

  const existing = findUserByPhone(phone);
  if (existing) {
    return res.status(409).json({ error: 'A member with this phone number already exists' });
  }

  const workStart = isValidHhMm(req.body.work_start) ? req.body.work_start.trim() : '11:00';
  const workEnd = isValidHhMm(req.body.work_end) ? req.body.work_end.trim() : '21:00';
  const weeklyOff = req.body.weekly_off_days !== undefined ? parseWeeklyOffDays(req.body.weekly_off_days) : [2];

  const createdAt = nowIso();
  const result = run(
    `INSERT INTO users (name, phone, role, password_hash, preferred_lang, work_start, work_end, weekly_off_days, is_active, created_at)
     VALUES (?, ?, ?, ?, 'en', ?, ?, ?, 1, ?)`,
    [name, phone, requestedRole, bcrypt.hashSync(password, 10), workStart, workEnd, JSON.stringify(weeklyOff), createdAt]
  );

  const created = get(
    'SELECT id, name, phone, role, preferred_lang, work_start, work_end, weekly_off_days, is_active, created_at FROM users WHERE id = ?',
    [result.lastInsertRowid]
  );
  res.status(201).json({
    ...sanitizeUser(created),
    stats: { total_assigned: 0, pending: 0, contacted: 0, completed: 0 },
  });
});

app.patch('/api/staff/:id', requireAuth, requireOwnerOrManager, (req, res) => {
  const staffId = parseInt(req.params.id, 10);
  const existing = get('SELECT * FROM users WHERE id = ?', [staffId]);
  if (!existing || existing.role === 'owner') {
    return res.status(404).json({ error: 'Team member not found' });
  }

  // Admins cannot manage other admins or owner; Managers can ONLY manage sales members
  if (req.user.role === 'admin' && existing.role === 'admin') {
    return res.status(403).json({ error: 'Admins cannot manage other admins or the owner' });
  }
  if (req.user.role === 'manager' && existing.role !== 'sales') {
    return res.status(403).json({ error: 'Managers can only manage sales members' });
  }

  const updates = [];
  const params = [];

  if (req.body.role !== undefined) {
    const nextRole = String(req.body.role).trim().toLowerCase();
    if (!['sales', 'manager', 'admin'].includes(nextRole)) {
      return res.status(400).json({ error: 'Role must be sales, manager, or admin' });
    }
    if (nextRole === 'admin') {
      if (req.user.role !== 'owner') {
        return res.status(403).json({ error: 'Only the business owner can assign the admin role' });
      }
      if (existing.role !== 'admin') {
        const adminCountRow = get("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'");
        if (Number(adminCountRow?.cnt || 0) >= 2) {
          return res.status(400).json({ error: 'Maximum of 2 admins allowed' });
        }
      }
    } else if (nextRole === 'manager' && !isOwnerLike(req.user)) {
      return res.status(403).json({ error: 'Only the business owner or admin can assign the manager role' });
    }
    updates.push('role = ?');
    params.push(nextRole);
  }

  if (typeof req.body.name === 'string') {
    const clean = req.body.name.trim();
    if (!clean || clean.length < 2) {
      return res.status(400).json({ error: 'Name must be at least 2 characters' });
    }
    updates.push('name = ?');
    params.push(clean);
  }

  if (typeof req.body.phone === 'string') {
    const norm = normalizePhone(req.body.phone);
    if (!isValidPhone(norm)) {
      return res.status(400).json({ error: 'Valid phone number required' });
    }
    const dupe = get('SELECT id FROM users WHERE phone = ? AND id != ?', [norm, staffId]);
    if (dupe) {
      return res.status(409).json({ error: 'Phone number already in use' });
    }
    updates.push('phone = ?');
    params.push(norm);
  }

  if (typeof req.body.is_active === 'boolean') {
    updates.push('is_active = ?');
    params.push(req.body.is_active ? 1 : 0);
  }

  if (req.body.work_start !== undefined) {
    if (!isValidHhMm(req.body.work_start)) {
      return res.status(400).json({ error: 'Work start time must be HH:MM (24h)' });
    }
    updates.push('work_start = ?');
    params.push(req.body.work_start.trim());
  }

  if (req.body.work_end !== undefined) {
    if (!isValidHhMm(req.body.work_end)) {
      return res.status(400).json({ error: 'Work end time must be HH:MM (24h)' });
    }
    updates.push('work_end = ?');
    params.push(req.body.work_end.trim());
  }

  if (req.body.weekly_off_days !== undefined) {
    updates.push('weekly_off_days = ?');
    params.push(JSON.stringify(parseWeeklyOffDays(req.body.weekly_off_days)));
  }

  if (typeof req.body.password === 'string' && req.body.password.trim().length > 0) {
    const pw = req.body.password.trim();
    if (pw.length < 4) {
      return res.status(400).json({ error: 'PIN / password must be at least 4 characters' });
    }
    updates.push('password_hash = ?');
    params.push(bcrypt.hashSync(pw, 10));
  }

  if (updates.length > 0) {
    params.push(staffId);
    run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, params);
  }

  const updated = get(
    'SELECT id, name, phone, role, preferred_lang, work_start, work_end, weekly_off_days, is_active, created_at FROM users WHERE id = ?',
    [staffId]
  );
  res.json(sanitizeUser(updated));
});

app.delete('/api/staff/:id', requireAuth, requireOwnerOrManager, (req, res) => {
  const staffId = parseInt(req.params.id, 10);
  const existing = get('SELECT id, role, name FROM users WHERE id = ?', [staffId]);
  if (!existing || existing.role === 'owner') {
    return res.status(404).json({ error: 'Team member not found' });
  }
  if (req.user.role === 'admin' && existing.role === 'admin') {
    return res.status(403).json({ error: 'Admins cannot delete other admins or the owner' });
  }
  if (req.user.role === 'manager' && existing.role !== 'sales') {
    return res.status(403).json({ error: 'Managers can only delete sales members' });
  }

  // Safely detach any enquiries created by or assigned to this user before deleting
  const ownerRow = get("SELECT id FROM users WHERE role = 'owner' ORDER BY id ASC LIMIT 1");
  if (ownerRow) {
    run('UPDATE enquiries SET created_by = ? WHERE created_by = ?', [ownerRow.id, staffId]);
  }
  run(
    'UPDATE enquiries SET assigned_to = NULL, assigned_at = NULL, last_reminder_at = NULL, reminder_count = 0 WHERE assigned_to = ?',
    [staffId]
  );
  run('DELETE FROM users WHERE id = ?', [staffId]);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Enquiries Pipeline
// ---------------------------------------------------------------------------

app.get('/api/enquiries/meta', requireAuth, (req, res) => {
  const { reminder_interval_minutes } = getPublicSettings();
  const ownerLevel = isOwnerLike(req.user);

  // Only owner and admin see wider company-wide metrics; managers and sales see personalized metrics
  const where = ownerLevel ? '' : 'WHERE (assigned_to = ? OR created_by = ?)';
  const params = ownerLevel ? [] : [req.user.id, req.user.id];

  const counts = get(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN status = 'contacted' THEN 1 ELSE 0 END) AS contacted,
       SUM(CASE WHEN status = 'closure_requested' THEN 1 ELSE 0 END) AS closure_requested,
       SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
       SUM(CASE WHEN status = 'pending' AND assigned_to IS NULL THEN 1 ELSE 0 END) AS unassigned,
       SUM(CASE WHEN status = 'pending' AND reminder_count > 0 THEN 1 ELSE 0 END) AS overdue,
       SUM(CASE WHEN item_type = 'enquiry' THEN 1 ELSE 0 END) AS enquiry_count,
       SUM(CASE WHEN item_type = 'task' THEN 1 ELSE 0 END) AS task_count,
       SUM(CASE WHEN item_type = 'complaint' THEN 1 ELSE 0 END) AS complaint_count,
       SUM(CASE WHEN item_type = 'enquiry' AND status != 'completed' THEN 1 ELSE 0 END) AS pending_enquiries,
       SUM(CASE WHEN item_type = 'task' AND status != 'completed' THEN 1 ELSE 0 END) AS pending_tasks,
       SUM(CASE WHEN item_type = 'complaint' AND status != 'completed' THEN 1 ELSE 0 END) AS pending_complaints,
       SUM(CASE WHEN is_starred = 1 AND status != 'completed' THEN 1 ELSE 0 END) AS starred_count,
       SUM(CASE WHEN snooze_status = 'requested' AND status != 'completed' THEN 1 ELSE 0 END) AS snooze_requested_count,
       SUM(CASE WHEN (status = 'closure_requested' OR (snooze_status = 'requested' AND status != 'completed')) THEN 1 ELSE 0 END) AS pending_actions_count
     FROM enquiries ${where}`,
    params
  );

  const products = all(
    `SELECT DISTINCT product_name FROM enquiries WHERE product_name != '' ORDER BY created_at DESC LIMIT 30`
  ).map((r) => r.product_name);

  const starredCountRow = ownerLevel
    ? get("SELECT COUNT(*) AS cnt FROM enquiries WHERE is_starred = 1 AND status != 'completed'")
    : get(
        "SELECT COUNT(*) AS cnt FROM enquiries WHERE is_starred = 1 AND status != 'completed' AND (assigned_to = ? OR created_by = ?)",
        [req.user.id, req.user.id]
      );

  // Team count strictly matches members manageable by the logged-in role
  let teamCount = null;
  if (req.user.role === 'owner') {
    const teamRow = get("SELECT COUNT(*) AS cnt FROM users WHERE role IN ('admin', 'manager', 'sales') AND is_active = 1");
    teamCount = Number(teamRow?.cnt || 0);
  } else if (req.user.role === 'admin') {
    const teamRow = get("SELECT COUNT(*) AS cnt FROM users WHERE role IN ('manager', 'sales') AND is_active = 1");
    teamCount = Number(teamRow?.cnt || 0);
  } else if (req.user.role === 'manager') {
    const teamRow = get("SELECT COUNT(*) AS cnt FROM users WHERE role = 'sales' AND is_active = 1");
    teamCount = Number(teamRow?.cnt || 0);
  }

  let archiveInfo = null;
  let adminCount = null;
  let storageInfo = null;
  if (ownerLevel) {
    const adminRow = get("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'");
    adminCount = Number(adminRow?.cnt || 0);
    const stats = computeArchiveStats();
    archiveInfo = {
      closed_count: stats.closed_count,
      media_bytes: stats.media_bytes,
      data_bytes: stats.data_bytes,
      total_bytes: stats.total_bytes,
      total_size_label: stats.total_size_label,
      total_gb: stats.total_gb,
      last_exported_at: stats.last_exported_at,
      days_since_last_export: stats.days_since_last_export,
      is_due: stats.is_due,
    };

    const allStorage = getOverallStorageStats();
    const settings = getPublicSettings();
    const warningMb = Math.max(1, Number(settings.storage_warning_mb || 500));
    const warningBytes = warningMb * 1024 * 1024;
    storageInfo = {
      used_bytes: allStorage.usedBytes,
      db_bytes: allStorage.dbBytes,
      media_bytes: allStorage.mediaBytes,
      used_label: allStorage.usedLabel,
      warning_mb: warningMb,
      warning_bytes: warningBytes,
      warning_label: formatWholeSizeServer(warningBytes),
      warning_active: allStorage.usedBytes > warningBytes,
      limit_bytes: MAX_TOTAL_STORAGE_BYTES,
      limit_label: '700 MB',
      limit_exceeded: allStorage.usedBytes > MAX_TOTAL_STORAGE_BYTES,
    };
  }

  res.json({
    counts: {
      total: Number(counts.total || 0),
      pending: Number(counts.pending || 0),
      contacted: Number(counts.contacted || 0),
      closure_requested: Number(counts.closure_requested || 0),
      completed: Number(counts.completed || 0),
      unassigned: Number(counts.unassigned || 0),
      overdue: Number(counts.overdue || 0),
      enquiries: Number(counts.enquiry_count || 0),
      tasks: Number(counts.task_count || 0),
      complaints: Number(counts.complaint_count || 0),
      pending_enquiries: Number(counts.pending_enquiries || 0),
      pending_tasks: Number(counts.pending_tasks || 0),
      pending_complaints: Number(counts.pending_complaints || 0),
      starred: Number(starredCountRow?.cnt || 0),
      snooze_requested: Number(counts.snooze_requested_count || 0),
      pending_actions: Number(counts.pending_actions_count || 0),
    },
    products,
    reminder_interval_minutes,
    ...(teamCount !== null ? { team_count: teamCount } : {}),
    ...(archiveInfo ? { archive: archiveInfo, admin_count: adminCount, storage: storageInfo } : {}),
  });
});

app.get('/api/enquiries', requireAuth, (req, res) => {
  const { reminder_interval_minutes } = getPublicSettings();
  const isPrivileged = isOwnerLike(req.user) || req.user.role === 'manager';

  const conditions = [];
  const params = [];

  if (!isPrivileged) {
    conditions.push('(e.assigned_to = ? OR e.created_by = ?)');
    params.push(req.user.id, req.user.id);
  } else if (req.query.assigned_to) {
    if (req.query.assigned_to === 'unassigned') {
      conditions.push('e.assigned_to IS NULL');
    } else {
      conditions.push('e.assigned_to = ?');
      params.push(parseInt(req.query.assigned_to, 10));
    }
  }

  if (req.query.item_type && ['enquiry', 'task', 'complaint'].includes(req.query.item_type)) {
    conditions.push('e.item_type = ?');
    params.push(req.query.item_type);
  }

  if (req.query.status && ['pending', 'contacted', 'closure_requested', 'completed'].includes(req.query.status)) {
    conditions.push('e.status = ?');
    params.push(req.query.status);
  } else if (req.query.status === 'active') {
    conditions.push("e.status IN ('pending', 'contacted', 'closure_requested')");
  } else if (req.query.status === 'overdue') {
    conditions.push("e.status = 'pending' AND e.reminder_count > 0");
  } else if (req.query.status === 'snooze_requested') {
    conditions.push("e.snooze_status = 'requested' AND e.status != 'completed'");
  } else if (req.query.status === 'pending_actions') {
    conditions.push("(e.status = 'closure_requested' OR (e.snooze_status = 'requested' AND e.status != 'completed'))");
  } else if (req.query.status === 'starred') {
    conditions.push("e.is_starred = 1 AND e.status != 'completed'");
    if (!isOwnerLike(req.user)) {
      conditions.push('(e.assigned_to = ? OR e.created_by = ?)');
      params.push(req.user.id, req.user.id);
    }
  }

  if (req.query.starred === '1') {
    conditions.push('e.is_starred = 1');
  }

  if (req.query.search && String(req.query.search).trim()) {
    const q = `%${String(req.query.search).trim().toLowerCase()}%`;
    if (isPrivileged) {
      conditions.push(
        "(LOWER(COALESCE(e.title,'')) LIKE ? OR LOWER(e.customer_name) LIKE ? OR LOWER(e.product_name) LIKE ? OR LOWER(e.description) LIKE ? OR e.customer_phone LIKE ?)"
      );
      params.push(q, q, q, q, q);
    } else {
      conditions.push(
        "(LOWER(COALESCE(e.title,'')) LIKE ? OR LOWER(e.customer_name) LIKE ? OR LOWER(e.product_name) LIKE ? OR LOWER(e.description) LIKE ?)"
      );
      params.push(q, q, q, q);
    }
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = all(
    `${ENQUIRY_SELECT}
     ${where}
     ORDER BY
       CASE WHEN e.status = 'completed' THEN 1 ELSE 0 END ASC,
       e.is_starred DESC,
       CASE e.status WHEN 'closure_requested' THEN 0 WHEN 'pending' THEN 1 WHEN 'contacted' THEN 2 ELSE 3 END ASC,
       e.reminder_count DESC,
       e.updated_at DESC`,
    params
  );

  res.json(rows.map((r) => serializeEnquiry(r, req.user, reminder_interval_minutes)));
});

app.get('/api/enquiries/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = getEnquiryById(id);
  if (!row) {
    return res.status(404).json({ error: 'Enquiry not found' });
  }
  if (req.user.role === 'sales' && row.assigned_to !== req.user.id && row.created_by !== req.user.id) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const { reminder_interval_minutes } = getPublicSettings();
  const callLogs = all(
    `SELECT c.id, c.enquiry_id, c.staff_id, c.called_at, u.name AS staff_name
     FROM call_logs c
     LEFT JOIN users u ON u.id = c.staff_id
     WHERE c.enquiry_id = ?
     ORDER BY c.called_at DESC`,
    [id]
  );

  const images = getEnquiryImages(id);
  const audio = getEnquiryAudio(id);

  res.json({
    ...serializeEnquiry(row, req.user, reminder_interval_minutes),
    call_logs: callLogs,
    enquiry_images: images.filter((i) => i.category === 'enquiry'),
    completion_images: images.filter((i) => i.category === 'completion'),
    rejection_images: images.filter((i) => i.category === 'rejection'),
    enquiry_audio: audio.filter((a) => a.category === 'enquiry'),
    completion_audio: audio.filter((a) => a.category === 'completion'),
    rejection_audio: audio.filter((a) => a.category === 'rejection'),
  });
});

app.post('/api/enquiries', requireAuth, async (req, res) => {
  const storageCheck = checkTotalStorageLimit(0);
  if (storageCheck.blocked) {
    return res.status(507).json({ error: storageCheck.error });
  }
  const itemType = ['enquiry', 'task', 'complaint'].includes(req.body.item_type)
    ? req.body.item_type
    : 'enquiry';
  const title = String(req.body.title || '').trim();
  const complaintCategory =
    itemType === 'complaint'
      ? req.body.complaint_category === 'customer'
        ? 'customer'
        : 'internal'
      : null;

  const customerName = String(req.body.customer_name || '').trim();
  const customerPhone = req.body.customer_phone ? normalizePhone(String(req.body.customer_phone)) : '';
  const productName = String(req.body.product_name || '').trim();
  const description = String(req.body.description || '').trim();
  const assignedToRaw = req.body.assigned_to;
  const closeNow = Boolean(req.body.close_now);
  const completionNotes = String(req.body.completion_notes || '').trim();
  const isStarred = req.body.is_starred ? 1 : 0;

  let reminderInterval = 60; // Default 1 hour
  if (isOwnerLike(req.user) || req.user.role === 'manager') {
    const parsedInterval = parseReminderInterval(req.body.reminder_interval_minutes, 60);
    if (parsedInterval === null) {
      return res.status(400).json({ error: 'Reminder frequency must be 1 min or in 30-minute intervals between 0.5 and 24 hours.' });
    }
    reminderInterval = parsedInterval;
  }

  // Type-specific validation
  if (itemType === 'enquiry') {
    if (!customerName) {
      return res.status(400).json({ error: 'Customer name is required' });
    }
    if (!isValidPhone(customerPhone)) {
      return res.status(400).json({ error: 'Valid customer phone number is required' });
    }
    if (!productName) {
      return res.status(400).json({ error: 'Product name is required' });
    }
  } else if (itemType === 'task') {
    if (!title) {
      return res.status(400).json({ error: 'Task title is required' });
    }
  } else if (itemType === 'complaint') {
    if (!title && !description) {
      return res.status(400).json({ error: 'Complaint title or description is required' });
    }
    if (complaintCategory === 'customer') {
      if (!customerName) {
        return res.status(400).json({ error: 'Customer name is required for customer complaints' });
      }
      if (!isValidPhone(customerPhone)) {
        return res.status(400).json({ error: 'Valid customer phone number is required' });
      }
    }
  }

  if (closeNow && completionNotes.length < 3) {
    return res.status(400).json({ error: 'Please add notes when closing / proposing closure' });
  }

  let assignedTo = null;
  let assignedStaff = null;

  if (req.user.role === 'sales') {
    // Sales members logging direct items are always assigned to themselves
    assignedTo = req.user.id;
    assignedStaff = req.user;
  } else if (assignedToRaw !== undefined && assignedToRaw !== null && assignedToRaw !== '') {
    const parsedId = parseInt(assignedToRaw, 10);
    if (req.user.role === 'manager' && parsedId === req.user.id) {
      assignedTo = req.user.id;
      assignedStaff = req.user;
    } else {
      const allowedRoles = isOwnerLike(req.user)
        ? "role IN ('sales', 'manager', 'admin')"
        : "role = 'sales'";
      assignedStaff = get(
        `SELECT id, name, role, preferred_lang, is_active FROM users WHERE id = ? AND ${allowedRoles}`,
        [parsedId]
      );
      if (!assignedStaff || !assignedStaff.is_active) {
        return res.status(400).json({ error: 'Selected team member is invalid or inactive' });
      }
      assignedTo = assignedStaff.id;
    }
  }

  const createdAt = nowIso();
  // IMPORTANT: Sales AND Manager CANNOT directly close any request — close_now becomes closure_requested!
  const proposingClosure = closeNow && !isOwnerLike(req.user);
  const status = closeNow ? (proposingClosure ? 'closure_requested' : 'completed') : 'pending';

  const result = run(
    `INSERT INTO enquiries (
       item_type, title, complaint_category,
       customer_name, customer_phone, product_name, description, status,
       assigned_to, created_by, assigned_at, last_reminder_at, reminder_count,
       reminder_interval_minutes, is_starred,
       call_count, completion_notes, completed_at, completed_by,
       closure_requested_at, closure_requested_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
    [
      itemType,
      title || null,
      complaintCategory,
      customerName,
      customerPhone,
      productName,
      description,
      status,
      assignedTo,
      req.user.id,
      assignedTo ? createdAt : null,
      reminderInterval,
      isStarred,
      closeNow ? completionNotes : null,
      closeNow && !proposingClosure ? createdAt : null,
      closeNow && !proposingClosure ? req.user.id : null,
      proposingClosure ? createdAt : null,
      proposingClosure ? req.user.id : null,
      createdAt,
      createdAt,
    ]
  );

  const enquiryId = result.lastInsertRowid;
  const labelEn = itemTypeLabelEn(itemType);
  const labelHi = itemTypeLabelHi(itemType);
  const nameText = itemDisplayName({ item_type: itemType, title, customer_name: customerName, product_name: productName });

  // Notify assigned member if someone else assigned it and it's not already closed
  if (assignedStaff && assignedStaff.id !== req.user.id && status === 'pending') {
    const isHi = assignedStaff.preferred_lang === 'hi';
    await notifyUser({
      userId: assignedStaff.id,
      enquiryId,
      type: 'assigned',
      title: isHi ? `नया ${labelHi} असाइन हुआ` : `New ${labelEn} Assigned`,
      body: isHi
        ? `${nameText}${productName ? ` — ${productName}` : ''}। खोलने के लिए टैप करें।`
        : `${nameText}${productName ? ` — ${productName}` : ''}. Tap to open.`,
      url: `/?enquiry=${enquiryId}`,
      actions: [{ action: 'open', title: isHi ? 'खोलें' : 'Open' }],
    });
  }

  // Notify owner & admins for closure requests
  if (proposingClosure) {
    const shortNotes = completionNotes.length > 100 ? `${completionNotes.slice(0, 97)}...` : completionNotes;
    await notifyOwners({
      enquiryId,
      type: 'closure_requested',
      title: `Closure Requested (${labelEn})`,
      body: `${req.user.name} logged & requested closure for ${nameText}: ${shortNotes}`,
      hiTitle: `समाप्ति अनुरोध (${labelHi})`,
      hiBody: `${req.user.name} ने ${nameText} के लिए समाप्ति का अनुरोध किया: ${shortNotes}`,
      url: `/?enquiry=${enquiryId}`,
    });
  } else if (req.user.role === 'sales' || req.user.role === 'manager') {
    const onBehalf =
      req.user.role === 'manager' && assignedStaff && assignedStaff.id !== req.user.id
        ? assignedStaff.name
        : null;
    if (closeNow) {
      const shortNotes = completionNotes.length > 100 ? `${completionNotes.slice(0, 97)}...` : completionNotes;
      await notifyOwners({
        enquiryId,
        type: 'completed',
        title: `${labelEn} Logged & Closed`,
        body: onBehalf
          ? `${req.user.name} logged & closed ${nameText} for ${onBehalf}: ${shortNotes}`
          : `${req.user.name} logged & closed ${nameText}: ${shortNotes}`,
        hiTitle: `${labelHi} दर्ज व पूर्ण`,
        hiBody: onBehalf
          ? `${req.user.name} ने ${onBehalf} की ओर से ${nameText} दर्ज कर पूर्ण किया: ${shortNotes}`
          : `${req.user.name} ने ${nameText} दर्ज कर पूर्ण किया: ${shortNotes}`,
        url: `/?enquiry=${enquiryId}`,
      });
    } else {
      await notifyOwners({
        enquiryId,
        type: 'assigned',
        title: `Direct ${labelEn} Logged`,
        body: onBehalf
          ? `${req.user.name} added ${nameText} on behalf of ${onBehalf}.`
          : `${req.user.name} added ${nameText}.`,
        hiTitle: `नया ${labelHi} दर्ज हुआ`,
        hiBody: onBehalf
          ? `${req.user.name} ने ${onBehalf} की ओर से ${nameText} जोड़ा।`
          : `${req.user.name} ने ${nameText} जोड़ा।`,
        url: `/?enquiry=${enquiryId}`,
      });
    }
  }

  const { reminder_interval_minutes } = getPublicSettings();
  const created = getEnquiryById(enquiryId);
  res.status(201).json(serializeEnquiry(created, req.user, reminder_interval_minutes));
});

app.patch('/api/enquiries/:id', requireAuth, requireOwnerOrManager, async (req, res) => {
  const storageCheck = checkTotalStorageLimit(0);
  if (storageCheck.blocked) {
    return res.status(507).json({ error: storageCheck.error });
  }
  const id = parseInt(req.params.id, 10);
  const existing = get('SELECT * FROM enquiries WHERE id = ?', [id]);
  if (!existing) {
    return res.status(404).json({ error: 'Enquiry not found' });
  }

  const isOwner = isOwnerLike(req.user);

  // Managers may ONLY assign/reassign enquiries — never modify details
  if (!isOwner) {
    const forbiddenFields = ['customer_name', 'customer_phone', 'product_name', 'description', 'title', 'complaint_category'];
    if (forbiddenFields.some((f) => req.body[f] !== undefined)) {
      return res.status(403).json({
        error: 'Managers can assign or reassign items, but cannot modify item details',
      });
    }
  }

  const updates = [];
  const params = [];
  const updatedAt = nowIso();
  let newlyAssignedStaff = null;

  if (isOwner && typeof req.body.title === 'string') {
    updates.push('title = ?');
    params.push(req.body.title.trim() || null);
  }
  if (isOwner && typeof req.body.customer_name === 'string') {
    const val = req.body.customer_name.trim();
    if (!val && existing.item_type === 'enquiry') {
      return res.status(400).json({ error: 'Customer name cannot be empty' });
    }
    updates.push('customer_name = ?');
    params.push(val);
  }
  if (isOwner && typeof req.body.customer_phone === 'string') {
    const raw = req.body.customer_phone.trim();
    if (raw) {
      const norm = normalizePhone(raw);
      if (!isValidPhone(norm)) return res.status(400).json({ error: 'Valid phone number required' });
      updates.push('customer_phone = ?');
      params.push(norm);
    } else if (existing.item_type !== 'enquiry') {
      updates.push('customer_phone = ?');
      params.push('');
    }
  }
  if (isOwner && typeof req.body.product_name === 'string') {
    const val = req.body.product_name.trim();
    if (!val && existing.item_type === 'enquiry') {
      return res.status(400).json({ error: 'Product name cannot be empty' });
    }
    updates.push('product_name = ?');
    params.push(val);
  }
  if (isOwner && typeof req.body.description === 'string') {
    updates.push('description = ?');
    params.push(req.body.description.trim());
  }

  if (req.body.reminder_interval_minutes !== undefined) {
    const parsedInterval = parseReminderInterval(req.body.reminder_interval_minutes, 60);
    if (parsedInterval === null) {
      return res.status(400).json({ error: 'Reminder frequency must be 1 min or in 30-minute intervals between 0.5 and 24 hours.' });
    }
    updates.push('reminder_interval_minutes = ?');
    params.push(parsedInterval);
  }

  if (typeof req.body.is_starred === 'boolean') {
    updates.push('is_starred = ?');
    params.push(req.body.is_starred ? 1 : 0);
  }

  if (req.body.assigned_to !== undefined) {
    if (req.body.assigned_to === null || req.body.assigned_to === '') {
      updates.push('assigned_to = NULL', 'assigned_at = NULL', 'last_reminder_at = NULL', 'reminder_count = 0');
    } else {
      const nextStaffId = parseInt(req.body.assigned_to, 10);
      let staff = null;
      if (!isOwner && nextStaffId === req.user.id) {
        staff = get(
          "SELECT id, name, role, preferred_lang, is_active FROM users WHERE id = ?",
          [req.user.id]
        );
      } else {
        const allowedRoles = isOwner
          ? "role IN ('sales', 'manager', 'admin')"
          : "role = 'sales'";
        staff = get(
          `SELECT id, name, role, preferred_lang, is_active FROM users WHERE id = ? AND ${allowedRoles}`,
          [nextStaffId]
        );
      }
      if (!staff || !staff.is_active) {
        return res.status(400).json({ error: 'Selected team member is invalid or inactive' });
      }
      updates.push('assigned_to = ?');
      params.push(nextStaffId);

      if (nextStaffId !== existing.assigned_to) {
        updates.push('assigned_at = ?', 'last_reminder_at = NULL', 'reminder_count = 0');
        params.push(updatedAt);
        newlyAssignedStaff = staff;
      }
    }
  }

  if (updates.length > 0) {
    updates.push('updated_at = ?');
    params.push(updatedAt, id);
    run(`UPDATE enquiries SET ${updates.join(', ')} WHERE id = ?`, params);
  }

  const updated = getEnquiryById(id);

  if (newlyAssignedStaff && updated.status !== 'completed') {
    const isHi = newlyAssignedStaff.preferred_lang === 'hi';
    const labelEn = itemTypeLabelEn(updated.item_type);
    const labelHi = itemTypeLabelHi(updated.item_type);
    const nameText = itemDisplayName(updated);
    await notifyUser({
      userId: newlyAssignedStaff.id,
      enquiryId: id,
      type: existing.assigned_to ? 'reassigned' : 'assigned',
      title: isHi ? `${labelHi} आपको सौंपा गया` : `${labelEn} Assigned to You`,
      body: isHi
        ? `${nameText}${updated.product_name ? ` — ${updated.product_name}` : ''}। खोलने के लिए टैप करें।`
        : `${nameText}${updated.product_name ? ` — ${updated.product_name}` : ''}. Tap to open.`,
      url: `/?enquiry=${id}`,
    });
  }

  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

app.delete('/api/enquiries/:id', requireAuth, requireOwner, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const existing = get('SELECT id FROM enquiries WHERE id = ?', [id]);
  if (!existing) {
    return res.status(404).json({ error: 'Enquiry not found' });
  }
  const imgs = all('SELECT filename FROM enquiry_images WHERE enquiry_id = ?', [id]);
  const auds = all('SELECT filename FROM enquiry_audio WHERE enquiry_id = ?', [id]);
  run('DELETE FROM enquiries WHERE id = ?', [id]);
  imgs.forEach((img) => safeUnlinkUpload(img.filename));
  auds.forEach((aud) => safeUnlinkUpload(aud.filename));
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Multi-Image Upload, Viewing & Deletion (Authenticated!)
// ---------------------------------------------------------------------------

app.post(
  '/api/enquiries/:id/images',
  requireAuth,
  (req, res, next) => {
    uploadImages.array('images', MAX_IMAGES_PER_CATEGORY)(req, res, (err) => {
      if (err) {
        return res.status(400).json({ error: err.message || 'Image upload failed' });
      }
      next();
    });
  },
  (req, res) => {
    const enquiryId = parseInt(req.params.id, 10);
    const category = ['completion', 'rejection'].includes(req.body.category)
      ? req.body.category
      : 'enquiry';
    const files = req.files || [];

    if (!files.length) {
      return res.status(400).json({ error: 'Please select at least one image' });
    }

    const cleanupFiles = () => files.forEach((f) => safeUnlinkUpload(f.filename));

    const enquiry = get('SELECT id, assigned_to, created_by FROM enquiries WHERE id = ?', [enquiryId]);
    if (!enquiry) {
      cleanupFiles();
      return res.status(404).json({ error: 'Item not found' });
    }

    const isOwner = isOwnerLike(req.user);
    const isManager = req.user.role === 'manager';
    const isCreator = enquiry.created_by === req.user.id;
    const isAssigned = enquiry.assigned_to === req.user.id;
    const allowed =
      isOwner ||
      (isManager && (category === 'completion' || category === 'rejection' || isCreator)) ||
      (req.user.role === 'sales' && category !== 'rejection' && (isAssigned || isCreator) && (category === 'completion' || isCreator));
    if (!allowed) {
      cleanupFiles();
      return res.status(403).json({ error: 'Permission denied to upload images for this enquiry' });
    }

    const existingCountRow = get(
      'SELECT COUNT(*) AS cnt FROM enquiry_images WHERE enquiry_id = ? AND category = ?',
      [enquiryId, category]
    );
    const existingCount = Number((existingCountRow && existingCountRow.cnt) || 0);
    if (existingCount + files.length > MAX_IMAGES_PER_CATEGORY) {
      cleanupFiles();
      return res.status(400).json({
        error: `Maximum ${MAX_IMAGES_PER_CATEGORY} images allowed per section (currently ${existingCount}).`,
      });
    }

    const incomingBytes = files.reduce((sum, f) => sum + Number(f.size || 0), 0);
    const totalCheck = checkTotalStorageLimit(incomingBytes);
    if (totalCheck.blocked) {
      cleanupFiles();
      return res.status(507).json({ error: totalCheck.error });
    }
    const currentTaskSize = computeTasksSizeBreakdown([enquiryId]);
    if (currentTaskSize.totalBytes + incomingBytes > MAX_TASK_DATA_BYTES) {
      cleanupFiles();
      return res.status(413).json({
        error: `This task exceeds the 200 MB storage limit (current: ${formatWholeSizeServer(currentTaskSize.totalBytes)}, upload: ${formatWholeSizeServer(incomingBytes)}). Delete some existing media before uploading more.`,
      });
    }

    const createdAt = nowIso();
    const saved = [];
    for (const file of files) {
      const origName = String(file.originalname || 'photo.jpg').slice(0, 140);
      const result = run(
        `INSERT INTO enquiry_images (
           enquiry_id, category, filename, original_name, mime_type, size_bytes, uploaded_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [enquiryId, category, file.filename, origName, file.mimetype, file.size, req.user.id, createdAt]
      );
      saved.push({
        id: result.lastInsertRowid,
        enquiry_id: enquiryId,
        category,
        original_name: origName,
        mime_type: file.mimetype,
        size_bytes: file.size,
        uploaded_by: req.user.id,
        uploaded_by_name: req.user.name,
        created_at: createdAt,
        url: `/api/images/${result.lastInsertRowid}`,
      });
    }

    res.status(201).json({ images: saved });
  }
);

app.get('/api/images/:id', requireAuth, (req, res) => {
  const imageId = parseInt(req.params.id, 10);
  const img = get(
    `SELECT img.*, e.assigned_to, e.created_by
     FROM enquiry_images img
     INNER JOIN enquiries e ON e.id = img.enquiry_id
     WHERE img.id = ?`,
    [imageId]
  );
  if (!img) {
    return res.status(404).json({ error: 'Image not found' });
  }
  if (req.user.role === 'sales' && img.assigned_to !== req.user.id && img.created_by !== req.user.id) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const safeName = path.basename(img.filename);
  const filePath = path.join(UPLOADS_DIR, safeName);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Image file missing' });
  }

  res.setHeader('Content-Type', img.mime_type || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(filePath);
});

app.delete('/api/images/:id', requireAuth, (req, res) => {
  const imageId = parseInt(req.params.id, 10);
  const img = get(
    `SELECT img.*, e.assigned_to
     FROM enquiry_images img
     INNER JOIN enquiries e ON e.id = img.enquiry_id
     WHERE img.id = ?`,
    [imageId]
  );
  if (!img) {
    return res.status(404).json({ error: 'Image not found' });
  }
  const canDelete =
    isOwnerLike(req.user) ||
    (img.uploaded_by === req.user.id && img.assigned_to === req.user.id && img.category === 'completion');
  if (!canDelete) {
    return res.status(403).json({ error: 'Permission denied' });
  }

  run('DELETE FROM enquiry_images WHERE id = ?', [imageId]);
  safeUnlinkUpload(img.filename);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Voice Notes / Audio Upload, Streaming Playback & Deletion (Authenticated!)
// ---------------------------------------------------------------------------

app.post(
  '/api/enquiries/:id/audio',
  requireAuth,
  (req, res, next) => {
    uploadAudio.array('audio', MAX_AUDIO_PER_CATEGORY)(req, res, (err) => {
      if (err) {
        return res.status(400).json({ error: err.message || 'Voice note upload failed' });
      }
      next();
    });
  },
  (req, res) => {
    const enquiryId = parseInt(req.params.id, 10);
    const category = ['completion', 'rejection'].includes(req.body.category)
      ? req.body.category
      : 'enquiry';
    const files = req.files || [];

    if (!files.length) {
      return res.status(400).json({ error: 'Please record or select at least one audio file' });
    }

    const cleanupFiles = () => files.forEach((f) => safeUnlinkUpload(f.filename));

    const enquiry = get('SELECT id, assigned_to, created_by FROM enquiries WHERE id = ?', [enquiryId]);
    if (!enquiry) {
      cleanupFiles();
      return res.status(404).json({ error: 'Item not found' });
    }

    const isOwner = isOwnerLike(req.user);
    const isManager = req.user.role === 'manager';
    const isCreator = enquiry.created_by === req.user.id;
    const isAssigned = enquiry.assigned_to === req.user.id;
    const allowed =
      isOwner ||
      (isManager && (category === 'completion' || category === 'rejection' || isCreator)) ||
      (req.user.role === 'sales' && category !== 'rejection' && (isAssigned || isCreator) && (category === 'completion' || isCreator));
    if (!allowed) {
      cleanupFiles();
      return res.status(403).json({ error: 'Permission denied to upload voice notes for this enquiry' });
    }

    const existingCountRow = get(
      'SELECT COUNT(*) AS cnt FROM enquiry_audio WHERE enquiry_id = ? AND category = ?',
      [enquiryId, category]
    );
    const existingCount = Number((existingCountRow && existingCountRow.cnt) || 0);
    if (existingCount + files.length > MAX_AUDIO_PER_CATEGORY) {
      cleanupFiles();
      return res.status(400).json({
        error: `Maximum ${MAX_AUDIO_PER_CATEGORY} voice notes allowed per section (currently ${existingCount}).`,
      });
    }

    const incomingBytes = files.reduce((sum, f) => sum + Number(f.size || 0), 0);
    const totalCheck = checkTotalStorageLimit(incomingBytes);
    if (totalCheck.blocked) {
      cleanupFiles();
      return res.status(507).json({ error: totalCheck.error });
    }
    const currentTaskSize = computeTasksSizeBreakdown([enquiryId]);
    if (currentTaskSize.totalBytes + incomingBytes > MAX_TASK_DATA_BYTES) {
      cleanupFiles();
      return res.status(413).json({
        error: `This task exceeds the 200 MB storage limit (current: ${formatWholeSizeServer(currentTaskSize.totalBytes)}, upload: ${formatWholeSizeServer(incomingBytes)}). Delete some existing media before uploading more.`,
      });
    }

    let durations = [];
    if (req.body.durations) {
      try {
        const parsed = JSON.parse(req.body.durations);
        if (Array.isArray(parsed)) durations = parsed;
      } catch (_) {}
    }

    const createdAt = nowIso();
    const saved = [];
    files.forEach((file, idx) => {
      const baseMime = String(file.mimetype || 'audio/webm').split(';')[0].trim().toLowerCase();
      const storedMime = baseMime === 'video/webm' ? 'audio/webm' : baseMime;
      const origName = String(file.originalname || `voice-note-${idx + 1}.webm`).slice(0, 140);
      const rawDur = Number(durations[idx]);
      const durationSec = Number.isFinite(rawDur) && rawDur > 0 && rawDur < 36000 ? rawDur : null;

      const result = run(
        `INSERT INTO enquiry_audio (
           enquiry_id, category, filename, original_name, mime_type, size_bytes, duration_sec, uploaded_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [enquiryId, category, file.filename, origName, storedMime, file.size, durationSec, req.user.id, createdAt]
      );
      saved.push({
        id: result.lastInsertRowid,
        enquiry_id: enquiryId,
        category,
        original_name: origName,
        mime_type: storedMime,
        size_bytes: file.size,
        duration_sec: durationSec,
        uploaded_by: req.user.id,
        uploaded_by_name: req.user.name,
        created_at: createdAt,
        url: `/api/audio/${result.lastInsertRowid}`,
      });
    });

    res.status(201).json({ audio: saved });
  }
);

app.get('/api/audio/:id', requireAuth, (req, res) => {
  const audioId = parseInt(req.params.id, 10);
  const aud = get(
    `SELECT aud.*, e.assigned_to, e.created_by
     FROM enquiry_audio aud
     INNER JOIN enquiries e ON e.id = aud.enquiry_id
     WHERE aud.id = ?`,
    [audioId]
  );
  if (!aud) {
    return res.status(404).json({ error: 'Voice note not found' });
  }
  if (req.user.role === 'sales' && aud.assigned_to !== req.user.id && aud.created_by !== req.user.id) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const safeName = path.basename(aud.filename);
  const filePath = path.join(UPLOADS_DIR, safeName);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Voice note file missing' });
  }

  res.setHeader('Content-Type', aud.mime_type || 'audio/webm');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(filePath);
});

app.delete('/api/audio/:id', requireAuth, (req, res) => {
  const audioId = parseInt(req.params.id, 10);
  const aud = get(
    `SELECT aud.*, e.assigned_to
     FROM enquiry_audio aud
     INNER JOIN enquiries e ON e.id = aud.enquiry_id
     WHERE aud.id = ?`,
    [audioId]
  );
  if (!aud) {
    return res.status(404).json({ error: 'Voice note not found' });
  }
  const canDelete =
    isOwnerLike(req.user) ||
    (aud.uploaded_by === req.user.id && aud.assigned_to === req.user.id && aud.category === 'completion');
  if (!canDelete) {
    return res.status(403).json({ error: 'Permission denied' });
  }

  run('DELETE FROM enquiry_audio WHERE id = ?', [audioId]);
  safeUnlinkUpload(aud.filename);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Call Now (Hidden Phone Number Server Redirect)
// ---------------------------------------------------------------------------

app.post('/api/enquiries/:id/call', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const enquiry = getEnquiryById(id);
  if (!enquiry) {
    return res.status(404).json({ error: 'Enquiry not found' });
  }
  if (req.user.role === 'sales' && enquiry.assigned_to !== req.user.id && enquiry.created_by !== req.user.id) {
    return res.status(403).json({ error: 'You are not assigned to this enquiry' });
  }
  if (!enquiry.customer_phone) {
    return res.status(400).json({ error: 'No phone number recorded for this enquiry' });
  }

  const calledAt = nowIso();
  const expiresAt = new Date(Date.now() + CALL_TOKEN_TTL_SECONDS * 1000).toISOString();
  const token = crypto.randomBytes(24).toString('hex');
  const nextStatus = enquiry.status === 'pending' ? 'contacted' : enquiry.status;
  const isFirstCall = Number(enquiry.call_count || 0) === 0;

  transaction(() => {
    run(
      `INSERT INTO call_tokens (token, enquiry_id, staff_id, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [token, id, req.user.id, expiresAt, calledAt]
    );
    run(
      `INSERT INTO call_logs (enquiry_id, staff_id, called_at, token_id)
       VALUES (?, ?, ?, ?)`,
      [id, req.user.id, calledAt, token]
    );
    run(
      `UPDATE enquiries
       SET call_count = call_count + 1,
           first_called_at = COALESCE(first_called_at, ?),
           last_called_at = ?,
           status = ?,
           updated_at = ?
       WHERE id = ?`,
      [calledAt, calledAt, nextStatus, calledAt, id]
    );
  });

  if (req.user.role === 'sales') {
    await notifyOwners({
      enquiryId: id,
      type: 'contacted',
      title: isFirstCall ? 'Customer Contacted' : 'Follow-up Call Placed',
      body: isFirstCall
        ? `${req.user.name} called ${enquiry.customer_name} (${enquiry.product_name}).`
        : `${req.user.name} called ${enquiry.customer_name} again (${enquiry.product_name}).`,
      hiTitle: isFirstCall ? 'ग्राहक से संपर्क किया गया' : 'फॉलो-अप कॉल की गई',
      hiBody: isFirstCall
        ? `${req.user.name} ने ${enquiry.customer_name} (${enquiry.product_name}) को कॉल किया।`
        : `${req.user.name} ने ${enquiry.customer_name} (${enquiry.product_name}) को फिर से कॉल किया।`,
      url: `/?enquiry=${id}`,
    });
  }

  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();

  res.json({
    redirect_url: `/api/call/${token}`,
    enquiry: serializeEnquiry(updated, req.user, reminder_interval_minutes),
  });
});

app.get('/api/call/:token', (req, res) => {
  const token = String(req.params.token || '').trim();
  if (!token) {
    return res.status(400).send('Invalid call link');
  }

  const record = get(
    `SELECT ct.token, ct.expires_at, ct.used_at, e.customer_phone
     FROM call_tokens ct
     INNER JOIN enquiries e ON e.id = ct.enquiry_id
     WHERE ct.token = ?`,
    [token]
  );

  if (!record) {
    return res.status(404).send('Call link expired or invalid. Please tap Call Now again.');
  }

  const nowMs = Date.now();
  if (nowMs > Date.parse(record.expires_at)) {
    return res.status(410).send('Call link expired. Please tap Call Now again.');
  }

  if (record.used_at && nowMs - Date.parse(record.used_at) > 10000) {
    return res.status(410).send('Call link already used. Please tap Call Now again.');
  }

  if (!record.used_at) {
    run('UPDATE call_tokens SET used_at = ? WHERE token = ?', [nowIso(), token]);
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.redirect(302, toTelUri(record.customer_phone));
});

// ---------------------------------------------------------------------------
// Mark Call Completed (with mandatory notes)
// ---------------------------------------------------------------------------

app.post('/api/enquiries/:id/complete', requireAuth, async (req, res) => {
  const storageCheck = checkTotalStorageLimit(0);
  if (storageCheck.blocked) {
    return res.status(507).json({ error: storageCheck.error });
  }
  const id = parseInt(req.params.id, 10);
  const notes = String(req.body.notes || '').trim();

  if (!notes || notes.length < 3) {
    return res.status(400).json({ error: 'Please add notes before closing or proposing closure' });
  }

  const enquiry = getEnquiryById(id);
  if (!enquiry) {
    return res.status(404).json({ error: 'Item not found' });
  }
  const canComplete =
    isOwnerLike(req.user) ||
    req.user.role === 'manager' ||
    enquiry.assigned_to === req.user.id ||
    enquiry.created_by === req.user.id;
  if (!canComplete) {
    return res.status(403).json({ error: 'You are not assigned to this item' });
  }

  const now = nowIso();
  const labelEn = itemTypeLabelEn(enquiry.item_type);
  const labelHi = itemTypeLabelHi(enquiry.item_type);
  const nameText = itemDisplayName(enquiry);
  const shortNotes = notes.length > 120 ? `${notes.slice(0, 117)}...` : notes;

  // IMPORTANT: Sales AND Manager CANNOT directly close any request — they PROPOSE closure!
  if (!isOwnerLike(req.user)) {
    run(
      `UPDATE enquiries
       SET status = 'closure_requested',
           completion_notes = ?,
           closure_requested_at = ?,
           closure_requested_by = ?,
           updated_at = ?
       WHERE id = ?`,
      [notes, now, req.user.id, now, id]
    );

    await notifyOwners({
      enquiryId: id,
      type: 'closure_requested',
      title: `Closure Requested (${labelEn})`,
      body: `${req.user.name} requested to close ${nameText}: ${shortNotes}`,
      hiTitle: `समाप्ति अनुरोध (${labelHi})`,
      hiBody: `${req.user.name} ने ${nameText} को बंद करने का अनुरोध किया: ${shortNotes}`,
      url: `/?enquiry=${id}`,
    });

    const updated = getEnquiryById(id);
    const { reminder_interval_minutes } = getPublicSettings();
    return res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
  }

  // Only Owner & Admin can close directly
  run(
    `UPDATE enquiries
     SET status = 'completed',
         completion_notes = ?,
         completed_at = ?,
         completed_by = ?,
         updated_at = ?
     WHERE id = ?`,
    [notes, now, req.user.id, now, id]
  );

  if (req.user.role === 'manager') {
    const onBehalf =
      enquiry.assigned_to && enquiry.assigned_to !== req.user.id
        ? enquiry.assigned_to_name
        : null;
    await notifyOwners({
      enquiryId: id,
      type: 'completed',
      title: `${labelEn} Completed`,
      body: onBehalf
        ? `${req.user.name} closed ${nameText} on behalf of ${onBehalf}: ${shortNotes}`
        : `${req.user.name} closed ${nameText}: ${shortNotes}`,
      hiTitle: `${labelHi} पूर्ण हुआ`,
      hiBody: onBehalf
        ? `${req.user.name} ने ${onBehalf} की ओर से ${nameText} पूर्ण किया: ${shortNotes}`
        : `${req.user.name} ने ${nameText} पूर्ण किया: ${shortNotes}`,
      url: `/?enquiry=${id}`,
    });
  }

  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

// Toggle or set Star (priority) on any task/enquiry/complaint
app.post('/api/enquiries/:id/star', requireAuth, (req, res) => {
  const storageCheck = checkTotalStorageLimit(0);
  if (storageCheck.blocked) {
    return res.status(507).json({ error: storageCheck.error });
  }
  const id = parseInt(req.params.id, 10);
  const existing = get('SELECT id, is_starred, assigned_to, created_by FROM enquiries WHERE id = ?', [id]);
  if (!existing) {
    return res.status(404).json({ error: 'Item not found' });
  }
  if (req.user.role === 'sales' && existing.assigned_to !== req.user.id && existing.created_by !== req.user.id) {
    return res.status(403).json({ error: 'Access denied' });
  }
  const nextVal = req.body.is_starred !== undefined ? (req.body.is_starred ? 1 : 0) : (existing.is_starred ? 0 : 1);
  run('UPDATE enquiries SET is_starred = ?, updated_at = ? WHERE id = ?', [nextVal, nowIso(), id]);
  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

// Request or directly apply snooze reminder until a specific date/time
app.post('/api/enquiries/:id/snooze-request', requireAuth, async (req, res) => {
  const storageCheck = checkTotalStorageLimit(0);
  if (storageCheck.blocked) {
    return res.status(507).json({ error: storageCheck.error });
  }
  const id = parseInt(req.params.id, 10);
  const rawUntil = String(req.body.snooze_until || '').trim();
  const reason = String(req.body.snooze_reason || '').trim();
  const untilMs = Date.parse(rawUntil);
  if (!rawUntil || Number.isNaN(untilMs) || untilMs <= Date.now()) {
    return res.status(400).json({ error: 'Please select a valid future date and time to snooze until.' });
  }

  const enquiry = getEnquiryById(id);
  if (!enquiry) return res.status(404).json({ error: 'Item not found' });
  if (req.user.role === 'sales' && enquiry.assigned_to !== req.user.id && enquiry.created_by !== req.user.id) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const now = nowIso();
  const untilIso = new Date(untilMs).toISOString();
  const isPrivileged = isOwnerLike(req.user) || req.user.role === 'manager';
  const nextStatus = isPrivileged ? 'approved' : 'requested';

  run(
    `UPDATE enquiries
     SET snooze_until = ?,
         snooze_reason = ?,
         snooze_status = ?,
         snooze_requested_by = ?,
         snooze_requested_at = ?,
         updated_at = ?
     WHERE id = ?`,
    [untilIso, reason || null, nextStatus, req.user.id, now, now, id]
  );

  const labelEn = itemTypeLabelEn(enquiry.item_type);
  const nameText = itemDisplayName(enquiry);
  const fmtUntil = new Date(untilMs).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  if (!isPrivileged) {
    await notifyOwnersAndManagers({
      enquiryId: id,
      type: 'reminder',
      title: `Snooze Requested (${labelEn})`,
      body: `${req.user.name} requested to snooze ${nameText} until ${fmtUntil}${reason ? `: ${reason}` : ''}`,
      hiTitle: `स्नूज़ अनुरोध (${itemTypeLabelHi(enquiry.item_type)})`,
      hiBody: `${req.user.name} ने ${nameText} को ${fmtUntil} तक स्नूज़ करने का अनुरोध किया।`,
      url: `/?enquiry=${id}`,
    });
  } else if (enquiry.assigned_to && enquiry.assigned_to !== req.user.id) {
    await notifyUser({
      userId: enquiry.assigned_to,
      enquiryId: id,
      type: 'reminder',
      title: `Reminder Snoozed (${labelEn})`,
      body: `${req.user.name} snoozed reminders for ${nameText} until ${fmtUntil}.`,
      url: `/?enquiry=${id}`,
    });
  }

  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

app.post('/api/enquiries/:id/snooze-approve', requireAuth, requireOwnerOrManager, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const enquiry = getEnquiryById(id);
  if (!enquiry) return res.status(404).json({ error: 'Item not found' });

  const rawUntil = req.body.snooze_until ? String(req.body.snooze_until).trim() : enquiry.snooze_until;
  const untilMs = rawUntil ? Date.parse(rawUntil) : NaN;
  if (!rawUntil || Number.isNaN(untilMs) || untilMs <= Date.now()) {
    return res.status(400).json({ error: 'Valid future snooze date/time is required.' });
  }

  const untilIso = new Date(untilMs).toISOString();
  run(
    `UPDATE enquiries SET snooze_until = ?, snooze_status = 'approved', updated_at = ? WHERE id = ?`,
    [untilIso, nowIso(), id]
  );

  const fmtUntil = new Date(untilMs).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  const targetId = enquiry.snooze_requested_by || enquiry.assigned_to;
  if (targetId && targetId !== req.user.id) {
    await notifyUser({
      userId: targetId,
      enquiryId: id,
      type: 'reminder',
      title: 'Snooze Approved',
      body: `${req.user.name} approved snooze for ${itemDisplayName(enquiry)} until ${fmtUntil}.`,
      url: `/?enquiry=${id}`,
    });
  }

  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

app.post('/api/enquiries/:id/snooze-reject', requireAuth, requireOwnerOrManager, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const enquiry = getEnquiryById(id);
  if (!enquiry) return res.status(404).json({ error: 'Item not found' });

  const reason = String(req.body.notes || '').trim();
  run(
    `UPDATE enquiries SET snooze_status = 'rejected', snooze_until = NULL, updated_at = ? WHERE id = ?`,
    [nowIso(), id]
  );

  const targetId = enquiry.snooze_requested_by || enquiry.assigned_to;
  if (targetId && targetId !== req.user.id) {
    await notifyUser({
      userId: targetId,
      enquiryId: id,
      type: 'rejection',
      title: 'Snooze Rejected',
      body: `${req.user.name} rejected snooze for ${itemDisplayName(enquiry)}${reason ? `: ${reason}` : ''}. Reminders stay active.`,
      url: `/?enquiry=${id}`,
    });
  }

  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

app.post('/api/enquiries/:id/snooze-clear', requireAuth, requireOwnerOrManager, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const enquiry = getEnquiryById(id);
  if (!enquiry) return res.status(404).json({ error: 'Item not found' });
  run(
    `UPDATE enquiries SET snooze_until = NULL, snooze_reason = NULL, snooze_status = NULL, updated_at = ? WHERE id = ?`,
    [nowIso(), id]
  );
  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

// Approve closure request (Owner & Admin only)
app.post('/api/enquiries/:id/approve-closure', requireAuth, requireOwner, async (req, res) => {
  const storageCheck = checkTotalStorageLimit(0);
  if (storageCheck.blocked) {
    return res.status(507).json({ error: storageCheck.error });
  }
  const id = parseInt(req.params.id, 10);
  const enquiry = getEnquiryById(id);
  if (!enquiry) {
    return res.status(404).json({ error: 'Item not found' });
  }
  const now = nowIso();
  const extraNotes = String(req.body.notes || '').trim();
  const finalNotes = extraNotes || enquiry.completion_notes || 'Approved';

  run(
    `UPDATE enquiries
     SET status = 'completed',
         completion_notes = ?,
         completed_at = ?,
         completed_by = ?,
         updated_at = ?
     WHERE id = ?`,
    [finalNotes, now, req.user.id, now, id]
  );

  const labelEn = itemTypeLabelEn(enquiry.item_type);
  const labelHi = itemTypeLabelHi(enquiry.item_type);
  const nameText = itemDisplayName(enquiry);
  const notifyUserId = enquiry.closure_requested_by || enquiry.assigned_to;
  if (notifyUserId && notifyUserId !== req.user.id) {
    const target = get('SELECT id, preferred_lang FROM users WHERE id = ?', [notifyUserId]);
    if (target) {
      const isHi = target.preferred_lang === 'hi';
      await notifyUser({
        userId: target.id,
        enquiryId: id,
        type: 'completed',
        title: isHi ? `समाप्ति स्वीकृत (${labelHi})` : `Closure Approved (${labelEn})`,
        body: isHi
          ? `${req.user.name} ने ${nameText} की समाप्ति स्वीकार कर ली है।`
          : `${req.user.name} approved closure for ${nameText}.`,
        url: `/?enquiry=${id}`,
      });
    }
  }

  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

// Reject closure request (Owner & Admin only — sends comment + optional media back!)
app.post('/api/enquiries/:id/reject-closure', requireAuth, requireOwner, async (req, res) => {
  const storageCheck = checkTotalStorageLimit(0);
  if (storageCheck.blocked) {
    return res.status(507).json({ error: storageCheck.error });
  }
  const id = parseInt(req.params.id, 10);
  const notes = String(req.body.notes || '').trim();
  if (!notes || notes.length < 2) {
    return res.status(400).json({ error: 'Please add rejection comments explaining what further action is needed.' });
  }

  const enquiry = getEnquiryById(id);
  if (!enquiry) {
    return res.status(404).json({ error: 'Item not found' });
  }

  const now = nowIso();
  const reopenStatus = Number(enquiry.call_count || 0) > 0 ? 'contacted' : 'pending';
  run(
    `UPDATE enquiries
     SET status = ?,
         rejection_notes = ?,
         rejected_at = ?,
         rejected_by = ?,
         updated_at = ?
     WHERE id = ?`,
    [reopenStatus, notes, now, req.user.id, now, id]
  );

  const labelEn = itemTypeLabelEn(enquiry.item_type);
  const labelHi = itemTypeLabelHi(enquiry.item_type);
  const nameText = itemDisplayName(enquiry);
  const shortNotes = notes.length > 120 ? `${notes.slice(0, 117)}...` : notes;
  const targetUserId = enquiry.closure_requested_by || enquiry.assigned_to;

  if (targetUserId && targetUserId !== req.user.id) {
    const target = get('SELECT id, preferred_lang FROM users WHERE id = ?', [targetUserId]);
    if (target) {
      const isHi = target.preferred_lang === 'hi';
      await notifyUser({
        userId: target.id,
        enquiryId: id,
        type: 'rejection',
        title: isHi ? `समाप्ति अस्वीकृत (${labelHi})` : `Closure Rejected (${labelEn})`,
        body: isHi
          ? `${req.user.name} ने ${nameText} की समाप्ति अस्वीकार की: ${shortNotes}। कृपया आगे कार्रवाई करें।`
          : `${req.user.name} rejected closure for ${nameText}: ${shortNotes}. Please take further action.`,
        url: `/?enquiry=${id}`,
      });
    }
  }

  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

// Manual reminder nudge (Owner & Manager)
app.post('/api/enquiries/:id/remind', requireAuth, requireOwnerOrManager, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const enquiry = getEnquiryById(id);
  if (!enquiry) {
    return res.status(404).json({ error: 'Enquiry not found' });
  }
  if (!enquiry.assigned_to) {
    return res.status(400).json({ error: 'Assign this enquiry to a sales member first' });
  }
  if (enquiry.status === 'completed') {
    return res.status(400).json({ error: 'This enquiry is already completed' });
  }

  const nextCount = Number(enquiry.reminder_count || 0) + 1;
  const currentIso = nowIso();
  run(
    `UPDATE enquiries
     SET reminder_count = ?, last_reminder_at = ?, updated_at = ?
     WHERE id = ?`,
    [nextCount, currentIso, currentIso, id]
  );

  const isHi = enquiry.assigned_to_lang === 'hi';
  await notifyUser({
    userId: enquiry.assigned_to,
    enquiryId: id,
    type: 'reminder',
    title: isHi ? 'मालिक का रिमाइंडर: कृपया कॉल करें' : 'Owner Reminder: Please Call',
    body: isHi
      ? `${enquiry.customer_name} (${enquiry.product_name}) को अभी आपकी कॉल की ज़रूरत है।`
      : `${enquiry.customer_name} (${enquiry.product_name}) needs your follow-up call now.`,
    url: `/?enquiry=${id}`,
  });

  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

app.post('/api/reminders/run', requireAuth, requireOwner, async (req, res) => {
  const summary = await checkAndSendReminders();
  res.json(summary);
});

// ---------------------------------------------------------------------------
// Notifications & Web Push Subscriptions
// ---------------------------------------------------------------------------

app.get('/api/notifications', requireAuth, (req, res) => {
  const rows = all(
    `SELECT id, user_id, enquiry_id, type, title, body, is_read, created_at
     FROM notifications
     WHERE user_id = ?
     ORDER BY id DESC
     LIMIT 80`,
    [req.user.id]
  );
  const unreadRow = get(
    'SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0',
    [req.user.id]
  );
  res.json({
    items: rows.map((r) => ({ ...r, is_read: Boolean(r.is_read) })),
    unread_count: unreadRow ? unreadRow.cnt : 0,
  });
});

app.post('/api/notifications/read-all', requireAuth, (req, res) => {
  run('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [req.user.id]);
  res.json({ ok: true });
});

app.post('/api/notifications/:id/read', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  run('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [id, req.user.id]);
  res.json({ ok: true });
});

app.get('/api/push/status', requireAuth, (req, res) => {
  res.json({
    subscribed_devices: getUserSubscriptionCount(req.user.id),
    vapid_public_key: getVapidPublicKey(),
  });
});

app.post('/api/push/subscribe', requireAuth, (req, res) => {
  const sub = req.body.subscription || req.body;
  if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
    return res.status(400).json({ error: 'Invalid push subscription object' });
  }

  const existing = get('SELECT id FROM push_subscriptions WHERE endpoint = ?', [sub.endpoint]);
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);

  if (existing) {
    run(
      'UPDATE push_subscriptions SET user_id = ?, p256dh = ?, auth = ?, user_agent = ? WHERE id = ?',
      [req.user.id, sub.keys.p256dh, sub.keys.auth, userAgent, existing.id]
    );
  } else {
    run(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [req.user.id, sub.endpoint, sub.keys.p256dh, sub.keys.auth, userAgent, nowIso()]
    );
  }

  res.json({ ok: true, subscribed_devices: getUserSubscriptionCount(req.user.id) });
});

app.post('/api/push/unsubscribe', requireAuth, (req, res) => {
  const endpoint = String(req.body.endpoint || '').trim();
  if (endpoint) {
    run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', [
      endpoint,
      req.user.id,
    ]);
  }
  res.json({ ok: true });
});

app.post('/api/push/test', requireAuth, async (req, res) => {
  const isHi = req.user.preferred_lang === 'hi';
  const result = await sendPushToUser(req.user.id, {
    type: 'test',
    title: isHi ? 'KSR CRM नोटिफिकेशन सक्रिय हैं' : 'KSR CRM Notifications Active',
    body: isHi
      ? 'अब आपको ऐप बंद होने पर भी फ़ोन नोटिफिकेशन बार में अलर्ट और रिमाइंडर मिलेंगे।'
      : 'You will receive enquiry alerts and reminders in your phone notification bar even when the app is closed.',
    url: '/',
    tag: 'ksr-test',
    urgency: 'high',
    requireInteraction: false,
  });
  res.json({ ok: true, ...result });
});

// ---------------------------------------------------------------------------
// Data Archival (Owner Only): Export Closed Tasks (.xlsx + media) as .zip,
// and purge verified exported batches from persistent storage
// ---------------------------------------------------------------------------

const ARCHIVE_CYCLE_DAYS = 7;

function formatIstForExport(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(d) + ' IST';
  } catch {
    return d.toISOString();
  }
}

function sanitizeZipSegment(name, fallback = 'file') {
  const cleaned = String(name || fallback)
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function buildArchiveMediaZipPath(taskId, mediaKind, category, index, originalName, fallbackFilename) {
  const idx = String(index + 1).padStart(2, '0');
  const extFromStored = path.extname(String(fallbackFilename || ''));
  const rawName = originalName ? path.basename(originalName) : fallbackFilename;
  let safeName = sanitizeZipSegment(rawName, `${mediaKind}_${idx}`);
  if (extFromStored && !path.extname(safeName)) {
    safeName += extFromStored;
  }
  const safeCategory = ['enquiry', 'completion', 'rejection'].includes(category) ? category : 'enquiry';
  return `media/task_${taskId}/${mediaKind}/${safeCategory}/${idx}_${safeName}`;
}

const MAX_TASK_DATA_BYTES = 200 * 1024 * 1024; // 200 MB per task (DB + photos + audio/video)
const MAX_TOTAL_STORAGE_BYTES = 700 * 1024 * 1024; // 700 MB overall hard cap (DB + all open/closed media)

function getOverallStorageStats() {
  const allTaskIds = all('SELECT id FROM enquiries').map((r) => r.id);
  const allSize = computeTasksSizeBreakdown(allTaskIds);
  let dbFileBytes = 0;
  try {
    if (fs.existsSync(DB_PATH)) dbFileBytes = Number(fs.statSync(DB_PATH).size || 0);
  } catch {}
  const dbBytes = Math.max(dbFileBytes, allSize.dataBytes);
  const usedBytes = dbBytes + allSize.mediaBytes;
  return {
    dbBytes,
    mediaBytes: allSize.mediaBytes,
    usedBytes,
    usedLabel: formatWholeSizeServer(usedBytes),
  };
}

function checkTotalStorageLimit(extraBytes = 0) {
  const s = getOverallStorageStats();
  if (s.usedBytes + extraBytes > MAX_TOTAL_STORAGE_BYTES) {
    return {
      blocked: true,
      error: `Storage limit exceeded (${s.usedLabel} / 700 MB). No new tasks or task modifications are allowed until the owner archives and deletes closed tasks.`,
      ...s,
    };
  }
  return { blocked: false, ...s };
}

function formatWholeSizeServer(bytes) {
  const b = Math.max(0, Number(bytes || 0));
  if (b === 0) return '0 KB';
  const KB = 1024;
  const MB = KB * 1024;
  const GB = MB * 1024;
  const TB = GB * 1024;
  if (b < MB) {
    const kb = Math.max(1, Math.round(b / KB));
    return kb >= 1024 ? '1 MB' : `${kb} KB`;
  }
  if (b < GB) {
    const mb = Math.round(b / MB);
    return mb >= 1024 ? '1 GB' : `${mb} MB`;
  }
  if (b < TB) {
    const gb = Math.round(b / GB);
    return gb >= 1024 ? '1 TB' : `${gb} GB`;
  }
  return `${Math.round(b / TB)} TB`;
}

function getStoredFileSizeBytes(filename, fallbackBytes = 0) {
  const safeName = path.basename(String(filename || ''));
  if (safeName) {
    const fullPath = path.join(UPLOADS_DIR, safeName);
    try {
      if (fs.existsSync(fullPath)) {
        return Number(fs.statSync(fullPath).size || 0);
      }
    } catch {}
  }
  return Math.max(0, Number(fallbackBytes || 0));
}

function computeTasksSizeBreakdown(taskIds) {
  if (!Array.isArray(taskIds) || taskIds.length === 0) {
    return { imageCount: 0, audioCount: 0, mediaBytes: 0, dataBytes: 0, totalBytes: 0 };
  }
  const placeholders = taskIds.map(() => '?').join(',');

  let dataBytes = 0;
  const taskRows = all(`SELECT * FROM enquiries WHERE id IN (${placeholders})`, taskIds);
  for (const r of taskRows) dataBytes += Buffer.byteLength(JSON.stringify(r), 'utf8');

  const logRows = all(`SELECT * FROM call_logs WHERE enquiry_id IN (${placeholders})`, taskIds);
  for (const r of logRows) dataBytes += Buffer.byteLength(JSON.stringify(r), 'utf8');

  const tokenRows = all(`SELECT * FROM call_tokens WHERE enquiry_id IN (${placeholders})`, taskIds);
  for (const r of tokenRows) dataBytes += Buffer.byteLength(JSON.stringify(r), 'utf8');

  const notifRows = all(`SELECT * FROM notifications WHERE enquiry_id IN (${placeholders})`, taskIds);
  for (const r of notifRows) dataBytes += Buffer.byteLength(JSON.stringify(r), 'utf8');

  let imageCount = 0;
  let audioCount = 0;
  let mediaBytes = 0;

  const imgRows = all(`SELECT * FROM enquiry_images WHERE enquiry_id IN (${placeholders})`, taskIds);
  imageCount = imgRows.length;
  for (const img of imgRows) {
    dataBytes += Buffer.byteLength(JSON.stringify(img), 'utf8');
    mediaBytes += getStoredFileSizeBytes(img.filename, img.size_bytes);
  }

  const audRows = all(`SELECT * FROM enquiry_audio WHERE enquiry_id IN (${placeholders})`, taskIds);
  audioCount = audRows.length;
  for (const aud of audRows) {
    dataBytes += Buffer.byteLength(JSON.stringify(aud), 'utf8');
    mediaBytes += getStoredFileSizeBytes(aud.filename, aud.size_bytes);
  }

  return {
    imageCount,
    audioCount,
    mediaBytes,
    dataBytes,
    totalBytes: mediaBytes + dataBytes,
  };
}

function computeArchiveStats() {
  const closedRows = all("SELECT id FROM enquiries WHERE status = 'completed' ORDER BY id ASC");
  const closedIds = closedRows.map((r) => r.id);
  const size = computeTasksSizeBreakdown(closedIds);
  const totalBytes = size.totalBytes;

  const lastBatch = get('SELECT id, created_at, status FROM archive_batches ORDER BY id DESC LIMIT 1');
  const lastExportedAt = lastBatch ? lastBatch.created_at : null;
  const daysSinceLast = lastExportedAt
    ? Math.max(0, Math.floor((Date.now() - Date.parse(lastExportedAt)) / (24 * 3600 * 1000)))
    : null;
  const nextRecommendedAt = lastExportedAt
    ? new Date(Date.parse(lastExportedAt) + ARCHIVE_CYCLE_DAYS * 24 * 3600 * 1000).toISOString()
    : null;
  const isDue = closedIds.length > 0 && (lastExportedAt === null || daysSinceLast >= ARCHIVE_CYCLE_DAYS);

  return {
    closed_count: closedIds.length,
    image_count: size.imageCount,
    audio_count: size.audioCount,
    media_count: size.imageCount + size.audioCount,
    media_bytes: size.mediaBytes,
    data_bytes: size.dataBytes,
    total_bytes: totalBytes,
    total_size_label: formatWholeSizeServer(totalBytes),
    total_gb: (totalBytes / (1024 * 1024 * 1024)).toFixed(3),
    cycle_days: ARCHIVE_CYCLE_DAYS,
    last_exported_at: lastExportedAt,
    days_since_last_export: daysSinceLast,
    next_recommended_at: nextRecommendedAt,
    is_due: isDue,
  };
}

app.get('/api/archive/status', requireAuth, requireOwner, (req, res) => {
  const stats = computeArchiveStats();
  const batchRows = all(
    `SELECT b.*,
            creator.name AS created_by_name,
            purger.name AS purged_by_name
     FROM archive_batches b
     LEFT JOIN users creator ON creator.id = b.created_by
     LEFT JOIN users purger ON purger.id = b.purged_by
     ORDER BY b.id DESC
     LIMIT 20`
  );

  const batches = batchRows.map((b) => {
    let itemIds = [];
    try {
      const parsed = JSON.parse(b.item_ids_json || '[]');
      if (Array.isArray(parsed)) itemIds = parsed.map((n) => parseInt(n, 10)).filter((n) => !Number.isNaN(n));
    } catch {}

    let remainingClosedCount = 0;
    if (b.status === 'exported' && itemIds.length > 0) {
      const placeholders = itemIds.map(() => '?').join(',');
      const row = get(
        `SELECT COUNT(*) AS cnt FROM enquiries WHERE status = 'completed' AND id IN (${placeholders})`,
        itemIds
      );
      remainingClosedCount = Number(row?.cnt || 0);
    }

    return {
      id: b.id,
      item_count: Number(b.item_count || 0),
      media_count: Number(b.media_count || 0),
      missing_media_count: Number(b.missing_media_count || 0),
      file_size_bytes: Number(b.file_size_bytes || 0),
      archive_filename: b.archive_filename,
      status: b.status,
      remaining_closed_count: remainingClosedCount,
      created_at: b.created_at,
      created_by_name: b.created_by_name || null,
      purged_at: b.purged_at,
      purged_by_name: b.purged_by_name || null,
    };
  });

  res.json({ ...stats, batches });
});

app.post('/api/archive/export', requireAuth, requireOwner, async (req, res) => {
  const closedTasks = all(
    `${ENQUIRY_SELECT} WHERE e.status = 'completed' ORDER BY e.completed_at ASC, e.id ASC`
  );

  if (closedTasks.length === 0) {
    return res.status(400).json({ error: 'No closed tasks are available to archive right now' });
  }

  const taskIds = closedTasks.map((t) => t.id);
  const placeholders = taskIds.map(() => '?').join(',');

  const allImages = all(
    `SELECT img.*, u.name AS uploaded_by_name
     FROM enquiry_images img
     LEFT JOIN users u ON u.id = img.uploaded_by
     WHERE img.enquiry_id IN (${placeholders})
     ORDER BY img.enquiry_id ASC, img.category ASC, img.id ASC`,
    taskIds
  );
  const allAudio = all(
    `SELECT aud.*, u.name AS uploaded_by_name
     FROM enquiry_audio aud
     LEFT JOIN users u ON u.id = aud.uploaded_by
     WHERE aud.enquiry_id IN (${placeholders})
     ORDER BY aud.enquiry_id ASC, aud.category ASC, aud.id ASC`,
    taskIds
  );

  const imagesByTask = new Map();
  for (const img of allImages) {
    if (!imagesByTask.has(img.enquiry_id)) imagesByTask.set(img.enquiry_id, []);
    imagesByTask.get(img.enquiry_id).push(img);
  }
  const audioByTask = new Map();
  for (const aud of allAudio) {
    if (!audioByTask.has(aud.enquiry_id)) audioByTask.set(aud.enquiry_id, []);
    audioByTask.get(aud.enquiry_id).push(aud);
  }

  const createdAt = nowIso();
  const dateStamp = createdAt.slice(0, 10);
  const excelFileName = `closed_tasks_archive_${dateStamp}.xlsx`;
  const tmpZipPath = path.join(os.tmpdir(), `ksr-archive-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.zip`);

  try {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'KSR CRM';
    workbook.created = new Date(createdAt);

    // Sheet 1: Closed Tasks
    const tasksSheet = workbook.addWorksheet('Closed Tasks', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    tasksSheet.columns = [
      { header: 'ID', key: 'id', width: 8 },
      { header: 'Type', key: 'item_type', width: 14 },
      { header: 'Category', key: 'complaint_category', width: 14 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'Starred', key: 'is_starred', width: 9 },
      { header: 'Title', key: 'title', width: 24 },
      { header: 'Customer Name', key: 'customer_name', width: 22 },
      { header: 'Customer Phone', key: 'customer_phone', width: 18 },
      { header: 'Product Name', key: 'product_name', width: 22 },
      { header: 'Description', key: 'description', width: 34 },
      { header: 'Assigned To', key: 'assigned_to_name', width: 18 },
      { header: 'Created By', key: 'created_by_name', width: 18 },
      { header: 'Created At (IST)', key: 'created_at', width: 22 },
      { header: 'Assigned At (IST)', key: 'assigned_at', width: 22 },
      { header: 'Call Count', key: 'call_count', width: 11 },
      { header: 'Last Called At (IST)', key: 'last_called_at', width: 22 },
      { header: 'Completed By', key: 'completed_by_name', width: 18 },
      { header: 'Completed At (IST)', key: 'completed_at', width: 22 },
      { header: 'Completion Notes', key: 'completion_notes', width: 34 },
      { header: 'Closure Proposed By', key: 'closure_requested_by_name', width: 18 },
      { header: 'Closure Proposed At (IST)', key: 'closure_requested_at', width: 22 },
      { header: 'Rejected By', key: 'rejected_by_name', width: 18 },
      { header: 'Rejected At (IST)', key: 'rejected_at', width: 22 },
      { header: 'Rejection Notes', key: 'rejection_notes', width: 28 },
      { header: 'Reminder Freq (min)', key: 'reminder_interval_minutes', width: 16 },
      { header: 'Snooze Until (IST)', key: 'snooze_until', width: 22 },
      { header: 'Snooze Reason', key: 'snooze_reason', width: 24 },
      { header: 'Enquiry Images', key: 'enquiry_images', width: 38 },
      { header: 'Completion Images', key: 'completion_images', width: 38 },
      { header: 'Rejection Images', key: 'rejection_images', width: 38 },
      { header: 'Enquiry Audio', key: 'enquiry_audio', width: 38 },
      { header: 'Completion Audio', key: 'completion_audio', width: 38 },
      { header: 'Rejection Audio', key: 'rejection_audio', width: 38 },
      { header: 'Total Media Files', key: 'total_media', width: 14 },
      { header: 'Media Folder', key: 'media_folder', width: 22 },
    ];

    const headerRow = tasksSheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7F3F5D' } };
    headerRow.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    headerRow.height = 24;

    // Sheet 2: Media Index
    const mediaSheet = workbook.addWorksheet('Media Index', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    mediaSheet.columns = [
      { header: 'Task ID', key: 'task_id', width: 10 },
      { header: 'Item Type', key: 'item_type', width: 13 },
      { header: 'Task Title / Customer', key: 'display_name', width: 24 },
      { header: 'Media Type', key: 'media_type', width: 12 },
      { header: 'Category', key: 'category', width: 14 },
      { header: 'Original Filename', key: 'original_name', width: 28 },
      { header: 'Zip File Path', key: 'zip_path', width: 46 },
      { header: 'Size (KB)', key: 'size_kb', width: 12 },
      { header: 'Uploaded By', key: 'uploaded_by', width: 18 },
      { header: 'Uploaded At (IST)', key: 'uploaded_at', width: 22 },
      { header: 'Status in Zip', key: 'status', width: 16 },
    ];
    const mHeader = mediaSheet.getRow(1);
    mHeader.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    mHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7F3F5D' } };
    mHeader.alignment = { vertical: 'middle', horizontal: 'left' };
    mHeader.height = 22;

    const filesToZip = [];
    let totalMediaIncluded = 0;
    let missingMediaCount = 0;
    let totalEnquiries = 0;
    let totalMiscTasks = 0;
    let totalComplaints = 0;
    let totalImagesCount = 0;
    let totalAudioCount = 0;

    for (const row of closedTasks) {
      if (row.item_type === 'task') totalMiscTasks += 1;
      else if (row.item_type === 'complaint') totalComplaints += 1;
      else totalEnquiries += 1;

      const tImgs = imagesByTask.get(row.id) || [];
      const tAuds = audioByTask.get(row.id) || [];
      const imgPathsByCat = { enquiry: [], completion: [], rejection: [] };
      const audPathsByCat = { enquiry: [], completion: [], rejection: [] };

      const catImgIdx = { enquiry: 0, completion: 0, rejection: 0 };
      for (const img of tImgs) {
        const cat = ['enquiry', 'completion', 'rejection'].includes(img.category) ? img.category : 'enquiry';
        const zipPath = buildArchiveMediaZipPath(row.id, 'images', cat, catImgIdx[cat], img.original_name, img.filename);
        catImgIdx[cat] += 1;
        imgPathsByCat[cat].push(zipPath);

        const safeName = path.basename(img.filename || '');
        const fullPath = safeName ? path.join(UPLOADS_DIR, safeName) : '';
        const exists = Boolean(fullPath && fs.existsSync(fullPath));
        if (exists) {
          filesToZip.push({ fullPath, zipPath });
          totalMediaIncluded += 1;
          totalImagesCount += 1;
        } else {
          missingMediaCount += 1;
        }

        mediaSheet.addRow({
          task_id: row.id,
          item_type: itemTypeLabelEn(row.item_type),
          display_name: itemDisplayName(row),
          media_type: 'Image',
          category: cat,
          original_name: img.original_name || img.filename,
          zip_path: zipPath,
          size_kb: Math.round((Number(img.size_bytes || 0) / 1024) * 10) / 10,
          uploaded_by: img.uploaded_by_name || '',
          uploaded_at: formatIstForExport(img.created_at),
          status: exists ? 'Included' : 'Missing on disk',
        });
      }

      const catAudIdx = { enquiry: 0, completion: 0, rejection: 0 };
      for (const aud of tAuds) {
        const cat = ['enquiry', 'completion', 'rejection'].includes(aud.category) ? aud.category : 'enquiry';
        const zipPath = buildArchiveMediaZipPath(row.id, 'audio', cat, catAudIdx[cat], aud.original_name, aud.filename);
        catAudIdx[cat] += 1;
        audPathsByCat[cat].push(zipPath);

        const safeName = path.basename(aud.filename || '');
        const fullPath = safeName ? path.join(UPLOADS_DIR, safeName) : '';
        const exists = Boolean(fullPath && fs.existsSync(fullPath));
        if (exists) {
          filesToZip.push({ fullPath, zipPath });
          totalMediaIncluded += 1;
          totalAudioCount += 1;
        } else {
          missingMediaCount += 1;
        }

        mediaSheet.addRow({
          task_id: row.id,
          item_type: itemTypeLabelEn(row.item_type),
          display_name: itemDisplayName(row),
          media_type: 'Audio',
          category: cat,
          original_name: aud.original_name || aud.filename,
          zip_path: zipPath,
          size_kb: Math.round((Number(aud.size_bytes || 0) / 1024) * 10) / 10,
          uploaded_by: aud.uploaded_by_name || '',
          uploaded_at: formatIstForExport(aud.created_at),
          status: exists ? 'Included' : 'Missing on disk',
        });
      }

      const totalMediaForTask = tImgs.length + tAuds.length;
      const addedRow = tasksSheet.addRow({
        id: row.id,
        item_type: itemTypeLabelEn(row.item_type),
        complaint_category: row.complaint_category || '',
        status: row.status,
        is_starred: row.is_starred ? 'Yes' : 'No',
        title: row.title || '',
        customer_name: row.customer_name || '',
        customer_phone: row.customer_phone || '',
        product_name: row.product_name || '',
        description: row.description || '',
        assigned_to_name: row.assigned_to_name || '',
        created_by_name: row.created_by_name || '',
        created_at: formatIstForExport(row.created_at),
        assigned_at: formatIstForExport(row.assigned_at),
        call_count: Number(row.call_count || 0),
        last_called_at: formatIstForExport(row.last_called_at),
        completed_by_name: row.completed_by_name || '',
        completed_at: formatIstForExport(row.completed_at),
        completion_notes: row.completion_notes || '',
        closure_requested_by_name: row.closure_requested_by_name || '',
        closure_requested_at: formatIstForExport(row.closure_requested_at),
        rejected_by_name: row.rejected_by_name || '',
        rejected_at: formatIstForExport(row.rejected_at),
        rejection_notes: row.rejection_notes || '',
        reminder_interval_minutes: row.reminder_interval_minutes || '',
        snooze_until: formatIstForExport(row.snooze_until),
        snooze_reason: row.snooze_reason || '',
        enquiry_images: imgPathsByCat.enquiry.join('\n'),
        completion_images: imgPathsByCat.completion.join('\n'),
        rejection_images: imgPathsByCat.rejection.join('\n'),
        enquiry_audio: audPathsByCat.enquiry.join('\n'),
        completion_audio: audPathsByCat.completion.join('\n'),
        rejection_audio: audPathsByCat.rejection.join('\n'),
        total_media: totalMediaForTask,
        media_folder: totalMediaForTask > 0 ? `media/task_${row.id}/` : '',
      });
      addedRow.alignment = { vertical: 'top', wrapText: true };
    }

    tasksSheet.autoFilter = { from: 'A1', to: 'AI1' };
    mediaSheet.autoFilter = { from: 'A1', to: 'K1' };

    // Sheet 3: Archive Summary
    const summarySheet = workbook.addWorksheet('Summary');
    summarySheet.columns = [
      { header: 'Metric', key: 'metric', width: 32 },
      { header: 'Value', key: 'value', width: 36 },
    ];
    const sHeader = summarySheet.getRow(1);
    sHeader.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    sHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7F3F5D' } };
    summarySheet.addRows([
      { metric: 'Exported At (IST)', value: formatIstForExport(createdAt) },
      { metric: 'Exported By', value: req.user.name },
      { metric: 'Total Closed Tasks', value: closedTasks.length },
      { metric: '  - Enquiries', value: totalEnquiries },
      { metric: '  - Misc Tasks', value: totalMiscTasks },
      { metric: '  - Complaints', value: totalComplaints },
      { metric: 'Images Included in Zip', value: totalImagesCount },
      { metric: 'Audio Recordings Included in Zip', value: totalAudioCount },
      { metric: 'Total Media Included in Zip', value: totalMediaIncluded },
      { metric: 'Missing Media Files on Disk', value: missingMediaCount },
      { metric: 'Excel Workbook Filename', value: excelFileName },
      { metric: 'Recommended Archive Cycle', value: `Every ${ARCHIVE_CYCLE_DAYS} days` },
    ]);

    const excelBuffer = Buffer.from(await workbook.xlsx.writeBuffer());

    // Build zip to temp file to keep RAM low and compute exact file size
    await new Promise((resolve, reject) => {
      const output = fs.createWriteStream(tmpZipPath);
      const archive = archiver('zip', { zlib: { level: 6 } });

      output.on('close', resolve);
      output.on('error', reject);
      archive.on('error', reject);

      archive.pipe(output);
      archive.append(excelBuffer, { name: excelFileName });
      for (const f of filesToZip) {
        archive.file(f.fullPath, { name: f.zipPath });
      }
      archive.finalize();
    });

    const stat = fs.statSync(tmpZipPath);
    const provisionalName = `ksr-crm-archive-${dateStamp}.zip`;
    const batchRes = run(
      `INSERT INTO archive_batches (
         created_by, item_count, media_count, missing_media_count, file_size_bytes,
         item_ids_json, archive_filename, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'exported', ?)`,
      [
        req.user.id,
        closedTasks.length,
        totalMediaIncluded,
        missingMediaCount,
        stat.size,
        JSON.stringify(taskIds),
        provisionalName,
        createdAt,
      ]
    );
    const batchId = batchRes.lastInsertRowid;
    const finalZipName = `ksr-crm-archive-${dateStamp}-batch-${batchId}.zip`;
    run('UPDATE archive_batches SET archive_filename = ? WHERE id = ?', [finalZipName, batchId]);

    const cleanup = () => {
      fs.unlink(tmpZipPath, () => {});
    };

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${finalZipName}"`);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('X-Archive-Batch-Id', String(batchId));
    res.setHeader('Cache-Control', 'no-store');

    const stream = fs.createReadStream(tmpZipPath);
    stream.on('error', (err) => {
      cleanup();
      if (!res.headersSent) res.status(500).json({ error: 'Failed to stream archive file' });
      else res.destroy(err);
    });
    res.on('finish', cleanup);
    res.on('close', cleanup);
    stream.pipe(res);
  } catch (err) {
    fs.unlink(tmpZipPath, () => {});
    console.error('[archive/export]', err);
    return res.status(500).json({ error: 'Failed to generate archive export' });
  }
});

app.post('/api/archive/batches/:id/purge', requireAuth, requireOwner, (req, res) => {
  const batchId = parseInt(req.params.id, 10);
  if (!req.body || req.body.confirm_verified !== true) {
    return res.status(400).json({
      error: 'Please confirm that you have verified the exported Excel and media files offline first',
    });
  }

  const batch = get('SELECT * FROM archive_batches WHERE id = ?', [batchId]);
  if (!batch) {
    return res.status(404).json({ error: 'Archive batch not found' });
  }
  if (batch.status === 'purged') {
    return res.status(409).json({ error: 'This archive batch has already been purged' });
  }

  let itemIds = [];
  try {
    const parsed = JSON.parse(batch.item_ids_json || '[]');
    if (Array.isArray(parsed)) {
      itemIds = parsed.map((n) => parseInt(n, 10)).filter((n) => !Number.isNaN(n));
    }
  } catch {
    itemIds = [];
  }

  let purgedTasks = 0;
  let filesToUnlink = [];

  if (itemIds.length > 0) {
    const placeholders = itemIds.map(() => '?').join(',');
    // Safety guard: only delete items that are STILL closed ('completed')
    const validRows = all(
      `SELECT id FROM enquiries WHERE status = 'completed' AND id IN (${placeholders})`,
      itemIds
    );
    const validIds = validRows.map((r) => r.id);

    if (validIds.length > 0) {
      const vPlaceholders = validIds.map(() => '?').join(',');
      const imgs = all(
        `SELECT filename FROM enquiry_images WHERE enquiry_id IN (${vPlaceholders})`,
        validIds
      );
      const auds = all(
        `SELECT filename FROM enquiry_audio WHERE enquiry_id IN (${vPlaceholders})`,
        validIds
      );
      filesToUnlink = [
        ...imgs.map((i) => i.filename),
        ...auds.map((a) => a.filename),
      ];

      transaction(() => {
        run(`DELETE FROM enquiries WHERE status = 'completed' AND id IN (${vPlaceholders})`, validIds);
      });
      purgedTasks = validIds.length;
    }
  }

  for (const fname of filesToUnlink) {
    safeUnlinkUpload(fname);
  }

  const purgedAt = nowIso();
  run(
    "UPDATE archive_batches SET status = 'purged', purged_at = ?, purged_by = ? WHERE id = ?",
    [purgedAt, req.user.id, batchId]
  );

  res.json({
    ok: true,
    batch_id: batchId,
    purged_tasks: purgedTasks,
    purged_media_files: filesToUnlink.length,
    purged_at: purgedAt,
  });
});

// ---------------------------------------------------------------------------
// Static PWA Frontend
// ---------------------------------------------------------------------------

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
app.use(
  express.static(PUBLIC_DIR, {
    maxAge: '1h',
    index: false,
    setHeaders: (res, filePath) => {
      if (/\.(html|js|css|json)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      }
    },
  })
);

app.get('/sw.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(PUBLIC_DIR, 'sw.js'));
});

app.get('/manifest.json', (req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json');
  res.sendFile(path.join(PUBLIC_DIR, 'manifest.json'));
});

// SPA fallback
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API endpoint not found' });
  }
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
  console.error('[server]', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Boot sequence
async function start() {
  await initDb();
  initPush();
  startReminderScheduler();

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`KSR CRM running at http://localhost:${PORT}`);
    console.log(`Storage: DB=${DB_PATH} | uploads=${UPLOADS_DIR}`);
  });

  const shutdown = () => {
    stopReminderScheduler();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('Failed to start KSR CRM:', err);
  process.exit(1);
});
