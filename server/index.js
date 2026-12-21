require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const {
  initDb,
  all,
  get,
  run,
  transaction,
  getSetting,
  setSetting,
  getPublicSettings,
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

// Basic security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(express.json({ limit: '1mb' }));

// Helper to issue JWT + cookie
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
    const user = get('SELECT id, name, phone, role, is_active, created_at FROM users WHERE id = ?', [
      payload.sub,
    ]);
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

// Common enquiry SQL selector with joined user names
const ENQUIRY_SELECT = `
  SELECT e.*,
         staff.name AS assigned_to_name,
         staff.is_active AS assigned_to_active,
         creator.name AS created_by_name
  FROM enquiries e
  LEFT JOIN users staff ON staff.id = e.assigned_to
  LEFT JOIN users creator ON creator.id = e.created_by
`;

function getEnquiryById(id) {
  return get(`${ENQUIRY_SELECT} WHERE e.id = ?`, [id]);
}

function findUserByPhone(rawPhone) {
  const normalized = normalizePhone(rawPhone);
  if (!normalized) return null;
  let user = get('SELECT * FROM users WHERE phone = ?', [normalized]);
  if (user) return user;

  // Match last 10 digits gracefully when user omits/adds country code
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
// Authentication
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
    `INSERT INTO users (name, phone, role, password_hash, is_active, created_at)
     VALUES (?, ?, 'owner', ?, 1, ?)`,
    [name, phone, passwordHash, createdAt]
  );

  if (businessName) {
    setSetting('business_name', businessName);
  }

  const user = get('SELECT id, name, phone, role, is_active, created_at FROM users WHERE id = ?', [
    result.lastInsertRowid,
  ]);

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
  const pushRow = get(
    'SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE user_id = ?',
    [req.user.id]
  );
  res.json({
    user: sanitizeUser(req.user),
    settings: getPublicSettings(),
    vapid_public_key: getVapidPublicKey(),
    unread_notifications: unreadRow ? unreadRow.cnt : 0,
    push_enabled_devices: pushRow ? pushRow.cnt : 0,
  });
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
// Staff Management (Owner)
// ---------------------------------------------------------------------------

app.get('/api/staff', requireAuth, requireOwner, (req, res) => {
  const rows = all(
    `SELECT u.id, u.name, u.phone, u.role, u.is_active, u.created_at,
            COUNT(e.id) AS total_assigned,
            SUM(CASE WHEN e.status = 'pending' THEN 1 ELSE 0 END) AS pending_count,
            SUM(CASE WHEN e.status = 'contacted' THEN 1 ELSE 0 END) AS contacted_count,
            SUM(CASE WHEN e.status = 'completed' THEN 1 ELSE 0 END) AS completed_count
     FROM users u
     LEFT JOIN enquiries e ON e.assigned_to = u.id
     WHERE u.role = 'sales'
     GROUP BY u.id
     ORDER BY u.is_active DESC, u.name ASC`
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

app.post('/api/staff', requireAuth, requireOwner, (req, res) => {
  const name = String(req.body.name || '').trim();
  const phone = normalizePhone(req.body.phone || '');
  const password = String(req.body.password || '').trim();

  if (!name || name.length < 2) {
    return res.status(400).json({ error: 'Staff name is required' });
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
    `INSERT INTO users (name, phone, role, password_hash, is_active, created_at)
     VALUES (?, ?, 'sales', ?, 1, ?)`,
    [name, phone, bcrypt.hashSync(password, 10), createdAt]
  );

  const created = get('SELECT id, name, phone, role, is_active, created_at FROM users WHERE id = ?', [
    result.lastInsertRowid,
  ]);
  res.status(201).json({
    ...sanitizeUser(created),
    stats: { total_assigned: 0, pending: 0, contacted: 0, completed: 0 },
  });
});

app.patch('/api/staff/:id', requireAuth, requireOwner, (req, res) => {
  const staffId = parseInt(req.params.id, 10);
  const existing = get("SELECT * FROM users WHERE id = ? AND role = 'sales'", [staffId]);
  if (!existing) {
    return res.status(404).json({ error: 'Sales member not found' });
  }

  const updates = [];
  const params = [];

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

  const updated = get('SELECT id, name, phone, role, is_active, created_at FROM users WHERE id = ?', [
    staffId,
  ]);
  res.json(sanitizeUser(updated));
});

// ---------------------------------------------------------------------------
// Enquiries Pipeline
// ---------------------------------------------------------------------------

app.get('/api/enquiries/meta', requireAuth, (req, res) => {
  const { reminder_interval_minutes } = getPublicSettings();
  const isOwner = req.user.role === 'owner';

  const where = isOwner ? '' : 'WHERE assigned_to = ?';
  const params = isOwner ? [] : [req.user.id];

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
  const isOwner = req.user.role === 'owner';

  const conditions = [];
  const params = [];

  if (!isOwner) {
    conditions.push('e.assigned_to = ?');
    params.push(req.user.id);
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
  }

  if (req.query.search && String(req.query.search).trim()) {
    const q = `%${String(req.query.search).trim().toLowerCase()}%`;
    if (isOwner) {
      conditions.push(
        '(LOWER(e.customer_name) LIKE ? OR LOWER(e.product_name) LIKE ? OR LOWER(e.description) LIKE ? OR e.customer_phone LIKE ?)'
      );
      params.push(q, q, q, q);
    } else {
      // Sales staff cannot search by phone number to avoid phone enumeration!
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
  if (req.user.role !== 'owner' && row.assigned_to !== req.user.id) {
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

  res.json({
    ...serializeEnquiry(row, req.user, reminder_interval_minutes),
    call_logs: callLogs,
  });
});

app.post('/api/enquiries', requireAuth, requireOwner, async (req, res) => {
  const customerName = String(req.body.customer_name || '').trim();
  const customerPhone = normalizePhone(req.body.customer_phone || '');
  const productName = String(req.body.product_name || '').trim();
  const description = String(req.body.description || '').trim();
  const assignedToRaw = req.body.assigned_to;

  if (!customerName) {
    return res.status(400).json({ error: 'Customer name is required' });
  }
  if (!isValidPhone(customerPhone)) {
    return res.status(400).json({ error: 'Valid customer phone number is required' });
  }
  if (!productName) {
    return res.status(400).json({ error: 'Product name is required' });
  }

  let assignedTo = null;
  let assignedStaff = null;
  if (assignedToRaw !== undefined && assignedToRaw !== null && assignedToRaw !== '') {
    assignedTo = parseInt(assignedToRaw, 10);
    assignedStaff = get("SELECT id, name, is_active FROM users WHERE id = ? AND role = 'sales'", [
      assignedTo,
    ]);
    if (!assignedStaff || !assignedStaff.is_active) {
      return res.status(400).json({ error: 'Selected sales member is invalid or inactive' });
    }
  }

  const createdAt = nowIso();
  const result = run(
    `INSERT INTO enquiries (
       customer_name, customer_phone, product_name, description, status,
       assigned_to, created_by, assigned_at, last_reminder_at, reminder_count,
       call_count, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, NULL, 0, 0, ?, ?)`,
    [
      customerName,
      customerPhone,
      productName,
      description,
      assignedTo,
      req.user.id,
      assignedTo ? createdAt : null,
      createdAt,
      createdAt,
    ]
  );

  const enquiryId = result.lastInsertRowid;

  if (assignedStaff) {
    await notifyUser({
      userId: assignedStaff.id,
      enquiryId,
      type: 'assigned',
      title: 'New Enquiry Assigned',
      body: `${customerName} — ${productName}. Tap to open and call now.`,
      url: `/?enquiry=${enquiryId}`,
      actions: [{ action: 'open', title: 'Open & Call' }],
    });
  }

  const { reminder_interval_minutes } = getPublicSettings();
  const created = getEnquiryById(enquiryId);
  res.status(201).json(serializeEnquiry(created, req.user, reminder_interval_minutes));
});

app.patch('/api/enquiries/:id', requireAuth, requireOwner, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const existing = get('SELECT * FROM enquiries WHERE id = ?', [id]);
  if (!existing) {
    return res.status(404).json({ error: 'Enquiry not found' });
  }

  const updates = [];
  const params = [];
  const updatedAt = nowIso();
  let newlyAssignedStaff = null;

  if (typeof req.body.customer_name === 'string') {
    const val = req.body.customer_name.trim();
    if (!val) return res.status(400).json({ error: 'Customer name cannot be empty' });
    updates.push('customer_name = ?');
    params.push(val);
  }
  if (typeof req.body.customer_phone === 'string') {
    const norm = normalizePhone(req.body.customer_phone);
    if (!isValidPhone(norm)) return res.status(400).json({ error: 'Valid phone number required' });
    updates.push('customer_phone = ?');
    params.push(norm);
  }
  if (typeof req.body.product_name === 'string') {
    const val = req.body.product_name.trim();
    if (!val) return res.status(400).json({ error: 'Product name cannot be empty' });
    updates.push('product_name = ?');
    params.push(val);
  }
  if (typeof req.body.description === 'string') {
    updates.push('description = ?');
    params.push(req.body.description.trim());
  }

  if (req.body.assigned_to !== undefined) {
    if (req.body.assigned_to === null || req.body.assigned_to === '') {
      updates.push('assigned_to = NULL', 'assigned_at = NULL', 'last_reminder_at = NULL', 'reminder_count = 0');
    } else {
      const nextStaffId = parseInt(req.body.assigned_to, 10);
      const staff = get("SELECT id, name, is_active FROM users WHERE id = ? AND role = 'sales'", [
        nextStaffId,
      ]);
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
    await notifyUser({
      userId: newlyAssignedStaff.id,
      enquiryId: id,
      type: existing.assigned_to ? 'reassigned' : 'assigned',
      title: existing.assigned_to ? 'Enquiry Assigned to You' : 'New Enquiry Assigned',
      body: `${updated.customer_name} — ${updated.product_name}. Tap to open and call now.`,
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
  run('DELETE FROM enquiries WHERE id = ?', [id]);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Call Now (Hidden Phone Number Server Redirect)
// ---------------------------------------------------------------------------

/**
 * Initiates a call:
 * 1. Verifies ownership/assignment.
 * 2. Logs the call and updates status pending -> contacted (stopping 2h reminders).
 * 3. Sends notification to the business owner ("Customer Contacted").
 * 4. Issues a short-lived opaque token redirect URL `/api/call/:token`.
 * NEVER returns `customer_phone` to sales staff!
 */
app.post('/api/enquiries/:id/call', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const enquiry = getEnquiryById(id);
  if (!enquiry) {
    return res.status(404).json({ error: 'Enquiry not found' });
  }
  if (req.user.role !== 'owner' && enquiry.assigned_to !== req.user.id) {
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

  // Notify business owner(s) whenever a sales member initiates a call
  if (req.user.role === 'sales') {
    await notifyOwners({
      enquiryId: id,
      type: 'contacted',
      title: isFirstCall ? 'Customer Contacted' : 'Follow-up Call Placed',
      body: isFirstCall
        ? `${req.user.name} called ${enquiry.customer_name} (${enquiry.product_name}).`
        : `${req.user.name} called ${enquiry.customer_name} again (${enquiry.product_name}).`,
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

/**
 * Short-lived server redirect to `tel:<phone>`.
 * Allows immediate repeat hits within 10s of first use so Android Chrome
 * handoffs/prefetches never break the dialer intent.
 */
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
  if (req.user.role !== 'owner' && enquiry.assigned_to !== req.user.id) {
    return res.status(403).json({ error: 'You are not assigned to this enquiry' });
  }

  const completedAt = nowIso();
  run(
    `UPDATE enquiries
     SET status = 'completed',
         completion_notes = ?,
         completed_at = ?,
         updated_at = ?
     WHERE id = ?`,
    [notes, completedAt, completedAt, id]
  );

  if (req.user.role === 'sales') {
    const shortNotes = notes.length > 120 ? `${notes.slice(0, 117)}...` : notes;
    await notifyOwners({
      enquiryId: id,
      type: 'completed',
      title: 'Call Completed',
      body: `${req.user.name} completed ${enquiry.customer_name} (${enquiry.product_name}): ${shortNotes}`,
      url: `/?enquiry=${id}`,
    });
  }

  const updated = getEnquiryById(id);
  const { reminder_interval_minutes } = getPublicSettings();
  res.json(serializeEnquiry(updated, req.user, reminder_interval_minutes));
});

// Manual reminder nudge (Owner)
app.post('/api/enquiries/:id/remind', requireAuth, requireOwner, async (req, res) => {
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

  await notifyUser({
    userId: enquiry.assigned_to,
    enquiryId: id,
    type: 'reminder',
    title: 'Owner Reminder: Please Call',
    body: `${enquiry.customer_name} (${enquiry.product_name}) needs your follow-up call now.`,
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

  res.json({ ok: true });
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
  const result = await sendPushToUser(req.user.id, {
    type: 'test',
    title: 'KSR CRM Notifications Active',
    body: 'You will receive real-time enquiry alerts and reminders here on your phone.',
    url: '/',
    tag: 'ksr-test',
  });
  res.json({ ok: true, ...result });
});

// ---------------------------------------------------------------------------
// Static PWA Frontend
// ---------------------------------------------------------------------------

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
app.use(express.static(PUBLIC_DIR, { maxAge: '1h', index: false }));

app.get('/sw.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(PUBLIC_DIR, 'sw.js'));
});

app.get('/manifest.json', (req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json');
  res.sendFile(path.join(PUBLIC_DIR, 'manifest.json'));
});

// SPA fallback (never intercept /api/*)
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
