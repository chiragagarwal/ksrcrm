# KSR CRM — Sales Enquiry Pipeline (Android & iPhone PWA)

A self-contained, mobile-first Progressive Web App for business owners and sales staff to manage offline customer enquiries, assign leads, attach multiple photos, trigger click-to-call without showing customer phone numbers in the app, switch between **English & हिन्दी**, and send **system-level Web Push notifications** & **2-hour follow-up reminders** on both **Android** and **iPhone**.

## Key Features

- **Simple PIN Login**: Owner and sales staff sign in directly with their registered Mobile Number + PIN. Owners can manage staff PIN resets from the **Team** tab.
- **System-Level Web Push Notifications**: Delivers real OS notification-bar alerts even when the app is closed (Android Chrome & iPhone/iPad iOS 16.4+ Home Screen Web Apps), with Apple APNs-safe VAPID subject (`mailto:notifications@ksrcrm.app` or your `VAPID_SUBJECT`).
- **Unified Android & iPhone Install / Enable Buttons**: The same **Install** and **Enable** buttons work on both platforms (native Chrome prompt on Android; guided Safari **Share → Add to Home Screen** flow on iPhone/iPad, calling `Notification.requestPermission()` directly inside the user tap gesture for iOS Safari).
- **Multiple Image Uploads & Full-Screen Viewer**: Attach up to 10 photos per section on **Enquiries** (create/edit/detail) and **Call Completions** (completion sheet/detail). Client-side auto-compression keeps mobile uploads fast; tapping any thumbnail opens a swipeable full-screen lightbox viewer with Download & Delete.
- **English & हिन्दी Compatibility**: Instant `EN / हिं` toggle on Login, Header, and Settings. Syncs each user's preferred language to the server so **2-hour reminders** and **push alerts** also arrive in Hindi.
- **Hidden Phone Numbers + 2-Hour Reminders**: Sales staff never see `customer_phone` inside KSR CRM or any API response — only a **Call Now** button that alerts the owner, stops 2-hour reminders, and redirects via a short-lived server token (`/api/call/:token`) to `tel:`.

---

## Quick Start (Local)

```bash
npm install
npm start
```

Open `http://localhost:3000` and complete **Set Up Owner Account**.

---

## Real Phone Notification-Bar Push (Android & iPhone)

> **Important:** Mobile browsers **require HTTPS** for Service Workers, Web Push notifications, and Home Screen installation. Over a local `http://` LAN IP, alerts only display inside the open app.

1. Deploy this app to an **HTTPS** host (Render, Railway, Fly.io, or a VPS with Caddy/Nginx SSL).
   - Start command: `npm start`
   - Mount a persistent volume at `data/` (stores both `data/ksr-crm.sqlite` and `data/uploads/`).
   - Set `VAPID_SUBJECT=mailto:your-real-email@yourdomain.com` (never use `.local` — Apple APNs rejects it).
2. **Android**: Open the HTTPS link in **Chrome** → tap **Install** (or **⋮ → Add to Home screen**) → tap **Enable** to receive OS notification-bar alerts even when closed.
3. **iPhone / iPad (iOS 16.4+)**: Open the HTTPS link in **Safari** → tap **Install** (or **Share □↑ → Add to Home Screen → Add**) → launch **KSR CRM** from your Home Screen → tap **Enable** to receive iOS notification-bar alerts even when closed.
