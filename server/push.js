const webpush = require('web-push');
const { all, run, getSetting, setSetting } = require('./db');
const { nowIso } = require('./utils');

let configured = false;

function initPush() {
  let publicKey = getSetting('vapid_public_key');
  let privateKey = getSetting('vapid_private_key');
  const subject = process.env.VAPID_SUBJECT || getSetting('vapid_subject') || 'mailto:admin@ksr-crm.local';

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

async function sendPushToUser(userId, payload) {
  if (!configured) return { sent: 0, failed: 0 };

  const subs = all('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?', [
    userId,
  ]);

  if (!subs.length) return { sent: 0, failed: 0 };

  const jsonPayload = JSON.stringify(payload);
  let sent = 0;
  let failed = 0;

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
          { TTL: 86400, urgency: payload.urgency || 'high' }
        );
        sent += 1;
      } catch (err) {
        failed += 1;
        // Remove expired or unsubscribed endpoints
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          run('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]);
        }
      }
    })
  );

  return { sent, failed };
}

/**
 * Inserts a persistent in-app notification AND sends a Web Push alert.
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

  // Fire Web Push asynchronously without blocking DB success
  const pushResult = await sendPushToUser(userId, {
    id: notificationId,
    type,
    title,
    body,
    enquiryId,
    url: targetUrl,
    tag: tag || (enquiryId ? `enquiry-${enquiryId}-${type}` : `ksr-${notificationId}`),
    actions: actions || undefined,
    requireInteraction: type === 'reminder' || type === 'assigned',
    timestamp: Date.now(),
  }).catch(() => ({ sent: 0, failed: 0 }));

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
 * Sends a notification to all active business owners.
 */
async function notifyOwners({ enquiryId = null, type, title, body, url = null }) {
  const owners = all("SELECT id FROM users WHERE role = 'owner' AND is_active = 1");
  const results = [];
  for (const owner of owners) {
    const res = await notifyUser({
      userId: owner.id,
      enquiryId,
      type,
      title,
      body,
      url,
    });
    results.push(res);
  }
  return results;
}

module.exports = {
  initPush,
  getPublicKey,
  sendPushToUser,
  notifyUser,
  notifyOwners,
};
