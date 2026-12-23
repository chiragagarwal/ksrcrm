# KSR CRM — Sales Enquiry Pipeline (Android & iPhone PWA)

A self-contained, mobile-first Progressive Web App for business owners and sales staff to manage offline customer enquiries, assign leads, attach multiple photos, trigger click-to-call without showing customer phone numbers in the app, enforce **SMS 2FA login**, allow **owner PIN reset via SMS OTP**, switch between **English & हिन्दी**, and send **system-level Web Push notifications** & **2-hour follow-up reminders** on both **Android** and **iPhone**.

## Key Features

- **SMS-Based 2-Factor Login (Everyone)**: Owner and sales staff both sign in with Mobile Number + PIN, followed by a 6-digit SMS OTP (`autocomplete="one-time-code"` for instant autofill on Android & iPhone).
- **Owner Forgot PIN / Reset**: Available directly on the Sign In screen — sends an SMS OTP to the owner's registered mobile number and lets them set a new PIN without entering the old one (strictly restricted to owner accounts).
- **System-Level Web Push Notifications**: Delivers real OS notification-bar alerts even when the app is closed (Android Chrome & iPhone/iPad iOS 16.4+ Home Screen Web Apps), with Apple APNs-safe VAPID subject (`mailto:notifications@ksrcrm.app` or your `VAPID_SUBJECT`).
- **Unified Android & iPhone Install / Enable Buttons**: The same **Install** and **Enable** buttons work on both platforms (native Chrome prompt on Android; guided Safari **Share → Add to Home Screen** flow on iPhone/iPad, calling `Notification.requestPermission()` directly inside the user tap gesture for iOS Safari).
- **Multiple Image Uploads & Full-Screen Viewer**: Attach up to 10 photos per section on **Enquiries** (create/edit/detail) and **Call Completions** (completion sheet/detail). Client-side auto-compression keeps mobile uploads fast; tapping any thumbnail opens a swipeable full-screen lightbox viewer with Download & Delete.
- **English & हिन्दी Compatibility**: Instant `EN / हिं` toggle on Login, Header, and Settings. Syncs each user's preferred language to the server so **SMS OTPs**, **2-hour reminders**, and **push alerts** also arrive in Hindi.
- **Hidden Phone Numbers + 2-Hour Reminders**: Sales staff never see `customer_phone` inside KSR CRM or any API response — only a **Call Now** button that alerts the owner, stops 2-hour reminders, and redirects via a short-lived server token (`/api/call/:token`) to `tel:`.

---

## Quick Start (Local)

```bash
npm install
npm start
```

Open `http://localhost:3000` and complete **Set Up Owner Account**.

> **Local SMS Test Mode:** If no SMS gateway keys are set in `.env`, the server runs in `console` mode — OTPs are logged to your terminal and shown in an amber dev-preview box (only when `NODE_ENV !== 'production'`).

---

## Configuring Real SMS OTP (Fast2SMS / MSG91 / Twilio / Webhook)

Copy `.env.example` to `.env` and fill in ONE provider:

- **Fast2SMS (India)**: `SMS_PROVIDER=fast2sms` + `FAST2SMS_API_KEY=...`
- **MSG91 (India)**: `SMS_PROVIDER=msg91` + `MSG91_AUTH_KEY=...` + `MSG91_TEMPLATE_ID=...`
- **Twilio (Global / India)**: `SMS_PROVIDER=twilio` + `TWILIO_ACCOUNT_SID=...` + `TWILIO_AUTH_TOKEN=...` + `TWILIO_FROM_NUMBER=...`
- **Custom Webhook**: `SMS_PROVIDER=webhook` + `SMS_WEBHOOK_URL=...`

Set `NODE_ENV=production` in production so dev OTP previews are always disabled.

---

## Real Phone Notification-Bar Push (Android & iPhone)

> **Important:** Mobile browsers **require HTTPS** for Service Workers, Web Push notifications, and Home Screen installation. Over a local `http://` LAN IP, alerts only display inside the open app.

1. Deploy this app to an **HTTPS** host (Render, Railway, Fly.io, or a VPS with Caddy/Nginx SSL).
   - Start command: `npm start`
   - Mount a persistent volume at `data/` (stores both `data/ksr-crm.sqlite` and `data/uploads/`).
   - Set `VAPID_SUBJECT=mailto:your-real-email@yourdomain.com` (never use `.local` — Apple APNs rejects it).
2. **Android**: Open the HTTPS link in **Chrome** → tap **Install** (or **⋮ → Add to Home screen**) → tap **Enable** to receive OS notification-bar alerts even when closed.
3. **iPhone / iPad (iOS 16.4+)**: Open the HTTPS link in **Safari** → tap **Install** (or **Share □↑ → Add to Home Screen → Add**) → launch **KSR CRM** from your Home Screen → tap **Enable** to receive iOS notification-bar alerts even when closed.
