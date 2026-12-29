/* KSR CRM — Installable Android & iPhone PWA (2FA SMS OTP, Push, Multi-Image, Hindi/English) */

(() => {
  'use strict';

  const { t, getLang, setLang } = window.KSR_I18N;

  // Platform detection (Android + iPhone/iPad including iPadOS desktop UA)
  function getPlatform() {
    const ua = navigator.userAgent || '';
    const isIOS =
      /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    const isIOSSafari =
      isIOS && /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|WhatsApp|FBAN|FBAV|Instagram/i.test(ua);
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
    const isSecure = window.isSecureContext === true;
    return { isIOS, isAndroid, isIOSSafari, isStandalone, isSecure };
  }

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
    authView: 'login', // setup | login
    activeTab: null,
    navHistory: [], // stack of previous views for global Back button
    filterStatus: 'all',
    filterType: 'all', // all | enquiry | task | complaint
    filterStaff: '',
    searchQuery: '',
    createItemType: 'enquiry', // enquiry | task | complaint
    createComplaintCat: 'internal', // internal | customer
    meta: {
      counts: {
        total: 0,
        pending: 0,
        contacted: 0,
        closure_requested: 0,
        completed: 0,
        unassigned: 0,
        overdue: 0,
        enquiries: 0,
        tasks: 0,
        complaints: 0,
      },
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
    createDraftFiles: [], // queued File[] for Create Enquiry form
    createDraftAudio: [], // queued { file, duration_sec, previewUrl }[] for Create Enquiry form
    activeRecorder: null, // { recorder, stream, timer, startedAt, key }
    lightbox: null, // { images, index, enquiryId, canDeleteFn }
  };

  const appEl = document.getElementById('app');
  const sheetRoot = document.getElementById('sheet-root');
  const lightboxRoot = document.getElementById('lightbox-root');
  const toastRoot = document.getElementById('toast-root');

  const ICONS = {
    phone: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`,
    lock: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    shield: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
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
    home: `<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/><path d="M9 21v-7h6v7"/></svg>`,
    activity: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>`,
    clockLg: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`,
    networkBg: `<svg width="146" height="146" viewBox="0 0 120 120" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round"><line x1="34" y1="60" x2="88" y2="28"/><line x1="34" y1="60" x2="88" y2="92"/><circle cx="32" cy="60" r="14" fill="currentColor" stroke="none"/><circle cx="92" cy="24" r="12" fill="currentColor" stroke="none"/><circle cx="92" cy="96" r="12" fill="currentColor" stroke="none"/></svg>`,
    userPlus: `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/></svg>`,
    plusLg: `<svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
    phoneLg: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>`,
    checkLg: `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
    listLg: `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/></svg>`,
    usersLg: `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    bellLg: `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`,
    clockTile: `<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`,
    backArrow: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
    starOutline: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
    starFilled: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
    download: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
    share: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>`,
    refresh: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
    alert: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
    inbox: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`,
    copy: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
    camera: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>`,
    image: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
    mic: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>`,
    upload: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
    stop: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="3"/></svg>`,
    trash: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`,
  };

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------
  function itemDisplayTitle(e) {
    if (!e) return '';
    if (e.item_type === 'task') return e.title || t('type_task');
    if (e.item_type === 'complaint') return e.title || e.customer_name || e.product_name || t('type_complaint');
    return e.customer_name || t('type_enquiry');
  }

  function itemTypeBadgeText(e) {
    if (e.item_type === 'task') return t('type_task');
    if (e.item_type === 'complaint') {
      return e.complaint_category === 'customer'
        ? `${t('type_complaint')} · ${t('complaint_customer')}`
        : `${t('type_complaint')} · ${t('complaint_internal')}`;
    }
    return t('type_enquiry');
  }

  function statusMetaFor(e) {
    if (e.status === 'closure_requested') {
      return { cls: 'closure_requested', label: t('status_closure_requested'), isOverdue: false };
    }
    const isOverdue = e.status === 'pending' && e.reminder_count > 0;
    if (isOverdue) return { cls: 'overdue', label: t('status_overdue'), isOverdue: true };
    if (e.status === 'pending') return { cls: 'pending', label: t('status_pending'), isOverdue: false };
    if (e.status === 'contacted') return { cls: 'contacted', label: t('status_contacted'), isOverdue: false };
    return { cls: 'completed', label: t('status_completed'), isOverdue: false };
  }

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
    }, 3400);
  }

  function timeAgo(iso) {
    if (!iso) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    if (diffSec < 60) return t('just_now');
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}${t('min_ago')}`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}${t('hr_ago')}`;
    const days = Math.floor(hours / 24);
    return `${days}${t('day_ago')}`;
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleString(getLang() === 'hi' ? 'hi-IN' : 'en-IN', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  }

  function formatTime12h(hhmm) {
    if (!hhmm || typeof hhmm !== 'string') return '';
    const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return hhmm;
    let h = parseInt(m[1], 10);
    const min = m[2];
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${min} ${ampm}`;
  }

  function formatCountdown(nextIso) {
    if (!nextIso) return '';
    const diffMs = Date.parse(nextIso) - Date.now();
    if (diffMs <= 0) return t('reminder_due');
    const mins = Math.ceil(diffMs / 60000);
    if (mins < 60) return `${t('reminder_in')} ${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${t('reminder_in')} ${h}h ${m}m` : `${t('reminder_in')} ${h}h`;
  }

  function isOwnerLikeRole(role) {
    return role === 'owner' || role === 'admin';
  }

  function playAlertChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const notes = [880, 1175, 880];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const start = ctx.currentTime + i * 0.14;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.35, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.12);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.13);
      });
    } catch (_) {}
  }

  function buildTime12hOptionsHtml(selectedHhMm = '11:00') {
    const sel = String(selectedHhMm || '11:00').trim();
    const opts = [];
    for (let h = 0; h < 24; h++) {
      for (let m = 0; m < 60; m += 30) {
        const hh = String(h).padStart(2, '0');
        const mm = String(m).padStart(2, '0');
        const val = `${hh}:${mm}`;
        const h12 = h % 12 === 0 ? 12 : h % 12;
        const ampm = h < 12 ? 'AM' : 'PM';
        opts.push(`<option value="${val}" ${val === sel ? 'selected' : ''}>${h12}:${mm} ${ampm}</option>`);
      }
    }
    return opts.join('');
  }

  function formatIntervalLabel(minutes) {
    const m = Number(minutes || 60);
    if (m === 1) return '1 min';
    const hrs = m / 60;
    if (hrs === 1) return `1 ${t('hour')}`;
    if (Number.isInteger(hrs)) return `${hrs} ${t('hours')}`;
    return `${hrs} ${t('hours')}`;
  }

  function buildReminderOptionsHtml(selectedMin = 60) {
    const sel = Number(selectedMin || 60);
    const opts = [`<option value="1" ${sel === 1 ? 'selected' : ''}>1 min</option>`];
    for (let mins = 30; mins <= 1440; mins += 30) {
      opts.push(`<option value="${mins}" ${mins === sel ? 'selected' : ''}>${esc(formatIntervalLabel(mins))}</option>`);
    }
    return opts.join('');
  }

  function pushNavHistory() {
    if (!state.activeTab) return;
    const snap = {
      activeTab: state.activeTab,
      filterStatus: state.filterStatus,
      filterType: state.filterType,
      filterStaff: state.filterStaff,
      searchQuery: state.searchQuery,
    };
    const top = state.navHistory[state.navHistory.length - 1];
    if (
      top &&
      top.activeTab === snap.activeTab &&
      top.filterStatus === snap.filterStatus &&
      top.filterType === snap.filterType &&
      top.filterStaff === snap.filterStaff
    ) {
      return;
    }
    state.navHistory.push(snap);
    if (state.navHistory.length > 20) state.navHistory.shift();
    try {
      window.history.pushState({ ksrDepth: state.navHistory.length }, '', window.location.pathname + window.location.search);
    } catch (_) {}
  }

  async function goBack(fromPopState = false) {
    if (!lightboxRoot.classList.contains('hidden')) {
      closeLightbox();
      return;
    }
    if (!sheetRoot.classList.contains('hidden')) {
      closeSheet();
      return;
    }
    const prev = state.navHistory.pop();
    if (!prev) {
      if (state.activeTab !== 'dashboard') {
        state.activeTab = 'dashboard';
        state.searchQuery = '';
        await loadAllData();
      }
      return;
    }
    if (!fromPopState && window.history.length > 1) {
      // Keep browser history in sync with in-app Back button
      try {
        window.history.replaceState({ ksrDepth: state.navHistory.length }, '', window.location.pathname + window.location.search);
      } catch (_) {}
    }
    state.activeTab = prev.activeTab;
    state.filterStatus = prev.filterStatus;
    state.filterType = prev.filterType;
    state.filterStaff = prev.filterStaff;
    state.searchQuery = prev.searchQuery || '';
    if (state.activeTab === 'create') {
      render();
      return;
    }
    await loadAllData();
  }

  window.addEventListener('popstate', () => {
    if (!state.user) return;
    goBack(true);
  });

  function renderScreenBackBar(titleText = '', rightHtml = '') {
    return `
      <div class="screen-back-row">
        <button type="button" class="list-back-btn" data-go-back>${ICONS.backArrow} ${esc(t('back'))}</button>
        ${titleText ? `<h2 class="list-heading" style="flex:1;text-align:center;">${esc(titleText)}</h2>` : '<span style="flex:1;"></span>'}
        ${rightHtml || '<span style="width:38px;"></span>'}
      </div>
    `;
  }

  function getTypeLabels(itemType) {
    if (itemType === 'task') {
      return {
        newTitle: t('new_task_title'),
        descLabel: t('task_desc_label'),
        photosLabel: t('task_photos_label'),
        audioLabel: t('task_audio_label'),
        assignBtn: t('create_task_btn'),
        saveBtn: t('save_task_btn'),
        closeTitle: t('close_task_title'),
        editTitle: t('edit_task'),
      };
    }
    if (itemType === 'complaint') {
      return {
        newTitle: t('new_complaint_title'),
        descLabel: t('complaint_desc_label'),
        photosLabel: t('complaint_photos_label'),
        audioLabel: t('complaint_audio_label'),
        assignBtn: t('create_complaint_btn'),
        saveBtn: t('save_complaint_btn'),
        closeTitle: t('close_complaint_title'),
        editTitle: t('edit_complaint'),
      };
    }
    return {
      newTitle: t('new_enquiry_title'),
      descLabel: t('enquiry_desc_input'),
      photosLabel: t('enquiry_photos'),
      audioLabel: t('enquiry_audio'),
      assignBtn: t('create_assign_btn'),
      saveBtn: t('create_save_btn'),
      closeTitle: t('complete_call_title'),
      editTitle: t('edit_enquiry'),
    };
  }

  function renderStarButtonHtml(item) {
    const starred = Boolean(item.is_starred);
    return `<button type="button" class="star-btn ${starred ? 'starred' : ''}" data-star-id="${item.id}" title="${esc(t('star_priority'))}" aria-label="${esc(t('star_priority'))}">${starred ? ICONS.starFilled : ICONS.starOutline}</button>`;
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
    const isFormData = options.body instanceof FormData;
    const headers = isFormData
      ? { ...(options.headers || {}) }
      : { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const opts = {
      credentials: 'same-origin',
      ...options,
      headers,
    };
    if (!isFormData && opts.body && typeof opts.body !== 'string') {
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
      err.data = data;
      throw err;
    }
    return data;
  }

  async function toggleLanguage() {
    const next = getLang() === 'hi' ? 'en' : 'hi';
    setLang(next);
    if (state.user) {
      try {
        const res = await api('/api/auth/language', { method: 'PATCH', body: { lang: next } });
        state.user = res.user;
      } catch (_) {}
    }
    render();
    showToast(next === 'hi' ? 'भाषा हिन्दी पर सेट हो गई' : 'Language switched to English', 'success');
  }

  function langToggleButtonHtml() {
    return '';
  }

  // ---------------------------------------------------------------------------
  // Client-Side Image Compression & Multi-Upload
  // ---------------------------------------------------------------------------
  async function compressImage(file) {
    // Skip GIFs (preserve animation) or small files
    if (!file || file.type === 'image/gif' || file.size < 250 * 1024) {
      return file;
    }
    try {
      const bitmapUrl = URL.createObjectURL(file);
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = bitmapUrl;
      });
      URL.revokeObjectURL(bitmapUrl);

      const maxDim = 1600;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
      if (!blob || blob.size >= file.size) return file;

      const baseName = (file.name || 'photo').replace(/\.[^.]+$/, '');
      return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
    } catch (_) {
      // Fallback cleanly for HEIC/un-decodable formats — server handles them
      return file;
    }
  }

  async function uploadEnquiryImages(enquiryId, category, files) {
    if (!files || !files.length) return [];
    const fd = new FormData();
    fd.append('category', category);
    for (const raw of files) {
      const optimized = await compressImage(raw);
      fd.append('images', optimized);
    }
    const res = await api(`/api/enquiries/${enquiryId}/images`, {
      method: 'POST',
      body: fd,
    });
    return res.images || [];
  }

  function renderDraftThumbs(files, containerId) {
    if (!files || !files.length) return '';
    return `
      <div class="thumb-grid" data-thumb-list="${containerId}">
        ${files
          .map((f, idx) => {
            const url = f._previewUrl || (f._previewUrl = URL.createObjectURL(f));
            return `
              <div class="thumb-item">
                <img src="${url}" alt="preview" />
                <button type="button" class="thumb-remove" data-remove-draft="${containerId}:${idx}" aria-label="Remove">×</button>
              </div>`;
          })
          .join('')}
      </div>
    `;
  }

  // ---------------------------------------------------------------------------
  // Voice Recorder, Audio Uploader & Player Helpers
  // ---------------------------------------------------------------------------
  function formatDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function pickAudioMimeType() {
    if (typeof MediaRecorder === 'undefined') return '';
    const candidates = [
      'audio/mp4',
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
    ];
    for (const mime of candidates) {
      try {
        if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(mime)) {
          return mime;
        }
      } catch (_) {}
    }
    return '';
  }

  function stopActiveRecorder(discard = false) {
    const active = state.activeRecorder;
    if (!active) return;
    clearInterval(active.timer);
    if (discard) active.discard = true;
    try {
      if (active.recorder && active.recorder.state !== 'inactive') {
        active.recorder.stop();
      }
    } catch (_) {}
    if (active.stream) {
      active.stream.getTracks().forEach((tr) => tr.stop());
    }
    state.activeRecorder = null;
  }

  async function uploadEnquiryAudio(enquiryId, category, items) {
    if (!items || !items.length) return [];
    const fd = new FormData();
    fd.append('category', category);
    const durations = [];
    for (const item of items) {
      fd.append('audio', item.file);
      durations.push(item.duration_sec || null);
    }
    fd.append('durations', JSON.stringify(durations));
    const res = await api(`/api/enquiries/${enquiryId}/audio`, {
      method: 'POST',
      body: fd,
    });
    return res.audio || [];
  }

  function renderVoicePickerControls(prefix) {
    return `
      <div class="voice-controls-row">
        <button type="button" class="voice-btn" id="${prefix}-rec-btn">
          ${ICONS.mic} <span>${esc(t('record_voice'))}</span>
        </button>
        <label class="voice-btn" for="${prefix}-aud-input">
          ${ICONS.upload} <span>${esc(t('upload_audio'))}</span>
        </label>
        <input id="${prefix}-aud-input" type="file" accept="audio/*" multiple class="sr-only" />
      </div>
      <div class="field-help">${esc(t('audio_hint'))}</div>
      <div id="${prefix}-audio-wrap"></div>
    `;
  }

  function renderDraftAudioList(items, prefix) {
    if (!items || !items.length) return '';
    return `
      <div class="audio-list">
        ${items
          .map((item, idx) => {
            if (!item.previewUrl) item.previewUrl = URL.createObjectURL(item.file);
            const durLabel = item.duration_sec ? ` • ${formatDuration(item.duration_sec)}` : '';
            return `
              <div class="audio-card">
                <div class="audio-card-top">
                  <span class="audio-card-name">🎤 ${esc(item.file.name || `Voice note ${idx + 1}`)}${durLabel}</span>
                  <button type="button" class="audio-del-btn" data-remove-audio-draft="${prefix}:${idx}" aria-label="Remove">${ICONS.close}</button>
                </div>
                <audio controls preload="metadata" src="${item.previewUrl}"></audio>
              </div>`;
          })
          .join('')}
      </div>
    `;
  }

  function bindVoiceWidget(rootEl, prefix, targetList, onImmediateItems = null) {
    const recBtn = rootEl.querySelector(`#${prefix}-rec-btn`);
    const fileInput = rootEl.querySelector(`#${prefix}-aud-input`);
    const wrap = rootEl.querySelector(`#${prefix}-audio-wrap`);
    if (!recBtn || !fileInput) return;

    const redraw = () => {
      if (!wrap || onImmediateItems) return;
      wrap.innerHTML = renderDraftAudioList(targetList, prefix);
      wrap.querySelectorAll('[data-remove-audio-draft]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.dataset.removeAudioDraft.split(':')[1], 10);
          const removed = targetList.splice(idx, 1)[0];
          if (removed && removed.previewUrl) {
            try { URL.revokeObjectURL(removed.previewUrl); } catch (_) {}
          }
          redraw();
        });
      });
    };

    const setBtnRecording = (isRec, elapsedSec = 0) => {
      if (isRec) {
        recBtn.classList.add('is-recording');
        recBtn.innerHTML = `<span class="rec-dot"></span><span>${esc(t('stop_recording'))} (${formatDuration(elapsedSec)})</span>`;
      } else {
        recBtn.classList.remove('is-recording');
        recBtn.innerHTML = `${ICONS.mic} <span>${esc(t('record_voice'))}</span>`;
      }
    };

    recBtn.addEventListener('click', async () => {
      if (state.activeRecorder && state.activeRecorder.key === prefix) {
        stopActiveRecorder(false);
        return;
      }
      if (state.activeRecorder) {
        stopActiveRecorder(true);
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
        showToast(t('mic_denied'), 'error');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const chosenMime = pickAudioMimeType();
        const recorder = chosenMime
          ? new MediaRecorder(stream, { mimeType: chosenMime })
          : new MediaRecorder(stream);

        const chunks = [];
        const startedAt = Date.now();
        const recState = { recorder, stream, timer: null, startedAt, key: prefix, discard: false };
        state.activeRecorder = recState;
        setBtnRecording(true, 0);

        recState.timer = setInterval(() => {
          const sec = (Date.now() - startedAt) / 1000;
          setBtnRecording(true, sec);
        }, 500);

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        recorder.onstop = async () => {
          clearInterval(recState.timer);
          stream.getTracks().forEach((tr) => tr.stop());
          if (state.activeRecorder === recState) state.activeRecorder = null;
          setBtnRecording(false);
          if (recState.discard || !chunks.length) return;

          const durationSec = Math.max(1, (Date.now() - startedAt) / 1000);
          const actualMime = (recorder.mimeType || chosenMime || 'audio/webm').split(';')[0];
          const ext = actualMime.includes('mp4') ? 'm4a' : actualMime.includes('ogg') ? 'ogg' : 'webm';
          const blob = new Blob(chunks, { type: actualMime });
          const file = new File([blob], `voice-${Date.now()}.${ext}`, { type: actualMime });
          const item = { file, duration_sec: durationSec };

          if (onImmediateItems) {
            await onImmediateItems([item]);
          } else {
            if (targetList.length < 10) targetList.push(item);
            redraw();
          }
        };

        recorder.start();
      } catch (_) {
        showToast(t('mic_denied'), 'error');
        setBtnRecording(false);
      }
    });

    fileInput.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length) return;
      const items = files.map((file) => ({ file, duration_sec: null }));
      if (onImmediateItems) {
        await onImmediateItems(items);
      } else {
        for (const it of items) {
          if (targetList.length < 10) targetList.push(it);
        }
        redraw();
      }
    });

    redraw();
  }

  function renderSavedAudioList(items, canDeleteFn) {
    if (!items || !items.length) {
      return `<div style="font-size:12.5px;color:var(--slate-400);margin-top:4px;">${esc(t('no_audio_yet'))}</div>`;
    }
    return `
      <div class="audio-list">
        ${items
          .map((aud) => {
            const dur = aud.duration_sec ? ` • ${formatDuration(aud.duration_sec)}` : '';
            const meta = `${aud.uploaded_by_name ? `${aud.uploaded_by_name} • ` : ''}${timeAgo(aud.created_at)}${dur}`;
            const showDel = canDeleteFn && canDeleteFn(aud);
            return `
              <div class="audio-card">
                <div class="audio-card-top">
                  <span class="audio-card-name">🎤 ${esc(meta)}</span>
                  ${showDel ? `<button type="button" class="audio-del-btn" data-delete-audio="${aud.id}" aria-label="Delete">${ICONS.trash}</button>` : ''}
                </div>
                <audio controls preload="metadata" src="${esc(aud.url)}"></audio>
              </div>`;
          })
          .join('')}
      </div>
    `;
  }

  // ---------------------------------------------------------------------------
  // Full-Screen Image Lightbox Viewer
  // ---------------------------------------------------------------------------
  function openLightbox(images, startIndex = 0, onDelete = null) {
    if (!images || !images.length) return;
    state.lightbox = {
      images: [...images],
      index: Math.max(0, Math.min(startIndex, images.length - 1)),
      onDelete,
    };
    renderLightbox();
  }

  function closeLightbox() {
    state.lightbox = null;
    lightboxRoot.classList.add('hidden');
    lightboxRoot.setAttribute('aria-hidden', 'true');
    lightboxRoot.innerHTML = '';
  }

  function renderLightbox() {
    if (!state.lightbox || !state.lightbox.images.length) {
      closeLightbox();
      return;
    }
    const { images, index, onDelete } = state.lightbox;
    const img = images[index];
    const hasMany = images.length > 1;
    const canDel = onDelete && onDelete.canDelete(img);

    lightboxRoot.innerHTML = `
      <div class="lightbox-header">
        <span class="lightbox-counter">${index + 1} / ${images.length}</span>
        <button class="icon-btn" id="lb-close-btn" aria-label="${esc(t('close'))}">${ICONS.close}</button>
      </div>
      <div class="lightbox-stage" id="lb-stage">
        ${hasMany ? `<button class="lightbox-nav-btn prev" id="lb-prev-btn" aria-label="Previous">‹</button>` : ''}
        <img src="${esc(img.url)}" alt="${esc(img.original_name || 'photo')}" />
        ${hasMany ? `<button class="lightbox-nav-btn next" id="lb-next-btn" aria-label="Next">›</button>` : ''}
      </div>
      <div class="lightbox-footer">
        <span class="lightbox-caption">${esc(img.original_name || '')}</span>
        <div style="display:flex;gap:8px;flex-shrink:0;">
          <a class="btn btn-secondary btn-sm" href="${esc(img.url)}" download="${esc(img.original_name || 'photo.jpg')}" style="text-decoration:none;">${ICONS.download} ${esc(t('download'))}</a>
          ${canDel ? `<button class="btn btn-danger-soft btn-sm" id="lb-delete-btn">${ICONS.trash}</button>` : ''}
        </div>
      </div>
    `;
    lightboxRoot.classList.remove('hidden');
    lightboxRoot.setAttribute('aria-hidden', 'false');

    lightboxRoot.querySelector('#lb-close-btn').addEventListener('click', closeLightbox);
    lightboxRoot.querySelector('#lb-prev-btn')?.addEventListener('click', () => {
      state.lightbox.index = (index - 1 + images.length) % images.length;
      renderLightbox();
    });
    lightboxRoot.querySelector('#lb-next-btn')?.addEventListener('click', () => {
      state.lightbox.index = (index + 1) % images.length;
      renderLightbox();
    });

    // Swipe support for Android & iPhone
    let touchStartX = 0;
    const stage = lightboxRoot.querySelector('#lb-stage');
    stage.addEventListener('touchstart', (e) => {
      touchStartX = e.touches[0].clientX;
    }, { passive: true });
    stage.addEventListener('touchend', (e) => {
      if (!hasMany) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      if (Math.abs(dx) > 45) {
        state.lightbox.index = dx < 0
          ? (index + 1) % images.length
          : (index - 1 + images.length) % images.length;
        renderLightbox();
      }
    }, { passive: true });

    const delBtn = lightboxRoot.querySelector('#lb-delete-btn');
    if (delBtn && onDelete) {
      delBtn.addEventListener('click', async () => {
        if (!window.confirm(t('delete_photo_confirm'))) return;
        try {
          await onDelete.run(img);
          state.lightbox.images.splice(index, 1);
          if (!state.lightbox.images.length) closeLightbox();
          else {
            state.lightbox.index = Math.min(index, state.lightbox.images.length - 1);
            renderLightbox();
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Service Worker, Web Push & iPhone/Android Unified Install
  // ---------------------------------------------------------------------------
  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return null;
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      reg.update().catch(() => {});
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (!event.data) return;
        if (event.data.type === 'NAVIGATE' && event.data.url) {
          handleUrlDeepLink(event.data.url);
        } else if (event.data.type === 'PUSH_RECEIVED' && state.user) {
          const p = event.data.payload || {};
          if (!p.silent && (state.user.role === 'sales' || state.user.role === 'manager' || p.forceSound)) {
            playAlertChime();
          }
          loadAllData({ quiet: true });
        }
      });
      return reg;
    } catch (err) {
      console.warn('SW registration failed:', err);
      return null;
    }
  }

  async function syncPushSubscriptionState({ registerIfGranted = false } = {}) {
    const plat = getPlatform();
    if (
      !plat.isSecure ||
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      state.pushPermission = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
      state.pushSubscribed = false;
      return;
    }

    state.pushPermission = Notification.permission;
    try {
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub && registerIfGranted && Notification.permission === 'granted' && state.vapidPublicKey) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(state.vapidPublicKey),
        });
      }
      if (sub) {
        state.pushSubscribed = true;
        // Always ensure server has this device linked to the currently signed-in user
        if (state.user) {
          await api('/api/push/subscribe', {
            method: 'POST',
            body: { subscription: sub.toJSON() },
          }).catch(() => {});
        }
      } else {
        state.pushSubscribed = false;
      }
    } catch (_) {
      state.pushSubscribed = false;
    }
  }

  function openIosPushSheet() {
    const plat = getPlatform();
    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <span class="platform-pill">iPhone / iPad</span>
          <h3 class="sheet-title">${esc(t('ios_push_title'))}</h3>
        </div>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      ${
        !plat.isIOSSafari
          ? `<div class="banner banner-amber" style="margin-bottom:12px;">
               <div class="banner-content">${ICONS.alert}<span>${t('ios_safari_warning')}</span></div>
             </div>`
          : ''
      }
      <div class="detail-block">
        <p style="margin:0 0 8px;font-size:13.5px;color:var(--slate-700);">${esc(t('ios_push_intro'))}</p>
        <ol class="install-steps">
          <li>${t('ios_step1')}</li>
          <li>${t('ios_step2')}</li>
          <li>${t('ios_step3')}</li>
          <li>${t('ios_step4')}</li>
        </ol>
      </div>
      <button class="btn btn-primary btn-block" data-close-sheet>${esc(t('got_it'))}</button>
    `);
  }

  /**
   * Unified "Enable" Push Notifications button for BOTH Android & iPhone!
   * CRITICAL FOR iOS SAFARI: `Notification.requestPermission()` MUST be invoked
   * directly inside the user click handler BEFORE any `await` calls!
   */
  async function enablePushNotifications() {
    const plat = getPlatform();

    if (!plat.isSecure) {
      openSheet(`
        <div class="sheet-handle"></div>
        <div class="sheet-header">
          <h3 class="sheet-title">${esc(t('push_notifs_label'))}</h3>
          <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
        </div>
        <div class="info-note">${t('https_push_warning')}</div>
        <button class="btn btn-primary btn-block" data-close-sheet>${esc(t('got_it'))}</button>
      `);
      return false;
    }

    // iPhone / iPad requires Home Screen installation before Web Push works
    if (plat.isIOS && !plat.isStandalone) {
      openIosPushSheet();
      return false;
    }

    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      if (plat.isIOS) {
        openIosPushSheet();
        return false;
      }
      showToast('Push alerts require Chrome (Android) or Safari 16.4+ (iPhone Home Screen) over HTTPS.', 'error');
      return false;
    }

    try {
      // Request permission IMMEDIATELY inside click gesture (required by iOS Safari!)
      const perm = await Notification.requestPermission();
      state.pushPermission = perm;
      if (perm !== 'granted') {
        showToast(t('push_denied_toast'), 'error');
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

      await api('/api/push/subscribe', {
        method: 'POST',
        body: { subscription: sub.toJSON() },
      });

      state.pushSubscribed = true;
      showToast(t('push_active_toast'), 'success');
      render();
      return true;
    } catch (err) {
      showToast(`${t('push_test_failed')} ${err.message}`, 'error');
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
        showToast(t('push_test_sent'), 'success');
      } else if (res.subscribed_devices === 0) {
        state.pushSubscribed = false;
        showToast(t('push_test_none'), 'error');
        render();
      } else if (res.errors && res.errors.length) {
        showToast(`${t('push_test_failed')} ${res.errors[0]}`, 'error');
      } else {
        showToast(t('push_test_none'), 'info');
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    if (state.user) render();
  });

  window.addEventListener('appinstalled', () => {
    state.installPrompt = null;
    showToast('KSR CRM installed!', 'success');
    if (state.user) render();
  });

  /**
   * Unified "Install" button for BOTH Android & iPhone!
   */
  async function triggerInstall() {
    const plat = getPlatform();
    if (!plat.isIOS && state.installPrompt) {
      state.installPrompt.prompt();
      const { outcome } = await state.installPrompt.userChoice;
      if (outcome === 'accepted') state.installPrompt = null;
      render();
      return;
    }

    if (plat.isIOS) {
      openSheet(`
        <div class="sheet-handle"></div>
        <div class="sheet-header">
          <div>
            <span class="platform-pill">iPhone / iPad</span>
            <h3 class="sheet-title">${esc(t('install_ios_title'))}</h3>
          </div>
          <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
        </div>
        ${
          !plat.isIOSSafari
            ? `<div class="banner banner-amber" style="margin-bottom:12px;">
                 <div class="banner-content">${ICONS.alert}<span>${t('ios_safari_warning')}</span></div>
               </div>`
            : ''
        }
        <div class="detail-block">
          <ol class="install-steps">
            <li>${t('ios_step1')}</li>
            <li>${t('ios_step2')}</li>
            <li>${t('ios_step3')}</li>
            <li>${t('ios_step4')}</li>
          </ol>
        </div>
        <button class="btn btn-primary btn-block" data-close-sheet>${esc(t('got_it'))}</button>
      `);
      return;
    }

    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <span class="platform-pill">Android</span>
          <h3 class="sheet-title">${esc(t('install_android_title'))}</h3>
        </div>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div class="detail-block">
        <ol class="install-steps">
          <li>${t('android_step1')}</li>
          <li>${t('android_step2')}</li>
          <li>${t('android_step3')}</li>
          <li>${t('android_step4')}</li>
        </ol>
      </div>
      <button class="btn btn-primary btn-block" data-close-sheet>${esc(t('got_it'))}</button>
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
    stopActiveRecorder(true);
    sheetRoot.classList.add('hidden');
    sheetRoot.setAttribute('aria-hidden', 'true');
    sheetRoot.innerHTML = '';
  }

  // ---------------------------------------------------------------------------
  // Data Loading & Live Polling
  // ---------------------------------------------------------------------------
  async function loadAllData({ quiet = false } = {}) {
    if (!state.user) return;
    try {
      const params = new URLSearchParams();
      if (state.filterType && state.filterType !== 'all') {
        params.set('item_type', state.filterType);
      }
      if (state.filterStatus && state.filterStatus !== 'all') {
        params.set('status', state.filterStatus);
        if (state.filterStatus === 'starred') {
          params.set('starred', '1');
        }
      }
      if ((isOwnerLikeRole(state.user.role) || state.user.role === 'manager') && state.filterStaff) {
        params.set('assigned_to', state.filterStaff);
      }
      if (state.searchQuery.trim()) {
        params.set('search', state.searchQuery.trim());
      }

      const reqs = [
        api('/api/enquiries/meta'),
        api(`/api/enquiries?${params.toString()}`),
        api('/api/notifications'),
      ];
      if (isOwnerLikeRole(state.user.role) || state.user.role === 'manager') reqs.push(api('/api/staff'));

      const results = await Promise.all(reqs);
      state.meta = results[0];
      state.enquiries =
        state.filterStatus === 'starred'
          ? (Array.isArray(results[1]) ? results[1] : []).filter(
              (e) => Boolean(e.is_starred) && e.status !== 'completed'
            )
          : results[1];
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

      if (isOwnerLikeRole(state.user.role) || state.user.role === 'manager') state.staff = results[3];

      if (!quiet) render();
      else if (state.activeTab !== 'create') render();
    } catch (err) {
      if (err.status === 401) {
        stopPolling();
        state.user = null;
        state.authView = 'login';
        render();
        return;
      }
      if (!quiet) showToast(err.message, 'error');
    }
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && sheetRoot.classList.contains('hidden') && !state.lightbox) {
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
      loadAllData({ quiet: true });
    }
  });

  function handleUrlDeepLink(urlStr) {
    try {
      const url = new URL(urlStr, window.location.origin);
      const eqId = url.searchParams.get('enquiry');
      if (eqId) {
        const parsed = parseInt(eqId, 10);
        if (!Number.isNaN(parsed)) {
          if (state.user) openEnquiryDetail(parsed);
          else state.pendingDeepLinkId = parsed;
        }
      }
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------
  async function boot() {
    // Force English (language toggle feature removed)
    setLang('en');
    document.documentElement.lang = 'en';
    registerServiceWorker();
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('enquiry')) {
      state.pendingDeepLinkId = parseInt(urlParams.get('enquiry'), 10);
    }

    try {
      state.boot = await api('/api/bootstrap');
      state.settings = state.boot.settings || state.settings;
      state.vapidPublicKey = state.boot.vapid_public_key;

      if (state.boot.needs_setup) {
        state.authView = 'setup';
      } else {
        state.authView = 'login';
        try {
          const me = await api('/api/auth/me');
          state.user = me.user;
          state.settings = me.settings || state.settings;
          state.vapidPublicKey = me.vapid_public_key || state.vapidPublicKey;
          state.unreadCount = me.unread_notifications || 0;
          if (me.user.preferred_lang && !localStorage.getItem('ksr_lang')) {
            setLang(me.user.preferred_lang);
          }
          state.activeTab = 'dashboard';
          await syncPushSubscriptionState({ registerIfGranted: true });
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
    } catch (_) {
      showToast('Unable to reach server. Please refresh.', 'error');
    }

    render();
  }

  async function onAuthenticated(res) {
    state.user = res.user;
    state.settings = res.settings || state.settings;
    state.activeTab = 'dashboard';
    // Sync current UI language with account preference on backend
    if (getLang() !== res.user.preferred_lang) {
      api('/api/auth/language', { method: 'PATCH', body: { lang: getLang() } }).catch(() => {});
    }
    await syncPushSubscriptionState({ registerIfGranted: true });
    await loadAllData();
    startPolling();
    if (state.pendingDeepLinkId) {
      const id = state.pendingDeepLinkId;
      state.pendingDeepLinkId = null;
      openEnquiryDetail(id);
    }
  }

  // ---------------------------------------------------------------------------
  // Core Actions
  // ---------------------------------------------------------------------------
  async function handleCallNow(enquiryId, btnEl = null) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.dataset.prevHtml = btnEl.innerHTML;
      btnEl.textContent = '…';
    }
    try {
      const res = await api(`/api/enquiries/${enquiryId}/call`, { method: 'POST' });
      const idx = state.enquiries.findIndex((e) => e.id === enquiryId);
      if (idx !== -1 && res.enquiry) state.enquiries[idx] = res.enquiry;
      showToast(t('owner_notified_dialer'), 'success');

      const a = document.createElement('a');
      a.href = res.redirect_url;
      a.rel = 'noreferrer noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();

      setTimeout(() => loadAllData({ quiet: false }), 600);
    } catch (err) {
      showToast(err.message, 'error');
      if (btnEl && btnEl.dataset.prevHtml) {
        btnEl.disabled = false;
        btnEl.innerHTML = btnEl.dataset.prevHtml;
      }
    }
  }

  function openCompleteSheet(enquiry) {
    const isSales = state.user.role === 'sales';
    const draftFiles = [];
    const draftAudio = [];
    const typeLbl = getTypeLabels(enquiry.item_type || 'enquiry');
    const sheetTitle = isSales ? t('propose_closure_title') : typeLbl.closeTitle;
    const submitLabel = isSales ? t('propose_closure_submit') : t('mark_complete');
    const successToast = isSales ? t('propose_closure_toast') : t('enquiry_completed_toast');

    const notCalledWarning =
      (!enquiry.item_type || enquiry.item_type === 'enquiry') && enquiry.call_count === 0
        ? `<div class="banner banner-amber" style="margin-bottom:12px;">
             <div class="banner-content">${ICONS.alert}<span>${t('not_called_warn')}</span></div>
           </div>`
        : '';

    const drawCompleteDrafts = () => {
      const wrap = sheetRoot.querySelector('#complete-thumbs-wrap');
      if (!wrap) return;
      wrap.innerHTML = renderDraftThumbs(draftFiles, 'complete');
      wrap.querySelectorAll('[data-remove-draft]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.dataset.removeDraft.split(':')[1], 10);
          draftFiles.splice(idx, 1);
          drawCompleteDrafts();
        });
      });
    };

    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <h3 class="sheet-title">${esc(sheetTitle)}</h3>
          <div style="font-size:13px;color:var(--slate-500);margin-top:2px;">${esc(itemDisplayTitle(enquiry))}${enquiry.product_name ? ` • ${esc(enquiry.product_name)}` : ''}</div>
        </div>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      ${notCalledWarning}
      <div id="complete-error" class="form-error hidden"></div>
      <form id="complete-form">
        <div class="field">
          <label for="completion-notes">${esc(t('call_notes_label'))}</label>
          <textarea id="completion-notes" name="notes" placeholder="${esc(t('call_notes_ph'))}" required></textarea>
          <div class="field-help">${esc(t('call_notes_help'))}</div>
        </div>
        <div class="field">
          <label>${esc(t('completion_photos'))}</label>
          <label class="img-picker-btn" for="complete-img-input">
            ${ICONS.camera} <span>${esc(t('add_photos'))}</span>
          </label>
          <input id="complete-img-input" type="file" accept="image/*" multiple class="sr-only" />
          <div class="field-help">${esc(t('upload_photos_hint'))}</div>
          <div id="complete-thumbs-wrap"></div>
        </div>
        <div class="field">
          <label>${esc(t('completion_audio'))}</label>
          ${renderVoicePickerControls('complete-voice')}
        </div>
        <div class="button-row">
          <button type="button" class="btn btn-secondary" data-close-sheet>${esc(t('cancel'))}</button>
          <button type="submit" class="btn btn-emerald" id="complete-submit-btn">${ICONS.check} ${esc(submitLabel)}</button>
        </div>
      </form>
    `);

    const notesEl = sheetRoot.querySelector('#completion-notes');

    sheetRoot.querySelector('#complete-img-input').addEventListener('change', (e) => {
      const picked = Array.from(e.target.files || []);
      for (const f of picked) {
        if (draftFiles.length < 10) draftFiles.push(f);
      }
      e.target.value = '';
      drawCompleteDrafts();
    });

    bindVoiceWidget(sheetRoot, 'complete-voice', draftAudio);

    sheetRoot.querySelector('#complete-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.activeRecorder) stopActiveRecorder(true);
      const errBox = sheetRoot.querySelector('#complete-error');
      const submitBtn = sheetRoot.querySelector('#complete-submit-btn');
      const notes = notesEl.value.trim();
      if (notes.length < 3) {
        errBox.textContent = t('notes_required_err');
        errBox.classList.remove('hidden');
        return;
      }
      errBox.classList.add('hidden');
      submitBtn.disabled = true;
      submitBtn.textContent = draftFiles.length
        ? t('uploading_photos')
        : draftAudio.length
        ? t('uploading_audio')
        : t('saving');
      try {
        if (draftFiles.length > 0) {
          await uploadEnquiryImages(enquiry.id, 'completion', draftFiles);
        }
        if (draftAudio.length > 0) {
          submitBtn.textContent = t('uploading_audio');
          await uploadEnquiryAudio(enquiry.id, 'completion', draftAudio);
        }
        await api(`/api/enquiries/${enquiry.id}/complete`, {
          method: 'POST',
          body: { notes },
        });
        closeSheet();
        showToast(successToast, 'success');
        await loadAllData();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
        submitBtn.disabled = false;
        submitBtn.innerHTML = `${ICONS.check} ${esc(submitLabel)}`;
      }
    });
  }

  function openSnoozeSheet(enquiry) {
    const isPrivileged = isOwnerLikeRole(state.user.role) || state.user.role === 'manager';
    const defaultDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const defaultLocal = `${defaultDate.getFullYear()}-${pad(defaultDate.getMonth() + 1)}-${pad(defaultDate.getDate())}T11:00`;

    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <h3 class="sheet-title">${esc(t('snooze_sheet_title'))}</h3>
          <div style="font-size:13px;color:var(--slate-500);margin-top:2px;">${esc(itemDisplayTitle(enquiry))}</div>
        </div>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div id="snooze-error" class="form-error hidden"></div>
      <form id="snooze-form">
        <div class="field">
          <label for="snooze-until">${esc(t('snooze_until_label'))}</label>
          <input id="snooze-until" type="datetime-local" value="${defaultLocal}" required />
        </div>
        <div class="field">
          <label for="snooze-reason">${esc(t('snooze_reason_label'))}</label>
          <textarea id="snooze-reason" placeholder="${esc(t('snooze_reason_ph'))}"></textarea>
        </div>
        <div class="button-row">
          <button type="button" class="btn btn-secondary" data-close-sheet>${esc(t('cancel'))}</button>
          <button type="submit" class="btn btn-amber">${esc(isPrivileged ? t('set_snooze_btn') : t('request_snooze_btn'))}</button>
        </div>
      </form>
    `);

    sheetRoot.querySelector('#snooze-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = sheetRoot.querySelector('#snooze-error');
      const rawVal = sheetRoot.querySelector('#snooze-until').value;
      const reason = sheetRoot.querySelector('#snooze-reason').value.trim();
      const parsed = new Date(rawVal);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        errBox.textContent = 'Please select a future date and time.';
        errBox.classList.remove('hidden');
        return;
      }
      try {
        await api(`/api/enquiries/${enquiry.id}/snooze-request`, {
          method: 'POST',
          body: { snooze_until: parsed.toISOString(), snooze_reason: reason },
        });
        showToast(isPrivileged ? t('snooze_approved_toast') : t('snooze_requested_toast'), 'success');
        closeSheet();
        await loadAllData();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });
  }

  function openRejectClosureSheet(enquiry) {
    const draftFiles = [];
    const draftAudio = [];

    const drawDrafts = () => {
      const wrap = sheetRoot.querySelector('#reject-thumbs-wrap');
      if (!wrap) return;
      wrap.innerHTML = renderDraftThumbs(draftFiles, 'reject');
      wrap.querySelectorAll('[data-remove-draft]').forEach((btn) => {
        btn.addEventListener('click', () => {
          draftFiles.splice(parseInt(btn.dataset.removeDraft.split(':')[1], 10), 1);
          drawDrafts();
        });
      });
    };

    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <h3 class="sheet-title">${esc(t('reject_sheet_title'))}</h3>
          <div style="font-size:13px;color:var(--slate-500);margin-top:2px;">${esc(itemDisplayTitle(enquiry))}</div>
        </div>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div id="reject-error" class="form-error hidden"></div>
      <form id="reject-form">
        <div class="field">
          <label for="reject-notes">${esc(t('reject_notes_label'))}</label>
          <textarea id="reject-notes" name="notes" placeholder="${esc(t('reject_notes_ph'))}" required></textarea>
        </div>
        <div class="field">
          <label>${esc(t('reject_media_label'))}</label>
          <label class="img-picker-btn" for="reject-img-input">
            ${ICONS.camera} <span>${esc(t('add_photos'))}</span>
          </label>
          <input id="reject-img-input" type="file" accept="image/*" multiple class="sr-only" />
          <div id="reject-thumbs-wrap"></div>
        </div>
        <div class="field">
          <label>${esc(t('reject_audio_label'))}</label>
          ${renderVoicePickerControls('reject-voice')}
        </div>
        <div class="button-row">
          <button type="button" class="btn btn-secondary" data-close-sheet>${esc(t('cancel'))}</button>
          <button type="submit" class="btn btn-danger-soft" id="reject-submit-btn">${esc(t('reject_submit_btn'))}</button>
        </div>
      </form>
    `);

    sheetRoot.querySelector('#reject-img-input').addEventListener('change', (e) => {
      for (const f of Array.from(e.target.files || [])) {
        if (draftFiles.length < 10) draftFiles.push(f);
      }
      e.target.value = '';
      drawDrafts();
    });

    bindVoiceWidget(sheetRoot, 'reject-voice', draftAudio);

    sheetRoot.querySelector('#reject-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.activeRecorder) stopActiveRecorder(true);
      const errBox = sheetRoot.querySelector('#reject-error');
      const submitBtn = sheetRoot.querySelector('#reject-submit-btn');
      const notes = sheetRoot.querySelector('#reject-notes').value.trim();
      if (notes.length < 2) {
        errBox.textContent = t('notes_required_err');
        errBox.classList.remove('hidden');
        return;
      }
      errBox.classList.add('hidden');
      submitBtn.disabled = true;
      submitBtn.textContent = t('saving');
      try {
        if (draftFiles.length > 0) {
          await uploadEnquiryImages(enquiry.id, 'rejection', draftFiles);
        }
        if (draftAudio.length > 0) {
          await uploadEnquiryAudio(enquiry.id, 'rejection', draftAudio);
        }
        await api(`/api/enquiries/${enquiry.id}/reject-closure`, {
          method: 'POST',
          body: { notes },
        });
        closeSheet();
        showToast(t('reject_success_toast'), 'success');
        await loadAllData();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
        submitBtn.disabled = false;
        submitBtn.textContent = t('reject_submit_btn');
      }
    });
  }

  async function openEnquiryDetail(id) {
    try {
      const enquiry = await api(`/api/enquiries/${id}`);
      const isOwner = isOwnerLikeRole(state.user.role);
      const isManager = state.user.role === 'manager';
      const canManagePipeline = isOwner || isManager;
      const isOverdue = enquiry.status === 'pending' && enquiry.reminder_count > 0;
      const sm = statusMetaFor(enquiry);
      const statusClass = sm.cls;
      const statusLabel = sm.isOverdue
        ? `${t('status_overdue')} (${enquiry.reminder_count}x)`
        : enquiry.status === 'pending'
        ? t('status_awaiting')
        : sm.label;

      const isEnquiry = !enquiry.item_type || enquiry.item_type === 'enquiry';
      const isCustComplaint = enquiry.item_type === 'complaint' && enquiry.complaint_category === 'customer';
      const showCustomerFields = isEnquiry || isCustComplaint;
      const displayTitle = itemDisplayTitle(enquiry);
      const typeLbl = getTypeLabels(enquiry.item_type || 'enquiry');
      const isSnoozeApproved =
        enquiry.snooze_status === 'approved' &&
        enquiry.snooze_until &&
        Date.parse(enquiry.snooze_until) > Date.now();
      const isSnoozeRequested = enquiry.snooze_status === 'requested' && enquiry.snooze_until;

      const managerSelfOpt =
        isManager && !state.staff.some((s) => s.id === state.user.id)
          ? `<option value="${state.user.id}" ${enquiry.assigned_to === state.user.id ? 'selected' : ''}>${esc(state.user.name)} (${esc(t('manager'))})</option>`
          : '';
      const otherAssigneeOpt =
        isManager &&
        enquiry.assigned_to &&
        enquiry.assigned_to !== state.user.id &&
        !state.staff.some((s) => s.id === enquiry.assigned_to)
          ? `<option value="${enquiry.assigned_to}" selected disabled>${esc(enquiry.assigned_to_name || 'Assigned Member')}</option>`
          : '';
      const staffOptions = canManagePipeline
        ? managerSelfOpt +
          otherAssigneeOpt +
          state.staff
            .filter((s) => (isOwner || s.role === 'sales') && (s.is_active || s.id === enquiry.assigned_to))
            .map(
              (s) =>
                `<option value="${s.id}" ${s.id === enquiry.assigned_to ? 'selected' : ''}>${esc(s.name)} (${esc(s.role === 'admin' ? 'Admin' : s.role === 'manager' ? t('manager') : t('sales'))})${s.is_active ? '' : ` (${t('inactive')})`}</option>`
            )
            .join('')
        : '';

      const enquiryImgs = enquiry.enquiry_images || [];
      const completionImgs = enquiry.completion_images || [];
      const rejectionImgs = enquiry.rejection_images || [];
      const enquiryAudio = enquiry.enquiry_audio || [];
      const completionAudio = enquiry.completion_audio || [];
      const rejectionAudio = enquiry.rejection_audio || [];
      const isCreator = enquiry.created_by === state.user.id;
      const canEditEnquiryMedia = isOwner || isCreator;
      const canEditCompletionMedia = isOwner || isManager || enquiry.assigned_to === state.user.id || isCreator;
      const canDeleteAudioFn = (aud) => isOwner || aud.uploaded_by === state.user.id;

      const renderGallery = (imgs, gridKey) => {
        if (!imgs.length) return `<div style="font-size:12.5px;color:var(--slate-400);margin-top:4px;">${esc(t('no_photos_yet'))}</div>`;
        return `
          <div class="thumb-grid">
            ${imgs
              .map(
                (img, idx) => `
                <div class="thumb-item" data-open-img="${gridKey}:${idx}">
                  <img src="${esc(img.url)}" alt="${esc(img.original_name || 'photo')}" loading="lazy" />
                </div>`
              )
              .join('')}
          </div>`;
      };

      const callLogsHtml =
        enquiry.call_logs && enquiry.call_logs.length > 0
          ? `<div class="call-timeline">
              ${enquiry.call_logs
                .map(
                  (c) => `
                  <div class="timeline-item">
                    <span class="timeline-dot"></span>
                    <span><strong>${esc(c.staff_name || 'Staff')}</strong> • ${esc(formatDateTime(c.called_at))}</span>
                  </div>`
                )
                .join('')}
            </div>`
          : `<div style="font-size:13px;color:var(--slate-500);">${esc(t('no_calls_yet'))}</div>`;

      openSheet(`
        <div class="sheet-handle"></div>
        <div class="sheet-header">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;">
              <span class="type-badge ${esc(enquiry.item_type || 'enquiry')}">${esc(itemTypeBadgeText(enquiry))}</span>
              <span class="status-pill ${statusClass}">${esc(statusLabel)}</span>
            </div>
            <h3 class="sheet-title">${esc(displayTitle)}</h3>
            ${enquiry.product_name ? `<div class="card-product">${ICONS.box} ${esc(enquiry.product_name)}</div>` : ''}
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            ${renderStarButtonHtml(enquiry)}
            <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
          </div>
        </div>

        ${
          showCustomerFields && enquiry.has_phone
            ? canManagePipeline
              ? `<div class="detail-block">
                  <div class="detail-label">${esc(t('phone_owner_label'))}${isCustComplaint && enquiry.customer_name ? ` • ${esc(enquiry.customer_name)}` : ''}</div>
                  <div class="detail-phone-row">
                    <strong style="font-size:17px;font-variant-numeric:tabular-nums;">${esc(enquiry.customer_phone)}</strong>
                    <div style="display:flex;gap:6px;">
                      <button class="btn btn-secondary btn-sm" id="copy-owner-phone">${ICONS.copy} ${esc(t('copy'))}</button>
                      <a class="btn btn-emerald btn-sm" href="tel:${esc(enquiry.customer_phone)}" style="text-decoration:none;">${ICONS.phone} ${esc(t('call'))}</a>
                    </div>
                  </div>
                </div>`
              : `<div class="detail-block" style="display:flex;align-items:center;gap:8px;color:var(--slate-600);font-size:13.5px;">
                  ${ICONS.lock} <span>${t('number_protected_detail')}</span>
                </div>`
            : ''
        }

        ${
          enquiry.rejection_notes || rejectionImgs.length > 0 || rejectionAudio.length > 0
            ? `<div class="rejection-box">
                 <div class="detail-label" style="color:var(--rose-700);">${esc(t('rejection_feedback_label'))}${enquiry.rejected_at ? ` • ${esc(formatDateTime(enquiry.rejected_at))}` : ''}</div>
                 ${enquiry.rejection_notes ? `<div class="detail-value" style="color:var(--rose-700);margin-top:4px;">${esc(enquiry.rejection_notes)}</div>` : ''}
                 ${enquiry.rejected_by_name ? `<div class="field-help" style="color:var(--rose-700);margin-top:6px;">${esc(t('rejected_by_label'))}: <strong>${esc(enquiry.rejected_by_name)}</strong></div>` : ''}
                 ${rejectionImgs.length > 0 ? renderGallery(rejectionImgs, 'rejection') : ''}
                 ${rejectionAudio.length > 0 ? renderSavedAudioList(rejectionAudio, () => canManagePipeline) : ''}
               </div>`
            : ''
        }

        ${
          enquiry.status === 'closure_requested'
            ? `<div class="review-box">
                 <div class="detail-label" style="color:#9d174d;">${esc(t('closure_review_title'))}</div>
                 ${enquiry.completion_notes ? `<div class="detail-value" style="color:#831843;margin-top:4px;">${esc(enquiry.completion_notes)}</div>` : ''}
                 ${enquiry.closure_requested_by_name ? `<div class="field-help" style="color:#9d174d;margin-top:6px;">${esc(t('proposed_by_label'))}: <strong>${esc(enquiry.closure_requested_by_name)}</strong>${enquiry.closure_requested_at ? ` • ${esc(formatDateTime(enquiry.closure_requested_at))}` : ''}</div>` : ''}
               </div>`
            : ''
        }

        <div class="detail-block">
          <div class="detail-label">${esc(typeLbl.descLabel)}</div>
          <div class="detail-value">${enquiry.description ? esc(enquiry.description) : `<span style="color:var(--slate-400);">${esc(t('no_desc'))}</span>`}</div>
          ${enquiry.created_by_name ? `<div class="field-help" style="margin-top:8px;">${esc(t('added_by'))}: <strong>${esc(enquiry.created_by_name)}</strong> • ${esc(formatDateTime(enquiry.created_at))}</div>` : ''}
        </div>

        <div class="detail-block">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div class="detail-label" style="margin:0;">${esc(typeLbl.photosLabel)} (${enquiryImgs.length})</div>
            ${
              canEditEnquiryMedia && enquiryImgs.length < 10
                ? `<label class="link-btn" for="detail-add-eq-img" style="cursor:pointer;">+ ${esc(t('add_photos'))}</label>
                   <input id="detail-add-eq-img" type="file" accept="image/*" multiple class="sr-only" />`
                : ''
            }
          </div>
          ${renderGallery(enquiryImgs, 'enquiry')}
        </div>

        <div class="detail-block">
          <div class="detail-label" style="margin-bottom:6px;">${esc(typeLbl.audioLabel)} (${enquiryAudio.length})</div>
          ${canEditEnquiryMedia && enquiryAudio.length < 10 ? renderVoicePickerControls('detail-eq-voice') : ''}
          ${renderSavedAudioList(enquiryAudio, canDeleteAudioFn)}
        </div>

        ${
          isSnoozeRequested || isSnoozeApproved
            ? `<div class="snooze-box">
                 <div class="detail-label" style="color:var(--amber-700);">${esc(isSnoozeRequested ? t('snooze_pending_label') : t('snooze_active_label'))}</div>
                 <div class="detail-value" style="color:var(--amber-700);font-weight:700;">${esc(formatDateTime(enquiry.snooze_until))}</div>
                 ${enquiry.snooze_reason ? `<div class="field-help" style="color:var(--amber-700);">${esc(enquiry.snooze_reason)}</div>` : ''}
                 ${
                   canManagePipeline && isSnoozeRequested
                     ? `<div class="button-row" style="margin-top:8px;">
                          <button type="button" class="btn btn-emerald btn-sm" id="detail-snooze-approve">${esc(t('approve_snooze'))}</button>
                          <button type="button" class="btn btn-danger-soft btn-sm" id="detail-snooze-reject">${esc(t('reject_snooze'))}</button>
                        </div>`
                     : canManagePipeline && isSnoozeApproved
                     ? `<button type="button" class="btn btn-secondary btn-sm" id="detail-snooze-clear" style="margin-top:8px;">${esc(t('clear_snooze'))}</button>`
                     : ''
                 }
               </div>`
            : ''
        }

        ${
          enquiry.completion_notes || completionImgs.length > 0 || completionAudio.length > 0 || enquiry.status === 'completed'
            ? `<div class="detail-block" style="background:var(--emerald-50);border-color:#a7f3d0;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                  <div class="detail-label" style="color:var(--emerald-700);margin:0;">${esc(t('completion_notes_label'))}${enquiry.completed_at ? ` • ${esc(formatDateTime(enquiry.completed_at))}` : ''}</div>
                </div>
                ${enquiry.completion_notes ? `<div class="detail-value" style="color:var(--emerald-700);margin-top:4px;">${esc(enquiry.completion_notes)}</div>` : ''}
                ${enquiry.completed_by_name ? `<div class="field-help" style="color:var(--emerald-700);margin-top:6px;">${esc(t('closed_by'))}: <strong>${esc(enquiry.completed_by_name)}</strong></div>` : ''}
                <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;">
                  <div class="detail-label" style="color:var(--emerald-700);margin:0;">${esc(t('completion_photos'))} (${completionImgs.length})</div>
                  ${
                    canEditCompletionMedia && completionImgs.length < 10
                      ? `<label class="link-btn" for="detail-add-comp-img" style="color:var(--emerald-700);cursor:pointer;">+ ${esc(t('add_photos'))}</label>
                         <input id="detail-add-comp-img" type="file" accept="image/*" multiple class="sr-only" />`
                      : ''
                  }
                </div>
                ${renderGallery(completionImgs, 'completion')}
                <div class="detail-label" style="color:var(--emerald-700);margin:12px 0 6px;">${esc(t('completion_audio'))} (${completionAudio.length})</div>
                ${canEditCompletionMedia && completionAudio.length < 10 ? renderVoicePickerControls('detail-comp-voice') : ''}
                ${renderSavedAudioList(completionAudio, canDeleteAudioFn)}
              </div>`
            : ''
        }

        ${
          canManagePipeline
            ? `<div class="detail-block">
                <div class="detail-label">${esc(t('assigned_member_label'))}</div>
                <div style="display:flex;gap:8px;margin-top:6px;">
                  <select id="detail-reassign-select" style="flex:1;height:40px;border-radius:10px;border:1.5px solid var(--slate-200);padding:0 10px;background:#fff;">
                    <option value="">${esc(t('unassigned'))}</option>
                    ${staffOptions}
                  </select>
                  <button class="btn btn-primary btn-sm" id="detail-reassign-btn">${esc(t('save'))}</button>
                </div>
                <div class="detail-label" style="margin-top:12px;">${esc(t('reminder_freq_label'))}</div>
                <div style="display:flex;gap:8px;margin-top:6px;">
                  <select id="detail-reminder-select" style="flex:1;height:40px;border-radius:10px;border:1.5px solid var(--slate-200);padding:0 10px;background:#fff;">
                    ${buildReminderOptionsHtml(enquiry.reminder_interval_minutes || 60)}
                  </select>
                  <button class="btn btn-secondary btn-sm" id="detail-reminder-save-btn">${esc(t('save'))}</button>
                </div>
                ${
                  enquiry.status === 'pending' && enquiry.assigned_to && enquiry.next_reminder_at
                    ? `<div class="field-help" style="margin-top:7px;">${ICONS.clock} ${esc(formatCountdown(enquiry.next_reminder_at))}</div>`
                    : ''
                }
              </div>`
            : ''
        }

        <div class="detail-block">
          <div class="detail-label">${esc(t('call_activity'))} (${enquiry.call_count})</div>
          ${callLogsHtml}
        </div>

        <div class="button-stack" style="margin-top:14px;">
          ${
            !canManagePipeline && enquiry.status !== 'completed'
              ? `${showCustomerFields && enquiry.has_phone ? `<button class="btn btn-call btn-block" id="detail-call-btn">${ICONS.phone} ${esc(enquiry.call_count > 0 ? t('call_customer_again') : t('call_now'))}</button>` : ''}
                 ${enquiry.status !== 'closure_requested' ? `<button class="btn btn-primary btn-block" id="detail-complete-btn">${ICONS.checkCircle} ${esc(t('propose_closure_btn'))}</button>` : ''}`
              : ''
          }
          ${
            isManager && enquiry.status !== 'completed' && enquiry.status !== 'closure_requested'
              ? `<button class="btn btn-primary btn-block" id="detail-complete-btn">${ICONS.checkCircle} ${esc(t('propose_closure_btn'))}</button>`
              : ''
          }
          ${
            isOwner && enquiry.status === 'closure_requested'
              ? `<div class="button-row">
                   <button class="btn btn-emerald" id="detail-approve-closure-btn">${ICONS.check} ${esc(t('approve_closure_btn'))}</button>
                   <button class="btn btn-danger-soft" id="detail-reject-closure-btn">${esc(t('reject_closure_btn'))}</button>
                 </div>`
              : ''
          }
          ${
            isOwner && enquiry.status !== 'completed' && enquiry.status !== 'closure_requested'
              ? `<button class="btn btn-emerald btn-block" id="detail-complete-btn">${ICONS.checkCircle} ${esc(t('mark_enquiry_closed'))}</button>`
              : ''
          }
          ${
            enquiry.status !== 'completed' && enquiry.assigned_to
              ? `<button class="btn btn-secondary btn-block" id="detail-snooze-btn">${ICONS.clock} ${esc(canManagePipeline ? t('set_snooze_btn') : t('request_snooze_btn'))}</button>`
              : ''
          }
          ${
            canManagePipeline && enquiry.status !== 'completed' && enquiry.assigned_to
              ? `<button class="btn btn-amber btn-block" id="detail-remind-btn">${ICONS.bellRing} ${esc(t('send_reminder_nudge'))}</button>`
              : ''
          }
          ${
            isOwner
              ? `<div class="button-row">
                   <button class="btn btn-secondary" id="detail-edit-btn">${esc(typeLbl.editTitle)}</button>
                   <button class="btn btn-danger-soft" id="detail-delete-btn">${esc(t('delete'))}</button>
                 </div>`
              : ''
          }
        </div>
      `);

      // Gallery Lightbox bindings
      const deleteHandler = {
        canDelete: (img) => isOwner || (img.uploaded_by === state.user.id && img.category === 'completion'),
        run: async (img) => {
          await api(`/api/images/${img.id}`, { method: 'DELETE' });
          await loadAllData({ quiet: true });
          openEnquiryDetail(id);
        },
      };

      sheetRoot.querySelectorAll('[data-open-img]').forEach((el) => {
        el.addEventListener('click', () => {
          const [key, idxStr] = el.dataset.openImg.split(':');
          const list = key === 'enquiry' ? enquiryImgs : key === 'rejection' ? rejectionImgs : completionImgs;
          openLightbox(list, parseInt(idxStr, 10), deleteHandler);
        });
      });

      sheetRoot.querySelector('#detail-approve-closure-btn')?.addEventListener('click', async () => {
        try {
          await api(`/api/enquiries/${enquiry.id}/approve-closure`, { method: 'POST', body: {} });
          showToast(t('approve_success_toast'), 'success');
          closeSheet();
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      sheetRoot.querySelector('#detail-reject-closure-btn')?.addEventListener('click', () => {
        openRejectClosureSheet(enquiry);
      });

      sheetRoot.querySelector('#detail-snooze-btn')?.addEventListener('click', () => {
        openSnoozeSheet(enquiry);
      });
      sheetRoot.querySelector('#detail-snooze-approve')?.addEventListener('click', async () => {
        try {
          await api(`/api/enquiries/${enquiry.id}/snooze-approve`, { method: 'POST', body: {} });
          showToast(t('snooze_approved_toast'), 'success');
          await loadAllData({ quiet: true });
          openEnquiryDetail(id);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      sheetRoot.querySelector('#detail-snooze-reject')?.addEventListener('click', async () => {
        try {
          await api(`/api/enquiries/${enquiry.id}/snooze-reject`, { method: 'POST', body: {} });
          showToast(t('snooze_rejected_toast'), 'info');
          await loadAllData({ quiet: true });
          openEnquiryDetail(id);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      sheetRoot.querySelector('#detail-snooze-clear')?.addEventListener('click', async () => {
        try {
          await api(`/api/enquiries/${enquiry.id}/snooze-clear`, { method: 'POST', body: {} });
          showToast(t('synced'), 'success');
          await loadAllData({ quiet: true });
          openEnquiryDetail(id);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      sheetRoot.querySelector('#detail-reminder-save-btn')?.addEventListener('click', async () => {
        const val = parseInt(sheetRoot.querySelector('#detail-reminder-select').value, 10);
        try {
          await api(`/api/enquiries/${enquiry.id}`, {
            method: 'PATCH',
            body: { reminder_interval_minutes: val },
          });
          showToast(t('synced'), 'success');
          await loadAllData({ quiet: true });
          openEnquiryDetail(id);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      sheetRoot.querySelectorAll('[data-star-id]').forEach((btn) => {
        btn.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          try {
            const updated = await api(`/api/enquiries/${enquiry.id}/star`, { method: 'POST', body: {} });
            btn.classList.toggle('starred', updated.is_starred);
            btn.innerHTML = updated.is_starred ? ICONS.starFilled : ICONS.starOutline;
            await loadAllData({ quiet: true });
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      // Add more images directly inside Detail sheet
      const addEqImg = sheetRoot.querySelector('#detail-add-eq-img');
      if (addEqImg) {
        addEqImg.addEventListener('change', async (e) => {
          const files = Array.from(e.target.files || []);
          if (!files.length) return;
          showToast(t('uploading_photos'), 'info');
          try {
            const added = await uploadEnquiryImages(id, 'enquiry', files);
            showToast(`${added.length} ${t('photo_uploaded')}`, 'success');
            await loadAllData({ quiet: true });
            openEnquiryDetail(id);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }

      const addCompImg = sheetRoot.querySelector('#detail-add-comp-img');
      if (addCompImg) {
        addCompImg.addEventListener('change', async (e) => {
          const files = Array.from(e.target.files || []);
          if (!files.length) return;
          showToast(t('uploading_photos'), 'info');
          try {
            const added = await uploadEnquiryImages(id, 'completion', files);
            showToast(`${added.length} ${t('photo_uploaded')}`, 'success');
            await loadAllData({ quiet: true });
            openEnquiryDetail(id);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }

      // Immediate voice recorder / uploader inside Detail sheet
      if (canEditEnquiryMedia && enquiryAudio.length < 10) {
        bindVoiceWidget(sheetRoot, 'detail-eq-voice', [], async (items) => {
          showToast(t('uploading_audio'), 'info');
          try {
            const added = await uploadEnquiryAudio(id, 'enquiry', items);
            showToast(`${added.length} ${t('audio_uploaded')}`, 'success');
            await loadAllData({ quiet: true });
            openEnquiryDetail(id);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }
      if (canEditCompletionMedia && completionAudio.length < 10) {
        bindVoiceWidget(sheetRoot, 'detail-comp-voice', [], async (items) => {
          showToast(t('uploading_audio'), 'info');
          try {
            const added = await uploadEnquiryAudio(id, 'completion', items);
            showToast(`${added.length} ${t('audio_uploaded')}`, 'success');
            await loadAllData({ quiet: true });
            openEnquiryDetail(id);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }
      sheetRoot.querySelectorAll('[data-delete-audio]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!window.confirm(t('delete_audio_confirm'))) return;
          try {
            await api(`/api/audio/${parseInt(btn.dataset.deleteAudio, 10)}`, { method: 'DELETE' });
            await loadAllData({ quiet: true });
            openEnquiryDetail(id);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      sheetRoot.querySelector('#detail-call-btn')?.addEventListener('click', () => {
        closeSheet();
        handleCallNow(enquiry.id);
      });
      sheetRoot.querySelector('#detail-complete-btn')?.addEventListener('click', () => openCompleteSheet(enquiry));
      sheetRoot.querySelector('#copy-owner-phone')?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(enquiry.customer_phone);
          showToast('Copied!', 'success');
        } catch (_) {
          showToast(enquiry.customer_phone, 'info');
        }
      });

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
            showToast(t('synced'), 'success');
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
            showToast(t('synced'), 'success');
            await loadAllData();
            openEnquiryDetail(enquiry.id);
          } catch (err) {
            showToast(err.message, 'error');
            remindBtn.disabled = false;
          }
        });
      }

      sheetRoot.querySelector('#detail-edit-btn')?.addEventListener('click', () => openEditEnquirySheet(enquiry));
      sheetRoot.querySelector('#detail-delete-btn')?.addEventListener('click', async () => {
        if (!window.confirm(`${t('delete_enquiry_confirm')} ${enquiry.customer_name}?`)) return;
        try {
          await api(`/api/enquiries/${enquiry.id}`, { method: 'DELETE' });
          closeSheet();
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function openEditEnquirySheet(enquiry) {
    const draftFiles = [];
    const draftAudio = [];
    const drawDrafts = () => {
      const wrap = sheetRoot.querySelector('#edit-eq-thumbs-wrap');
      if (!wrap) return;
      wrap.innerHTML = renderDraftThumbs(draftFiles, 'edit');
      wrap.querySelectorAll('[data-remove-draft]').forEach((btn) => {
        btn.addEventListener('click', () => {
          draftFiles.splice(parseInt(btn.dataset.removeDraft.split(':')[1], 10), 1);
          drawDrafts();
        });
      });
    };

    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">${esc(t('edit_enquiry'))}</h3>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div id="edit-eq-error" class="form-error hidden"></div>
      <form id="edit-eq-form">
        <div class="field">
          <label>${esc(t('customer_name_label'))}</label>
          <input name="customer_name" required value="${esc(enquiry.customer_name)}" />
        </div>
        <div class="field">
          <label>${esc(t('customer_phone_label'))}</label>
          <input name="customer_phone" type="tel" required value="${esc(enquiry.customer_phone)}" />
        </div>
        <div class="field">
          <label>${esc(t('product_name_label'))}</label>
          <input name="product_name" required value="${esc(enquiry.product_name)}" />
        </div>
        <div class="field">
          <label>${esc(t('enquiry_desc_input'))}</label>
          <textarea name="description">${esc(enquiry.description)}</textarea>
        </div>
        <div class="field">
          <label>${esc(t('add_photos'))} (${esc(t('enquiry_photos'))})</label>
          <label class="img-picker-btn" for="edit-eq-img-input">${ICONS.camera} <span>${esc(t('add_photos'))}</span></label>
          <input id="edit-eq-img-input" type="file" accept="image/*" multiple class="sr-only" />
          <div id="edit-eq-thumbs-wrap"></div>
        </div>
        <div class="field">
          <label>${esc(t('enquiry_audio'))}</label>
          ${renderVoicePickerControls('edit-eq-voice')}
        </div>
        <div class="button-row">
          <button type="button" class="btn btn-secondary" data-close-sheet>${esc(t('cancel'))}</button>
          <button type="submit" class="btn btn-primary">${esc(t('save_changes'))}</button>
        </div>
      </form>
    `);

    sheetRoot.querySelector('#edit-eq-img-input').addEventListener('change', (e) => {
      for (const f of Array.from(e.target.files || [])) {
        if (draftFiles.length < 10) draftFiles.push(f);
      }
      e.target.value = '';
      drawDrafts();
    });

    bindVoiceWidget(sheetRoot, 'edit-eq-voice', draftAudio);

    sheetRoot.querySelector('#edit-eq-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.activeRecorder) stopActiveRecorder(true);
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
        if (draftFiles.length) {
          await uploadEnquiryImages(enquiry.id, 'enquiry', draftFiles);
        }
        if (draftAudio.length) {
          await uploadEnquiryAudio(enquiry.id, 'enquiry', draftAudio);
        }
        showToast(t('synced'), 'success');
        closeSheet();
        await loadAllData();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      }
    });
  }

  function renderWorkScheduleFieldsHtml(start = '11:00', end = '21:00', offDays = [2]) {
    const dayLabels = t('days_short');
    const offSet = new Set(Array.isArray(offDays) ? offDays.map(Number) : [2]);
    return `
      <div class="field">
        <label>${esc(t('work_hours_label'))}</label>
        <div class="work-hours-grid">
          <div>
            <select name="work_start" aria-label="${esc(t('work_start_label'))}">${buildTime12hOptionsHtml(start || '11:00')}</select>
          </div>
          <div>
            <select name="work_end" aria-label="${esc(t('work_end_label'))}">${buildTime12hOptionsHtml(end || '21:00')}</select>
          </div>
        </div>
        <div class="field-help">${esc(t('work_hours_help'))}</div>
      </div>
      <div class="field">
        <label>${esc(t('weekly_off_label'))}</label>
        <div class="day-chip-row">
          ${dayLabels
            .map(
              (lbl, idx) =>
                `<button type="button" class="day-chip ${offSet.has(idx) ? 'active' : ''}" data-off-day="${idx}">${esc(lbl)}</button>`
            )
            .join('')}
        </div>
      </div>
    `;
  }

  function bindOffDayChips(containerEl, initialDays = [2]) {
    const selected = new Set(Array.isArray(initialDays) ? initialDays.map(Number) : [2]);
    containerEl.querySelectorAll('[data-off-day]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const d = parseInt(chip.dataset.offDay, 10);
        if (selected.has(d)) selected.delete(d);
        else selected.add(d);
        chip.classList.toggle('active', selected.has(d));
      });
    });
    return () => Array.from(selected).sort((a, b) => a - b);
  }

  function openAddStaffSheet() {
    const isOwner = isOwnerLikeRole(state.user.role);
    const isTrueOwner = state.user.role === 'owner';
    const currentAdmins = state.staff.filter((s) => s.role === 'admin').length;
    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">${esc(t('add_member_title'))}</h3>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div id="add-staff-error" class="form-error hidden"></div>
      <form id="add-staff-form">
        <div class="field">
          <label>${esc(t('full_name'))}</label>
          <input name="name" required />
        </div>
        <div class="field">
          <label>${esc(t('mobile_number_req'))}</label>
          <input name="phone" type="tel" inputmode="tel" required />
        </div>
        ${
          isOwner
            ? `<div class="field">
                <label>${esc(t('role_label'))}</label>
                <select name="role">
                  <option value="sales">${esc(t('sales_staff'))}</option>
                  <option value="manager">${esc(t('manager'))}</option>
                  ${isTrueOwner && currentAdmins < 2 ? `<option value="admin">Admin (${currentAdmins}/2 used)</option>` : ''}
                </select>
              </div>`
            : ''
        }
        <div class="field">
          <label>${esc(t('initial_pin_label'))}</label>
          <input name="password" type="text" required minlength="4" />
        </div>
        ${renderWorkScheduleFieldsHtml('11:00', '21:00', [2])}
        <button type="submit" class="btn btn-emerald btn-block">${esc(t('add_member'))}</button>
      </form>
    `);

    const getOffDays = bindOffDayChips(sheetRoot, [2]);

    sheetRoot.querySelector('#add-staff-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errBox = sheetRoot.querySelector('#add-staff-error');
      const name = fd.get('name');
      const phone = fd.get('phone');
      const password = fd.get('password');
      const role = isOwner ? String(fd.get('role') || 'sales') : 'sales';
      try {
        await api('/api/staff', {
          method: 'POST',
          body: {
            name,
            phone,
            password,
            role,
            work_start: fd.get('work_start') || '11:00',
            work_end: fd.get('work_end') || '21:00',
            weekly_off_days: getOffDays(),
          },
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
    const text = `Hi ${name}, you've been added to ${state.settings.business_name}.\n\nOpen: ${appUrl}\nPhone: ${phone}\nPIN: ${password}\n\nTip: Add to Home Screen on Android Chrome or iPhone Safari for full-screen app & notification-bar alerts.`;

    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">${esc(t('share_cred_title'))}</h3>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div class="detail-block" style="background:var(--emerald-50);border-color:#a7f3d0;">
        <div class="detail-label" style="color:var(--emerald-700);">${esc(t('share_cred_label'))}</div>
        <div class="detail-value" style="font-size:13.5px;">${esc(text)}</div>
      </div>
      <div class="button-row">
        <button class="btn btn-secondary" id="copy-cred-btn">${ICONS.copy} ${esc(t('copy'))}</button>
        <button class="btn btn-emerald" id="share-cred-btn">${ICONS.share} ${esc(t('share'))}</button>
      </div>
    `);

    sheetRoot.querySelector('#copy-cred-btn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        showToast('Copied!', 'success');
      } catch (_) {}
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
        showToast('Copied!', 'success');
      } catch (_) {}
    });
  }

  function openEditStaffSheet(member) {
    const isOwner = isOwnerLikeRole(state.user.role);
    const isTrueOwner = state.user.role === 'owner';
    const currentAdmins = state.staff.filter((s) => s.role === 'admin').length;
    const canPickAdmin = isTrueOwner && (member.role === 'admin' || currentAdmins < 2);
    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <h3 class="sheet-title">${esc(t('manage_member'))}: ${esc(member.name)}</h3>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div id="edit-staff-error" class="form-error hidden"></div>
      <form id="edit-staff-form">
        <div class="field">
          <label>${esc(t('full_name'))}</label>
          <input name="name" value="${esc(member.name)}" required />
        </div>
        <div class="field">
          <label>${esc(t('mobile_number'))}</label>
          <input name="phone" type="tel" value="${esc(member.phone)}" required />
        </div>
        ${
          isOwner
            ? `<div class="field">
                <label>${esc(t('role_label'))}</label>
                <select name="role">
                  <option value="sales" ${member.role === 'sales' ? 'selected' : ''}>${esc(t('sales_staff'))}</option>
                  <option value="manager" ${member.role === 'manager' ? 'selected' : ''}>${esc(t('manager'))}</option>
                  ${canPickAdmin ? `<option value="admin" ${member.role === 'admin' ? 'selected' : ''}>Admin (${currentAdmins}/2 used)</option>` : ''}
                </select>
              </div>`
            : ''
        }
        <div class="field">
          <label>${esc(t('reset_pin_optional'))}</label>
          <input name="password" type="text" />
        </div>
        ${renderWorkScheduleFieldsHtml(member.work_start || '11:00', member.work_end || '21:00', member.weekly_off_days || [2])}
        <div class="button-stack">
          <button type="submit" class="btn btn-primary btn-block">${esc(t('save_changes'))}</button>
          <div class="button-row">
            <button type="button" class="btn ${member.is_active ? 'btn-secondary' : 'btn-emerald'}" id="toggle-staff-active">
              ${esc(member.is_active ? t('deactivate') : t('reactivate'))}
            </button>
            <button type="button" class="btn btn-danger-soft" id="delete-staff-btn">
              ${esc(t('delete_member'))}
            </button>
          </div>
        </div>
      </form>
    `);

    const getOffDays = bindOffDayChips(sheetRoot, member.weekly_off_days || [2]);

    sheetRoot.querySelector('#edit-staff-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errBox = sheetRoot.querySelector('#edit-staff-error');
      const body = {
        name: fd.get('name'),
        phone: fd.get('phone'),
        work_start: fd.get('work_start') || '11:00',
        work_end: fd.get('work_end') || '21:00',
        weekly_off_days: getOffDays(),
      };
      if (isOwner) body.role = fd.get('role');
      const pw = String(fd.get('password') || '').trim();
      if (pw) body.password = pw;
      try {
        await api(`/api/staff/${member.id}`, { method: 'PATCH', body });
        showToast(t('synced'), 'success');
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
        closeSheet();
        await loadAllData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    sheetRoot.querySelector('#delete-staff-btn').addEventListener('click', async () => {
      if (!window.confirm(t('delete_member_confirm'))) return;
      try {
        await api(`/api/staff/${member.id}`, { method: 'DELETE' });
        showToast(t('synced'), 'success');
        closeSheet();
        await loadAllData();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function formatBytes(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatWholeSize(bytes) {
    const b = Math.max(0, Number(bytes || 0));
    if (b === 0) return '0 KB';
    const KB = 1024;
    const MB = KB * 1024;
    const GB = MB * 1024;
    const TB = GB * 1024;
    if (b < MB) {
      const kb = Math.max(1, Math.round(b / KB));
      return kb >= 1024 ? '1 MB' : `${kb} KB`;
    }
    if (b < GB) {
      const mb = Math.round(b / MB);
      return mb >= 1024 ? '1 GB' : `${mb} MB`;
    }
    if (b < TB) {
      const gb = Math.round(b / GB);
      return gb >= 1024 ? '1 TB' : `${gb} GB`;
    }
    return `${Math.round(b / TB)} TB`;
  }

  async function openArchiveSheet() {
    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <h3 class="sheet-title">Archive Data</h3>
          <div style="font-size:12px;color:var(--slate-500);">Export closed tasks (.xlsx + media .zip)</div>
        </div>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>
      <div style="padding:20px 0;text-align:center;color:var(--slate-500);font-size:13px;">Loading archive status…</div>
    `);

    let data;
    try {
      data = await api('/api/archive/status');
    } catch (err) {
      showToast(err.message, 'error');
      closeSheet();
      return;
    }

    const cycleBanner = data.is_due
      ? `<div class="archive-due-banner is-due">
           <strong>7-day archive due</strong>
           <span>${
             data.last_exported_at
               ? `Last exported ${data.days_since_last_export} day(s) ago (${esc(formatDateTime(data.last_exported_at))}).`
               : `${data.closed_count} closed item(s) have not been archived yet.`
           }</span>
         </div>`
      : data.last_exported_at
      ? `<div class="archive-due-banner">
           <strong>Last archived ${data.days_since_last_export === 0 ? 'today' : `${data.days_since_last_export} day(s) ago`}</strong>
           <span>Recommended next archive: ${esc(formatDateTime(data.next_recommended_at))}</span>
         </div>`
      : `<div class="archive-due-banner">
           <strong>No closed tasks to archive</strong>
           <span>Closed enquiries, misc tasks, and complaints will appear here every 7 days.</span>
         </div>`;

    const batchesHtml =
      (data.batches || []).length > 0
        ? data.batches
            .map((b) => {
              const isPurged = b.status === 'purged';
              return `
                <div class="archive-batch-card" data-batch-id="${b.id}">
                  <div class="archive-batch-top">
                    <div>
                      <div class="archive-batch-title">Batch #${b.id} • ${esc(formatDateTime(b.created_at))}</div>
                      <div class="archive-batch-meta">
                        ${b.item_count} closed task(s) • ${b.media_count} media file(s) • ${esc(formatWholeSize(b.file_size_bytes))}
                        ${b.missing_media_count > 0 ? `<br><span style="color:var(--rose-700);font-weight:600;">${b.missing_media_count} file(s) missing on disk</span>` : ''}
                      </div>
                    </div>
                    <span class="status-pill ${isPurged ? 'completed' : 'contacted'}">${isPurged ? 'Cleaned Up' : 'Ready to Verify'}</span>
                  </div>
                  ${
                    isPurged
                      ? `<div class="field-help" style="margin-top:6px;">Deleted from server on ${esc(formatDateTime(b.purged_at))}${b.purged_by_name ? ` by ${esc(b.purged_by_name)}` : ''}.</div>`
                      : `<div class="archive-verify-box">
                           <label class="archive-verify-check">
                             <input type="checkbox" class="purge-confirm-cb" data-batch-cb="${b.id}" />
                             <span>I downloaded and verified the Excel &amp; media files offline</span>
                           </label>
                           <button type="button" class="btn btn-danger-soft btn-sm btn-block purge-batch-btn" data-purge-batch="${b.id}" disabled>
                             ${ICONS.trash} Delete ${b.remaining_closed_count} Exported Task(s) &amp; Media from Server
                           </button>
                         </div>`
                  }
                </div>
              `;
            })
            .join('')
        : `<div class="field-help" style="text-align:center;padding:8px 0;">No archive exports yet.</div>`;

    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <h3 class="sheet-title">Archive Data</h3>
          <div style="font-size:12px;color:var(--slate-500);">Excel + media zip backup &amp; server cleanup</div>
        </div>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>

      ${cycleBanner}

      <div class="detail-block archive-summary-card">
        <div class="archive-stat-grid">
          <div class="archive-stat">
            <span class="archive-stat-num">${data.closed_count}</span>
            <span class="archive-stat-lbl">Closed Tasks</span>
          </div>
          <div class="archive-stat">
            <span class="archive-stat-num">${data.image_count}</span>
            <span class="archive-stat-lbl">Photos</span>
          </div>
          <div class="archive-stat">
            <span class="archive-stat-num">${data.audio_count}</span>
            <span class="archive-stat-lbl">Audio Notes</span>
          </div>
          <div class="archive-stat">
            <span class="archive-stat-num">${esc(formatWholeSize(data.total_bytes != null ? data.total_bytes : data.media_bytes))}</span>
            <span class="archive-stat-lbl">Total Size</span>
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-block" id="archive-export-btn" ${data.closed_count === 0 ? 'disabled' : ''}>
          ${ICONS.download} Download Archive (.zip)
        </button>
        <div class="field-help" style="margin-top:7px;">
          Contains an Excel workbook (<code>closed_tasks_archive.xlsx</code>) with media filenames mapped to each task, plus organized media folders.
        </div>
      </div>

      <div class="detail-block">
        <div class="detail-label" style="margin-bottom:8px;">Export History &amp; Cleanup</div>
        <div class="archive-batch-list">${batchesHtml}</div>
      </div>
    `);

    const exportBtn = sheetRoot.querySelector('#archive-export-btn');
    if (exportBtn) {
      exportBtn.addEventListener('click', async () => {
        exportBtn.disabled = true;
        const origHtml = exportBtn.innerHTML;
        exportBtn.textContent = 'Preparing Excel & Zip…';
        try {
          const headers = {};
          if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
          const res = await fetch('/api/archive/export', { method: 'POST', headers });
          if (!res.ok) {
            let msg = 'Export failed';
            try {
              const j = await res.json();
              if (j && j.error) msg = j.error;
            } catch {}
            throw new Error(msg);
          }
          const cd = res.headers.get('Content-Disposition') || '';
          const match = cd.match(/filename="([^"]+)"/i);
          const filename = match ? match[1] : `ksr-crm-archive-${new Date().toISOString().slice(0, 10)}.zip`;
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          showToast('Archive downloaded. Verify offline before deleting.', 'success');
          await loadAllData();
          await openArchiveSheet();
        } catch (err) {
          showToast(err.message, 'error');
          exportBtn.disabled = false;
          exportBtn.innerHTML = origHtml;
        }
      });
    }

    sheetRoot.querySelectorAll('.purge-confirm-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        const bId = cb.dataset.batchCb;
        const btn = sheetRoot.querySelector(`.purge-batch-btn[data-purge-batch="${bId}"]`);
        if (btn) btn.disabled = !cb.checked;
      });
    });

    sheetRoot.querySelectorAll('.purge-batch-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const bId = parseInt(btn.dataset.purgeBatch, 10);
        if (!window.confirm(`Permanently delete the exported closed tasks and media from Batch #${bId} from the server? This cannot be undone.`)) {
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Deleting from server…';
        try {
          const res = await api(`/api/archive/batches/${bId}/purge`, {
            method: 'POST',
            body: { confirm_verified: true },
          });
          showToast(
            `Deleted ${res.purged_tasks} task(s) & ${res.purged_media_files} media file(s) from server`,
            'success'
          );
          await loadAllData();
          await openArchiveSheet();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });
  }

  function openSettingsSheet() {
    const isOwner = isOwnerLikeRole(state.user.role);
    const plat = getPlatform();
    const roleLabel =
      state.user.role === 'owner'
        ? t('business_owner')
        : state.user.role === 'admin'
        ? 'Admin'
        : state.user.role === 'manager'
        ? t('manager')
        : t('sales_staff');
    openSheet(`
      <div class="sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <h3 class="sheet-title">${esc(t('settings_title'))}</h3>
          <div style="font-size:13px;color:var(--slate-500);">${esc(state.user.name)} • ${esc(roleLabel)}</div>
        </div>
        <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
      </div>

      <div class="detail-block">
        <div class="detail-label">${esc(t('phone_notifs_section'))}</div>
        <div class="setting-row">
          <div>
            <div style="font-weight:700;font-size:14px;">${esc(t('push_notifs_label'))}</div>
            <div style="font-size:12px;color:var(--slate-500);">${esc(state.pushSubscribed ? t('push_active_sub') : t('push_inactive_sub'))}</div>
          </div>
          <button class="btn ${state.pushSubscribed ? 'btn-secondary' : 'btn-emerald'} btn-sm" id="set-push-btn">
            ${esc(state.pushSubscribed ? t('send_test') : t('enable'))}
          </button>
        </div>
        <div class="setting-row">
          <div>
            <div style="font-weight:700;font-size:14px;">${esc(t('install_app_label'))}</div>
            <div style="font-size:12px;color:var(--slate-500);">${esc(plat.isStandalone ? t('installed_sub') : t('not_installed_sub'))}</div>
          </div>
          <button class="btn btn-secondary btn-sm" id="set-install-btn">${esc(plat.isStandalone ? t('guide') : t('install'))}</button>
        </div>
      </div>

      ${
        isOwner
          ? `<form id="owner-settings-form" class="detail-block">
              <div class="detail-label">${esc(t('pipeline_config'))}</div>
              <div class="field" style="margin-top:8px;">
                <label>${esc(t('biz_name'))}</label>
                <input name="business_name" value="${esc(state.settings.business_name)}" required />
              </div>
              <div class="field">
                <label>${esc(t('reminder_interval_label'))}</label>
                <input name="reminder_interval_minutes" type="number" min="1" max="10080" value="${esc(state.settings.reminder_interval_minutes)}" required />
                <div class="field-help">${esc(t('reminder_interval_help'))}</div>
              </div>
              <div class="field">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                  <input type="checkbox" name="silent_hours_enabled" ${state.settings.silent_hours_enabled ? 'checked' : ''} style="width:auto;accent-color:var(--plum-600);" />
                  <span>Enable Silent Hours (IST)</span>
                </label>
                <div class="work-hours-grid" style="margin-top:6px;">
                  <div>
                    <select name="silent_start" aria-label="Silent hours start">${buildTime12hOptionsHtml(state.settings.silent_start || '22:00')}</select>
                  </div>
                  <div>
                    <select name="silent_end" aria-label="Silent hours end">${buildTime12hOptionsHtml(state.settings.silent_end || '08:00')}</select>
                  </div>
                </div>
                <div class="field-help">No reminders or notification sounds during silent hours.</div>
              </div>
              <div class="field">
                <label>Storage Warning Threshold (MB)</label>
                <input name="storage_warning_mb" type="number" min="1" max="1048576" value="${esc(state.settings.storage_warning_mb || 500)}" required />
                <div class="field-help">Show a warning on the owner dashboard when overall data + media (open &amp; closed) exceeds this size.${state.meta.storage ? ` Currently used: ${esc(formatWholeSize(state.meta.storage.used_bytes))}.` : ''}</div>
              </div>
              <button type="submit" class="btn btn-primary btn-block btn-sm">${esc(t('save_settings'))}</button>
            </form>
            <div class="info-note">${esc(t('call_privacy_note'))}</div>
            <div class="button-row" style="margin-bottom:12px;">
              <button class="btn btn-secondary btn-sm" id="set-run-reminders">${esc(t('check_reminders'))}</button>
              <button class="btn btn-secondary btn-sm" id="set-load-sample">${esc(t('load_sample'))}</button>
            </div>
            <button type="button" class="btn btn-secondary btn-block btn-sm" id="set-open-archive" style="margin-bottom:12px;">
              ${ICONS.download} Archive Closed Tasks (.zip)
            </button>`
          : ''
      }

      <div class="button-row">
        <button class="btn btn-secondary" id="set-change-pin">${esc(t('change_pin'))}</button>
        <button class="btn btn-danger-soft" id="set-logout-btn">${esc(t('sign_out'))}</button>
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
              silent_hours_enabled: fd.get('silent_hours_enabled') === 'on',
              silent_start: fd.get('silent_start'),
              silent_end: fd.get('silent_end'),
              storage_warning_mb: parseInt(fd.get('storage_warning_mb'), 10),
            },
          });
          showToast(t('synced'), 'success');
          closeSheet();
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      sheetRoot.querySelector('#set-run-reminders').addEventListener('click', async () => {
        try {
          const res = await api('/api/reminders/run', { method: 'POST' });
          showToast(`${res.reminded} reminder(s)`, 'info');
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      sheetRoot.querySelector('#set-load-sample').addEventListener('click', async () => {
        try {
          const res = await api('/api/settings/load-sample', { method: 'POST' });
          showToast(res.seeded_enquiries > 0 ? `+${res.seeded_enquiries}` : 'Already loaded', 'success');
          closeSheet();
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      sheetRoot.querySelector('#set-open-archive')?.addEventListener('click', () => {
        openArchiveSheet();
      });
    }

    sheetRoot.querySelector('#set-change-pin').addEventListener('click', () => {
      openSheet(`
        <div class="sheet-handle"></div>
        <div class="sheet-header">
          <h3 class="sheet-title">${esc(t('change_pin'))}</h3>
          <button class="sheet-close" data-close-sheet>${ICONS.close}</button>
        </div>
        <div id="pin-err" class="form-error hidden"></div>
        <form id="change-pin-form">
          <div class="field">
            <label>${esc(t('current_pin'))}</label>
            <input name="current_password" type="password" required />
          </div>
          <div class="field">
            <label>${esc(t('new_pin_label'))}</label>
            <input name="new_password" type="password" minlength="4" required />
          </div>
          <button type="submit" class="btn btn-primary btn-block">${esc(t('update_pin'))}</button>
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
          showToast(t('synced'), 'success');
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
      state.authView = 'login';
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
    // Force English (language toggle feature removed)
    setLang('en');
    document.documentElement.lang = 'en';

    if (!state.user) {
      if (state.authView === 'setup') renderSetupScreen();
      else renderLoginScreen();
      return;
    }

    document.title = state.settings.business_name || 'KSR CRM';
    const isOwner = isOwnerLikeRole(state.user.role);
    const isManager = state.user.role === 'manager';
    const roleLabel =
      state.user.role === 'owner'
        ? t('owner')
        : state.user.role === 'admin'
        ? 'Admin'
        : isManager
        ? t('manager')
        : t('sales');
    const plat = getPlatform();

    const headerHtml = `
      <header class="app-header">
        <div class="header-left">
          <div class="brand-badge sm">${esc((state.settings.business_name || 'K').charAt(0).toUpperCase())}</div>
          <div class="header-titles">
            <h1 class="header-title">${esc(state.settings.business_name || 'KSR CRM')}</h1>
            <div class="header-role">
              <span class="role-dot"></span>
              <span>${esc(state.user.name)} • ${esc(roleLabel)}</span>
            </div>
          </div>
        </div>
        <div class="header-actions">
          ${langToggleButtonHtml()}
          <button class="icon-btn ${state.pushSubscribed ? 'push-on' : 'push-off'}" id="hdr-push-btn" title="${esc(t('push_notifs_label'))}">
            ${state.pushSubscribed ? ICONS.bell : ICONS.bellRing}
          </button>
          <button class="icon-btn" id="hdr-settings-btn" title="${esc(t('settings_title'))}">${ICONS.settings}</button>
        </div>
      </header>
    `;

    let bodyHtml = '';
    if (!state.pushSubscribed) {
      bodyHtml += `
        <div class="banner banner-amber">
          <div class="banner-content">
            ${ICONS.bellRing}
            <span>${esc(isOwner ? t('push_banner_owner') : t('push_banner_sales'))}</span>
          </div>
          <button class="banner-btn" id="banner-enable-push">${esc(t('enable'))}</button>
        </div>
      `;
    } else if (!plat.isStandalone) {
      bodyHtml += `
        <div class="banner banner-slate">
          <div class="banner-content">
            ${ICONS.download}
            <span>${esc(t('install_banner'))}</span>
          </div>
          <button class="banner-btn" id="banner-install-app">${esc(t('install'))}</button>
        </div>
      `;
    }

    if (state.activeTab === 'dashboard' || !state.activeTab) {
      bodyHtml += renderDashboardTab();
    } else if (state.activeTab === 'create') {
      bodyHtml += renderCreateEnquiryTab();
    } else if (state.activeTab === 'team' && (isOwner || isManager)) {
      bodyHtml += renderTeamTab();
    } else if (state.activeTab === 'alerts') {
      bodyHtml += renderAlertsTab();
    } else {
      bodyHtml += isOwner || isManager ? renderOwnerPipelineTab() : renderSalesLeadsTab();
    }

    const navHtml = isOwner || isManager ? renderPrivilegedBottomNav() : renderSalesBottomNav();
    appEl.innerHTML = `${headerHtml}<main class="main-content">${bodyHtml}</main>${navHtml}`;
    bindAppEvents();
  }

  function authHeroHtml(subtitle) {
    return `
      <div class="auth-hero">
        <div class="auth-top-bar">
          <div class="brand-badge">${esc((state.settings.business_name || 'K').charAt(0).toUpperCase())}</div>
          ${langToggleButtonHtml()}
        </div>
        <h1>${esc(state.settings.business_name || 'KSR CRM')}</h1>
        <p>${esc(subtitle)}</p>
      </div>
    `;
  }

  function bindLangToggles() {
    appEl.querySelectorAll('[data-toggle-lang]').forEach((btn) => {
      btn.addEventListener('click', toggleLanguage);
    });
  }

  function renderSetupScreen() {
    appEl.innerHTML = `
      <div class="auth-page">
        ${authHeroHtml(t('welcome_sub'))}
        <div class="auth-card">
          <h2>${esc(t('setup_heading'))}</h2>
          <p class="auth-subtitle">${esc(t('setup_sub'))}</p>
          <div id="setup-error" class="form-error hidden"></div>
          <form id="setup-form">
            <div class="field">
              <label for="setup-biz">${esc(t('biz_name'))}</label>
              <input id="setup-biz" name="business_name" value="KSR CRM" required />
            </div>
            <div class="field">
              <label for="setup-name">${esc(t('full_name'))}</label>
              <input id="setup-name" name="name" required />
            </div>
            <div class="field">
              <label for="setup-phone">${esc(t('mobile_number_req'))}</label>
              <input id="setup-phone" name="phone" type="tel" inputmode="tel" placeholder="9876543210" required />
            </div>
            <div class="field">
              <label for="setup-pin">${esc(t('create_pin'))}</label>
              <input id="setup-pin" name="password" type="password" minlength="4" required />
            </div>
            <label class="checkbox-row">
              <input type="checkbox" name="include_sample" checked />
              <span>${esc(t('include_sample'))}</span>
            </label>
            <button type="submit" class="btn btn-emerald btn-block" id="setup-btn">${esc(t('create_account_start'))}</button>
          </form>
        </div>
      </div>
    `;
    bindLangToggles();

    appEl.querySelector('#setup-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errBox = appEl.querySelector('#setup-error');
      const btn = appEl.querySelector('#setup-btn');
      errBox.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = t('setting_up');
      try {
        const res = await api('/api/auth/setup', {
          method: 'POST',
          body: {
            business_name: fd.get('business_name'),
            name: fd.get('name'),
            phone: fd.get('phone'),
            password: fd.get('password'),
            include_sample: fd.get('include_sample') === 'on',
            lang: getLang(),
          },
        });
        state.boot.needs_setup = false;
        await onAuthenticated(res);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
        btn.disabled = false;
        btn.textContent = t('create_account_start');
      }
    });
  }

  function renderLoginScreen() {
    appEl.innerHTML = `
      <div class="auth-page">
        ${authHeroHtml(t('signin_hero_sub'))}
        <div class="auth-card">
          <h2>${esc(t('signin_title'))}</h2>
          <p class="auth-subtitle">${esc(t('signin_sub'))}</p>
          <div id="login-error" class="form-error hidden"></div>
          <form id="login-form">
            <div class="field">
              <label for="login-phone">${esc(t('mobile_number'))}</label>
              <input id="login-phone" name="phone" type="tel" inputmode="tel" autocomplete="username" placeholder="9876543210" required />
            </div>
            <div class="field">
              <label for="login-pin">${esc(t('pin_label'))}</label>
              <input id="login-pin" name="password" type="password" autocomplete="current-password" required />
            </div>
            <button type="submit" class="btn btn-primary btn-block" id="login-btn">${esc(t('signin_btn'))}</button>
          </form>
          <p class="auth-hint">${esc(t('sales_pin_hint'))}</p>
        </div>
      </div>
    `;
    bindLangToggles();

    appEl.querySelector('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errBox = appEl.querySelector('#login-error');
      const btn = appEl.querySelector('#login-btn');
      errBox.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = t('signing_in');
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: { phone: fd.get('phone'), password: fd.get('password'), lang: getLang() },
        });
        await onAuthenticated(res);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
        btn.disabled = false;
        btn.textContent = t('signin_btn');
      }
    });
  }

  function renderCompactEnquiryRow(e) {
    const isOwner = isOwnerLikeRole(state.user.role);
    const sm = statusMetaFor(e);
    const parts = [itemTypeBadgeText(e)];
    if (e.product_name) parts.push(e.product_name);
    parts.push(e.assigned_to_name || t('unassigned'));
    parts.push(timeAgo(e.updated_at || e.created_at));
    if (e.image_count > 0) parts.push(`📷 ${e.image_count}`);
    if (e.audio_count > 0) parts.push(`🎤 ${e.audio_count}`);

    return `
      <div class="compact-row">
        <div class="compact-row-main" data-open-id="${e.id}">
          <div class="compact-row-top">
            <span class="compact-row-name">${esc(itemDisplayTitle(e))}</span>
          </div>
          <div class="compact-row-sub">${esc(parts.join(' · '))}</div>
        </div>
        <div class="compact-row-right">
          ${renderStarButtonHtml(e)}
          <span class="status-pill ${sm.cls}" data-open-id="${e.id}" style="cursor:pointer;">${esc(sm.label)}</span>
          ${isOwner ? `<button type="button" class="row-del-btn" data-row-delete-id="${e.id}" title="${esc(t('delete'))}" aria-label="${esc(t('delete'))}">${ICONS.trash}</button>` : ''}
        </div>
      </div>
    `;
  }

  function renderDashboardTab() {
    const role = state.user.role;
    const isOwner = isOwnerLikeRole(role);
    const isManager = role === 'manager';
    const isSales = role === 'sales';
    const c = state.meta.counts;

    // Ultra-clean Owner / Admin Dashboard
    if (isOwner) {
      const teamCount =
        typeof state.meta.team_count === 'number'
          ? state.meta.team_count
          : state.staff.filter(
              (s) =>
                s.is_active &&
                (role === 'owner'
                  ? s.role === 'sales' || s.role === 'manager' || s.role === 'admin'
                  : s.role === 'sales' || s.role === 'manager')
            ).length;
      const archiveBytes = state.meta.archive
        ? state.meta.archive.total_bytes != null
          ? state.meta.archive.total_bytes
          : state.meta.archive.media_bytes || 0
        : 0;
      const archiveDue = Boolean(state.meta.archive && state.meta.archive.is_due);
      const storageLimitHit = Boolean(state.meta.storage && state.meta.storage.limit_exceeded);
      const storageWarn = storageLimitHit || Boolean(state.meta.storage && state.meta.storage.warning_active);
      const storageBannerHtml = storageWarn
        ? `<button type="button" class="storage-warning-banner" data-open-archive style="${storageLimitHit ? 'background:#fee2e2;border-color:#dc2626;color:#991b1b;' : ''}">
             <strong>${ICONS.alert} ${storageLimitHit ? 'Storage Limit Exceeded (700 MB)' : 'Storage Warning'}</strong>
             <span>${
               storageLimitHit
                 ? `Total space used (${esc(formatWholeSize(state.meta.storage.used_bytes))}) exceeds the 700 MB cap. New tasks &amp; edits are blocked until closed tasks are archived and deleted.`
                 : `Total space used (${esc(formatWholeSize(state.meta.storage.used_bytes))}) exceeds your ${esc(state.meta.storage.warning_label)} limit. Tap to archive closed tasks.`
             }</span>
           </button>`
        : '';

      return `
        <div class="owner-dash-wrap">
          ${storageBannerHtml}
          <button type="button" class="owner-big-plus-btn" data-goto-tab="create">
            <div class="owner-big-plus-circle">${ICONS.plusLg}</div>
            <span class="owner-big-plus-label">${esc(t('add_new'))}</span>
          </button>

          <div class="owner-small-grid">
            <button type="button" class="owner-small-btn" data-open-type-pending="enquiry">
              <span class="owner-small-count">${c.pending_enquiries || 0}</span>
              <span class="owner-small-label">${esc(t('tile_enquiries'))}</span>
            </button>
            <button type="button" class="owner-small-btn" data-open-type-pending="task">
              <span class="owner-small-count">${c.pending_tasks || 0}</span>
              <span class="owner-small-label">${esc(t('tile_tasks'))}</span>
            </button>
            <button type="button" class="owner-small-btn" data-open-type-pending="complaint">
              <span class="owner-small-count">${c.pending_complaints || 0}</span>
              <span class="owner-small-label">${esc(t('tile_complaints'))}</span>
            </button>
            <button type="button" class="owner-small-btn" data-open-list="pending_actions">
              <span class="owner-small-count">${c.pending_actions || 0}</span>
              <span class="owner-small-label">${esc(t('pending_actions'))}</span>
            </button>
            <button type="button" class="owner-small-btn" data-open-list="starred">
              <span class="owner-small-count" style="color:#d97706;">${c.starred || 0}</span>
              <span class="owner-small-label">Starred</span>
            </button>
            <button type="button" class="owner-small-btn" data-goto-tab="team">
              <span class="owner-small-count">${teamCount}</span>
              <span class="owner-small-label">${esc(t('manage_team'))}</span>
            </button>
            <button type="button" class="owner-small-btn${archiveDue ? ' is-due' : ''}" data-open-archive style="grid-column: span 3; min-height: 48px; flex-direction: row; gap: 10px;">
              <span class="owner-small-count size-gb">${esc(formatWholeSize(archiveBytes))}</span>
              <span class="owner-small-label">Archive Closed Tasks</span>
            </button>
          </div>
        </div>
      `;
    }

    const hasReview = !isSales && c.closure_requested > 0;
    const hasOverdue = c.overdue > 0;
    const topLabel = isSales ? t('dash_pending_calls') : t('dash_pending_enquiries');
    const roseTitle = isSales ? t('dash_live_activity') : t('dash_live_pipeline');
    const roseStatusLine = hasReview
      ? `${c.closure_requested} ${t('dash_review_needed')}`
      : hasOverdue
      ? `${c.overdue} ${t('dash_overdue_title')}`
      : t('dash_all_clear_title');
    const roseBody = hasReview
      ? t('dash_review_body')
      : hasOverdue
      ? t('dash_overdue_body')
      : t('dash_all_clear_body');
    const roseFoot = hasReview
      ? t('dash_status_review')
      : hasOverdue
      ? t('dash_status_overdue')
      : t('dash_status_clear');
    const roseTarget = hasReview ? 'closure_requested' : hasOverdue ? 'overdue' : 'active';

    const makeTile = ({ icon, label, count = null, action = '', value = '' }) => `
      <button type="button" class="dash-tile" ${action ? `data-${action}="${esc(value)}"` : ''}>
        ${count !== null && count > 0 ? `<span class="dash-tile-count">${count > 99 ? '99+' : count}</span>` : ''}
        <div class="dash-tile-icon">${icon}</div>
        <span class="dash-tile-label">${esc(label)}</span>
      </button>
    `;

    const tilesHtml = isManager
      ? [
          makeTile({ icon: ICONS.phoneLg, label: t('tile_enquiries'), count: c.enquiries, action: 'open-type', value: 'enquiry' }),
          makeTile({ icon: ICONS.listLg, label: t('tile_tasks'), count: c.tasks, action: 'open-type', value: 'task' }),
          makeTile({ icon: ICONS.alert, label: t('tile_complaints'), count: c.complaints, action: 'open-type', value: 'complaint' }),
          makeTile({ icon: ICONS.starFilled, label: 'Starred', count: c.starred, action: 'open-list', value: 'starred' }),
          makeTile({ icon: ICONS.plusLg, label: t('tile_new_item'), action: 'goto-tab', value: 'create' }),
          makeTile({ icon: ICONS.usersLg, label: t('tile_team'), count: typeof state.meta.team_count === 'number' ? state.meta.team_count : state.staff.filter((s) => s.is_active && s.role === 'sales').length, action: 'goto-tab', value: 'team' }),
        ].join('')
      : [
          makeTile({ icon: ICONS.clockTile, label: t('tile_pending_calls'), count: c.pending, action: 'open-list', value: 'pending' }),
          makeTile({ icon: ICONS.phoneLg, label: t('tile_followup'), count: c.contacted, action: 'open-list', value: 'contacted' }),
          makeTile({ icon: ICONS.starFilled, label: 'Starred', count: c.starred, action: 'open-list', value: 'starred' }),
          makeTile({ icon: ICONS.listLg, label: t('tile_tasks'), count: c.tasks, action: 'open-type', value: 'task' }),
          makeTile({ icon: ICONS.alert, label: t('tile_complaints'), count: c.complaints, action: 'open-type', value: 'complaint' }),
          makeTile({ icon: ICONS.plusLg, label: t('tile_add_direct'), action: 'goto-tab', value: 'create' }),
        ].join('');

    return `
      <div class="dash-stack">
        <button type="button" class="dash-hero-pink" data-open-list="pending">
          <div class="dash-hero-top">
            <span class="dash-hero-icon">${ICONS.clockLg}</span>
            <span class="dash-hero-label">${esc(topLabel)}</span>
          </div>
          <div class="dash-hero-number">${c.pending}</div>
          <div class="dash-hero-sub">${esc(t('tap_to_view_list'))} ›</div>
        </button>

        <button type="button" class="dash-hero-rose" data-open-list="${roseTarget}">
          <div class="dash-rose-watermark">${ICONS.networkBg}</div>
          <div class="dash-rose-header">
            ${ICONS.activity}
            <span>${esc(roseTitle)}</span>
          </div>
          <div class="dash-rose-status-line">
            <span class="dash-rose-dot ${hasOverdue || hasReview ? 'alert' : ''}"></span>
            <span>${esc(roseStatusLine)}</span>
          </div>
          <div class="dash-rose-body">${esc(roseBody)}</div>
          <div class="dash-rose-foot">${esc(roseFoot)}</div>
        </button>

        <div class="dash-tile-grid">
          ${tilesHtml}
        </div>
      </div>
    `;
  }

  function currentListHeading() {
    if (state.filterStatus === 'pending_actions') return t('pending_actions');
    if (state.filterStatus === 'starred') return 'Starred Items';
    if (state.filterStatus === 'closure_requested') return t('tile_closure_review');
    if (state.filterStaff === 'unassigned') return t('list_unassigned_enquiries');
    if (state.filterType === 'task') return t('type_tasks');
    if (state.filterType === 'complaint') return t('type_complaints');
    if (state.filterType === 'enquiry') return t('type_enquiries');
    if (state.filterStatus === 'pending') return t('tile_pending');
    if (state.filterStatus === 'contacted') return t('tile_contacted');
    if (state.filterStatus === 'completed') return t('tile_completed');
    if (state.filterStatus === 'overdue') return t('list_overdue_enquiries');
    return t('list_all_enquiries');
  }

  function renderListFilterChips() {
    const types = [
      { key: 'all', label: t('type_all') },
      { key: 'enquiry', label: t('type_enquiries') },
      { key: 'task', label: t('type_tasks') },
      { key: 'complaint', label: t('type_complaints') },
    ];
    const chips = [
      { key: 'all', label: t('kpi_total') },
      { key: 'starred', label: '★ Starred' },
      { key: 'pending', label: t('kpi_pending') },
      { key: 'contacted', label: t('kpi_called') },
      { key: 'closure_requested', label: t('status_closure_requested') },
      { key: 'completed', label: t('kpi_done') },
    ];
    return `
      <div class="filter-scroll">
        ${types
          .map(
            (tp) =>
              `<button type="button" class="chip ${state.filterType === tp.key ? 'active' : ''}" data-filter-type="${tp.key}">${esc(tp.label)}</button>`
          )
          .join('')}
      </div>
      <div class="filter-scroll">
        ${chips
          .map(
            (ch) =>
              `<button type="button" class="chip ${state.filterStatus === ch.key ? 'active' : ''}" data-filter-status="${ch.key}">${esc(ch.label)}</button>`
          )
          .join('')}
      </div>
    `;
  }

  function renderOwnerPipelineTab() {
    const addType = state.filterType !== 'all' ? state.filterType : 'enquiry';
    const staffOpts = state.staff
      .filter((s) => (isOwnerLikeRole(state.user.role) ? ['sales', 'manager', 'admin'].includes(s.role) : s.role === 'sales'))
      .map(
        (s) =>
          `<option value="${s.id}" ${state.filterStaff === String(s.id) ? 'selected' : ''}>${esc(s.name)}${s.role === 'admin' ? ' (Admin)' : s.role === 'manager' ? ` (${esc(t('manager'))})` : ''}</option>`
      )
      .join('');

    const listHtml =
      state.enquiries.length > 0
        ? `<div class="compact-list">${state.enquiries.map((e) => renderCompactEnquiryRow(e)).join('')}</div>
           <p class="list-hint">${esc(t('tap_for_details'))}</p>`
        : `<div class="empty-state">
             <div class="empty-icon">${ICONS.inbox}</div>
             <h3>${esc(t('no_items_title'))}</h3>
             <p>${esc(t('no_items_sub'))}</p>
             <button class="btn btn-emerald btn-sm" data-add-type="${addType}">${ICONS.plus} ${esc(t('add_new'))}</button>
           </div>`;

    return `
      ${renderScreenBackBar(`${currentListHeading()} (${state.enquiries.length})`, `<button type="button" class="list-add-btn" data-add-type="${addType}" title="${esc(t('add_new'))}">${ICONS.plus}</button>`)}
      ${renderListFilterChips()}
      <div class="search-row">
        <div class="search-box">
          ${ICONS.search}
          <input id="pipeline-search" type="search" placeholder="${esc(t('search_owner'))}" value="${esc(state.searchQuery)}" />
        </div>
        <select id="pipeline-staff-filter" class="staff-select-inline" aria-label="Filter by staff">
          <option value="">${esc(t('all_staff'))}</option>
          <option value="unassigned" ${state.filterStaff === 'unassigned' ? 'selected' : ''}>${esc(t('unassigned'))}</option>
          ${staffOpts}
        </select>
      </div>
      ${listHtml}
    `;
  }

  function renderSalesLeadsTab() {
    const addType = state.filterType !== 'all' ? state.filterType : 'enquiry';
    const cardsHtml =
      state.enquiries.length > 0
        ? `<div class="card-list">${state.enquiries.map((e) => renderEnquiryCard(e, false)).join('')}</div>`
        : `<div class="empty-state">
             <div class="empty-icon">${state.filterStatus === 'completed' ? ICONS.checkCircle : ICONS.inbox}</div>
             <h3>${esc(state.filterStatus === 'completed' ? t('no_completed_title') : t('no_items_title'))}</h3>
             <p>${esc(t('no_items_sub'))}</p>
             <button class="btn btn-emerald btn-sm" data-add-type="${addType}">${ICONS.plus} ${esc(t('add_new'))}</button>
           </div>`;

    return `
      ${renderScreenBackBar(`${currentListHeading()} (${state.enquiries.length})`, `<button type="button" class="list-add-btn" data-add-type="${addType}" title="${esc(t('add_new'))}">${ICONS.plus}</button>`)}
      ${renderListFilterChips()}
      <div class="search-box">
        ${ICONS.search}
        <input id="pipeline-search" type="search" placeholder="${esc(t('search_sales'))}" value="${esc(state.searchQuery)}" />
      </div>
      ${cardsHtml}
    `;
  }

  function renderEnquiryCard(e, isOwner) {
    const sm = statusMetaFor(e);
    const isEnquiry = !e.item_type || e.item_type === 'enquiry';
    const isCustComplaint = e.item_type === 'complaint' && e.complaint_category === 'customer';
    const showPhone = (isEnquiry || isCustComplaint) && e.has_phone;

    const phoneMeta = showPhone
      ? isOwner
        ? `<span class="meta-item phone-owner">${ICONS.phone} ${esc(e.customer_phone)}</span>`
        : `<span class="meta-item phone-protected">${ICONS.lock} ${esc(t('number_hidden'))}</span>`
      : '';

    const assignedMeta = isOwner
      ? e.assigned_to_name
        ? `<span class="meta-item">${ICONS.user} ${esc(e.assigned_to_name)}</span>`
        : `<span class="meta-item unassigned-tag">${esc(t('unassigned'))}</span>`
      : '';

    const reminderMeta =
      e.status === 'pending' && e.reminder_count > 0
        ? `<span class="meta-item reminder-tag">${e.reminder_count} ${esc(t('reminders'))}</span>`
        : '';

    const photoMeta =
      e.image_count > 0
        ? `<span class="photo-count-badge">${ICONS.image} ${e.image_count}</span>`
        : '';

    const audioMeta =
      e.audio_count > 0
        ? `<span class="audio-count-badge">${ICONS.mic} ${e.audio_count}</span>`
        : '';

    const timeMeta =
      e.status === 'pending' && e.next_reminder_at
        ? `<span class="meta-item">${ICONS.clock} ${esc(formatCountdown(e.next_reminder_at))}</span>`
        : `<span class="meta-item">${ICONS.clock} ${esc(timeAgo(e.updated_at || e.created_at))}</span>`;

    const rejBlock =
      e.rejection_notes && e.status !== 'completed'
        ? `<div class="card-notes-preview" style="background:var(--rose-50);border-color:#f3b5c4;color:var(--rose-700);"><strong>${esc(t('rejection_feedback_label'))}:</strong> ${esc(e.rejection_notes)}</div>`
        : '';

    const notesBlock = e.completion_notes
      ? `<div class="card-notes-preview"><strong>${esc(t('notes_label'))}</strong> ${esc(e.completion_notes)}</div>`
      : '';

    let actionsHtml = '';
    if (!isOwner && e.status !== 'completed' && e.status !== 'closure_requested') {
      actionsHtml = `
        <div class="card-actions">
          ${showPhone ? `<button class="btn btn-call" data-call-id="${e.id}">${ICONS.phone} ${esc(e.call_count > 0 ? t('call_again') : t('call_now'))}</button>` : ''}
          <button class="btn btn-secondary" ${showPhone ? '' : 'style="flex:1;"'} data-complete-id="${e.id}">
            ${ICONS.check} ${esc(t('propose_closure_title'))}
          </button>
        </div>
      `;
    } else if (isOwner && e.status === 'pending' && e.assigned_to) {
      actionsHtml = `
        <div class="card-actions">
          <button class="btn btn-secondary btn-sm" style="flex:1;" data-open-id="${e.id}">${esc(t('view_details'))}</button>
          <button class="btn btn-amber btn-sm" data-quick-remind="${e.id}">${ICONS.bellRing} ${esc(t('remind'))}</button>
        </div>
      `;
    }

    return `
      <article class="enquiry-card status-${esc(e.status)} ${sm.isOverdue ? 'is-overdue' : ''}">
        <div class="card-clickable" data-open-id="${e.id}">
          <div class="card-top">
            <div style="min-width:0;flex:1;">
              <div style="margin-bottom:4px;"><span class="type-badge ${esc(e.item_type || 'enquiry')}">${esc(itemTypeBadgeText(e))}</span></div>
              <div class="card-customer">${esc(itemDisplayTitle(e))}</div>
              ${e.product_name ? `<div class="card-product">${ICONS.box} ${esc(e.product_name)}</div>` : ''}
            </div>
            <div class="compact-row-right">
              ${renderStarButtonHtml(e)}
              <span class="status-pill ${sm.cls}">${esc(sm.label)}</span>
            </div>
          </div>
          ${e.description ? `<p class="card-desc" style="margin-top:8px;">${esc(e.description)}</p>` : ''}
        </div>
        ${rejBlock}
        ${notesBlock}
        <div class="card-meta-row card-clickable" data-open-id="${e.id}">
          ${phoneMeta}
          ${assignedMeta}
          ${photoMeta}
          ${audioMeta}
          ${reminderMeta}
          ${timeMeta}
          ${e.call_count > 0 ? `<span class="meta-item">• ${e.call_count} ${esc(t('calls'))}</span>` : ''}
        </div>
        ${actionsHtml}
      </article>
    `;
  }

  function renderCreateEnquiryTab() {
    const isOwner = isOwnerLikeRole(state.user.role);
    const isManager = state.user.role === 'manager';
    const isSales = state.user.role === 'sales';
    const itemType = state.createItemType || 'enquiry';
    const compCat = state.createComplaintCat || 'internal';
    const isEnquiry = itemType === 'enquiry';
    const isTask = itemType === 'task';
    const isComplaint = itemType === 'complaint';
    const showCustomerFields = isEnquiry || (isComplaint && compCat === 'customer');
    const typeLbl = getTypeLabels(itemType);

    const assignableStaff = state.staff.filter((s) =>
      s.is_active && (isOwner || s.role === 'sales')
    );
    const productOptions = (state.meta.products || [])
      .map((p) => `<option value="${esc(p)}"></option>`)
      .join('');

    const assignFieldHtml = isSales
      ? `<div class="info-note">${esc(t('sales_direct_auto_note'))}</div>`
      : `<div class="field">
           <label for="eq-staff">${esc(t('assign_to_label'))}</label>
           <select id="eq-staff" name="assigned_to">
             ${isManager ? `<option value="${state.user.id}">${esc(t('myself_direct'))}</option>` : ''}
             <option value="">${esc(t('assign_later'))}</option>
             ${assignableStaff
               .map(
                 (s) =>
                   `<option value="${s.id}">${esc(s.name)} (${esc(s.role === 'admin' ? 'Admin' : s.role === 'manager' ? t('manager') : t('sales'))})</option>`
               )
               .join('')}
           </select>
         </div>
         <div class="field">
           <label for="eq-reminder-freq">${esc(t('reminder_freq_label'))}</label>
           <select id="eq-reminder-freq" name="reminder_interval_minutes">
             ${buildReminderOptionsHtml(60)}
           </select>
           <div class="field-help">${esc(t('reminder_freq_help'))}</div>
         </div>`;

    return `
      ${renderScreenBackBar(typeLbl.newTitle)}
      <div class="form-card">
        <div class="segmented-tabs">
          <button type="button" class="seg-btn ${isEnquiry ? 'active' : ''}" data-create-type="enquiry">${esc(t('type_enquiry'))}</button>
          <button type="button" class="seg-btn ${isTask ? 'active' : ''}" data-create-type="task">${esc(t('type_task'))}</button>
          <button type="button" class="seg-btn ${isComplaint ? 'active' : ''}" data-create-type="complaint">${esc(t('type_complaint'))}</button>
        </div>

        <h2 class="section-title">${esc(typeLbl.newTitle)}</h2>
        <div id="create-eq-error" class="form-error hidden" style="margin-top:10px;"></div>
        <form id="create-eq-form" style="margin-top:12px;">
          ${
            isComplaint
              ? `<div class="field">
                   <label>${esc(t('complaint_cat_label'))}</label>
                   <div class="segmented-tabs two" style="margin-bottom:0;">
                     <button type="button" class="seg-btn ${compCat === 'internal' ? 'active' : ''}" data-complaint-cat="internal">${esc(t('complaint_internal'))}</button>
                     <button type="button" class="seg-btn ${compCat === 'customer' ? 'active' : ''}" data-complaint-cat="customer">${esc(t('complaint_customer'))}</button>
                   </div>
                 </div>`
              : ''
          }
          ${
            isTask || isComplaint
              ? `<div class="field">
                   <label for="eq-title">${esc(isTask ? t('task_title_label') : t('complaint_title_label'))}</label>
                   <input id="eq-title" name="title" required />
                 </div>`
              : ''
          }
          ${
            showCustomerFields
              ? `<div class="field">
                   <label for="eq-name">${esc(t('customer_name_label'))}</label>
                   <input id="eq-name" name="customer_name" required />
                 </div>
                 <div class="field">
                   <label for="eq-phone">${esc(t('customer_phone_label'))}</label>
                   <input id="eq-phone" name="customer_phone" type="tel" inputmode="tel" placeholder="+91 9876543210" required />
                   ${isOwner ? `<div class="field-help">${ICONS.lock} ${esc(t('customer_phone_help'))}</div>` : ''}
                 </div>`
              : ''
          }
          ${
            isEnquiry || isComplaint
              ? `<div class="field">
                   <label for="eq-product">${esc(isEnquiry ? t('product_name_label') : t('product_optional_label'))}</label>
                   <input id="eq-product" name="product_name" list="product-suggestions" ${isEnquiry ? 'required' : ''} />
                   <datalist id="product-suggestions">${productOptions}</datalist>
                 </div>`
              : ''
          }
          <div class="field">
            <label for="eq-desc">${esc(typeLbl.descLabel)}</label>
            <textarea id="eq-desc" name="description" placeholder="${esc(typeLbl.descLabel)}…"></textarea>
          </div>
          <div class="field">
            <label>${esc(typeLbl.photosLabel)}</label>
            <label class="img-picker-btn" for="create-eq-img-input">
              ${ICONS.camera} <span>${esc(t('add_photos'))}</span>
            </label>
            <input id="create-eq-img-input" type="file" accept="image/*" multiple class="sr-only" />
            <div class="field-help">${esc(t('upload_photos_hint'))}</div>
            <div id="create-thumbs-wrap">${renderDraftThumbs(state.createDraftFiles, 'create')}</div>
          </div>
          <div class="field">
            <label>${esc(typeLbl.audioLabel)}</label>
            ${renderVoicePickerControls('create-eq-voice')}
          </div>
          ${assignFieldHtml}
          <label class="close-now-toggle" style="background:var(--amber-50);border-color:#f2cba5;color:var(--amber-700);">
            <input type="checkbox" id="eq-is-starred" name="is_starred" />
            <span>★ ${esc(t('mark_priority_star'))}</span>
          </label>
          <label class="close-now-toggle">
            <input type="checkbox" id="eq-close-now" name="close_now" />
            <span>${esc(isSales ? t('propose_closure_toggle') : t('close_immediately_label'))}</span>
          </label>
          <div id="eq-closing-notes-wrap" class="field hidden">
            <label for="eq-closing-notes">${esc(t('closing_notes_label'))}</label>
            <textarea id="eq-closing-notes" name="completion_notes" placeholder="${esc(t('call_notes_ph'))}"></textarea>
          </div>
          <button type="submit" class="btn btn-emerald btn-block" id="create-eq-btn">${ICONS.plus} ${esc(isOwner ? typeLbl.assignBtn : typeLbl.saveBtn)}</button>
        </form>
      </div>
    `;
  }

  function renderTeamTab() {
    const isOwner = isOwnerLikeRole(state.user.role);
    const cards =
      state.staff.length > 0
        ? `<div class="card-list">
            ${state.staff
              .map(
                (m) => `
              <div class="staff-card ${m.is_active ? '' : 'inactive'}">
                <div class="staff-top">
                  <div class="staff-identity">
                    <div class="avatar ${m.is_active ? '' : 'inactive'}" style="${m.role === 'admin' ? 'background:var(--plum-800);' : m.role === 'manager' ? 'background:var(--blue-700);' : ''}">${esc(m.name.charAt(0).toUpperCase())}</div>
                    <div>
                      <div class="staff-name">
                        ${esc(m.name)}
                        <span class="status-pill ${m.role === 'admin' ? 'overdue' : m.role === 'manager' ? 'contacted' : 'completed'}" style="margin-left:4px;">${esc(m.role === 'admin' ? 'Admin' : m.role === 'manager' ? t('manager') : t('sales'))}</span>
                        ${m.is_active ? '' : `<span class="status-pill pending" style="margin-left:4px;">${esc(t('inactive'))}</span>`}
                      </div>
                      <div class="staff-phone">${esc(m.phone)}</div>
                    </div>
                  </div>
                  <button class="btn btn-secondary btn-sm" data-manage-staff="${m.id}">${esc(t('manage'))}</button>
                </div>
                <div class="staff-schedule-meta">
                  ${ICONS.clock} ${esc(formatTime12h(m.work_start || '11:00'))} – ${esc(formatTime12h(m.work_end || '21:00'))} IST · Off: ${esc((m.weekly_off_days || [2]).map((d) => t('days_short')[d] || '').filter(Boolean).join(', ') || 'None')}
                </div>
                ${
                  m.role === 'sales'
                    ? `<div class="staff-stats">
                        <div>
                          <div class="staff-stat-num" style="color:var(--amber-600);">${m.stats.pending}</div>
                          <div class="staff-stat-label">${esc(t('kpi_pending'))}</div>
                        </div>
                        <div>
                          <div class="staff-stat-num" style="color:var(--blue-600);">${m.stats.contacted}</div>
                          <div class="staff-stat-label">${esc(t('kpi_called'))}</div>
                        </div>
                        <div>
                          <div class="staff-stat-num" style="color:var(--emerald-600);">${m.stats.completed}</div>
                          <div class="staff-stat-label">${esc(t('kpi_completed'))}</div>
                        </div>
                      </div>`
                    : ''
                }
              </div>`
              )
              .join('')}
          </div>`
        : `<div class="empty-state">
             <div class="empty-icon">${ICONS.users}</div>
             <h3>${esc(t('no_staff_title'))}</h3>
             <p>${esc(t('no_staff_sub'))}</p>
           </div>`;

    return `
      ${renderScreenBackBar(t('sales_team'), `<button class="list-add-btn" id="add-staff-btn" title="${esc(t('add_member'))}">${ICONS.plus}</button>`)}
      <p class="section-sub" style="margin-bottom:0;">${esc(isOwner ? t('owner_team_sub') : t('manager_team_sub'))}</p>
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
             <h3>${esc(t('no_alerts_title'))}</h3>
             <p>${esc(isOwnerLikeRole(state.user.role) ? t('no_alerts_owner') : t('no_alerts_sales'))}</p>
           </div>`;

    return `
      ${renderScreenBackBar(t('alerts_title'), state.unreadCount > 0 ? `<button class="btn btn-secondary btn-sm" id="mark-all-read-btn">${esc(t('mark_all_read'))}</button>` : '')}
      <p class="section-sub" style="margin-bottom:0;">${state.unreadCount} ${esc(t('unread'))}</p>
      ${listHtml}
    `;
  }

  function renderPrivilegedBottomNav() {
    const badge = state.unreadCount > 0
      ? `<span class="badge-dot" data-alerts-badge>${state.unreadCount > 99 ? '99+' : state.unreadCount}</span>`
      : `<span class="badge-dot hidden" data-alerts-badge>0</span>`;
    return `
      <nav class="bottom-nav" aria-label="Main navigation">
        <button class="nav-item ${state.activeTab === 'dashboard' ? 'active' : ''}" data-tab="dashboard">
          <div class="nav-icon-wrap">${ICONS.home}</div>
          <span>${esc(t('nav_home'))}</span>
        </button>
        <button class="nav-item ${state.activeTab === 'list' ? 'active' : ''}" data-tab="list">
          <div class="nav-icon-wrap">${ICONS.pipeline}</div>
          <span>${esc(t('nav_leads'))}</span>
        </button>
        <button class="nav-item ${state.activeTab === 'team' ? 'active' : ''}" data-tab="team">
          <div class="nav-icon-wrap">${ICONS.users}</div>
          <span>${esc(t('nav_team'))}</span>
        </button>
        <button class="nav-item ${state.activeTab === 'alerts' ? 'active' : ''}" data-tab="alerts">
          <div class="nav-icon-wrap">${ICONS.bell}${badge}</div>
          <span>${esc(t('nav_alerts'))}</span>
        </button>
      </nav>
    `;
  }

  function renderSalesBottomNav() {
    const badge = state.unreadCount > 0
      ? `<span class="badge-dot" data-alerts-badge>${state.unreadCount > 99 ? '99+' : state.unreadCount}</span>`
      : `<span class="badge-dot hidden" data-alerts-badge>0</span>`;
    const activeCount = state.meta.counts.pending + state.meta.counts.contacted;
    const leadBadge = activeCount > 0
      ? `<span class="badge-dot" style="background:var(--plum-600);">${activeCount > 99 ? '99+' : activeCount}</span>`
      : '';
    return `
      <nav class="bottom-nav" aria-label="Main navigation">
        <button class="nav-item ${state.activeTab === 'dashboard' ? 'active' : ''}" data-tab="dashboard">
          <div class="nav-icon-wrap">${ICONS.home}</div>
          <span>${esc(t('nav_home'))}</span>
        </button>
        <button class="nav-item ${state.activeTab === 'list' ? 'active' : ''}" data-tab="list">
          <div class="nav-icon-wrap">${ICONS.phone}${leadBadge}</div>
          <span>${esc(t('nav_leads'))}</span>
        </button>
        <button class="nav-item ${state.activeTab === 'create' ? 'active' : ''}" data-tab="create">
          <div class="nav-icon-wrap">${ICONS.plus}</div>
          <span>${esc(t('nav_new'))}</span>
        </button>
        <button class="nav-item ${state.activeTab === 'alerts' ? 'active' : ''}" data-tab="alerts">
          <div class="nav-icon-wrap">${ICONS.bell}${badge}</div>
          <span>${esc(t('nav_alerts'))}</span>
        </button>
      </nav>
    `;
  }

  // ---------------------------------------------------------------------------
  // Event Binding
  // ---------------------------------------------------------------------------
  let searchDebounce = null;

  function bindAppEvents() {
    bindLangToggles();

    appEl.querySelector('#hdr-push-btn')?.addEventListener('click', () => {
      if (state.pushSubscribed) sendTestPush();
      else enablePushNotifications();
    });
    appEl.querySelector('#hdr-settings-btn')?.addEventListener('click', openSettingsSheet);

    appEl.querySelector('#banner-enable-push')?.addEventListener('click', () => enablePushNotifications());
    appEl.querySelector('#banner-install-app')?.addEventListener('click', triggerInstall);

    appEl.querySelectorAll('[data-row-delete-id]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const delId = parseInt(btn.dataset.rowDeleteId, 10);
        if (!window.confirm(`${t('delete_item_confirm')} #${delId}?`)) return;
        try {
          await api(`/api/enquiries/${delId}`, { method: 'DELETE' });
          showToast(t('synced'), 'success');
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    appEl.querySelectorAll('[data-open-archive]').forEach((btn) => {
      btn.addEventListener('click', () => openArchiveSheet());
    });

    appEl.querySelectorAll('[data-go-back]').forEach((btn) => {
      btn.addEventListener('click', () => goBack(false));
    });

    appEl.querySelectorAll('[data-star-id]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const starId = parseInt(btn.dataset.starId, 10);
        try {
          await api(`/api/enquiries/${starId}/star`, { method: 'POST', body: {} });
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    appEl.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const next = btn.dataset.tab;
        if (next === state.activeTab) return;
        pushNavHistory();
        state.activeTab = next;
        state.searchQuery = '';
        if (next === 'list') {
          state.filterStatus = 'all';
          state.filterType = 'all';
          state.filterStaff = '';
        }
        if (next === 'create') {
          render();
          return;
        }
        await loadAllData();
      });
    });

    appEl.querySelectorAll('[data-open-list]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        pushNavHistory();
        const target = btn.dataset.openList;
        state.activeTab = 'list';
        state.searchQuery = '';
        state.filterType = 'all';
        if (target === 'unassigned') {
          state.filterStatus = 'all';
          state.filterStaff = 'unassigned';
        } else {
          state.filterStatus = target || 'all';
          state.filterStaff = '';
        }
        await loadAllData();
      });
    });

    appEl.querySelectorAll('[data-open-type]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        pushNavHistory();
        state.activeTab = 'list';
        state.searchQuery = '';
        state.filterType = btn.dataset.openType || 'all';
        state.filterStatus = 'all';
        state.filterStaff = '';
        await loadAllData();
      });
    });

    appEl.querySelectorAll('[data-open-type-pending]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        pushNavHistory();
        state.activeTab = 'list';
        state.searchQuery = '';
        state.filterType = btn.dataset.openTypePending || 'all';
        state.filterStatus = 'active';
        state.filterStaff = '';
        await loadAllData();
      });
    });

    appEl.querySelectorAll('[data-add-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pushNavHistory();
        state.createItemType = btn.dataset.addType || 'enquiry';
        state.activeTab = 'create';
        render();
      });
    });

    appEl.querySelectorAll('[data-filter-type]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.filterType = btn.dataset.filterType;
        await loadAllData();
      });
    });

    appEl.querySelectorAll('[data-create-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.createItemType = btn.dataset.createType;
        render();
      });
    });

    appEl.querySelectorAll('[data-complaint-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.createComplaintCat = btn.dataset.complaintCat;
        render();
      });
    });

    appEl.querySelectorAll('[data-goto-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pushNavHistory();
        state.activeTab = btn.dataset.gotoTab;
        render();
      });
    });

    appEl.querySelectorAll('[data-filter-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.filterStatus = btn.dataset.filterStatus;
        await loadAllData();
      });
    });

    appEl.querySelector('#pipeline-staff-filter')?.addEventListener('change', async (e) => {
      state.filterStaff = e.target.value;
      await loadAllData();
    });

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
        btn.disabled = true;
        try {
          await api(`/api/enquiries/${parseInt(btn.dataset.quickRemind, 10)}/remind`, { method: 'POST' });
          showToast(t('synced'), 'success');
          await loadAllData();
        } catch (err) {
          showToast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });

    // Create Enquiry form + draft multi-image picker
    const bindCreateThumbs = () => {
      const wrap = appEl.querySelector('#create-thumbs-wrap');
      if (!wrap) return;
      wrap.innerHTML = renderDraftThumbs(state.createDraftFiles, 'create');
      wrap.querySelectorAll('[data-remove-draft]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.createDraftFiles.splice(parseInt(btn.dataset.removeDraft.split(':')[1], 10), 1);
          bindCreateThumbs();
        });
      });
    };
    appEl.querySelector('#create-eq-img-input')?.addEventListener('change', (e) => {
      for (const f of Array.from(e.target.files || [])) {
        if (state.createDraftFiles.length < 10) state.createDraftFiles.push(f);
      }
      e.target.value = '';
      bindCreateThumbs();
    });
    bindCreateThumbs();
    bindVoiceWidget(appEl, 'create-eq-voice', state.createDraftAudio);

    const closeNowCheck = appEl.querySelector('#eq-close-now');
    const closingWrap = appEl.querySelector('#eq-closing-notes-wrap');
    const submitBtnLabel = appEl.querySelector('#create-eq-btn');
    if (closeNowCheck && closingWrap && submitBtnLabel) {
      closeNowCheck.addEventListener('change', () => {
        const checked = closeNowCheck.checked;
        closingWrap.classList.toggle('hidden', !checked);
        const notesInput = appEl.querySelector('#eq-closing-notes');
        if (notesInput) notesInput.required = checked;
        submitBtnLabel.innerHTML = `${ICONS.plus} ${esc(checked ? t('create_close_btn') : isOwnerLikeRole(state.user.role) ? t('create_assign_btn') : t('create_save_btn'))}`;
      });
    }

    const createForm = appEl.querySelector('#create-eq-form');
    if (createForm) {
      createForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (state.activeRecorder) stopActiveRecorder(true);
        const fd = new FormData(createForm);
        const errBox = appEl.querySelector('#create-eq-error');
        const btn = appEl.querySelector('#create-eq-btn');
        const closeNow = Boolean(closeNowCheck && closeNowCheck.checked);
        errBox.classList.add('hidden');
        btn.disabled = true;
        btn.textContent = t('creating');
        try {
          const assignedVal = fd.get('assigned_to');
          const created = await api('/api/enquiries', {
            method: 'POST',
            body: {
              item_type: state.createItemType || 'enquiry',
              complaint_category: state.createItemType === 'complaint' ? state.createComplaintCat : null,
              title: fd.get('title') || '',
              customer_name: fd.get('customer_name') || '',
              customer_phone: fd.get('customer_phone') || '',
              product_name: fd.get('product_name') || '',
              description: fd.get('description') || '',
              assigned_to: assignedVal ? parseInt(assignedVal, 10) : null,
              reminder_interval_minutes: fd.get('reminder_interval_minutes')
                ? parseInt(fd.get('reminder_interval_minutes'), 10)
                : 60,
              is_starred: fd.get('is_starred') === 'on',
              close_now: closeNow,
              completion_notes: closeNow ? String(fd.get('completion_notes') || '').trim() : '',
            },
          });
          if (state.createDraftFiles.length > 0) {
            btn.textContent = t('uploading_photos');
            await uploadEnquiryImages(created.id, 'enquiry', state.createDraftFiles);
            state.createDraftFiles = [];
          }
          if (state.createDraftAudio.length > 0) {
            btn.textContent = t('uploading_audio');
            await uploadEnquiryAudio(created.id, 'enquiry', state.createDraftAudio);
            state.createDraftAudio = [];
          }
          showToast(
            closeNow && !isOwnerLikeRole(state.user.role) ? t('propose_closure_toast') : t('synced'),
            'success'
          );
          state.activeTab = 'list';
          state.filterType = state.createItemType || 'all';
          state.filterStatus = closeNow
            ? !isOwnerLikeRole(state.user.role)
              ? 'closure_requested'
              : 'completed'
            : 'all';
          state.filterStaff = '';
          await loadAllData();
        } catch (err) {
          errBox.textContent = err.message;
          errBox.classList.remove('hidden');
          btn.disabled = false;
          btn.innerHTML = `${ICONS.plus} ${esc(closeNow ? t('create_close_btn') : isOwnerLikeRole(state.user.role) ? t('create_assign_btn') : t('create_save_btn'))}`;
        }
      });
    }

    appEl.querySelector('#add-staff-btn')?.addEventListener('click', openAddStaffSheet);
    appEl.querySelectorAll('[data-manage-staff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = state.staff.find((x) => x.id === parseInt(btn.dataset.manageStaff, 10));
        if (m) openEditStaffSheet(m);
      });
    });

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
        if (!Number.isNaN(eqId) && eqId > 0) openEnquiryDetail(eqId);
      });
    });
  }

  // Keyboard support for Lightbox (Escape, Left, Right)
  document.addEventListener('keydown', (e) => {
    if (!state.lightbox) return;
    if (e.key === 'Escape') closeLightbox();
    else if (e.key === 'ArrowLeft' && state.lightbox.images.length > 1) {
      state.lightbox.index = (state.lightbox.index - 1 + state.lightbox.images.length) % state.lightbox.images.length;
      renderLightbox();
    } else if (e.key === 'ArrowRight' && state.lightbox.images.length > 1) {
      state.lightbox.index = (state.lightbox.index + 1) % state.lightbox.images.length;
      renderLightbox();
    }
  });

  boot();
})();
