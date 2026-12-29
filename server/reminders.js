const { all, run, getPublicSettings } = require('./db');
const { nowIso, parseWeeklyOffDays } = require('./utils');
const { notifyUser, isInSilentHours } = require('./push');

let timer = null;
let running = false;

/**
 * Returns current weekday (0=Sun..6=Sat) and minutes-from-midnight in IST (Asia/Kolkata).
 */
function getIstNowParts(date = new Date()) {
  // IST is UTC+5:30 (no DST)
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  return {
    dayOfWeek: ist.getUTCDay(),
    minutesOfDay: ist.getUTCHours() * 60 + ist.getUTCMinutes(),
  };
}

function parseHhMmToMinutes(hhmm, fallbackMinutes) {
  if (typeof hhmm !== 'string') return fallbackMinutes;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMinutes;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallbackMinutes;
  return h * 60 + min;
}

function isWithinWorkSchedule(userRow, nowDate = new Date()) {
  const { dayOfWeek, minutesOfDay } = getIstNowParts(nowDate);
  const offDays = parseWeeklyOffDays(userRow.weekly_off_days);
  if (offDays.includes(dayOfWeek)) return false;

  const startMin = parseHhMmToMinutes(userRow.work_start, 11 * 60); // 11:00 AM IST
  const endMin = parseHhMmToMinutes(userRow.work_end, 21 * 60);     // 9:00 PM IST

  if (startMin <= endMin) {
    return minutesOfDay >= startMin && minutesOfDay < endMin;
  }
  // Overnight shift fallback
  return minutesOfDay >= startMin || minutesOfDay < endMin;
}

function displayLabelFor(row) {
  if (row.item_type === 'task') return row.title || 'Misc Task';
  if (row.item_type === 'complaint') return row.title || row.customer_name || row.product_name || 'Complaint';
  return `${row.customer_name}${row.product_name ? ` (${row.product_name})` : ''}`;
}

/**
 * Checks all pending (uncalled) assigned items and sends reminders using:
 *  - Per-task `reminder_interval_minutes` (default 60 min / 1 hr)
 *  - Approved `snooze_until` window (skips while snoozed)
 *  - Assigned member's IST work hours & weekly off day(s) (default 11am-9pm IST, Tuesday off)
 */
async function checkAndSendReminders() {
  if (running) return { checked: 0, reminded: 0 };
  running = true;

  try {
    const { reminder_interval_minutes: defaultInterval } = getPublicSettings();
    const nowDate = new Date();
    // Respect global silent hours set by owner
    if (isInSilentHours(nowDate)) {
      console.log('[reminders] Skipped check: currently inside global silent hours (IST)');
      return { checked: 0, reminded: 0, skipped: 'silent_hours' };
    }
    const nowMs = nowDate.getTime();
    const currentIso = nowIso();

    const candidateRows = all(
      `SELECT e.id, e.item_type, e.title, e.customer_name, e.product_name, e.assigned_to,
              e.status, e.call_count,
              e.reminder_count, e.reminder_interval_minutes,
              e.snooze_until, e.snooze_status,
              e.assigned_at, e.last_reminder_at, e.created_at,
              u.name AS staff_name, u.preferred_lang AS staff_lang,
              u.work_start, u.work_end, u.weekly_off_days
       FROM enquiries e
       INNER JOIN users u ON u.id = e.assigned_to
       WHERE e.status IN ('pending', 'contacted')
         AND e.assigned_to IS NOT NULL
         AND u.is_active = 1`
    );

    let reminded = 0;
    let skippedSnoozed = 0;
    let skippedSchedule = 0;
    let skippedInterval = 0;

    for (const row of candidateRows) {
      // 1. Respect approved snooze
      if (row.snooze_status === 'approved' && row.snooze_until) {
        const snoozeMs = Date.parse(row.snooze_until);
        if (!Number.isNaN(snoozeMs) && nowMs < snoozeMs) {
          skippedSnoozed += 1;
          continue;
        }
      }

      // 2. Respect staff IST work hours & weekly off days
      if (!isWithinWorkSchedule(row, nowDate)) {
        skippedSchedule += 1;
        continue;
      }

      // 3. Respect per-task reminder interval (allows 1 min or 30-1440 min in 30m steps)
      // Small 2s grace avoids missing a tick due to sub-second setInterval drift
      const intervalMin = Math.max(1, parseInt(row.reminder_interval_minutes || defaultInterval || 60, 10) || 60);
      const baseIso = row.last_reminder_at || row.assigned_at || row.created_at;
      const baseMs = Date.parse(baseIso);
      if (Number.isNaN(baseMs) || nowMs - baseMs < intervalMin * 60 * 1000 - 2000) {
        skippedInterval += 1;
        continue;
      }

      const nextCount = Number(row.reminder_count || 0) + 1;
      run(
        `UPDATE enquiries
         SET reminder_count = ?, last_reminder_at = ?, updated_at = ?
         WHERE id = ?`,
        [nextCount, currentIso, currentIso, row.id]
      );

      const isHi = row.staff_lang === 'hi';
      const label = displayLabelFor(row);
      const isPostCall = row.status === 'contacted' || Number(row.call_count || 0) > 0;
      const notifTitle = isPostCall
        ? isHi
          ? `कार्रवाई रिमाइंडर #${nextCount}`
          : `Action Reminder #${nextCount}`
        : isHi
        ? `फॉलो-अप रिमाइंडर #${nextCount}`
        : `Follow-up Reminder #${nextCount}`;
      const notifBody = isPostCall
        ? isHi
          ? `${label} — कृपया समाप्ति का प्रस्ताव रखें या स्नूज़ सेट करें। खोलने के लिए टैप करें।`
          : `${label} — please propose closure or set a snooze reminder. Tap to open.`
        : isHi
        ? `${label} पर कार्रवाई लंबित है। खोलने के लिए टैप करें।`
        : `${label} is still awaiting your action. Tap to open.`;

      const notifRes = await notifyUser({
        userId: row.assigned_to,
        enquiryId: row.id,
        type: 'reminder',
        title: notifTitle,
        body: notifBody,
        url: `/?enquiry=${row.id}`,
        // Unique tag per reminder ensures iOS/Android always pop up a fresh notification banner
        tag: `reminder-${row.id}-${nextCount}`,
        actions: [{ action: 'open', title: isHi ? 'खोलें' : 'Open' }],
      });

      const pushSent = notifRes && notifRes.push ? notifRes.push.sent : 0;
      console.log(
        `[reminders] Sent reminder #${nextCount} for task #${row.id} (${row.staff_name}, interval=${intervalMin}m, push_sent=${pushSent})`
      );
      reminded += 1;
    }

    if (reminded === 0 && candidateRows.length > 0 && (skippedSchedule > 0 || skippedSnoozed > 0)) {
      console.log(
        `[reminders] Checked ${candidateRows.length}: reminded=0, skipped_schedule=${skippedSchedule}, skipped_snoozed=${skippedSnoozed}, skipped_interval=${skippedInterval}`
      );
    }

    const cleanupIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    run('DELETE FROM call_tokens WHERE expires_at < ?', [cleanupIso]);

    return {
      checked: candidateRows.length,
      reminded,
      skipped_schedule: skippedSchedule,
      skipped_snoozed: skippedSnoozed,
      skipped_interval: skippedInterval,
    };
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
  // Check every 20s so 1-minute reminders fire promptly without missing a 60s boundary
  timer = setInterval(() => {
    checkAndSendReminders().catch(() => {});
  }, 20 * 1000);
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
  isWithinWorkSchedule,
  getIstNowParts,
};
