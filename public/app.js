/* KSR CRM — Installable Mobile-First Sales Enquiry Pipeline PWA */

(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  const state = {
    boot: null,
    user: null,
    settings: { business_name: 'KSR CRM', reminder_interval_minutes: 120 },
    vapidPublicKey: null,
    pushSubscribed: false,
    pushPermission: typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
    installPrompt: null,
    isStandalone:
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true,
    activeTab: null, // Owner: pipeline | create | team | alerts; Sales: leads | completed | alerts
    filterStatus: 'all',
    filterStaff: '',
    searchQuery: '',
    meta: {
      counts: { total: 0, pending: 0, contacted: 0, completed: 0, unassigned: 0, overdue: 0 },
      products: [],
      reminder_interval_minutes: 120,
    },
    enquiries: [],
    staff: [],
    notifications: [],
    unreadCount: 0,
    pollTimer: null,
    pendingDeepLinkId: null,
    lastKnownNotifId: null,
  };

  const appEl = document.getElementById('app');
  const sheetRoot = document.getElementById('sheet-root');
  const toastRoot = document.getElementById('toast-root');

  // Crisp Lucide-style SVG icons
  const ICONS = {
    phone: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`,
    lock: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    check: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    checkCircle: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
    plus: `<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
    bell: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`,
    bellRing: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/><path d="M2 8c0-2.2.7-4.3 2-6"/><path d="M22 8a10 10 0 0 0-2-6"/></svg>`,
    users: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    pipeline: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="13" y2="16"/></svg>`,
    search: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
    settings: `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
    close: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
    clock: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
    user: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
    box: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>`,
    download: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
    share: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>`,
    refresh: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
    alert: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
    inbox: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`,
    copy: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  };

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    toastRoot.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 3200);
  }

  function timeAgo(iso) {
    if (!iso) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    if (diffSec < 60) return 'just now';
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  function formatCountdown(nextIso) {
    if (!nextIso) return '';
    const diffMs = Date.parse(nextIso) - Date.now();
    if (diffMs <= 0) return 'reminder due';
    const mins = Math.ceil(diffMs / 60000);
    if (mins < 60) return `reminder in ${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `reminder in ${h}h ${m}m` : `reminder in ${h}h`;
  }

  function formatIntervalLabel(minutes) {
    const m = Number(minutes || 120);
    if (m % 60 === 0) {
      const h = m / 60;
      return h === 1 ? '1 hour' : `${h} hours`;
    }
    return `${m} min`;
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  async function api(path, options = {}) {
    const opts = {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    };
    if (opts.body && typeof opts.body !== 'string') {
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, opts);
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ---------------------------------------------------------------------------
  // Service Worker & Web Push
  // ---------------------------------------------------------------------------
  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return null;
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'NAVIGATE' && event.data.url) {
          handleUrlDeepLink(event.data.url);
        }
      });
      return reg;
    } catch (err) {
      console.warn('SW registration failed:', err);
      return null;
    }
  }

  async function checkPushState() {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      state.pushPermission = 'unsupported';
      state.pushSubscribed = false;
      return;
    }
    state.pushPermission = Notification.permission;
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      state.pushSubscribed = Boolean(sub);
    } catch (_) {
      state.pushSubscribed = false;
    }
  }

  async function enablePushNotifications({ silent = false } = {}) {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      if (!silent) showToast('Push alerts require Chrome on Android (HTTPS or localhost).', 'error');
      return false;
    }
    try {
      const perm = await Notification.requestPermission();
      state.pushPermission = perm;
      if (perm !== 'granted') {
        if (!silent) showToast('Notification permission denied in browser settings.', 'error');
        render();
        return false;
      }
      if (!state.vapidPublicKey) {
        const boot = await api('/api/bootstrap');
        state.vapidPublicKey = boot.vapid_public_key;
      }
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(state.vapidPublicKey),
        });
      }
      await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
      state.pushSubscribed = true;
      if (!silent) showToast('Real-time alerts enabled on this phone!', 'success');
      render();
      return true;
    } catch (err) {
      if (!silent) showToast(`Could not enable alerts: ${err.message}`, 'error');
      return false;
    }
  }

  async function sendTestPush() {
    try {
      if (!state.pushSubscribed) {
        const ok = await enablePushNotifications();
        if (!ok) return;
      }
      const res = await api('/api/push/test', { method: 'POST' });
      if (res.sent > 0) {
        showToast('Test notification sent! Check your status bar.', 'success');
      } else {
        showToast('Alert registered. Allow Chrome notifications on Android to see banners.', 'info');
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // Install prompt listener for Android Chrome
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    if (state.user) render();
  });

  window.addEventListener('appinstalled', () => {
    state.installPrompt = null;
    state.isStandalone = true;
    showToast('KSR CRM installed to your home screen!', 'success');
    if (state.user) render();
  });

  async function triggerInstall() {
    if (state.installPrompt) {
      state.installPrompt.prompt();
      const { outcome } = await state.installPrompt.userChoice;
      if (outcome === 'accepted') {
        state.installPrompt = null;
      }
      render();
      return;
    }
    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Install on Android</h3>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div class="detail-block">
        <div class="detail-label">Install without Play Store</div>
        <ol style="margin:8px 0 0 18px;padding:0;font-size:14px;color:var(--slate-700);line-height:1.65;">
          <li>Open this page in <strong>Google Chrome</strong> on your Android phone.</li>
          <li>Tap the <strong>⋮ Menu</strong> button in the top-right corner.</li>
          <li>Tap <strong>Add to Home screen</strong> or <strong>Install app</strong>.</li>
          <li>Confirm — KSR CRM launches full-screen just like a native app!</li>
        </ol>
      </div>
      <button class="btn btn-primary btn-block" data-close-sheet>Got it</button>
    `);
  }

  // ---------------------------------------------------------------------------
  // Bottom Sheet Helpers
  // ---------------------------------------------------------------------------
  function openSheet(html) {
    sheetRoot.innerHTML = `
      <div class="sheet-backdrop" data-close-sheet></div>
      <div class="sheet-panel" role="dialog" aria-modal="true">${html}</div>
    `;
    sheetRoot.classList.remove('hidden');
    sheetRoot.setAttribute('aria-hidden', 'false');
    sheetRoot.querySelectorAll('[data-close-sheet]').forEach((el) => {
      el.addEventListener('click', closeSheet);
    });
  }

  function closeSheet() {
    sheetRoot.classList.add('hidden');
    sheetRoot.setAttribute('aria-hidden', 'true');
    sheetRoot.innerHTML = '';
  }

  // ---------------------------------------------------------------------------
  // Data Loading & Sync
  // ---------------------------------------------------------------------------
  async function loadAllData({ quiet = false } = {}) {
    if (!state.user) return;
    try {
      const params = new URLSearchParams();
      if (state.user.role === 'owner') {
        if (state.filterStatus !== 'all') params.set('status', state.filterStatus);
        if (state.filterStaff) params.set('assigned_to', state.filterStaff);
      } else {
        if (state.activeTab === 'completed') params.set('status', 'completed');
        else params.set('status', 'active');
      }
      if (state.searchQuery.trim()) {
        params.set('search', state.searchQuery.trim());
      }

      const reqs = [
        api('/api/enquiries/meta'),
        api(`/api/enquiries?${params.toString()}`),
        api('/api/notifications'),
      ];
      if (state.user.role === 'owner') {
        reqs.push(api('/api/staff'));
      }

      const results = await Promise.all(reqs);
      state.meta = results[0];
      state.enquiries = results[1];
      const notifData = results[2];
      const prevId = state.lastKnownNotifId;
      state.notifications = notifData.items || [];
      state.unreadCount = notifData.unread_count || 0;

      if (state.notifications.length > 0) {
        const newest = state.notifications[0];
        if (prevId !== null && newest.id > prevId && !newest.is_read) {
          showToast(`${newest.title}: ${newest.body}`, newest.type === 'reminder' ? 'error' : 'success');
        }
        state.lastKnownNotifId = newest.id;
      } else if (prevId === null) {
        state.lastKnownNotifId = 0;
      }

      if (state.user.role === 'owner') {
        state.staff = results[3];
      }

      if (!quiet) render();
      else updateUnreadBadgesOnly();
    } catch (err) {
      if (err.status === 401) {
        stopPolling();
        state.user = null;
        render();
        return;
      }
      if (!quiet) showToast(err.message, 'error');
    }
  }

  function updateUnreadBadgesOnly() {
    render();
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && sheetRoot.classList.contains('hidden')) {
        // Avoid re-rendering while user is actively typing in a form tab
        if (state.activeTab === 'create') {
          api('/api/notifications')
            .then((n) => {
              state.unreadCount = n.unread_count || 0;
              state.notifications = n.items || [];
              const badge = document.querySelector('[data-alerts-badge]');
              if (badge) {
                badge.textContent = state.unreadCount > 99 ? '99+' : String(state.unreadCount);
                badge.classList.toggle('hidden', state.unreadCount === 0);
              }
            })
            .catch(() => {});
          return;
        }
        loadAllData({ quiet: true });
      }
    }, 15000);
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.user) {
      loadAllData({ quiet: false });
    }
  });

  function handleUrlDeepLink(urlStr) {
    try {
      const url = new URL(urlStr, window.location.origin);
      const eqId = url.searchParams.get('enquiry');
      if (eqId) {
        const parsed = parseInt(eqId, 10);
        if (!Number.isNaN(parsed)) {
          if (state.user) {
            openEnquiryDetail(parsed);
          } else {
            state.pendingDeepLinkId = parsed;
          }
        }
      }
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------
  async function boot() {
    registerServiceWorker();
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('enquiry')) {
      state.pendingDeepLinkId = parseInt(urlParams.get('enquiry'), 10);
    }

    try {
      state.boot = await api('/api/bootstrap');
      state.settings = state.boot.settings || state.settings;
      state.vapidPublicKey = state.boot.vapid_public_key;

      if (!state.boot.needs_setup) {
        try {
          const me = await api('/api/auth/me');
          state.user = me.user;
          state.settings = me.settings || state.settings;
          state.vapidPublicKey = me.vapid_public_key || state.vapidPublicKey;
          state.unreadCount = me.unread_notifications || 0;
          state.activeTab = state.user.role === 'owner' ? 'pipeline' : 'leads';
          await checkPushState();
          await loadAllData();
          startPolling();
          if (state.pendingDeepLinkId) {
            const id = state.pendingDeepLinkId;
            state.pendingDeepLinkId = null;
            openEnquiryDetail(id);
          }
          return;
        } catch (_) {
          state.user = null;
        }
      }
    } catch (err) {
      showToast('Unable to reach server. Please refresh.', 'error');
    }

    render();
  }

  // ---------------------------------------------------------------------------
  // Core Actions
  // ---------------------------------------------------------------------------
  async function handleCallNow(enquiryId, btnEl = null) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.dataset.prevHtml = btnEl.innerHTML;
      btnEl.textContent = 'Connecting…';
    }
    try {
      const res = await api(`/api/enquiries/${enquiryId}/call`, { method: 'POST' });
      // Optimistically update local enquiry list
      const idx = state.enquiries.findIndex((e) => e.id === enquiryId);
      if (idx !== -1 && res.enquiry) {
        state.enquiries[idx] = res.enquiry;
      }
      showToast('Owner notified • Opening dialer…', 'success');

      // Navigate via opaque short-lived server redirect (no phone number in DOM/JSON)
      const a = document.createElement('a');
      a.href = res.redirect_url;
      a.rel = 'noreferrer noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();

      setTimeout(() => {
        loadAllData({ quiet: false });
      }, 600);
    } catch (err) {
      showToast(err.message, 'error');
      if (btnEl && btnEl.dataset.prevHtml) {
        btnEl.disabled = false;
        btnEl.innerHTML = btnEl.dataset.prevHtml;
      }
    }
  }

  function openCompleteSheet(enquiry) {
    const quickTags = [
      'Interested',
      'Follow-up Requested',
      'Quote Sent',
      'Site Visit Scheduled',
      'Not Interested',
      'No Answer / Switched Off',
    ];
    const notCalledWarning =
      enquiry.call_count === 0
        ? `<div class="banner banner-amber" style="margin-bottom:12px;">
             <div class="banner-content">${ICONS.alert}<span>You haven't tapped <strong>Call Now</strong> yet for this enquiry. Consider calling first so the owner is alerted.</span></div>
           </div>`
        : '';

    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <h3 class="sheet-title">Complete Call</h3>
          <div style="font-size:13px;color:var(--slate-500);margin-top:2px;">${esc(enquiry.customer_name)} • ${esc(enquiry.product_name)}</div>
        </div>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      ${notCalledWarning}
      <div id="complete-error" class="form-error hidden"></div>
      <form id="complete-form">
        <div class="field">
          <label>Quick Outcome Tag</label>
          <div class="quick-chips">
            ${quickTags
              .map(
                (tag) =>
                  `<button type="button" class="quick-chip" data-quick-note="${esc(tag)}">${esc(tag)}</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="field">
          <label for="completion-notes">Call Notes * <span style="font-weight:400;color:var(--slate-500);">(required)</span></label>
          <textarea id="completion-notes" name="notes" placeholder="Summarize customer requirement, budget, next steps, or callback time…" required></textarea>
          <div class="field-help">These notes will be sent directly to the business owner.</div>
        </div>
        <div class="button-row">
          <button type="button" class="btn btn-secondary" data-close-sheet>Cancel</button>
          <button type="submit" class="btn btn-emerald" id="complete-submit-btn">${ICONS.check} Mark Complete</button>
        </div>
      </form>
    `);

    const notesEl = sheetRoot.querySelector('#completion-notes');
    sheetRoot.querySelectorAll('[data-quick-note]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const tag = chip.dataset.quickNote;
        const cur = notesEl.value.trim();
        if (!cur) notesEl.value = `${tag} — `;
        else if (!cur.includes(tag)) notesEl.value = `${tag} — ${cur}`;
        notesEl.focus();
      });
    });

    sheetRoot.querySelector('#complete-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = sheetRoot.querySelector('#complete-error');
      const submitBtn = sheetRoot.querySelector('#complete-submit-btn');
      const notes = notesEl.value.trim();
      if (notes.length < 3) {
        errBox.textContent = 'Please add brief call notes before marking complete.';
        errBox.classList.remove('hidden');
        return;
      }
      errBox.classList.add('hidden');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Saving…';
      try {
        await api(`/api/enquiries/${enquiry.id}/complete`, {
          method: 'POST',
          body: { notes },
        });
        closeSheet();
        showToast('Enquiry marked completed & owner notified!', 'success');
        await loadAllData();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
        submitBtn.disabled = false;
        submitBtn.innerHTML = `${ICONS.check} Mark Complete`;
      }
    });
  }

  async function openEnquiryDetail(id) {
    try {
      const enquiry = await api(`/api/enquiries/${id}`);
      const isOwner = state.user.role === 'owner';
      const isOverdue = enquiry.status === 'pending' && enquiry.reminder_count > 0;
      const statusClass = isOverdue ? 'overdue' : enquiry.status;
      const statusLabel = isOverdue
        ? `Overdue (${enquiry.reminder_count}x)`
        : enquiry.status === 'pending'
        ? 'Awaiting Call'
        : enquiry.status === 'contacted'
        ? 'Contacted'
        : 'Completed';

      const staffOptions = isOwner
        ? state.staff
            .filter((s) => s.is_active || s.id === enquiry.assigned_to)
            .map(
              (s) =>
                `<option value="${s.id}" ${s.id === enquiry.assigned_to ? 'selected' : ''}>${esc(s.name)}${s.is_active ? '' : ' (Inactive)'}</option>`
            )
            .join('')
        : '';

      const callLogsHtml =
        enquiry.call_logs && enquiry.call_logs.length > 0
          ? `<div class="call-timeline">
              ${enquiry.call_logs
                .map(
                  (c) => `
                  <div class="timeline-item">
                    <span class="timeline-dot"></span>
                    <span><strong>${esc(c.staff_name || 'Staff')}</strong> called • ${esc(formatDateTime(c.called_at))}</span>
                  </div>`
                )
                .join('')}
            </div>`
          : `<div style="font-size:13px;color:var(--slate-500);">No calls logged yet.</div>`;

      openSheet(`
        <div class="sheet-handle"></div>
        <div class="sheet-header">
          <div style="min-width:0;">
            <div style="margin-bottom:5px;"><span class="status-pill ${statusClass}">${esc(statusLabel)}</span></div>
            <h3 class="sheet-title">${esc(enquiry.customer_name)}</h3>
            <div class="card-product">${ICONS.box} ${esc(enquiry.product_name)}</div>
          </div>
          <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
        </div>

        ${
          isOwner
            ? `<div class="detail-block">
                <div class="detail-label">Customer Phone (Owner Only)</div>
                <div class="detail-phone-row">
                  <strong style="font-size:17px;font-variant-numeric:tabular-nums;">${esc(enquiry.customer_phone)}</strong>
                  <div style="display:flex;gap:6px;">
                    <button class="btn btn-secondary btn-sm" id="copy-owner-phone">${ICONS.copy} Copy</button>
                    <a class="btn btn-emerald btn-sm" href="tel:${esc(enquiry.customer_phone)}" style="text-decoration:none;">${ICONS.phone} Call</a>
                  </div>
                </div>
              </div>`
            : `<div class="detail-block" style="display:flex;align-items:center;gap:8px;color:var(--slate-600);font-size:13.5px;">
                ${ICONS.lock} <span>Customer phone number is protected. Tap <strong>Call Now</strong> below to place the call.</span>
              </div>`
        }

        <div class="detail-block">
          <div class="detail-label">Enquiry Description</div>
          <div class="detail-value">${enquiry.description ? esc(enquiry.description) : '<span style="color:var(--slate-400);">No description added.</span>'}</div>
        </div>

        ${
          enquiry.completion_notes
            ? `<div class="detail-block" style="background:var(--emerald-50);border-color:#a7f3d0;">
                <div class="detail-label" style="color:var(--emerald-700);">Completion Notes • ${esc(formatDateTime(enquiry.completed_at))}</div>
                <div class="detail-value" style="color:var(--emerald-700);">${esc(enquiry.completion_notes)}</div>
              </div>`
            : ''
        }

        ${
          isOwner
            ? `<div class="detail-block">
                <div class="detail-label">Assigned Sales Member</div>
                <div style="display:flex;gap:8px;margin-top:6px;">
                  <select id="detail-reassign-select" style="flex:1;height:40px;border-radius:10px;border:1.5px solid var(--slate-200);padding:0 10px;background:#fff;">
                    <option value="">Unassigned</option>
                    ${staffOptions}
                  </select>
                  <button class="btn btn-primary btn-sm" id="detail-reassign-btn">Save</button>
                </div>
                ${
                  enquiry.status === 'pending' && enquiry.assigned_to && enquiry.next_reminder_at
                    ? `<div class="field-help" style="margin-top:7px;">${ICONS.clock} Auto-reminder every ${esc(formatIntervalLabel(state.settings.reminder_interval_minutes))} • Next ${esc(formatCountdown(enquiry.next_reminder_at))}</div>`
                    : ''
                }
              </div>`
            : ''
        }

        <div class="detail-block">
          <div class="detail-label">Call Activity (${enquiry.call_count})</div>
          ${callLogsHtml}
        </div>

        <div class="button-stack" style="margin-top:14px;">
          ${
            !isOwner && enquiry.status !== 'completed'
              ? `<button class="btn btn-call btn-block" id="detail-call-btn">${ICONS.phone} ${enquiry.call_count > 0 ? 'Call Customer Again' : 'Call Now'}</button>
                 <button class="btn btn-primary btn-block" id="detail-complete-btn">${ICONS.checkCircle} Mark Call Completed & Add Notes</button>`
              : ''
          }
          ${
            isOwner && enquiry.status !== 'completed' && enquiry.assigned_to
              ? `<button class="btn btn-amber btn-block" id="detail-remind-btn">${ICONS.bellRing} Send Reminder Nudge Now</button>`
              : ''
          }
          ${
            isOwner
              ? `<div class="button-row">
                   <button class="btn btn-secondary" id="detail-edit-btn">Edit Enquiry</button>
                   <button class="btn btn-danger-soft" id="detail-delete-btn">Delete</button>
                 </div>`
              : ''
          }
        </div>
      `);

      const callBtn = sheetRoot.querySelector('#detail-call-btn');
      if (callBtn) {
        callBtn.addEventListener('click', () => {
          closeSheet();
          handleCallNow(enquiry.id);
        });
      }

      const compBtn = sheetRoot.querySelector('#detail-complete-btn');
      if (compBtn) {
        compBtn.addEventListener('click', () => openCompleteSheet(enquiry));
      }

      const copyBtn = sheetRoot.querySelector('#copy-owner-phone');
      if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(enquiry.customer_phone);
            showToast('Phone number copied!', 'success');
          } catch (_) {
            showToast(enquiry.customer_phone, 'info');
          }
        });
      }

      const reassignBtn = sheetRoot.querySelector('#detail-reassign-btn');
      if (reassignBtn) {
        reassignBtn.addEventListener('click', async () => {
          const val = sheetRoot.querySelector('#detail-reassign-select').value;
          reassignBtn.disabled = true;
          try {
            await api(`/api/enquiries/${enquiry.id}`, {
              method: 'PATCH',
              body: { assigned_to: val === '' ? null : parseInt(val, 10) },
            });
            showToast(val ? 'Assignment updated & staff notified!' : 'Marked unassigned', 'success');
            closeSheet();
            await loadAllData();
          } catch (err) {
            showToast(err.message, 'error');
            reassignBtn.disabled = false;
          }
        });
      }

      const remindBtn = sheetRoot.querySelector('#detail-remind-btn');
      if (remindBtn) {
        remindBtn.addEventListener('click', async () => {
          remindBtn.disabled = true;
          try {
            await api(`/api/enquiries/${enquiry.id}/remind`, { method: 'POST' });
            showToast('Reminder sent to sales member!', 'success');
            await loadAllData();
            openEnquiryDetail(enquiry.id);
          } catch (err) {
            showToast(err.message, 'error');
            remindBtn.disabled = false;
          }
        });
      }

      const editBtn = sheetRoot.querySelector('#detail-edit-btn');
      if (editBtn) {
        editBtn.addEventListener('click', () => openEditEnquirySheet(enquiry));
      }

      const delBtn = sheetRoot.querySelector('#detail-delete-btn');
      if (delBtn) {
        delBtn.addEventListener('click', async () => {
          if (!window.confirm(`Delete enquiry for ${enquiry.customer_name}?`)) return;
          try {
            await api(`/api/enquiries/${enquiry.id}`, { method: 'DELETE' });
            showToast('Enquiry deleted', 'success');
            closeSheet();
            await loadAllData();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function openEditEnquirySheet(enquiry) {
    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Edit Enquiry</h3>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div id="edit-eq-error" class="form-error hidden"></div>
      <form id="edit-eq-form">
        <div class="field">
          <label>Customer Name *</label>
          <input name="customer_name" required value="${esc(enquiry.customer_name)}" />
        </div>
        <div class="field">
          <label>Customer Phone Number *</label>
          <input name="customer_phone" type="tel" required value="${esc(enquiry.customer_phone)}" />
        </div>
        <div class="field">
          <label>Product Name *</label>
          <input name="product_name" required value="${esc(enquiry.product_name)}" />
        </div>
        <div class="field">
          <label>Enquiry Description</label>
          <textarea name="description">${esc(enquiry.description)}</textarea>
        </div>
        <div class="button-row">
          <button type="button" class="btn btn-secondary" data-close-sheet>Cancel</button>
          <button type="submit" class="btn btn-primary">Save Changes</button>
        </div>
      </form>
    `);

    sheetRoot.querySelector('#edit-eq-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errBox = sheetRoot.querySelector('#edit-eq-error');
      try {
        await api(`/api/enquiries/${enquiry.id}`, {
          method: 'PATCH',
          body: {
            customer_name: fd.get('customer_name'),
            customer_phone: fd.get('customer_phone'),
            product_name: fd.get('product_name'),
            description: fd.get('description'),
          },
        });
        showToast('Enquiry updated!', 'success');
        closeSheet();
        await loadAllData();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });
  }

  function openAddStaffSheet() {
    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Add Sales Member</h3>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div id="add-staff-error" class="form-error hidden"></div>
      <form id="add-staff-form">
        <div class="field">
          <label>Full Name *</label>
          <input name="name" placeholder="e.g. Rohan Deshmukh" required />
        </div>
        <div class="field">
          <label>Mobile Number (Login ID) *</label>
          <input name="phone" type="tel" inputmode="tel" placeholder="e.g. 9876543210" required />
        </div>
        <div class="field">
          <label>Initial PIN / Password *</label>
          <input name="password" type="text" placeholder="At least 4 digits/chars (e.g. 1234)" required minlength="4" />
          <div class="field-help">Share this mobile number and PIN with your sales member so they can sign in on their Android phone.</div>
        </div>
        <button type="submit" class="btn btn-emerald btn-block">Add Member</button>
      </form>
    `);

    sheetRoot.querySelector('#add-staff-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errBox = sheetRoot.querySelector('#add-staff-error');
      const phone = fd.get('phone');
      const password = fd.get('password');
      const name = fd.get('name');
      try {
        await api('/api/staff', {
          method: 'POST',
          body: { name, phone, password },
        });
        await loadAllData();
        showShareCredentialsSheet({ name, phone, password });
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });
  }

  function showShareCredentialsSheet({ name, phone, password }) {
    const appUrl = window.location.origin;
    const text = `Hi ${name}, you've been added to ${state.settings.business_name}.\n\nOpen: ${appUrl}\nPhone: ${phone}\nPIN: ${password}\n\nTip: Tap Chrome menu ⋮ → Add to Home screen to install as an app and allow notifications.`;

    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Member Added!</h3>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div class="detail-block" style="background:var(--emerald-50);border-color:#a7f3d0;">
        <div class="detail-label" style="color:var(--emerald-700);">Share Login Details</div>
        <div class="detail-value" style="font-size:13.5px;">${esc(text)}</div>
      </div>
      <div class="button-row">
        <button class="btn btn-secondary" id="copy-cred-btn">${ICONS.copy} Copy</button>
        <button class="btn btn-emerald" id="share-cred-btn">${ICONS.share} Share</button>
      </div>
    `);

    sheetRoot.querySelector('#copy-cred-btn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        showToast('Invite copied! Paste into WhatsApp or SMS.', 'success');
      } catch (_) {
        showToast('Long-press text above to copy.', 'info');
      }
    });
    sheetRoot.querySelector('#share-cred-btn').addEventListener('click', async () => {
      if (navigator.share) {
        try {
          await navigator.share({ title: `${state.settings.business_name} Login`, text });
          return;
        } catch (_) {}
      }
      try {
        await navigator.clipboard.writeText(text);
        showToast('Invite copied! Paste into WhatsApp or SMS.', 'success');
      } catch (_) {}
    });
  }

  function openEditStaffSheet(member) {
    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">Manage ${esc(member.name)}</h3>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div id="edit-staff-error" class="form-error hidden"></div>
      <form id="edit-staff-form">
        <div class="field">
          <label>Name</label>
          <input name="name" value="${esc(member.name)}" required />
        </div>
        <div class="field">
          <label>Mobile Number</label>
          <input name="phone" type="tel" value="${esc(member.phone)}" required />
        </div>
        <div class="field">
          <label>Reset PIN / Password <span style="font-weight:400;color:var(--slate-500);">(leave blank to keep)</span></label>
          <input name="password" type="text" placeholder="Enter new PIN (min 4 chars)" />
        </div>
        <div class="button-stack">
          <button type="submit" class="btn btn-primary btn-block">Save Changes</button>
          <button type="button" class="btn ${member.is_active ? 'btn-danger-soft' : 'btn-emerald'} btn-block" id="toggle-staff-active">
            ${member.is_active ? 'Deactivate Member' : 'Reactivate Member'}
          </button>
        </div>
      </form>
    `);

    sheetRoot.querySelector('#edit-staff-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errBox = sheetRoot.querySelector('#edit-staff-error');
      const body = { name: fd.get('name'), phone: fd.get('phone') };
      const pw = String(fd.get('password') || '').trim();
      if (pw) body.password = pw;
      try {
        await api(`/api/staff/${member.id}`, { method: 'PATCH', body });
        showToast('Member updated!', 'success');
        closeSheet();
        await loadAllData();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });

    sheetRoot.querySelector('#toggle-staff-active').addEventListener('click', async () => {
      try {
        await api(`/api/staff/${member.id}`, {
          method: 'PATCH',
          body: { is_active: !member.is_active },
        });
        showToast(member.is_active ? 'Member deactivated' : 'Member reactivated', 'success');
        closeSheet();
        await loadAllData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function openSettingsSheet() {
    const isOwner = state.user.role === 'owner';
    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <h3 class="sheet-title">Settings</h3>
          <div style="font-size:13px;color:var(--slate-500);">${esc(state.user.name)} • ${isOwner ? 'Business Owner' : 'Sales Staff'}</div>
        </div>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>

      <div class="detail-block">
        <div class="detail-label">Phone Notifications & App</div>
        <div class="setting-row">
          <div>
            <div style="font-weight:700;font-size:14px;">Push Notifications</div>
            <div style="font-size:12px;color:var(--slate-500);">${state.pushSubscribed ? 'Active on this device' : 'Not yet enabled on this device'}</div>
          </div>
          <button class="btn ${state.pushSubscribed ? 'btn-secondary' : 'btn-emerald'} btn-sm" id="set-push-btn">
            ${state.pushSubscribed ? 'Send Test' : 'Enable'}
          </button>
        </div>
        <div class="setting-row">
          <div>
            <div style="font-weight:700;font-size:14px;">Install Android App</div>
            <div style="font-size:12px;color:var(--slate-500);">${state.isStandalone ? 'Already installed on home screen' : 'No Play Store needed'}</div>
          </div>
          <button class="btn btn-secondary btn-sm" id="set-install-btn">${state.isStandalone ? 'Guide' : 'Install'}</button>
        </div>
      </div>

      ${
        isOwner
          ? `<form id="owner-settings-form" class="detail-block">
              <div class="detail-label">Pipeline Configuration</div>
              <div class="field" style="margin-top:8px;">
                <label>Business / App Name</label>
                <input name="business_name" value="${esc(state.settings.business_name)}" required />
              </div>
              <div class="field">
                <label>Auto-Reminder Interval (minutes)</label>
                <input name="reminder_interval_minutes" type="number" min="1" max="10080" value="${esc(state.settings.reminder_interval_minutes)}" required />
                <div class="field-help">Default is <strong>120 minutes (2 hours)</strong>. Reminders stop automatically once the salesperson taps Call Now.</div>
              </div>
              <button type="submit" class="btn btn-primary btn-block btn-sm">Save Settings</button>
            </form>
            <div class="info-note">
              <strong>Call privacy note:</strong> Sales staff never see the customer's phone number inside KSR CRM or API responses. Tapping <em>Call Now</em> uses a short-lived server redirect to launch the Android dialer at zero telephony cost (note that Android's native dialer briefly displays the dialed number during the call).
            </div>
            <div class="button-row" style="margin-bottom:12px;">
              <button class="btn btn-secondary btn-sm" id="set-run-reminders">Check Due Reminders</button>
              <button class="btn btn-secondary btn-sm" id="set-load-sample">Load Sample Data</button>
            </div>`
          : ''
      }

      <div class="button-row">
        <button class="btn btn-secondary" id="set-change-pin">Change PIN</button>
        <button class="btn btn-danger-soft" id="set-logout-btn">Sign Out</button>
      </div>
    `);

    sheetRoot.querySelector('#set-push-btn').addEventListener('click', () => {
      if (state.pushSubscribed) sendTestPush();
      else enablePushNotifications();
    });

    sheetRoot.querySelector('#set-install-btn').addEventListener('click', () => triggerInstall());

    const ownerForm = sheetRoot.querySelector('#owner-settings-form');
    if (ownerForm) {
      ownerForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(ownerForm);
        try {
          state.settings = await api('/api/settings', {
            method: 'PATCH',
            body: {
              business_name: fd.get('business_name'),
              reminder_interval_minutes: parseInt(fd.get('reminder_interval_minutes'), 10),
            },
          });
          showToast('Settings saved!', 'success');
          closeSheet();
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      sheetRoot.querySelector('#set-run-reminders').addEventListener('click', async () => {
        try {
          const res = await api('/api/reminders/run', { method: 'POST' });
          showToast(
            res.reminded > 0
              ? `Sent ${res.reminded} reminder(s)!`
              : 'No uncalled enquiries are overdue right now.',
            'info'
          );
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      sheetRoot.querySelector('#set-load-sample').addEventListener('click', async () => {
        try {
          const res = await api('/api/settings/load-sample', { method: 'POST' });
          showToast(
            res.seeded_enquiries > 0
              ? `Added ${res.seeded_enquiries} sample enquiries & demo staff (PIN: 1234)!`
              : 'Sample data already exists or pipeline is not empty.',
            'success'
          );
          closeSheet();
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    sheetRoot.querySelector('#set-change-pin').addEventListener('click', () => {
      openSheet(`
        <div class="sheet-handle"></div>
        <div class="sheet-header">
          <h3 class="sheet-title">Change PIN / Password</h3>
          <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
        </div>
        <div id="pin-err" class="form-error hidden"></div>
        <form id="change-pin-form">
          <div class="field">
            <label>Current PIN / Password</label>
            <input name="current_password" type="password" required />
          </div>
          <div class="field">
            <label>New PIN / Password (min 4 chars)</label>
            <input name="new_password" type="password" minlength="4" required />
          </div>
          <button type="submit" class="btn btn-primary btn-block">Update PIN</button>
        </form>
      `);
      sheetRoot.querySelector('#change-pin-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const errBox = sheetRoot.querySelector('#pin-err');
        try {
          await api('/api/auth/change-password', {
            method: 'POST',
            body: {
              current_password: fd.get('current_password'),
              new_password: fd.get('new_password'),
            },
          });
          showToast('PIN updated successfully!', 'success');
          closeSheet();
        } catch (err) {
          errBox.textContent = err.message;
          errBox.classList.remove('hidden');
        }
      });
    });

    sheetRoot.querySelector('#set-logout-btn').addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      stopPolling();
      closeSheet();
      state.user = null;
      state.enquiries = [];
      state.staff = [];
      state.notifications = [];
      state.unreadCount = 0;
      state.lastKnownNotifId = null;
      render();
    });
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  function render() {
    if (!state.user) {
      if (state.boot && state.boot.needs_setup) {
        renderSetupScreen();
      } else {
        renderLoginScreen();
      }
      return;
    }

    document.title = state.settings.business_name || 'KSR CRM';
    const isOwner = state.user.role === 'owner';

    const headerHtml = `
      <header class="app-header">
        <div class="header-left">
          <div class="brand-badge sm">${esc((state.settings.business_name || 'K').charAt(0).toUpperCase())}</div>
          <div class="header-titles">
            <h1 class="header-title">${esc(state.settings.business_name || 'KSR CRM')}</h1>
            <div class="header-role">
              <span class="role-dot"></span>
              <span>${esc(state.user.name)} • ${isOwner ? 'Owner' : 'Sales'}</span>
            </div>
          </div>
        </div>
        <div class="header-actions">
          <button class="icon-btn ${state.pushSubscribed ? 'push-on' : 'push-off'}" id="hdr-push-btn" title="${state.pushSubscribed ? 'Notifications active' : 'Enable notifications'}">
            ${state.pushSubscribed ? ICONS.bell : ICONS.bellRing}
          </button>
          <button class="icon-btn" id="hdr-refresh-btn" title="Refresh">${ICONS.refresh}</button>
          <button class="icon-btn" id="hdr-settings-btn" title="Settings">${ICONS.settings}</button>
        </div>
      </header>
    `;

    let bodyHtml = '';
    if (!state.pushSubscribed && state.pushPermission !== 'unsupported') {
      bodyHtml += `
        <div class="banner banner-amber">
          <div class="banner-content">
            ${ICONS.bellRing}
            <span>${isOwner ? 'Enable alerts to know instantly when staff call customers.' : 'Enable alerts for new enquiries & 2-hour reminders.'}</span>
          </div>
          <button class="banner-btn" id="banner-enable-push">Enable</button>
        </div>
      `;
    } else if (state.installPrompt && !state.isStandalone) {
      bodyHtml += `
        <div class="banner banner-slate">
          <div class="banner-content">
            ${ICONS.download}
            <span>Install ${esc(state.settings.business_name)} on your Android home screen.</span>
          </div>
          <button class="banner-btn" id="banner-install-app">Install</button>
        </div>
      `;
    }

    if (isOwner) {
      if (state.activeTab === 'create') bodyHtml += renderCreateEnquiryTab();
      else if (state.activeTab === 'team') bodyHtml += renderTeamTab();
      else if (state.activeTab === 'alerts') bodyHtml += renderAlertsTab();
      else bodyHtml += renderOwnerPipelineTab();
    } else {
      if (state.activeTab === 'completed') bodyHtml += renderSalesLeadsTab(true);
      else if (state.activeTab === 'alerts') bodyHtml += renderAlertsTab();
      else bodyHtml += renderSalesLeadsTab(false);
    }

    const navHtml = isOwner ? renderOwnerBottomNav() : renderSalesBottomNav();

    appEl.innerHTML = `${headerHtml}<main class="main-content">${bodyHtml}</main>${navHtml}`;
    bindAppEvents();
  }

  function renderSetupScreen() {
    appEl.innerHTML = `
      <div class="auth-page">
        <div class="auth-hero">
          <div class="brand-badge">K</div>
          <h1>Welcome to KSR CRM</h1>
          <p>Create your business owner account to manage offline enquiries, assign sales staff, and track follow-up calls right from Android.</p>
        </div>
        <div class="auth-card">
          <h2>Set Up Owner Account</h2>
          <p class="auth-subtitle">This takes 20 seconds. You can add sales staff right after.</p>
          <div id="setup-error" class="form-error hidden"></div>
          <form id="setup-form">
            <div class="field">
              <label for="setup-biz">Business Name</label>
              <input id="setup-biz" name="business_name" value="KSR CRM" placeholder="e.g. KSR Enterprises" required />
            </div>
            <div class="field">
              <label for="setup-name">Your Full Name *</label>
              <input id="setup-name" name="name" placeholder="e.g. Rajesh Kumar" required />
            </div>
            <div class="field">
              <label for="setup-phone">Your Mobile Number *</label>
              <input id="setup-phone" name="phone" type="tel" inputmode="tel" placeholder="e.g. 9876543210" required />
            </div>
            <div class="field">
              <label for="setup-pin">Create PIN / Password *</label>
              <input id="setup-pin" name="password" type="password" minlength="4" placeholder="At least 4 characters" required />
            </div>
            <label class="checkbox-row">
              <input type="checkbox" name="include_sample" checked />
              <span>Include sample sales staff &amp; enquiries so I can test the pipeline immediately (demo staff PIN: <strong>1234</strong>).</span>
            </label>
            <button type="submit" class="btn btn-emerald btn-block" id="setup-btn">Create Account &amp; Start</button>
          </form>
        </div>
      </div>
    `;

    appEl.querySelector('#setup-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errBox = appEl.querySelector('#setup-error');
      const btn = appEl.querySelector('#setup-btn');
      errBox.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = 'Setting up…';
      try {
        const res = await api('/api/auth/setup', {
          method: 'POST',
          body: {
            business_name: fd.get('business_name'),
            name: fd.get('name'),
            phone: fd.get('phone'),
            password: fd.get('password'),
            include_sample: fd.get('include_sample') === 'on',
          },
        });
        state.boot.needs_setup = false;
        state.user = res.user;
        state.settings = res.settings || state.settings;
        state.activeTab = 'pipeline';
        await checkPushState();
        await loadAllData();
        startPolling();
        showToast('Workspace ready! Welcome aboard.', 'success');
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
        btn.disabled = false;
        btn.textContent = 'Create Account & Start';
      }
    });
  }

  function renderLoginScreen() {
    appEl.innerHTML = `
      <div class="auth-page">
        <div class="auth-hero">
          <div class="brand-badge">${esc((state.settings.business_name || 'K').charAt(0).toUpperCase())}</div>
          <h1>${esc(state.settings.business_name || 'KSR CRM')}</h1>
          <p>Sign in with the mobile number and PIN registered for your business owner or sales staff account.</p>
        </div>
        <div class="auth-card">
          <h2>Sign In</h2>
          <p class="auth-subtitle">Enter your registered mobile number &amp; PIN.</p>
          <div id="login-error" class="form-error hidden"></div>
          <form id="login-form">
            <div class="field">
              <label for="login-phone">Mobile Number</label>
              <input id="login-phone" name="phone" type="tel" inputmode="tel" autocomplete="username" placeholder="e.g. 9876543210" required />
            </div>
            <div class="field">
              <label for="login-pin">PIN / Password</label>
              <input id="login-pin" name="password" type="password" autocomplete="current-password" placeholder="Enter your PIN" required />
            </div>
            <button type="submit" class="btn btn-primary btn-block" id="login-btn">Sign In</button>
          </form>
          <p class="auth-hint">Sales staff? Ask your business owner if you need your login PIN reset.</p>
        </div>
      </div>
    `;

    appEl.querySelector('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errBox = appEl.querySelector('#login-error');
      const btn = appEl.querySelector('#login-btn');
      errBox.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = 'Signing in…';
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: { phone: fd.get('phone'), password: fd.get('password') },
        });
        state.user = res.user;
        state.settings = res.settings || state.settings;
        state.activeTab = state.user.role === 'owner' ? 'pipeline' : 'leads';
        await checkPushState();
        await loadAllData();
        startPolling();
        if (state.pendingDeepLinkId) {
          const id = state.pendingDeepLinkId;
          state.pendingDeepLinkId = null;
          openEnquiryDetail(id);
        }
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
        btn.disabled = false;
        btn.textContent = 'Sign In';
      }
    });
  }

  function renderOwnerPipelineTab() {
    const c = state.meta.counts;
    const staffOpts = state.staff
      .map(
        (s) =>
          `<option value="${s.id}" ${state.filterStaff === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`
      )
      .join('');

    const cardsHtml =
      state.enquiries.length > 0
        ? `<div class="card-list">${state.enquiries.map((e) => renderEnquiryCard(e, true)).join('')}</div>`
        : `<div class="empty-state">
             <div class="empty-icon">${ICONS.inbox}</div>
             <h3>No enquiries found</h3>
             <p>${state.searchQuery || state.filterStatus !== 'all' || state.filterStaff ? 'Try clearing your filters or search.' : 'Tap New below to log your first offline customer enquiry.'}</p>
             <button class="btn btn-emerald btn-sm" data-goto-tab="create">${ICONS.plus} Create Enquiry</button>
           </div>`;

    return `
      <div class="kpi-grid">
        <button class="kpi-card ${state.filterStatus === 'all' ? 'active' : ''}" data-filter-status="all">
          <div class="kpi-value">${c.total}</div>
          <div class="kpi-label">Total</div>
        </button>
        <button class="kpi-card ${state.filterStatus === 'pending' ? 'active' : ''}" data-filter-status="pending">
          <div class="kpi-value pending">${c.pending}</div>
          <div class="kpi-label">Pending</div>
        </button>
        <button class="kpi-card ${state.filterStatus === 'contacted' ? 'active' : ''}" data-filter-status="contacted">
          <div class="kpi-value contacted">${c.contacted}</div>
          <div class="kpi-label">Called</div>
        </button>
        <button class="kpi-card ${state.filterStatus === 'completed' ? 'active' : ''}" data-filter-status="completed">
          <div class="kpi-value completed">${c.completed}</div>
          <div class="kpi-label">Done</div>
        </button>
      </div>

      ${
        c.overdue > 0
          ? `<div class="banner banner-rose">
               <div class="banner-content">${ICONS.alert}<span><strong>${c.overdue}</strong> uncalled ${c.overdue === 1 ? 'enquiry has' : 'enquiries have'} triggered follow-up reminders.</span></div>
               <button class="banner-btn" style="background:var(--rose-600);color:#fff;" data-filter-status="pending">View</button>
             </div>`
          : ''
      }

      <div class="search-row">
        <div class="search-box">
          ${ICONS.search}
          <input id="pipeline-search" type="search" placeholder="Search name, product, phone…" value="${esc(state.searchQuery)}" />
        </div>
        <select id="pipeline-staff-filter" class="staff-select-inline" aria-label="Filter by staff">
          <option value="">All Staff</option>
          <option value="unassigned" ${state.filterStaff === 'unassigned' ? 'selected' : ''}>Unassigned</option>
          ${staffOpts}
        </select>
      </div>

      ${cardsHtml}
    `;
  }

  function renderSalesLeadsTab(isCompletedView) {
    const overdueCount = state.enquiries.filter(
      (e) => e.status === 'pending' && e.reminder_count > 0
    ).length;

    const headerBanner =
      !isCompletedView && overdueCount > 0
        ? `<div class="banner banner-rose">
             <div class="banner-content">${ICONS.alert}<span><strong>${overdueCount} overdue ${overdueCount === 1 ? 'lead' : 'leads'}!</strong> Tap Call Now to stop reminders.</span></div>
           </div>`
        : '';

    const summaryBar = !isCompletedView
      ? `<div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);">
           <div class="kpi-card">
             <div class="kpi-value pending">${state.meta.counts.pending}</div>
             <div class="kpi-label">Call Pending</div>
           </div>
           <div class="kpi-card">
             <div class="kpi-value contacted">${state.meta.counts.contacted}</div>
             <div class="kpi-label">In Follow-up</div>
           </div>
           <div class="kpi-card">
             <div class="kpi-value completed">${state.meta.counts.completed}</div>
             <div class="kpi-label">Completed</div>
           </div>
         </div>`
      : `<div>
           <h2 class="section-title">Completed Calls</h2>
           <p class="section-sub" style="margin-bottom:4px;">Your finished customer enquiries and saved notes.</p>
         </div>`;

    const cardsHtml =
      state.enquiries.length > 0
        ? `<div class="card-list">${state.enquiries.map((e) => renderEnquiryCard(e, false)).join('')}</div>`
        : `<div class="empty-state">
             <div class="empty-icon">${isCompletedView ? ICONS.checkCircle : ICONS.inbox}</div>
             <h3>${isCompletedView ? 'No completed calls yet' : 'All caught up!'}</h3>
             <p>${isCompletedView ? 'Calls you finish with notes will appear here.' : 'You have no pending customer enquiries assigned right now.'}</p>
           </div>`;

    return `
      ${summaryBar}
      ${headerBanner}
      <div class="search-box">
        ${ICONS.search}
        <input id="pipeline-search" type="search" placeholder="Search customer or product…" value="${esc(state.searchQuery)}" />
      </div>
      ${cardsHtml}
    `;
  }

  function renderEnquiryCard(e, isOwner) {
    const isOverdue = e.status === 'pending' && e.reminder_count > 0;
    const statusClass = isOverdue ? 'overdue' : e.status;
    const statusLabel = isOverdue
      ? 'Overdue'
      : e.status === 'pending'
      ? 'Pending'
      : e.status === 'contacted'
      ? 'Contacted'
      : 'Completed';

    const phoneMeta = isOwner
      ? `<span class="meta-item phone-owner">${ICONS.phone} ${esc(e.customer_phone)}</span>`
      : `<span class="meta-item phone-protected">${ICONS.lock} Number hidden</span>`;

    const assignedMeta = isOwner
      ? e.assigned_to_name
        ? `<span class="meta-item">${ICONS.user} ${esc(e.assigned_to_name)}</span>`
        : `<span class="meta-item unassigned-tag">Unassigned</span>`
      : '';

    const reminderMeta =
      e.status === 'pending' && e.reminder_count > 0
        ? `<span class="meta-item reminder-tag">${e.reminder_count} reminder${e.reminder_count > 1 ? 's' : ''}</span>`
        : '';

    const timeMeta =
      e.status === 'pending' && e.next_reminder_at
        ? `<span class="meta-item">${ICONS.clock} ${esc(formatCountdown(e.next_reminder_at))}</span>`
        : `<span class="meta-item">${ICONS.clock} ${esc(timeAgo(e.updated_at || e.created_at))}</span>`;

    const notesBlock =
      e.completion_notes
        ? `<div class="card-notes-preview"><strong>Notes:</strong> ${esc(e.completion_notes)}</div>`
        : '';

    let actionsHtml = '';
    if (!isOwner && e.status !== 'completed') {
      actionsHtml = `
        <div class="card-actions">
          <button class="btn btn-call" data-call-id="${e.id}">
            ${ICONS.phone} ${e.call_count > 0 ? 'Call Again' : 'Call Now'}
          </button>
          <button class="btn btn-secondary" data-complete-id="${e.id}">
            ${ICONS.check} Complete
          </button>
        </div>
      `;
    } else if (isOwner && e.status === 'pending' && e.assigned_to) {
      actionsHtml = `
        <div class="card-actions">
          <button class="btn btn-secondary btn-sm" style="flex:1;" data-open-id="${e.id}">View Details</button>
          <button class="btn btn-amber btn-sm" data-quick-remind="${e.id}">${ICONS.bellRing} Remind</button>
        </div>
      `;
    }

    return `
      <article class="enquiry-card status-${esc(e.status)} ${isOverdue ? 'is-overdue' : ''}">
        <div class="card-clickable" data-open-id="${e.id}">
          <div class="card-top">
            <div style="min-width:0;">
              <div class="card-customer">${esc(e.customer_name)}</div>
              <div class="card-product">${ICONS.box} ${esc(e.product_name)}</div>
            </div>
            <span class="status-pill ${statusClass}">${esc(statusLabel)}</span>
          </div>
          ${e.description ? `<p class="card-desc" style="margin-top:8px;">${esc(e.description)}</p>` : ''}
        </div>
        ${notesBlock}
        <div class="card-meta-row card-clickable" data-open-id="${e.id}">
          ${phoneMeta}
          ${assignedMeta}
          ${reminderMeta}
          ${timeMeta}
          ${e.call_count > 0 ? `<span class="meta-item">• ${e.call_count} call${e.call_count > 1 ? 's' : ''}</span>` : ''}
        </div>
        ${actionsHtml}
      </article>
    `;
  }

  function renderCreateEnquiryTab() {
    const activeStaff = state.staff.filter((s) => s.is_active);
    const productOptions = (state.meta.products || [])
      .map((p) => `<option value="${esc(p)}"></option>`)
      .join('');

    return `
      <div class="form-card">
        <h2 class="section-title">New Customer Enquiry</h2>
        <p class="section-sub">Log an offline lead and assign it. Your sales member gets notified immediately without seeing the phone number.</p>
        <div id="create-eq-error" class="form-error hidden"></div>
        <form id="create-eq-form">
          <div class="field">
            <label for="eq-name">Customer Name *</label>
            <input id="eq-name" name="customer_name" placeholder="e.g. Suresh Gupta" required />
          </div>
          <div class="field">
            <label for="eq-phone">Customer Phone Number *</label>
            <input id="eq-phone" name="customer_phone" type="tel" inputmode="tel" placeholder="e.g. +91 9876543210" required />
            <div class="field-help">${ICONS.lock} Hidden from sales staff inside the app — they only see a Call Now button.</div>
          </div>
          <div class="field">
            <label for="eq-product">Product Name *</label>
            <input id="eq-product" name="product_name" list="product-suggestions" placeholder="e.g. Industrial RO Plant 1000 LPH" required />
            <datalist id="product-suggestions">${productOptions}</datalist>
          </div>
          <div class="field">
            <label for="eq-desc">Enquiry Description</label>
            <textarea id="eq-desc" name="description" placeholder="Source (walk-in/referral/phone), quantity, urgency, location, or any context…"></textarea>
          </div>
          <div class="field">
            <label for="eq-staff">Assign to Sales Member</label>
            <select id="eq-staff" name="assigned_to">
              <option value="">— Assign later (Unassigned) —</option>
              ${activeStaff.map((s) => `<option value="${s.id}">${esc(s.name)} (${esc(s.phone)})</option>`).join('')}
            </select>
            ${
              activeStaff.length === 0
                ? `<div class="field-help">No active sales staff yet. <button type="button" style="color:var(--blue-600);font-weight:700;text-decoration:underline;" data-goto-tab="team">Add a member first</button>.</div>`
                : `<div class="field-help">If not called, automatic reminders repeat every <strong>${esc(formatIntervalLabel(state.settings.reminder_interval_minutes))}</strong>.</div>`
            }
          </div>
          <button type="submit" class="btn btn-emerald btn-block" id="create-eq-btn">${ICONS.plus} Create &amp; Assign Enquiry</button>
        </form>
      </div>
    `;
  }

  function renderTeamTab() {
    const cards =
      state.staff.length > 0
        ? `<div class="card-list">
            ${state.staff
              .map(
                (m) => `
              <div class="staff-card ${m.is_active ? '' : 'inactive'}">
                <div class="staff-top">
                  <div class="staff-identity">
                    <div class="avatar ${m.is_active ? '' : 'inactive'}">${esc(m.name.charAt(0).toUpperCase())}</div>
                    <div>
                      <div class="staff-name">${esc(m.name)} ${m.is_active ? '' : '<span class="status-pill pending" style="margin-left:4px;">Inactive</span>'}</div>
                      <div class="staff-phone">${esc(m.phone)}</div>
                    </div>
                  </div>
                  <button class="btn btn-secondary btn-sm" data-manage-staff="${m.id}">Manage</button>
                </div>
                <div class="staff-stats">
                  <div>
                    <div class="staff-stat-num" style="color:var(--amber-600);">${m.stats.pending}</div>
                    <div class="staff-stat-label">Pending</div>
                  </div>
                  <div>
                    <div class="staff-stat-num" style="color:var(--blue-600);">${m.stats.contacted}</div>
                    <div class="staff-stat-label">Called</div>
                  </div>
                  <div>
                    <div class="staff-stat-num" style="color:var(--emerald-600);">${m.stats.completed}</div>
                    <div class="staff-stat-label">Completed</div>
                  </div>
                </div>
              </div>`
              )
              .join('')}
          </div>`
        : `<div class="empty-state">
             <div class="empty-icon">${ICONS.users}</div>
             <h3>No sales members yet</h3>
             <p>Add your first sales staff member to start assigning customer enquiries.</p>
           </div>`;

    return `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
        <div>
          <h2 class="section-title">Sales Team</h2>
          <p class="section-sub" style="margin-bottom:0;">${state.staff.filter((s) => s.is_active).length} active member(s)</p>
        </div>
        <button class="btn btn-emerald btn-sm" id="add-staff-btn">${ICONS.plus} Add Member</button>
      </div>
      ${cards}
    `;
  }

  function renderAlertsTab() {
    const iconFor = (type) => {
      if (type === 'reminder') return '⏰';
      if (type === 'contacted') return '📞';
      if (type === 'completed') return '✓';
      return '📋';
    };

    const listHtml =
      state.notifications.length > 0
        ? `<div class="card-list">
            ${state.notifications
              .map(
                (n) => `
              <div class="notif-item ${n.is_read ? '' : 'unread'} type-${esc(n.type)}" data-notif-id="${n.id}" data-notif-eq="${n.enquiry_id || ''}">
                <div class="notif-icon ${esc(n.type)}">${iconFor(n.type)}</div>
                <div class="notif-body">
                  <div class="notif-title">${esc(n.title)}</div>
                  <div class="notif-text">${esc(n.body)}</div>
                  <div class="notif-time">${esc(timeAgo(n.created_at))} • ${esc(formatDateTime(n.created_at))}</div>
                </div>
              </div>`
              )
              .join('')}
          </div>`
        : `<div class="empty-state">
             <div class="empty-icon">${ICONS.bell}</div>
             <h3>No alerts yet</h3>
             <p>${state.user.role === 'owner' ? 'You will be notified here whenever staff call customers or complete enquiries.' : 'New enquiry assignments and 2-hour reminders will appear here.'}</p>
           </div>`;

    return `
      <div class="notif-header-bar">
        <div>
          <h2 class="section-title">Alerts</h2>
          <p class="section-sub" style="margin-bottom:0;">${state.unreadCount} unread</p>
        </div>
        ${
          state.unreadCount > 0
            ? `<button class="btn btn-secondary btn-sm" id="mark-all-read-btn">Mark all read</button>`
            : ''
        }
      </div>
      ${listHtml}
    `;
  }

  function renderOwnerBottomNav() {
    const badge = state.unreadCount > 0 ? `<span class="badge-dot" data-alerts-badge>${state.unreadCount > 99 ? '99+' : state.unreadCount}</span>` : `<span class="badge-dot hidden" data-alerts-badge>0</span>`;
    return `
      <nav class="bottom-nav" aria-label="Main navigation">
        <button class="nav-item ${state.activeTab === 'pipeline' ? 'active' : ''}" data-tab="pipeline">
          <div class="nav-icon-wrap">${ICONS.pipeline}</div>
          <span>Pipeline</span>
        </button>
        <button class="nav-item nav-create ${state.activeTab === 'create' ? 'active' : ''}" data-tab="create">
          <div class="nav-icon-wrap">${ICONS.plus}</div>
          <span>New</span>
        </button>
        <button class="nav-item ${state.activeTab === 'team' ? 'active' : ''}" data-tab="team">
          <div class="nav-icon-wrap">${ICONS.users}</div>
          <span>Team</span>
        </button>
        <button class="nav-item ${state.activeTab === 'alerts' ? 'active' : ''}" data-tab="alerts">
          <div class="nav-icon-wrap">${ICONS.bell}${badge}</div>
          <span>Alerts</span>
        </button>
      </nav>
    `;
  }

  function renderSalesBottomNav() {
    const badge = state.unreadCount > 0 ? `<span class="badge-dot" data-alerts-badge>${state.unreadCount > 99 ? '99+' : state.unreadCount}</span>` : `<span class="badge-dot hidden" data-alerts-badge>0</span>`;
    const activeCount = state.meta.counts.pending + state.meta.counts.contacted;
    const leadBadge = activeCount > 0 ? `<span class="badge-dot" style="background:var(--amber-600);">${activeCount > 99 ? '99+' : activeCount}</span>` : '';
    return `
      <nav class="bottom-nav" aria-label="Main navigation">
        <button class="nav-item ${state.activeTab === 'leads' ? 'active' : ''}" data-tab="leads">
          <div class="nav-icon-wrap">${ICONS.phone}${leadBadge}</div>
          <span>My Leads</span>
        </button>
        <button class="nav-item ${state.activeTab === 'completed' ? 'active' : ''}" data-tab="completed">
          <div class="nav-icon-wrap">${ICONS.checkCircle}</div>
          <span>Completed</span>
        </button>
        <button class="nav-item ${state.activeTab === 'alerts' ? 'active' : ''}" data-tab="alerts">
          <div class="nav-icon-wrap">${ICONS.bell}${badge}</div>
          <span>Alerts</span>
        </button>
      </nav>
    `;
  }

  // ---------------------------------------------------------------------------
  // Event Binding
  // ---------------------------------------------------------------------------
  let searchDebounce = null;

  function bindAppEvents() {
    appEl.querySelector('#hdr-push-btn')?.addEventListener('click', () => {
      if (state.pushSubscribed) sendTestPush();
      else enablePushNotifications();
    });
    appEl.querySelector('#hdr-refresh-btn')?.addEventListener('click', async () => {
      await loadAllData();
      showToast('Synced', 'info');
    });
    appEl.querySelector('#hdr-settings-btn')?.addEventListener('click', openSettingsSheet);

    appEl.querySelector('#banner-enable-push')?.addEventListener('click', () => enablePushNotifications());
    appEl.querySelector('#banner-install-app')?.addEventListener('click', triggerInstall);

    // Bottom navigation tabs
    appEl.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const next = btn.dataset.tab;
        if (next === state.activeTab) return;
        state.activeTab = next;
        state.searchQuery = '';
        if (next === 'create') {
          render();
          return;
        }
        await loadAllData();
      });
    });

    appEl.querySelectorAll('[data-goto-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.gotoTab;
        render();
      });
    });

    // KPI status filters
    appEl.querySelectorAll('[data-filter-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.filterStatus = btn.dataset.filterStatus;
        await loadAllData();
      });
    });

    // Staff filter
    appEl.querySelector('#pipeline-staff-filter')?.addEventListener('change', async (e) => {
      state.filterStaff = e.target.value;
      await loadAllData();
    });

    // Search
    const searchInput = appEl.querySelector('#pipeline-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        clearTimeout(searchDebounce);
        searchDebounce = setTimeout(async () => {
          const pos = searchInput.selectionStart;
          await loadAllData();
          const newInput = appEl.querySelector('#pipeline-search');
          if (newInput) {
            newInput.focus();
            try {
              newInput.setSelectionRange(pos, pos);
            } catch (_) {}
          }
        }, 280);
      });
    }

    // Enquiry card actions
    appEl.querySelectorAll('[data-open-id]').forEach((el) => {
      el.addEventListener('click', () => openEnquiryDetail(parseInt(el.dataset.openId, 10)));
    });
    appEl.querySelectorAll('[data-call-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleCallNow(parseInt(btn.dataset.callId, 10), btn);
      });
    });
    appEl.querySelectorAll('[data-complete-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = parseInt(btn.dataset.completeId, 10);
        const eq = state.enquiries.find((x) => x.id === id);
        if (eq) openCompleteSheet(eq);
      });
    });
    appEl.querySelectorAll('[data-quick-remind]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = parseInt(btn.dataset.quickRemind, 10);
        btn.disabled = true;
        try {
          await api(`/api/enquiries/${id}/remind`, { method: 'POST' });
          showToast('Reminder sent!', 'success');
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });

    // Create Enquiry form
    const createForm = appEl.querySelector('#create-eq-form');
    if (createForm) {
      createForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(createForm);
        const errBox = appEl.querySelector('#create-eq-error');
        const btn = appEl.querySelector('#create-eq-btn');
        errBox.classList.add('hidden');
        btn.disabled = true;
        btn.textContent = 'Creating…';
        try {
          const assignedVal = fd.get('assigned_to');
          await api('/api/enquiries', {
            method: 'POST',
            body: {
              customer_name: fd.get('customer_name'),
              customer_phone: fd.get('customer_phone'),
              product_name: fd.get('product_name'),
              description: fd.get('description'),
              assigned_to: assignedVal ? parseInt(assignedVal, 10) : null,
            },
          });
          showToast(assignedVal ? 'Enquiry created & salesperson notified!' : 'Enquiry saved!', 'success');
          state.activeTab = 'pipeline';
          state.filterStatus = 'all';
          await loadAllData();
        } catch (err) {
          errBox.textContent = err.message;
          errBox.classList.remove('hidden');
          btn.disabled = false;
          btn.innerHTML = `${ICONS.plus} Create &amp; Assign Enquiry`;
        }
      });
    }

    // Team tab
    appEl.querySelector('#add-staff-btn')?.addEventListener('click', openAddStaffSheet);
    appEl.querySelectorAll('[data-manage-staff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = parseInt(btn.dataset.manageStaff, 10);
        const m = state.staff.find((x) => x.id === id);
        if (m) openEditStaffSheet(m);
      });
    });

    // Alerts tab
    appEl.querySelector('#mark-all-read-btn')?.addEventListener('click', async () => {
      await api('/api/notifications/read-all', { method: 'POST' });
      await loadAllData();
    });
    appEl.querySelectorAll('[data-notif-id]').forEach((el) => {
      el.addEventListener('click', async () => {
        const notifId = parseInt(el.dataset.notifId, 10);
        const eqId = parseInt(el.dataset.notifEq, 10);
        await api(`/api/notifications/${notifId}/read`, { method: 'POST' }).catch(() => {});
        await loadAllData();
        if (!Number.isNaN(eqId) && eqId > 0) {
          openEnquiryDetail(eqId);
        }
      });
    });
  }

  boot();
})();
