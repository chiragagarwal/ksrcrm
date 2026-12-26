require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');

const {
  initDb,
  all,
  get,
  run,
  transaction,
  getSetting,
  setSetting,
  getPublicSettings,
  UPLOADS_DIR,
} = require('./db');
const {
  nowIso,
  normalizePhone,
  toTelUri,
  isValidPhone,
  parseCookies,
  sanitizeUser,
  serializeEnquiry,
} = require('./utils');
const {
  initPush,
  getPublicKey: getVapidPublicKey,
  getUserSubscriptionCount,
  notifyUser,
  notifyOwners,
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

function requireOwner(req, res, next) {
  if (!req.user || req.user.role !== 'owner') {
    return res.status(403).json({ error: 'Business owner access required' });
  }
  next();
}

function requireOwnerOrManager(req, res, next) {
  if (!req.user || (req.user.role !== 'owner' && req.user.role !== 'manager')) {
    return res.status(403).json({ error: 'Owner or manager access required' });
  }
  next();
}

// Common enquiry SQL selector with joined user names + image & audio counts
const ENQUIRY_SELECT = `
  SELECT e.*,
         staff.name AS assigned_to_name,
         staff.is_active AS assigned_to_active,
         staff.preferred_lang AS assigned_to_lang,
         creator.name AS created_by_name,
         closer.name AS completed_by_name,
         (SELECT COUNT(*) FROM enquiry_images img WHERE img.enquiry_id = e.id AND img.category = 'enquiry') AS enquiry_image_count,
         (SELECT COUNT(*) FROM enquiry_images img WHERE img.enquiry_id = e.id AND img.category = 'completion') AS completion_image_count,
         (SELECT COUNT(*) FROM enquiry_audio aud WHERE aud.enquiry_id = e.id AND aud.category = 'enquiry') AS enquiry_audio_count,
         (SELECT COUNT(*) FROM enquiry_audio aud WHERE aud.enquiry_id = e.id AND aud.category = 'completion') AS completion_audio_count
  FROM enquiries e
  LEFT JOIN users staff ON staff.id = e.assigned_to
  LEFT JOIN users creator ON creator.id = e.created_by
  LEFT JOIN users closer ON closer.id = e.completed_by
`;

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
  const isOwner = req.user.role === 'owner';
  const roleFilter = isOwner ? "u.role IN ('sales', 'manager')" : "u.role = 'sales'";
  const rows = all(
    `SELECT u.id, u.name, u.phone, u.role, u.preferred_lang, u.is_active, u.created_at,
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

  if (requestedRole !== 'sales' && requestedRole !== 'manager') {
    return res.status(400).json({ error: 'Role must be either sales or manager' });
  }
  if (req.user.role !== 'owner' && requestedRole !== 'sales') {
    return res.status(403).json({ error: 'Only the business owner can add managers' });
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

  const createdAt = nowIso();
  const result = run(
    `INSERT INTO users (name, phone, role, password_hash, preferred_lang, is_active, created_at)
     VALUES (?, ?, ?, ?, 'en', 1, ?)`,
    [name, phone, requestedRole, bcrypt.hashSync(password, 10), createdAt]
  );

  const created = get(
    'SELECT id, name, phone, role, preferred_lang, is_active, created_at FROM users WHERE id = ?',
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

  // Managers can ONLY modify sales members, never other managers or owner
  if (req.user.role !== 'owner' && existing.role !== 'sales') {
    return res.status(403).json({ error: 'Managers can only manage sales members' });
  }

  const updates = [];
  const params = [];

  if (req.body.role !== undefined) {
    const nextRole = String(req.body.role).trim().toLowerCase();
    if (nextRole !== 'sales' && nextRole !== 'manager') {
      return res.status(400).json({ error: 'Role must be either sales or manager' });
    }
    if (req.user.role !== 'owner' && nextRole !== 'sales') {
      return res.status(403).json({ error: 'Only the business owner can assign the manager role' });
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
    'SELECT id, name, phone, role, preferred_lang, is_active, created_at FROM users WHERE id = ?',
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
  if (req.user.role !== 'owner' && existing.role !== 'sales') {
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
  const isPrivileged = req.user.role === 'owner' || req.user.role === 'manager';

  const where = isPrivileged ? '' : 'WHERE (assigned_to = ? OR created_by = ?)';
  const params = isPrivileged ? [] : [req.user.id, req.user.id];

  const counts = get(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN status = 'contacted' THEN 1 ELSE 0 END) AS contacted,
       SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
       SUM(CASE WHEN status = 'pending' AND assigned_to IS NULL THEN 1 ELSE 0 END) AS unassigned,
       SUM(CASE WHEN status = 'pending' AND reminder_count > 0 THEN 1 ELSE 0 END) AS overdue
     FROM enquiries ${where}`,
    params
  );

  const products = all(
    `SELECT DISTINCT product_name FROM enquiries ORDER BY created_at DESC LIMIT 30`
  ).map((r) => r.product_name);

  res.json({
    counts: {
      total: Number(counts.total || 0),
      pending: Number(counts.pending || 0),
      contacted: Number(counts.contacted || 0),
      completed: Number(counts.completed || 0),
      unassigned: Number(counts.unassigned || 0),
      overdue: Number(counts.overdue || 0),
    },
    products,
    reminder_interval_minutes,
  });
});

