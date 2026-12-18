// =========================================================================
// Rahul Finance — Full Offline PWA Service Worker
// Precaches complete app shell, vendor chart bundles & fonts, caches
// read-only market API snapshots for genuine offline viewing, and supports
// Periodic Background Sync / Background Sync when online.
// =========================================================================
const SHELL_CACHE = 'rahul-finance-shell-v78-20261214p';
const API_CACHE = 'rahul-finance-api-v78-20261214p';
const ASSET_CACHE = 'rahul-finance-assets-v78-20261214p';
const PUSH_INBOX_CACHE = 'rf-push-inbox-v1';
const ACTIVE_CACHES = [SHELL_CACHE, API_CACHE, ASSET_CACHE, PUSH_INBOX_CACHE];

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/style.css',
  '/app.js',
  '/ai-charts-engine.js',
  '/ai-digital-engine.js',
  '/aio-strategy-engine.js',
  '/rf-all-in-one.js',
  '/rf-ai-charts.js',
  '/rf-net-health.js',
  '/rf-push.js',
  '/rf-tradingview-charts.js',
  '/rf-option-chain.js',
  '/rf-terminal-ui.js',
  '/rf-auth-admin.js',
  '/rf-tanstack-grid.js',
  '/rf-i18n.js',
  '/manifest.json',
  '/icon.png',
  '/logo.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
  '/vendor/lightweight-charts.standalone.production.js',
  '/vendor/echarts.min.js',
  '/vendor/lucide.min.js',
  '/vendor/tanstack-store/index.js',
  '/vendor/tanstack-table-core/index.js',
  '/vendor/tanstack-table-core/store-reactivity-bindings.js'
];

// Read-only market snapshot endpoints safe to cache for full offline viewing
const CACHEABLE_API_PREFIXES = [
  '/api/live-market',
  '/api/yahoo',
  '/api/option-chain',
  '/api/option-tips',
  '/api/mmi',
  '/api/corporate',
  '/api/indices',
  '/api/ibja',
  '/api/bhavcopy'
];

// Core snapshot URLs prefetched automatically in background when online
const BACKGROUND_SNAPSHOT_URLS = [
  '/api/live-market',
  '/api/mmi',
  '/api/indices',
  '/api/option-tips',
  '/api/option-chain?symbol=NIFTY',
  '/api/yahoo?symbol=%5ENSEI&interval=5m&range=5d',
  '/api/yahoo?symbol=%5EBSESN&interval=5m&range=5d',
  '/api/yahoo?symbol=%5ENSEBANK&interval=5m&range=5d',
  '/api/yahoo?symbol=GOLD_INR&interval=5m&range=5d',
  '/api/yahoo?symbol=GOLDM_INR&interval=5m&range=5d',
  '/api/yahoo?symbol=SILVER_INR&interval=5m&range=5d',
  '/api/yahoo?symbol=SILVERM_INR&interval=5m&range=5d'
];

// Endpoints that MUST ALWAYS hit network directly (live proxies, auth, WebSockets)
function isBypassedUrl(urlObj) {
  const href = urlObj.href;
  const path = urlObj.pathname;
  if (
    path === '/robots.txt' ||
    path === '/sitemap.xml' ||
    path.startsWith('/api/health') ||
    path.startsWith('/api/push') ||
    path.startsWith('/api/samco-proxy') ||
    path.startsWith('/api/wa-proxy') ||
    path.startsWith('/api/samco-ws') ||
    path.startsWith('/api/wa-ws') ||
    path.startsWith('/api/auth') ||
    path.startsWith('/api/admin')
  ) {
    return true;
  }
  if (
    href.includes('firestore.googleapis.com') ||
    href.includes('identitytoolkit.googleapis.com') ||
    href.includes('securetoken.googleapis.com') ||
    href.includes('accounts.google.com') ||
    href.includes('apis.google.com') ||
    href.includes('firebaseapp.com') ||
    href.includes('google-analytics.com')
  ) {
    return true;
  }
  return false;
}

function isCacheableApi(urlObj) {
  if (urlObj.origin !== self.location.origin) return false;
  return CACHEABLE_API_PREFIXES.some(prefix => urlObj.pathname.startsWith(prefix));
}

function isCacheableExternalAsset(urlObj) {
  const host = urlObj.hostname;
  return (
    host === 'fonts.googleapis.com' ||
    host === 'fonts.gstatic.com' ||
    host === 'cdnjs.cloudflare.com' ||
    host === 'cdn.jsdelivr.net' ||
    host === 'www.gstatic.com'
  );
}

