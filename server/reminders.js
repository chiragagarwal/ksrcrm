const { all, run, getPublicSettings } = require('./db');
const { nowIso } = require('./utils');
const { notifyUser } = require('./push');

let timer = null;
let running = false;

/**
 * Checks all pending (uncalled) assigned enquiries and sends reminders
 * to sales staff every `reminder_interval_minutes` (default: 120 min = 2 hours).
 */
async function checkAndSendReminders() {
  if (running) return { checked: 0, reminded: 0 };
  running = true;

  try {
    const { reminder_interval_minutes: intervalMinutes } = getPublicSettings();
    const thresholdIso = new Date(Date.now() - intervalMinutes * 60 * 1000).toISOString();
    const currentIso = nowIso();

    const dueRows = all(
      `SELECT e.id, e.customer_name, e.product_name, e.assigned_to, e.reminder_count,
              e.assigned_at, e.last_reminder_at, e.created_at,
              u.name AS staff_name, u.preferred_lang AS staff_lang
       FROM enquiries e
       INNER JOIN users u ON u.id = e.assigned_to
       WHERE e.status = 'pending'
         AND e.call_count = 0
         AND e.assigned_to IS NOT NULL
         AND u.is_active = 1
         AND COALESCE(e.last_reminder_at, e.assigned_at, e.created_at) <= ?`,
      [thresholdIso]
    );

    let reminded = 0;

    for (const row of dueRows) {
      const nextCount = Number(row.reminder_count || 0) + 1;
      run(
        `UPDATE enquiries
         SET reminder_count = ?, last_reminder_at = ?, updated_at = ?
         WHERE id = ?`,
        [nextCount, currentIso, currentIso, row.id]
      );

      const isHi = row.staff_lang === 'hi';
      await notifyUser({
        userId: row.assigned_to,
        enquiryId: row.id,
        type: 'reminder',
        title: isHi ? `फॉलो-अप रिमाइंडर #${nextCount}` : `Follow-up Reminder #${nextCount}`,
        body: isHi
          ? `${row.customer_name} (${row.product_name}) अभी भी आपकी कॉल की प्रतीक्षा में है। कॉल करने के लिए टैप करें।`
          : `${row.customer_name} (${row.product_name}) is still waiting for your call. Tap to call now.`,
        url: `/?enquiry=${row.id}`,
        tag: `reminder-${row.id}`,
        actions: [{ action: 'open', title: isHi ? 'खोलें और कॉल करें' : 'Open & Call' }],
      });

      reminded += 1;
    }

    // Opportunistically clean up expired call tokens & OTP codes older than 1 hour
    const cleanupIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    run('DELETE FROM call_tokens WHERE expires_at < ?', [cleanupIso]);
    run('DELETE FROM otp_codes WHERE expires_at < ?', [cleanupIso]);

    return { checked: dueRows.length, reminded, interval_minutes: intervalMinutes };
  } catch (err) {
    console.error('[reminders] Error checking reminders:', err);
    return { checked: 0, reminded: 0, error: err.message };
  } finally {
    running = false;
  }
}

function startReminderScheduler() {
  if (timer) return;
  setTimeout(() => {
    checkAndSendReminders().catch(() => {});
  }, 5000);
  timer = setInterval(() => {
    checkAndSendReminders().catch(() => {});
  }, 60 * 1000);
}

function stopReminderScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = {
  checkAndSendReminders,
  startReminderScheduler,
  stopReminderScheduler,
};
