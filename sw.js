const SHELL_CACHE = 'freshprep-shell-v2';
const SCANS_CACHE = 'freshprep-scans-v1';
const RUNTIME_CACHE = 'freshprep-runtime-v1';

const CORE_ASSETS = [
  './',
  './index.html',
  './recipes.json',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  const valid = new Set([SHELL_CACHE, SCANS_CACHE, RUNTIME_CACHE]);
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => (!valid.has(k) ? caches.delete(k) : null))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 1. Scan images & PDFs: Cache-first (fast + offline)
  if (url.origin === self.location.origin && url.pathname.includes('/scans/')) {
    event.respondWith(
      caches.open(SCANS_CACHE).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          });
        })
      )
    );
    return;
  }

  // 2. Core app shell (index.html, recipes.json, manifest): Network-first with offline cache fallback
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() =>
          caches.match(req, { ignoreSearch: true }).then((cached) => cached || caches.match('./index.html'))
        )
    );
    return;
  }

  // 3. External CDN assets (Tailwind CSS, Google Fonts): Stale-while-revalidate for offline styling
  if (
    url.hostname.includes('tailwindcss.com') ||
    url.hostname.includes('fonts.googleapis.com') ||
    url.hostname.includes('fonts.gstatic.com')
  ) {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then((cache) =>
        cache.match(req).then((cached) => {
          const net = fetch(req)
            .then((res) => {
              if (res && (res.ok || res.type === 'opaque')) {
                cache.put(req, res.clone());
              }
              return res;
            })
            .catch(() => cached);
          return cached || net;
        })
      )
    );
  }
});

// Listen for on-demand "Cache All Scans for Offline" command from the app
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'CACHE_ALL_SCANS' && Array.isArray(data.urls)) {
    event.waitUntil((async () => {
      const cache = await caches.open(SCANS_CACHE);
      const urls = data.urls;
      let done = 0;
      let failed = 0;
      const notify = async (payload) => {
        const clients = await self.clients.matchAll({ includeUncontrolled: true });
        clients.forEach((c) => c.postMessage(payload));
      };
      for (const u of urls) {
        try {
          const existing = await cache.match(u);
          if (!existing) {
            const res = await fetch(u);
            if (res && res.ok) await cache.put(u, res);
            else failed++;
          }
        } catch (e) {
          failed++;
        }
        done++;
        if (done % 4 === 0 || done === urls.length) {
          await notify({ type: 'SCAN_CACHE_PROGRESS', done, total: urls.length, failed });
        }
      }
      await notify({ type: 'SCAN_CACHE_DONE', done, total: urls.length, failed });
    })());
  }
});
