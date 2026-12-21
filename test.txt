# KSR CRM — Sales Enquiry Pipeline (Android-First PWA)

A self-contained, mobile-first Progressive Web App for business owners and sales staff to manage offline customer enquiries, assign leads, trigger calls without exposing customer phone numbers in the app UI/API, and send automatic **2-hour follow-up reminders** until a call is made.

## Key Features

- **Owner Dashboard**: Create customer enquiries (name, phone number, product name, description), assign/reassign to sales staff, filter by status or staff, search pipeline, view call timestamps & completion notes, send manual reminder nudges.
- **Team Management**: Add/manage sales members (name, mobile login, PIN/password), activate/deactivate accounts, reset PINs, share login details via WhatsApp/SMS using Android's native Share sheet.
- **Sales Staff Workspace**:
  - Receives notifications for newly assigned enquiries and **repeating 2-hour reminders** for uncalled leads.
  - **Customer phone number is strictly omitted** from all sales API responses, DOM, and UI. Sales staff only see a **Call Now** button.
  - Tapping **Call Now** logs the call, immediately alerts the business owner (*"Customer Contacted"*), stops automatic reminders for that lead, and triggers a short-lived server redirect (`/api/call/:token`) to `tel:<number>`.
  - **Mark Call Completed** requires call notes (with quick outcome tags) before saving and immediately alerts the owner with those notes.
- **No Play Store Needed**: Installable PWA with custom launcher icons, Service Worker, offline shell, and real **Web Push** notifications (auto-generated VAPID keys).
- **Central SQLite Database**: Stored in `data/ksr-crm.sqlite` using pure-WASM `sql.js` (zero native C++ build tools required).

> **Phone-number privacy note:** Customer phone numbers are never displayed in KSR CRM or returned in any API payload for sales staff. Because `Call Now` launches the Android native dialer via a server-side `302` redirect to `tel:` (zero telephony cost), Android's built-in dialer screen briefly shows the dialed number during the call. For 100% network-level number masking, the `/api/call/:token` redirect can be swapped with a cloud telephony bridge (Exotel/Twilio).

---

## Quick Start (Local)

```bash
npm install
npm start
```

Open `http://localhost:3000` in your browser.
1. On first run, complete the **Set Up Owner Account** screen (you can optionally include sample staff & enquiries to explore immediately; sample staff PIN is `1234`).
2. To change the default 2-hour reminder interval (`120` min), open **Settings** inside the app or set `REMINDER_INTERVAL_MINUTES` in `.env`.

---

## Installing on Android Phones (No Play Store)

1. Host the app on an **HTTPS** URL (required by Android Chrome for **Install App** and **Web Push** notifications).
   - Easy free/low-cost hosts: **Render**, **Railway**, **Fly.io**, or your own VPS with Caddy/Nginx HTTPS.
   - Start command: `npm start`
   - Persistent volume: mount `data/` so `data/ksr-crm.sqlite` persists across restarts.
   - Optional env vars: see `.env.example`.
2. Open the HTTPS URL in **Google Chrome** on each Android phone.
3. Tap **⋮ Menu → Add to Home screen / Install app** (or tap the **Install** banner inside the app).
4. Sign in and tap **Enable** on the notifications banner (allow Chrome notification permission on Android).

---

## Tech Stack

- **Backend**: Node.js + Express + `sql.js` (SQLite persisted to disk) + `bcryptjs` + `jsonwebtoken` + `web-push`
- **Frontend**: Vanilla HTML/CSS/JS installable PWA with Service Worker (`public/sw.js`), Web App Manifest (`public/manifest.json`), and inline SVG iconography.
- **Scheduler**: Background reminder loop (`server/reminders.js`) runs every 60 seconds and notifies assigned staff whenever an uncalled enquiry goes past the configured interval (default **2 hours / 120 minutes**).
