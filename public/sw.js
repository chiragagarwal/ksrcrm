const CACHE_NAME = 'ksr-crm-v19';
const APP_SHELL = [
  '/',
  '/index.html',
  '/styles.css?v=19',
  '/i18n.js?v=19',
  '/app.js?v=19',
  '/manifest.json',
  '/icons/icon-180.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/badge-96.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Never intercept non-GET, API calls, or uploaded images (/api/images/*)
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/')) {
    return;
  }

  // Network-first for HTML navigations so updates ship immediately
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', clone)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Network-first for JS/CSS/manifest so users never get stuck on old cached UI
  if (/\.(js|css|json|html)$/i.test(url.pathname)) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Cache-first with background refresh for static icons
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});

// Real OS notification-bar push (works whether app is open, backgrounded, or closed)
self.addEventListener('push', (event) => {
  let data = {
    title: 'KSR CRM',
    body: 'You have a new enquiry update.',
    url: '/',
    tag: 'ksr-crm-alert',
  };

  if (event.data) {
    try {
      data = { ...data, ...event.data.json() };
    } catch (_) {
      data.body = event.data.text() || data.body;
    }
  }

  const isSilent = Boolean(data.silent);
  const options = {
    body: data.body,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    tag: data.tag || `ksr-${Date.now()}`,
    renotify: !isSilent,
    requireInteraction: !isSilent && Boolean(data.requireInteraction),
    silent: isSilent,
    data: {
      url: data.url || '/',
      enquiryId: data.enquiryId || null,
      type: data.type || 'info',
      forceSound: Boolean(data.forceSound),
      silent: isSilent,
    },
  };

  // Safe optional properties (ignored gracefully on iOS Safari)
  try {
    if (isSilent) {
      options.vibrate = [];
    } else if (Array.isArray(data.vibrate)) {
      options.vibrate = data.vibrate;
    } else {
      options.vibrate = data.forceSound
        ? [300, 120, 300, 120, 400]
        : data.type === 'reminder'
        ? [220, 100, 220, 100, 220]
        : [180, 80, 180];
    }
    if (Array.isArray(data.actions) && data.actions.length > 0) {
      options.actions = data.actions;
    }
  } catch (_) {}

  event.waitUntil(
    self.registration.showNotification(data.title || 'KSR CRM', options).then(() => {
      // Also notify any open window to refresh live badge counts silently
      return self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clients) => {
          for (const client of clients) {
            client.postMessage({ type: 'PUSH_RECEIVED', enquiryId: data.enquiryId || null });
          }
        });
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.postMessage({ type: 'NAVIGATE', url: targetUrl });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