app.get('/api/enquiries', requireAuth, (req, res) => {
  const { reminder_interval_minutes } = getPublicSettings();
  const isPrivileged = req.user.role === 'owner' || req.user.role === 'manager';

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

  if (req.query.status && ['pending', 'contacted', 'completed'].includes(req.query.status)) {
    conditions.push('e.status = ?');
    params.push(req.query.status);
  } else if (req.query.status === 'active') {
    conditions.push("e.status IN ('pending', 'contacted')");
  } else if (req.query.status === 'overdue') {
    conditions.push("e.status = 'pending' AND e.reminder_count > 0");
  }

  if (req.query.search && String(req.query.search).trim()) {
    const q = `%${String(req.query.search).trim().toLowerCase()}%`;
    if (isPrivileged) {
      conditions.push(
        '(LOWER(e.customer_name) LIKE ? OR LOWER(e.product_name) LIKE ? OR LOWER(e.description) LIKE ? OR e.customer_phone LIKE ?)'
      );
      params.push(q, q, q, q);
    } else {
      conditions.push(
        '(LOWER(e.customer_name) LIKE ? OR LOWER(e.product_name) LIKE ? OR LOWER(e.description) LIKE ?)'
      );
      params.push(q, q, q);
    }
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = all(
    `${ENQUIRY_SELECT}
     ${where}
     ORDER BY
       CASE e.status WHEN 'pending' THEN 0 WHEN 'contacted' THEN 1 ELSE 2 END ASC,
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
    enquiry_audio: audio.filter((a) => a.category === 'enquiry'),
    completion_audio: audio.filter((a) => a.category === 'completion'),
  });
});

app.post('/api/enquiries', requireAuth, async (req, res) => {
  const customerName = String(req.body.customer_name || '').trim();
  const customerPhone = normalizePhone(req.body.customer_phone || '');
  const productName = String(req.body.product_name || '').trim();
  const description = String(req.body.description || '').trim();
  const assignedToRaw = req.body.assigned_to;
  const closeNow = Boolean(req.body.close_now);
  const completionNotes = String(req.body.completion_notes || '').trim();

  if (!customerName) {
    return res.status(400).json({ error: 'Customer name is required' });
  }
  if (!isValidPhone(customerPhone)) {
    return res.status(400).json({ error: 'Valid customer phone number is required' });
  }
  if (!productName) {
    return res.status(400).json({ error: 'Product name is required' });
  }
  if (closeNow && completionNotes.length < 3) {
    return res.status(400).json({ error: 'Please add call/closing notes when closing immediately' });
  }

  let assignedTo = null;
  let assignedStaff = null;

  if (req.user.role === 'sales') {
    // Sales members logging direct enquiries are always assigned to themselves
    assignedTo = req.user.id;
    assignedStaff = req.user;
  } else if (assignedToRaw !== undefined && assignedToRaw !== null && assignedToRaw !== '') {
    const parsedId = parseInt(assignedToRaw, 10);
    if (req.user.role === 'manager' && parsedId === req.user.id) {
      assignedTo = req.user.id;
      assignedStaff = req.user;
    } else {
      assignedStaff = get(
        "SELECT id, name, role, preferred_lang, is_active FROM users WHERE id = ? AND role IN ('sales', 'manager')",
        [parsedId]
      );
      if (!assignedStaff || !assignedStaff.is_active) {
        return res.status(400).json({ error: 'Selected team member is invalid or inactive' });
      }
      assignedTo = assignedStaff.id;
    }
  }

  const createdAt = nowIso();
  const status = closeNow ? 'completed' : 'pending';
  const result = run(
    `INSERT INTO enquiries (
       customer_name, customer_phone, product_name, description, status,
       assigned_to, created_by, assigned_at, last_reminder_at, reminder_count,
       call_count, completion_notes, completed_at, completed_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, ?, ?, ?, ?, ?)`,
    [
      customerName,
      customerPhone,
      productName,
      description,
      status,
      assignedTo,
      req.user.id,
      assignedTo ? createdAt : null,
      closeNow ? completionNotes : null,
      closeNow ? createdAt : null,
      closeNow ? req.user.id : null,
      createdAt,
      createdAt,
    ]
  );

  const enquiryId = result.lastInsertRowid;

  // Notify assigned sales member if someone else assigned it and it's not already closed
  if (assignedStaff && assignedStaff.id !== req.user.id && !closeNow) {
    const isHi = assignedStaff.preferred_lang === 'hi';
    await notifyUser({
      userId: assignedStaff.id,
      enquiryId,
      type: 'assigned',
      title: isHi ? 'नई इन्क्वायरी असाइन हुई' : 'New Enquiry Assigned',
      body: isHi
        ? `${customerName} — ${productName}। खोलने और कॉल करने के लिए टैप करें।`
        : `${customerName} — ${productName}. Tap to open and call now.`,
      url: `/?enquiry=${enquiryId}`,
      actions: [{ action: 'open', title: isHi ? 'खोलें और कॉल करें' : 'Open & Call' }],
    });
  }

  // Notify business owner(s) whenever a sales member or manager logs a direct/on-behalf enquiry
  if (req.user.role === 'sales' || req.user.role === 'manager') {
    const onBehalf =
      req.user.role === 'manager' && assignedStaff && assignedStaff.id !== req.user.id
        ? assignedStaff.name
        : null;
    if (closeNow) {
      const shortNotes = completionNotes.length > 100 ? `${completionNotes.slice(0, 97)}...` : completionNotes;
      await notifyOwners({
        enquiryId,
        type: 'completed',
        title: 'Direct Enquiry Logged & Closed',
        body: onBehalf
          ? `${req.user.name} logged & closed ${customerName} (${productName}) for ${onBehalf}: ${shortNotes}`
          : `${req.user.name} logged & closed ${customerName} (${productName}): ${shortNotes}`,
        hiTitle: 'सीधी इन्क्वायरी दर्ज व पूर्ण',
        hiBody: onBehalf
          ? `${req.user.name} ने ${onBehalf} की ओर से ${customerName} (${productName}) दर्ज कर पूर्ण की: ${shortNotes}`
          : `${req.user.name} ने ${customerName} (${productName}) दर्ज कर पूर्ण की: ${shortNotes}`,
        url: `/?enquiry=${enquiryId}`,
      });
    } else {
      await notifyOwners({
        enquiryId,
        type: 'assigned',
        title: 'Direct Enquiry Logged',
        body: onBehalf
          ? `${req.user.name} added ${customerName} (${productName}) on behalf of ${onBehalf}.`
          : `${req.user.name} added a direct enquiry: ${customerName} (${productName}).`,
        hiTitle: 'सीधी इन्क्वायरी दर्ज हुई',
        hiBody: onBehalf
          ? `${req.user.name} ने ${onBehalf} की ओर से ${customerName} (${productName}) जोड़ा।`
          : `${req.user.name} ने सीधी इन्क्वायरी जोड़ी: ${customerName} (${productName})।`,
        url: `/?enquiry=${enquiryId}`,
      });
    }
  }

  const { reminder_interval_minutes } = getPublicSettings();
  const created = getEnquiryById(enquiryId);
  res.status(201).json(serializeEnquiry(created, req.user, reminder_interval_minutes));
});

app.patch('/api/enquiries/:id', requireAuth, requireOwnerOrManager, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const existing = get('SELECT * FROM enquiries WHERE id = ?', [id]);
  if (!existing) {
    return res.status(404).json({ error: 'Enquiry not found' });
  }

  const isOwner = req.user.role === 'owner';

  // Managers may ONLY assign/reassign enquiries — never modify enquiry details
  if (!isOwner) {
    const forbiddenFields = ['customer_name', 'customer_phone', 'product_name', 'description'];
    if (forbiddenFields.some((f) => req.body[f] !== undefined)) {
      return res.status(403).json({
        error: 'Managers can assign or reassign enquiries, but cannot modify enquiry details',
      });
    }
  }

  const updates = [];
  const params = [];
  const updatedAt = nowIso();
  let newlyAssignedStaff = null;

  if (isOwner && typeof req.body.customer_name === 'string') {
    const val = req.body.customer_name.trim();
    if (!val) return res.status(400).json({ error: 'Customer name cannot be empty' });
    updates.push('customer_name = ?');
    params.push(val);
  }
  if (isOwner && typeof req.body.customer_phone === 'string') {
    const norm = normalizePhone(req.body.customer_phone);
    if (!isValidPhone(norm)) return res.status(400).json({ error: 'Valid phone number required' });
    updates.push('customer_phone = ?');
    params.push(norm);
  }
  if (isOwner && typeof req.body.product_name === 'string') {
    const val = req.body.product_name.trim();
    if (!val) return res.status(400).json({ error: 'Product name cannot be empty' });
    updates.push('product_name = ?');
    params.push(val);
  }
  if (isOwner && typeof req.body.description === 'string') {
    updates.push('description = ?');
    params.push(req.body.description.trim());
  }

  if (req.body.assigned_to !== undefined) {
    if (req.body.assigned_to === null || req.body.assigned_to === '') {
      updates.push('assigned_to = NULL', 'assigned_at = NULL', 'last_reminder_at = NULL', 'reminder_count = 0');
    } else {
      const nextStaffId = parseInt(req.body.assigned_to, 10);
      const staff = get(
        "SELECT id, name, preferred_lang, is_active FROM users WHERE id = ? AND role = 'sales'",
        [nextStaffId]
      );
      if (!staff || !staff.is_active) {
        return res.status(400).json({ error: 'Selected sales member is invalid or inactive' });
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
    await notifyUser({
      userId: newlyAssignedStaff.id,
      enquiryId: id,
      type: existing.assigned_to ? 'reassigned' : 'assigned',
      title: isHi
        ? existing.assigned_to ? 'इन्क्वायरी आपको सौंपी गई' : 'नई इन्क्वायरी असाइन हुई'
        : existing.assigned_to ? 'Enquiry Assigned to You' : 'New Enquiry Assigned',
      body: isHi
        ? `${updated.customer_name} — ${updated.product_name}। खोलने और कॉल करने के लिए टैप करें।`
        : `${updated.customer_name} — ${updated.product_name}. Tap to open and call now.`,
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
    const category = req.body.category === 'completion' ? 'completion' : 'enquiry';
    const files = req.files || [];

    if (!files.length) {
      return res.status(400).json({ error: 'Please select at least one image' });
    }

    const cleanupFiles = () => files.forEach((f) => safeUnlinkUpload(f.filename));

    const enquiry = get('SELECT id, assigned_to, created_by FROM enquiries WHERE id = ?', [enquiryId]);
    if (!enquiry) {
      cleanupFiles();
      return res.status(404).json({ error: 'Enquiry not found' });
    }

    const isOwner = req.user.role === 'owner';
    const isManager = req.user.role === 'manager';
    const isCreator = enquiry.created_by === req.user.id;
    const isAssigned = enquiry.assigned_to === req.user.id;
    const allowed =
      isOwner ||
      (isManager && (category === 'completion' || isCreator)) ||
      (req.user.role === 'sales' && (isAssigned || isCreator) && (category === 'completion' || isCreator));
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
    req.user.role === 'owner' ||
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
    const category = req.body.category === 'completion' ? 'completion' : 'enquiry';
    const files = req.files || [];

    if (!files.length) {
      return res.status(400).json({ error: 'Please record or select at least one audio file' });
    }

    const cleanupFiles = () => files.forEach((f) => safeUnlinkUpload(f.filename));

    const enquiry = get('SELECT id, assigned_to, created_by FROM enquiries WHERE id = ?', [enquiryId]);
    if (!enquiry) {
      cleanupFiles();
      return res.status(404).json({ error: 'Enquiry not found' });
    }

    const isOwner = req.user.role === 'owner';
    const isManager = req.user.role === 'manager';
    const isCreator = enquiry.created_by === req.user.id;
    const isAssigned = enquiry.assigned_to === req.user.id;
    const allowed =
      isOwner ||
      (isManager && (category === 'completion' || isCreator)) ||
      (req.user.role === 'sales' && (isAssigned || isCreator) && (category === 'completion' || isCreator));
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
    req.user.role === 'owner' ||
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
  const id = parseInt(req.params.id, 10);
  const notes = String(req.body.notes || '').trim();

  if (!notes || notes.length < 3) {
    return res.status(400).json({ error: 'Please add call notes before marking complete' });
  }

  const enquiry = getEnquiryById(id);
  if (!enquiry) {
    return res.status(404).json({ error: 'Enquiry not found' });
  }
  const canComplete =
    req.user.role === 'owner' ||
    req.user.role === 'manager' ||
    enquiry.assigned_to === req.user.id ||
    enquiry.created_by === req.user.id;
  if (!canComplete) {
    return res.status(403).json({ error: 'You are not assigned to this enquiry' });
  }

  const completedAt = nowIso();
  run(
    `UPDATE enquiries
     SET status = 'completed',
         completion_notes = ?,
         completed_at = ?,
         completed_by = ?,
         updated_at = ?
     WHERE id = ?`,
    [notes, completedAt, req.user.id, completedAt, id]
  );

  if (req.user.role === 'sales' || req.user.role === 'manager') {
    const shortNotes = notes.length > 120 ? `${notes.slice(0, 117)}...` : notes;
    const onBehalf =
      req.user.role === 'manager' && enquiry.assigned_to && enquiry.assigned_to !== req.user.id
        ? enquiry.assigned_to_name
        : null;
    await notifyOwners({
      enquiryId: id,
      type: 'completed',
      title: 'Call Completed',
      body: onBehalf
        ? `${req.user.name} closed ${enquiry.customer_name} (${enquiry.product_name}) on behalf of ${onBehalf}: ${shortNotes}`
        : `${req.user.name} completed ${enquiry.customer_name} (${enquiry.product_name}): ${shortNotes}`,
      hiTitle: 'कॉल पूर्ण हुई',
      hiBody: onBehalf
        ? `${req.user.name} ने ${onBehalf} की ओर से ${enquiry.customer_name} (${enquiry.product_name}) पूर्ण की: ${shortNotes}`
        : `${req.user.name} ने ${enquiry.customer_name} (${enquiry.product_name}) की कॉल पूरी की: ${shortNotes}`,
      url: `/?enquiry=${id}`,
    });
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
