function nowIso() {
  return new Date().toISOString();
}

/**
 * Normalizes a phone number for consistent login matching and tel: links.
 * Keeps leading '+' if provided, strips spaces, dashes, brackets.
 */
function normalizePhone(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  return hasPlus ? `+${digits}` : digits;
}

/**
 * Formats a phone number specifically for tel: redirects.
 * If 10 digits with no country code, assumes Indian mobile (+91) only?
 * Wait: better to preserve raw normalized digits so international or local
 * numbers work naturally without silently altering a user's country code.
 */
function toTelUri(raw) {
  const normalized = normalizePhone(raw);
  return `tel:${normalized}`;
}

function isValidPhone(raw) {
  const normalized = normalizePhone(raw);
  const digits = normalized.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

/**
 * Parses HTTP Cookie header safely without extra dependencies.
 */
function parseCookies(header) {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch (_) {
      out[key] = val;
    }
  }
  return out;
}

function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    role: row.role,
    preferred_lang: row.preferred_lang === 'hi' ? 'hi' : 'en',
    is_active: Boolean(row.is_active),
    created_at: row.created_at,
  };
}

/**
 * STRICT privacy boundary:
 * Sales staff NEVER receive `customer_phone` in any API response.
 */
function serializeEnquiry(row, user, reminderIntervalMinutes = 120) {
  if (!row) return null;
  const canSeePhone = user && (user.role === 'owner' || user.role === 'manager');

  const baseIso = row.last_reminder_at || row.assigned_at || row.created_at;
  let nextReminderAt = null;
  if (row.status === 'pending' && row.assigned_to && baseIso) {
    const nextMs = Date.parse(baseIso) + reminderIntervalMinutes * 60 * 1000;
    if (!Number.isNaN(nextMs)) {
      nextReminderAt = new Date(nextMs).toISOString();
    }
  }

  const serialized = {
    id: row.id,
    customer_name: row.customer_name,
    product_name: row.product_name,
    description: row.description || '',
    status: row.status,
    assigned_to: row.assigned_to || null,
    assigned_to_name: row.assigned_to_name || null,
    assigned_to_active: row.assigned_to_active === undefined ? true : Boolean(row.assigned_to_active),
    created_by: row.created_by,
    created_by_name: row.created_by_name || null,
    assigned_at: row.assigned_at || null,
    last_reminder_at: row.last_reminder_at || null,
    reminder_count: Number(row.reminder_count || 0),
    next_reminder_at: nextReminderAt,
    first_called_at: row.first_called_at || null,
    last_called_at: row.last_called_at || null,
    call_count: Number(row.call_count || 0),
    completion_notes: row.completion_notes || null,
    completed_at: row.completed_at || null,
    completed_by: row.completed_by || null,
    completed_by_name: row.completed_by_name || null,
    enquiry_image_count: Number(row.enquiry_image_count || 0),
    completion_image_count: Number(row.completion_image_count || 0),
    image_count: Number(row.enquiry_image_count || 0) + Number(row.completion_image_count || 0),
    enquiry_audio_count: Number(row.enquiry_audio_count || 0),
    completion_audio_count: Number(row.completion_audio_count || 0),
    audio_count: Number(row.enquiry_audio_count || 0) + Number(row.completion_audio_count || 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
    phone_hidden: !canSeePhone,
    has_phone: Boolean(row.customer_phone),
  };

  if (canSeePhone) {
    serialized.customer_phone = row.customer_phone;
  }

  return serialized;
}

module.exports = {
  nowIso,
  normalizePhone,
  toTelUri,
  isValidPhone,
  parseCookies,
  sanitizeUser,
  serializeEnquiry,
};
