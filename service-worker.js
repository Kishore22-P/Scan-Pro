/**
 * SCAN PRO Service Worker — Offline App Shell + Background Sync Trigger
 */

const CACHE_NAME = 'scan-pro-shell-v17';

const APP_SHELL = [
  './',
  'index.html',
  'login.html',
  'register.html',
  'privacy.html',
  'dashboard.html',
  'scanner.html',
  'documents.html',
  'folders.html',
  'favourites.html',
  'ai-assistant.html',
  'settings.html',
  'manifest.json',
  'css/style.css',
  'css/auth.css',
  'css/dashboard.css',
  'css/scanner.css',
  'css/responsive.css',
  'js/firebase-config.js',
  'js/auth.js',
  'js/api.js',
  'js/ui.js',
  'js/db-offline.js',
  'js/dashboard.js',
  'js/scanner.js',
  'js/pdf-tools.js',
  'js/documents.js',
  'js/folders.js',
  'js/search.js',
  'js/ai-assistant.js',
  'js/settings.js',
  'assets/images/logo.png',
  'assets/images/logo-emblem.png',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never cache authenticated API calls
  if (url.pathname.includes('/api/')) {
    return;
  }

  // Only handle same-origin app shell & icons with network-first + offline fallback
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => { });
          }
          return response;
        })
        .catch(() =>
          caches.match(request, { ignoreSearch: true }).then((cached) => {
            if (cached) return cached;
            if (request.mode === 'navigate') {
              return caches.match('dashboard.html') || caches.match('index.html');
            }
            return new Response('Offline', { status: 503, statusText: 'Offline' });
          })
        )
    );
  }
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-offline-scans') {
    event.waitUntil(
      self.clients.matchAll({ includeUncontrolled: true, type: 'window' }).then((clients) => {
        clients.forEach((client) => client.postMessage({ type: 'TRIGGER_OFFLINE_SYNC' }));
      })
    );
  }
});
