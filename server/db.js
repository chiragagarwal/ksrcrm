const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const DB_PATH = path.join(DATA_DIR, 'ksr-crm.sqlite');

let db = null;
let inTransaction = false;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
}

function persist() {
  if (!db || inTransaction) return;
  ensureDataDir();
  const data = db.export();
  const buffer = Buffer.from(data);
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, buffer);
  fs.renameSync(tmpPath, DB_PATH);
}

async function initDb() {
  ensureDataDir();
  const SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run('PRAGMA foreign_keys = ON;');

  db.run(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'manager', 'sales')),
      password_hash TEXT NOT NULL,
      preferred_lang TEXT NOT NULL DEFAULT 'en',
      work_start TEXT NOT NULL DEFAULT '11:00',
      work_end TEXT NOT NULL DEFAULT '21:00',
      weekly_off_days TEXT NOT NULL DEFAULT '[2]',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS enquiry_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      enquiry_id INTEGER NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
      category TEXT NOT NULL CHECK (category IN ('enquiry', 'completion', 'rejection')),
      filename TEXT NOT NULL,
      original_name TEXT,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS enquiry_audio (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      enquiry_id INTEGER NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
      category TEXT NOT NULL CHECK (category IN ('enquiry', 'completion', 'rejection')),
      filename TEXT NOT NULL,
      original_name TEXT,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      duration_sec REAL,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS enquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_type TEXT NOT NULL DEFAULT 'enquiry' CHECK (item_type IN ('enquiry', 'task', 'complaint')),
      title TEXT,
      complaint_category TEXT CHECK (complaint_category IN ('internal', 'customer') OR complaint_category IS NULL),
      customer_name TEXT NOT NULL DEFAULT '',
      customer_phone TEXT NOT NULL DEFAULT '',
      product_name TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'contacted', 'closure_requested', 'completed')),
      assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by INTEGER NOT NULL REFERENCES users(id),
      assigned_at TEXT,
      last_reminder_at TEXT,
      reminder_count INTEGER NOT NULL DEFAULT 0,
      reminder_interval_minutes INTEGER NOT NULL DEFAULT 60,
      is_starred INTEGER NOT NULL DEFAULT 0,
      snooze_until TEXT,
      snooze_reason TEXT,
      snooze_status TEXT,
      snooze_requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      snooze_requested_at TEXT,
      first_called_at TEXT,
      last_called_at TEXT,
      call_count INTEGER NOT NULL DEFAULT 0,
      completion_notes TEXT,
      completed_at TEXT,
      completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      closure_requested_at TEXT,
      closure_requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      rejection_notes TEXT,
      rejected_at TEXT,
      rejected_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS call_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      enquiry_id INTEGER NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
      staff_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      called_at TEXT NOT NULL,
      token_id TEXT
    );

    CREATE TABLE IF NOT EXISTS call_tokens (
      token TEXT PRIMARY KEY,
      enquiry_id INTEGER NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
      staff_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      enquiry_id INTEGER REFERENCES enquiries(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT UNIQUE NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS archive_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      item_count INTEGER NOT NULL DEFAULT 0,
      media_count INTEGER NOT NULL DEFAULT 0,
      missing_media_count INTEGER NOT NULL DEFAULT 0,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      item_ids_json TEXT NOT NULL DEFAULT '[]',
      archive_filename TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'exported' CHECK (status IN ('exported', 'purged')),
      created_at TEXT NOT NULL,
      purged_at TEXT,
      purged_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_enquiries_status ON enquiries(status);
    CREATE INDEX IF NOT EXISTS idx_enquiries_assigned ON enquiries(assigned_to);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read, id DESC);
    CREATE INDEX IF NOT EXISTS idx_call_logs_enquiry ON call_logs(enquiry_id, called_at DESC);
    CREATE INDEX IF NOT EXISTS idx_call_tokens_expires ON call_tokens(expires_at);
    CREATE INDEX IF NOT EXISTS idx_images_enquiry ON enquiry_images(enquiry_id, category, id ASC);
    CREATE INDEX IF NOT EXISTS idx_audio_enquiry ON enquiry_audio(enquiry_id, category, id ASC);
    CREATE INDEX IF NOT EXISTS idx_archive_batches_created ON archive_batches(id DESC);
  `);

  // Safe migration for existing databases missing item_type / closure_requested / rejection columns
  const eqMeta = get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'enquiries'");
  if (eqMeta && eqMeta.sql && !eqMeta.sql.includes("'closure_requested'")) {
    const existingCols = new Set(all('PRAGMA table_info(enquiries)').map((c) => c.name));
    const colOrNull = (name) => (existingCols.has(name) ? name : 'NULL');
    db.run('PRAGMA foreign_keys = OFF;');
    db.run('BEGIN TRANSACTION;');
    try {
      db.run(`
        CREATE TABLE enquiries_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          item_type TEXT NOT NULL DEFAULT 'enquiry' CHECK (item_type IN ('enquiry', 'task', 'complaint')),
          title TEXT,
          complaint_category TEXT CHECK (complaint_category IN ('internal', 'customer') OR complaint_category IS NULL),
          customer_name TEXT NOT NULL DEFAULT '',
          customer_phone TEXT NOT NULL DEFAULT '',
          product_name TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'contacted', 'closure_requested', 'completed')),
          assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_by INTEGER NOT NULL REFERENCES users(id),
          assigned_at TEXT,
          last_reminder_at TEXT,
          reminder_count INTEGER NOT NULL DEFAULT 0,
          first_called_at TEXT,
          last_called_at TEXT,
          call_count INTEGER NOT NULL DEFAULT 0,
          completion_notes TEXT,
          completed_at TEXT,
          completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          closure_requested_at TEXT,
          closure_requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          rejection_notes TEXT,
          rejected_at TEXT,
          rejected_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      db.run(`
        INSERT INTO enquiries_new (
          id, item_type, title, complaint_category, customer_name, customer_phone, product_name,
          description, status, assigned_to, created_by, assigned_at, last_reminder_at,
          reminder_count, first_called_at, last_called_at, call_count, completion_notes,
          completed_at, completed_by, closure_requested_at, closure_requested_by,
          rejection_notes, rejected_at, rejected_by, created_at, updated_at
        )
        SELECT
          id, 'enquiry', NULL, NULL, customer_name, customer_phone, product_name,
          description, status, assigned_to, created_by, assigned_at, last_reminder_at,
          reminder_count, first_called_at, last_called_at, call_count, completion_notes,
          completed_at, ${colOrNull('completed_by')}, NULL, NULL,
          NULL, NULL, NULL, created_at, updated_at
        FROM enquiries;
      `);
      db.run('DROP TABLE enquiries;');
      db.run('ALTER TABLE enquiries_new RENAME TO enquiries;');
      db.run('CREATE INDEX IF NOT EXISTS idx_enquiries_status ON enquiries(status);');
      db.run('CREATE INDEX IF NOT EXISTS idx_enquiries_assigned ON enquiries(assigned_to);');
      db.run('COMMIT;');
    } catch (err) {
      db.run('ROLLBACK;');
      throw err;
    } finally {
      db.run('PRAGMA foreign_keys = ON;');
    }
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_enquiries_type ON enquiries(item_type, status);');

  // Safe migration for enquiry_images category CHECK constraint to allow 'rejection'
  const imgMeta = get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'enquiry_images'");
  if (imgMeta && imgMeta.sql && !imgMeta.sql.includes("'rejection'")) {
    db.run('PRAGMA foreign_keys = OFF;');
    db.run('BEGIN TRANSACTION;');
    try {
      db.run(`
        CREATE TABLE enquiry_images_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          enquiry_id INTEGER NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
          category TEXT NOT NULL CHECK (category IN ('enquiry', 'completion', 'rejection')),
          filename TEXT NOT NULL,
          original_name TEXT,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
      `);
      db.run(`
        INSERT INTO enquiry_images_new (id, enquiry_id, category, filename, original_name, mime_type, size_bytes, uploaded_by, created_at)
        SELECT id, enquiry_id, category, filename, original_name, mime_type, size_bytes, uploaded_by, created_at FROM enquiry_images;
      `);
      db.run('DROP TABLE enquiry_images;');
      db.run('ALTER TABLE enquiry_images_new RENAME TO enquiry_images;');
      db.run('CREATE INDEX IF NOT EXISTS idx_images_enquiry ON enquiry_images(enquiry_id, category, id ASC);');
      db.run('COMMIT;');
    } catch (err) {
      db.run('ROLLBACK;');
      throw err;
    } finally {
      db.run('PRAGMA foreign_keys = ON;');
    }
  }

  // Safe migration for enquiry_audio category CHECK constraint to allow 'rejection'
  const audMeta = get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'enquiry_audio'");
  if (audMeta && audMeta.sql && !audMeta.sql.includes("'rejection'")) {
    db.run('PRAGMA foreign_keys = OFF;');
    db.run('BEGIN TRANSACTION;');
    try {
      db.run(`
        CREATE TABLE enquiry_audio_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          enquiry_id INTEGER NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
          category TEXT NOT NULL CHECK (category IN ('enquiry', 'completion', 'rejection')),
          filename TEXT NOT NULL,
          original_name TEXT,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          duration_sec REAL,
          uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
      `);
      db.run(`
        INSERT INTO enquiry_audio_new (id, enquiry_id, category, filename, original_name, mime_type, size_bytes, duration_sec, uploaded_by, created_at)
        SELECT id, enquiry_id, category, filename, original_name, mime_type, size_bytes, duration_sec, uploaded_by, created_at FROM enquiry_audio;
      `);
      db.run('DROP TABLE enquiry_audio;');
      db.run('ALTER TABLE enquiry_audio_new RENAME TO enquiry_audio;');
      db.run('CREATE INDEX IF NOT EXISTS idx_audio_enquiry ON enquiry_audio(enquiry_id, category, id ASC);');
      db.run('COMMIT;');
    } catch (err) {
      db.run('ROLLBACK;');
      throw err;
    } finally {
      db.run('PRAGMA foreign_keys = ON;');
    }
  }

  // Safe migration for existing databases created before completed_by existed
  const eqCols = all('PRAGMA table_info(enquiries)');
  const eqColNames = new Set(eqCols.map((c) => c.name));
  const addEqCol = (name, ddl) => {
    if (!eqColNames.has(name)) {
      db.run(`ALTER TABLE enquiries ADD COLUMN ${name} ${ddl};`);
      eqColNames.add(name);
    }
  };
  addEqCol('completed_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  addEqCol('reminder_interval_minutes', 'INTEGER NOT NULL DEFAULT 60');
  addEqCol('is_starred', 'INTEGER NOT NULL DEFAULT 0');
  addEqCol('snooze_until', 'TEXT');
  addEqCol('snooze_reason', 'TEXT');
  addEqCol('snooze_status', 'TEXT');
  addEqCol('snooze_requested_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  addEqCol('snooze_requested_at', 'TEXT');

  // Safe migration for existing databases created before preferred_lang / work hours existed
  const userCols = all('PRAGMA table_info(users)');
  const userColNames = new Set(userCols.map((c) => c.name));
  if (!userColNames.has('preferred_lang')) {
    db.run("ALTER TABLE users ADD COLUMN preferred_lang TEXT NOT NULL DEFAULT 'en';");
  }
  if (!userColNames.has('work_start')) {
    db.run("ALTER TABLE users ADD COLUMN work_start TEXT NOT NULL DEFAULT '11:00';");
  }
  if (!userColNames.has('work_end')) {
    db.run("ALTER TABLE users ADD COLUMN work_end TEXT NOT NULL DEFAULT '21:00';");
  }
  if (!userColNames.has('weekly_off_days')) {
    db.run("ALTER TABLE users ADD COLUMN weekly_off_days TEXT NOT NULL DEFAULT '[2]';");
  }

  // Safe migration for existing databases whose CHECK constraint only allowed ('owner', 'sales')
  const usersTableMeta = get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'");
  if (usersTableMeta && usersTableMeta.sql && !usersTableMeta.sql.includes("'manager'")) {
    db.run('PRAGMA foreign_keys = OFF;');
    db.run('BEGIN TRANSACTION;');
    try {
      db.run(`
        CREATE TABLE users_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          phone TEXT UNIQUE NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'sales')),
          password_hash TEXT NOT NULL,
          preferred_lang TEXT NOT NULL DEFAULT 'en',
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
      `);
      db.run(`
        INSERT INTO users_new (id, name, phone, role, password_hash, preferred_lang, is_active, created_at)
        SELECT id, name, phone, role, password_hash, COALESCE(preferred_lang, 'en'), is_active, created_at
        FROM users;
      `);
      db.run('DROP TABLE users;');
      db.run('ALTER TABLE users_new RENAME TO users;');
      db.run('COMMIT;');
    } catch (err) {
      db.run('ROLLBACK;');
      throw err;
    } finally {
      db.run('PRAGMA foreign_keys = ON;');
    }
  }

  // Safe migration for existing databases whose CHECK constraint lacks 'admin'
  const usersTableMetaAdmin = get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'");
  if (usersTableMetaAdmin && usersTableMetaAdmin.sql && !usersTableMetaAdmin.sql.includes("'admin'")) {
    db.run('PRAGMA foreign_keys = OFF;');
    db.run('BEGIN TRANSACTION;');
    try {
      db.run(`
        CREATE TABLE users_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          phone TEXT UNIQUE NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'manager', 'sales')),
          password_hash TEXT NOT NULL,
          preferred_lang TEXT NOT NULL DEFAULT 'en',
          work_start TEXT NOT NULL DEFAULT '11:00',
          work_end TEXT NOT NULL DEFAULT '21:00',
          weekly_off_days TEXT NOT NULL DEFAULT '[2]',
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
      `);
      db.run(`
        INSERT INTO users_new (id, name, phone, role, password_hash, preferred_lang, work_start, work_end, weekly_off_days, is_active, created_at)
        SELECT id, name, phone, role, password_hash,
               COALESCE(preferred_lang, 'en'),
               COALESCE(work_start, '11:00'),
               COALESCE(work_end, '21:00'),
               COALESCE(weekly_off_days, '[2]'),
               is_active, created_at
        FROM users;
      `);
      db.run('DROP TABLE users;');
      db.run('ALTER TABLE users_new RENAME TO users;');
      db.run('COMMIT;');
    } catch (err) {
      db.run('ROLLBACK;');
      throw err;
    } finally {
      db.run('PRAGMA foreign_keys = ON;');
    }
  }

  // Initialize default settings if absent
  const defaults = {
    business_name: process.env.BUSINESS_NAME || 'KSR CRM',
    reminder_interval_minutes: String(
      Math.max(1, parseInt(process.env.REMINDER_INTERVAL_MINUTES || '60', 10) || 60)
    ),
    silent_hours_enabled: '0',
    silent_start: '22:00',
    silent_end: '08:00',
    storage_warning_mb: '500',
    jwt_secret: process.env.JWT_SECRET || crypto.randomBytes(48).toString('hex'),
  };

  for (const [key, value] of Object.entries(defaults)) {
    const existing = get('SELECT value FROM app_settings WHERE key = ?', [key]);
    if (!existing) {
      db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [key, value]);
    }
  }

  persist();
  return db;
}