async function prefetchMarketSnapshots() {
  try {
    const cache = await caches.open(API_CACHE);
    const savedAt = new Date().toISOString();
    for (let i = 0; i < BACKGROUND_SNAPSHOT_URLS.length; i += 2) {
      const chunk = BACKGROUND_SNAPSHOT_URLS.slice(i, i + 2);
      await Promise.allSettled(
        chunk.map(async (url) => {
          try {
            const resp = await fetch(url, { cache: 'no-store' });
            if (resp && resp.ok) {
              await cache.put(url, resp.clone());
            }
          } catch (_) {}
        })
      );
    }
    // Notify open windows that fresh offline snapshots were saved
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    clients.forEach(c => {
      try { c.postMessage({ type: 'RF_OFFLINE_SNAPSHOT_SAVED', savedAt }); } catch (_) {}
    });
  } catch (_) {}
}

// Install — precache every app shell & vendor file resiliently
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      await Promise.allSettled(
        SHELL_ASSETS.map(async (assetUrl) => {
          try {
            const resp = await fetch(new Request(assetUrl, { cache: 'reload' }));
            if (resp && resp.ok) {
              await cache.put(assetUrl, resp);
            }
          } catch (_) {}
        })
      );
    }).then(() => self.skipWaiting())
  );
});

// Activate — clean stale caches and claim clients immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => (!ACTIVE_CACHES.includes(k) ? caches.delete(k) : null))))
      .then(() => self.clients.claim())
  );
});

// Periodic Background Sync (auto-saves market snapshots even when app is closed, where browser permits)
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'rf-market-auto-snapshot') {
    event.waitUntil(prefetchMarketSnapshots());
  }
});

// One-off Background Sync (notifies open clients to flush offline portfolio/watchlist queue & refreshes snapshots)
self.addEventListener('sync', (event) => {
  if (event.tag === 'rf-offline-mutation-sync') {
    event.waitUntil(
      (async () => {
        await prefetchMarketSnapshots();
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        clients.forEach(c => {
          try { c.postMessage({ type: 'RF_FLUSH_OFFLINE_QUEUE' }); } catch (_) {}
        });
      })()
    );
  }
});

