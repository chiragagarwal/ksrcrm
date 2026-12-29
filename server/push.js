const webpush = require('web-push');
const { all, get, run, getSetting, setSetting, getPublicSettings } = require('./db');
const { nowIso } = require('./utils');

function isInSilentHours(nowDate = new Date()) {
  const settings = getPublicSettings();
  if (!settings.silent_hours_enabled) return false;
  const parseMin = (hhmm, fallback) => {
    const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return fallback;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
    return h * 60 + min;
  };
  const startMin = parseMin(settings.silent_start, 22 * 60);
  const endMin = parseMin(settings.silent_end, 8 * 60);
  if (startMin === endMin) return false;
  const ist = new Date(nowDate.getTime() + 5.5 * 60 * 60 * 1000);
  const nowMin = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Overnight window e.g. 22:00 -> 08:00
  return nowMin >= startMin || nowMin < endMin;
}

let configured = false;

/**
 * Ensures VAPID keys exist and use a valid mailto:/https: subject.
 * NOTE: Apple APNs Web Push strictly rejects `.local` email domains!
 */
function initPush() {
  let publicKey = getSetting('vapid_public_key');
  let privateKey = getSetting('vapid_private_key');
  let subject = process.env.VAPID_SUBJECT || getSetting('vapid_subject') || 'mailto:notifications@ksrcrm.app';

  // Auto-upgrade legacy `.local` subject that iOS Safari / APNs rejects
  if (subject.includes('.local')) {
    subject = process.env.VAPID_SUBJECT || 'mailto:notifications@ksrcrm.app';
    setSetting('vapid_subject', subject);
  }

  if (!publicKey || !privateKey) {
    const keys = webpush.generateVAPIDKeys();
    publicKey = keys.publicKey;
    privateKey = keys.privateKey;
    setSetting('vapid_public_key', publicKey);
    setSetting('vapid_private_key', privateKey);
    setSetting('vapid_subject', subject);
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    configured = true;
  } catch (err) {
    console.warn('[push] Failed to configure VAPID details:', err.message);
    configured = false;
  }
}

function getPublicKey() {
  return getSetting('vapid_public_key');
}

function getUserSubscriptionCount(userId) {
  const rows = all('SELECT id FROM push_subscriptions WHERE user_id = ?', [userId]);
  return rows.length;
}

async function sendPushToUser(userId, payload) {
  if (!configured) {
    return { sent: 0, failed: 0, errors: ['VAPID push not configured'] };
  }

  const subs = all('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?', [
    userId,
  ]);

  if (!subs.length) {
    return { sent: 0, failed: 0, subscribed_devices: 0, errors: [] };
  }

  const jsonPayload = JSON.stringify(payload);
  let sent = 0;
  let failed = 0;
  const errors = [];

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth,
            },
          },
          jsonPayload,
          {
            TTL: 86400,
            urgency: payload.urgency || 'high',
            contentEncoding: 'aes128gcm',
          }
        );
        sent += 1;
      } catch (err) {
        failed += 1;
        const statusCode = err && err.statusCode;
        const host = (() => {
          try {
            return new URL(sub.endpoint).host;
          } catch (_) {
            return 'unknown';
          }
        })();
        const msg = `${host}: ${statusCode || ''} ${(err && err.body) || (err && err.message) || 'Push failed'}`.trim();
        errors.push(msg.slice(0, 180));
        console.warn('[push] Delivery failed:', msg);

        // Remove expired or unsubscribed endpoints
        if (statusCode === 404 || statusCode === 410) {
          run('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]);
        }
      }
    })
  );

  return { sent, failed, subscribed_devices: subs.length, errors };
}

/**
 * Inserts a persistent in-app notification AND sends a real OS Web Push alert.
 */
async function notifyUser({ userId, enquiryId = null, type, title, body, url = null, actions = null, tag = null }) {
  const createdAt = nowIso();
  const result = run(
    `INSERT INTO notifications (user_id, enquiry_id, type, title, body, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    [userId, enquiryId, type, title, body, createdAt]
  );

  const notificationId = result.lastInsertRowid;
  const targetUrl = url || (enquiryId ? `/?enquiry=${enquiryId}` : '/');
  const inSilent = isInSilentHours();
  const recipient = get('SELECT role FROM users WHERE id = ?', [userId]);
  const isStaffOrMgr = recipient && (recipient.role === 'sales' || recipient.role === 'manager');
  const forceAlert = !inSilent && isStaffOrMgr;

  const pushResult = await sendPushToUser(userId, {
    id: notificationId,
    type,
    title,
    body,
    enquiryId,
    url: targetUrl,
    tag: tag || (enquiryId ? `enquiry-${enquiryId}-${type}` : `ksr-${notificationId}`),
    actions: actions || undefined,
    silent: inSilent,
    forceSound: forceAlert,
    vibrate: inSilent ? [] : forceAlert ? [300, 120, 300, 120, 400] : [200, 100, 200],
    requireInteraction: !inSilent && (forceAlert || type === 'reminder' || type === 'assigned'),
    urgency: inSilent ? 'normal' : 'high',
    timestamp: Date.now(),
  }).catch((err) => ({ sent: 0, failed: 1, errors: [err.message] }));

  return {
    id: notificationId,
    user_id: userId,
    enquiry_id: enquiryId,
    type,
    title,
    body,
    is_read: false,
    created_at: createdAt,
    push: pushResult,
  };
}

/**
 * Sends a notification to all active business owners (respecting each owner's preferred_lang).
 */
async function notifyOwners({ enquiryId = null, type, title, body, hiTitle = null, hiBody = null, url = null }) {
  const owners = all("SELECT id, preferred_lang FROM users WHERE role IN ('owner', 'admin') AND is_active = 1");
  const results = [];
  for (const owner of owners) {
    const useHi = owner.preferred_lang === 'hi' && hiTitle && hiBody;
    const res = await notifyUser({
      userId: owner.id,
      enquiryId,
      type,
      title: useHi ? hiTitle : title,
      body: useHi ? hiBody : body,
      url,
    });
    results.push(res);
  }
  return results;
}

/**
 * Sends a notification to all active business owners and managers.
 */
async function notifyOwnersAndManagers({ enquiryId = null, type, title, body, hiTitle = null, hiBody = null, url = null }) {
  const reviewers = all("SELECT id, preferred_lang FROM users WHERE role IN ('owner', 'admin', 'manager') AND is_active = 1");
  const results = [];
  for (const r of reviewers) {
    const useHi = r.preferred_lang === 'hi' && hiTitle && hiBody;
    const res = await notifyUser({
      userId: r.id,
      enquiryId,
      type,
      title: useHi ? hiTitle : title,
      body: useHi ? hiBody : body,
      url,
    });
    results.push(res);
  }
  return results;
}

module.exports = {
  initPush,
  getPublicKey,
  getUserSubscriptionCount,
  sendPushToUser,
  notifyUser,
  notifyOwners,
  notifyOwnersAndManagers,
  isInSilentHours,
};