function normalizeParams(params) {
  if (!params) return [];
  return params.map((p) => (p === undefined ? null : p));
}

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(normalizeParams(params));
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    return rows;
  } finally {
    stmt.free();
  }
}

function get(sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(normalizeParams(params));
    if (stmt.step()) {
      return stmt.getAsObject();
    }
    return null;
  } finally {
    stmt.free();
  }
}

function run(sql, params = []) {
  db.run(sql, normalizeParams(params));
  const changes = db.getRowsModified();
  const idRow = get('SELECT last_insert_rowid() AS id');
  persist();
  return {
    changes,
    lastInsertRowid: idRow ? idRow.id : null,
  };
}

function transaction(fn) {
  if (inTransaction) {
    return fn();
  }
  inTransaction = true;
  db.run('BEGIN TRANSACTION;');
  try {
    const result = fn();
    db.run('COMMIT;');
    inTransaction = false;
    persist();
    return result;
  } catch (err) {
    try {
      db.run('ROLLBACK;');
    } catch (_) {
      // ignore rollback failure if already rolled back
    }
    inTransaction = false;
    throw err;
  }
}

function getSetting(key, fallback = null) {
  const row = get('SELECT value FROM app_settings WHERE key = ?', [key]);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  const existing = get('SELECT key FROM app_settings WHERE key = ?', [key]);
  if (existing) {
    run('UPDATE app_settings SET value = ? WHERE key = ?', [String(value), key]);
  } else {
    run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [key, String(value)]);
  }
}

function getPublicSettings() {
  return {
    business_name: getSetting('business_name', 'KSR CRM'),
    reminder_interval_minutes: Math.max(
      1,
      parseInt(getSetting('reminder_interval_minutes', '60'), 10) || 60
    ),
    silent_hours_enabled: getSetting('silent_hours_enabled', '0') === '1',
    silent_start: getSetting('silent_start', '22:00'),
    silent_end: getSetting('silent_end', '08:00'),
    storage_warning_mb: Math.max(1, parseInt(getSetting('storage_warning_mb', '500'), 10) || 500),
  };
}

module.exports = {
  initDb,
  all,
  get,
  run,
  transaction,
  persist,
  getSetting,
  setSetting,
  getPublicSettings,
  DATA_DIR,
  DB_PATH,
  UPLOADS_DIR,
};