// Explicit client trigger to prefetch offline snapshots immediately
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'PREFETCH_OFFLINE_SNAPSHOTS') {
    event.waitUntil(prefetchMarketSnapshots());
  } else if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function appendPushToInboxCache(payloadData) {
  if (!payloadData || typeof payloadData !== 'object') return;
  if (String(payloadData.type || '').toUpperCase() === 'RF_TEST_PUSH') return;
  try {
    const cache = await caches.open(PUSH_INBOX_CACHE);
    const key = '/_rf_push_inbox.json';
    let list = [];
    const existing = await cache.match(key);
    if (existing) {
      try {
        const parsed = await existing.json();
        if (Array.isArray(parsed)) list = parsed;
      } catch (_) {}
    }
    const id = String(payloadData.signalId || payloadData.rawSigId || payloadData.tag || Date.now());
    list = [payloadData, ...list.filter(item => item && String(item.signalId || item.rawSigId || item.tag || '') !== id)].slice(0, 40);
    await cache.put(key, new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json' } }));
  } catch (_) {}
}

async function savePendingClickToCache(payloadData) {
  if (!payloadData || typeof payloadData !== 'object') return;
  try {
    const cache = await caches.open(PUSH_INBOX_CACHE);
    await cache.put('/_rf_last_click.json', new Response(JSON.stringify(payloadData), { headers: { 'Content-Type': 'application/json' } }));
  } catch (_) {}
}

// =========================================================================
// Web Push / Firebase Cloud Messaging Background Delivery
// Fires even when the webapp & browser tabs are completely CLOSED!
// =========================================================================
self.addEventListener('push', (event) => {
  let raw = {};
  try {
    raw = event.data ? event.data.json() : {};
  } catch (_) {
    try {
      raw = { notification: { title: 'Rahul Finance Alert', body: event.data ? event.data.text() : '' } };
    } catch (_) {
      raw = {};
    }
  }

  const notif = raw.notification || {};
  const data = raw.data || {};
  const title = String(notif.title || data.title || 'Rahul Finance Signal Alert');
  const body = String(notif.body || data.body || 'New trading alert received.');
  const tag = String(notif.tag || data.tag || data.signalId || `rf-push-${Date.now()}`);
  const rawUrl = String(data.url || raw.fcmOptions?.link || '/?tab=all-in-one&aioTab=log&openFs=1');
  const targetUrl = rawUrl.includes('openFs=') ? rawUrl : `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}openFs=1`;
  const enrichedData = { ...data, url: targetUrl, tag, title, body, openFs: '1' };

  event.waitUntil(
    (async () => {
      await appendPushToInboxCache(enrichedData);
      // Forward live push data to any open window so foreground toast/sound stay synchronized
      const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const hasFocusedClient = windowClients.some((c) => c.focused && c.visibilityState === 'visible');

      windowClients.forEach((client) => {
        try {
          client.postMessage({
            type: 'RF_PUSH_RECEIVED',
            title,
            body,
            data: enrichedData
          });
        } catch (_) {}
      });

      // Always show OS-level notification when app is closed, in background, or unfocused
      // (and also show for test pushes so users get immediate OS confirmation!)
      const isTestPush = data.type === 'RF_TEST_PUSH';
      if (!hasFocusedClient || isTestPush) {
        await self.registration.showNotification(title, {
          body,
          icon: notif.icon || '/pwa-192x192.png',
          badge: notif.badge || '/pwa-192x192.png',
          tag,
          renotify: true,
          requireInteraction: true,
          vibrate: [200, 100, 200],
          data: enrichedData
        });
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification?.data || {};
  const rawUrl = String(data.url || '/?tab=all-in-one&aioTab=log&openFs=1');
  const targetUrl = rawUrl.includes('openFs=') ? rawUrl : `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}openFs=1`;
  const clickData = { ...data, url: targetUrl, openFs: '1' };

  event.waitUntil(
    (async () => {
      await appendPushToInboxCache(clickData);
      await savePendingClickToCache(clickData);
      const resolvedUrl = new URL(targetUrl, self.location.origin).href;
      const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin)) {
          try {
            await client.focus();
            client.postMessage({
              type: 'RF_PUSH_NOTIFICATION_CLICK',
              data: clickData
            });
            return;
          } catch (_) {}
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(resolvedUrl);
      }
    })()
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  let urlObj;
  try {
    urlObj = new URL(event.request.url);
  } catch (_) {
    return;
  }

  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') return;
  if (isBypassedUrl(urlObj)) return;

  // 1. Read-only Market APIs: Network-First with Cache Fallback (so offline ALWAYS shows last saved prices/charts!)
  if (isCacheableApi(urlObj)) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(API_CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(event.request);
          if (cached) return cached;
          // Try matching by pathname+search without cache-busting `_t` query param
          if (urlObj.searchParams.has('_t') || urlObj.searchParams.has('t')) {
            const cleanUrl = new URL(urlObj.href);
            cleanUrl.searchParams.delete('_t');
            cleanUrl.searchParams.delete('t');
            const cleanCached = await caches.match(cleanUrl.href);
            if (cleanCached) return cleanCached;
          }
          return new Response(
            JSON.stringify({ offline: true, error: 'Offline cached data unavailable for this script' }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        })
    );
    return;
  }

  // 2. External CDN Libraries & Google Fonts (Anek Gujarati, FontAwesome, Chart.js, XLSX, Firebase SDK): Cache-First + Background Refresh
  if (isCacheableExternalAsset(urlObj)) {
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        const fetchPromise = fetch(event.request)
          .then((resp) => {
            if (resp && (resp.ok || resp.type === 'opaque')) {
              cache.put(event.request, resp.clone()).catch(() => {});
            }
            return resp;
          })
          .catch(() => null);
        if (cached) return cached;
        const net = await fetchPromise;
        return net || new Response('', { status: 504 });
      })
    );
    return;
  }

  // 3. Same-origin App Shell, Scripts, Styles, Vendor Bundles & Navigations: Network-First with Full Offline Shell Fallback
  if (urlObj.origin !== self.location.origin) return;

  const isNav = event.request.mode === 'navigate';
  const isCoreFile =
    isNav ||
    urlObj.pathname === '/' ||
    urlObj.pathname.endsWith('.html') ||
    urlObj.pathname.endsWith('.js') ||
    urlObj.pathname.endsWith('.css');

  event.respondWith(
    fetch(isCoreFile ? new Request(event.request, { cache: 'no-cache' }) : event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request, { ignoreSearch: isNav });
        if (cached) return cached;
        if (isNav) {
          const shell = (await caches.match('/index.html')) || (await caches.match('/'));
          if (shell) return shell;
        }
        return new Response('Offline', { status: 503 });
      })
  );
});
