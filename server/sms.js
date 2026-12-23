/**
 * Multi-provider SMS OTP gateway for 2FA Login & Owner Forgot-PIN reset.
 *
 * Supported providers via SMS_PROVIDER env var:
 *   - 'twilio'    (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER)
 *   - 'fast2sms'  (FAST2SMS_API_KEY, optional FAST2SMS_ROUTE='otp'|'q')
 *   - 'msg91'     (MSG91_AUTH_KEY, MSG91_TEMPLATE_ID)
 *   - 'webhook'   (SMS_WEBHOOK_URL, optional SMS_WEBHOOK_TOKEN)
 *   - 'console'   (Default dev/test mode — logs OTP to server console and
 *                  returns `dev_otp` when NODE_ENV !== 'production')
 */

function getSmsConfig() {
  const explicit = String(process.env.SMS_PROVIDER || '').trim().toLowerCase();
  if (explicit) return { provider: explicit };

  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER) {
    return { provider: 'twilio' };
  }
  if (process.env.FAST2SMS_API_KEY) {
    return { provider: 'fast2sms' };
  }
  if (process.env.MSG91_AUTH_KEY && process.env.MSG91_TEMPLATE_ID) {
    return { provider: 'msg91' };
  }
  if (process.env.SMS_WEBHOOK_URL) {
    return { provider: 'webhook' };
  }
  return { provider: 'console' };
}

function getSmsPublicStatus() {
  const { provider } = getSmsConfig();
  return {
    provider,
    live: provider !== 'console',
    dev_preview: provider === 'console' && process.env.NODE_ENV !== 'production',
  };
}

function formatOtpMessage({ code, purpose, businessName = 'KSR CRM', lang = 'en' }) {
  if (lang === 'hi') {
    if (purpose === 'owner_reset') {
      return `${businessName}: अपना PIN रीसेट करने के लिए OTP ${code} है। यह 5 मिनट के लिए मान्य है। इसे किसी से साझा न करें।`;
    }
    return `${businessName}: लॉगिन सत्यापन के लिए आपका OTP ${code} है। यह 5 मिनट के लिए मान्य है। इसे किसी से साझा न करें।`;
  }
  if (purpose === 'owner_reset') {
    return `${businessName}: Your OTP to reset your owner PIN is ${code}. Valid for 5 minutes. Do not share this code.`;
  }
  return `${businessName}: Your login verification OTP is ${code}. Valid for 5 minutes. Do not share this code.`;
}

function toE164IndiaFallback(phone) {
  const clean = String(phone || '').trim();
  if (clean.startsWith('+')) return clean;
  const digits = clean.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

function toLast10Digits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

async function sendViaTwilio(toPhone, message) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  if (!sid || !token || !from) {
    throw new Error('Twilio env vars missing (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER)');
  }

  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`;
  const auth = Buffer.from(`${sid}:${token}`).toString('base64');
  const params = new URLSearchParams({
    To: toE164IndiaFallback(toPhone),
    From: from,
    Body: message,
  });

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Twilio SMS failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  return { delivered: true, provider: 'twilio' };
}

async function sendViaFast2Sms(toPhone, code, message) {
  const apiKey = process.env.FAST2SMS_API_KEY;
  if (!apiKey) throw new Error('FAST2SMS_API_KEY missing');

  const route = process.env.FAST2SMS_ROUTE || 'otp';
  const payload =
    route === 'otp'
      ? { variables_values: code, route: 'otp', numbers: toLast10Digits(toPhone) }
      : { message, route: 'q', language: /[^\x00-\x7F]/.test(message) ? 'unicode' : 'english', numbers: toLast10Digits(toPhone) };

  const res = await fetch('https://www.fast2sms.com/dev/bulkV2', {
    method: 'POST',
    headers: {
      authorization: apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Fast2SMS failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  return { delivered: true, provider: 'fast2sms' };
}

async function sendViaMsg91(toPhone, code) {
  const authKey = process.env.MSG91_AUTH_KEY;
  const templateId = process.env.MSG91_TEMPLATE_ID;
  if (!authKey || !templateId) {
    throw new Error('MSG91_AUTH_KEY and MSG91_TEMPLATE_ID required');
  }
  const mobile = toE164IndiaFallback(toPhone).replace('+', '');
  const res = await fetch(
    `https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(templateId)}&mobile=${encodeURIComponent(mobile)}&otp=${encodeURIComponent(code)}`,
    {
      method: 'POST',
      headers: { authkey: authKey, 'Content-Type': 'application/json' },
    }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`MSG91 failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  return { delivered: true, provider: 'msg91' };
}

async function sendViaWebhook(toPhone, code, message, purpose) {
  const url = process.env.SMS_WEBHOOK_URL;
  if (!url) throw new Error('SMS_WEBHOOK_URL missing');
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.SMS_WEBHOOK_TOKEN) {
    headers.Authorization = `Bearer ${process.env.SMS_WEBHOOK_TOKEN}`;
  }
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ to: toPhone, code, message, purpose }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`SMS webhook failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  return { delivered: true, provider: 'webhook' };
}

async function sendOtpSms({ phone, code, purpose, businessName = 'KSR CRM', lang = 'en' }) {
  const { provider } = getSmsConfig();
  const message = formatOtpMessage({ code, purpose, businessName, lang });

  if (provider === 'twilio') {
    return sendViaTwilio(phone, message);
  }
  if (provider === 'fast2sms') {
    return sendViaFast2Sms(phone, code, message);
  }
  if (provider === 'msg91') {
    return sendViaMsg91(phone, code);
  }
  if (provider === 'webhook') {
    return sendViaWebhook(phone, code, message, purpose);
  }

  // Default console/dev mode so local testing works immediately without paid SMS keys
  console.log(`\n[SMS OTP - DEV MODE] To: ${phone} | Purpose: ${purpose} | Code: ${code}\n  Message: ${message}\n`);
  return {
    delivered: true,
    provider: 'console',
    dev_otp: process.env.NODE_ENV !== 'production' ? code : undefined,
  };
}

module.exports = {
  getSmsConfig,
  getSmsPublicStatus,
  sendOtpSms,
  formatOtpMessage,
};
