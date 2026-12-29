// Service Worker for Socify - Invisible API Caching

// Bumped to v3 so activate() deletes v2 caches, including any previously cached
// authenticated /api/ responses.
const CACHE_NAME = 'socify-v3';
const STATIC_CACHE_NAME = 'socify-static-v3';

// Cache static assets
const STATIC_ASSETS = [
  '/',
  '/login',
  '/register',
  '/manifest.json',
];

// Install event - cache static assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.log('Cache addAll failed:', err);
      });
    })
  );
  self.skipWaiting();
});

// Activate event - cleanup old caches (including legacy API caches)
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME && name !== STATIC_CACHE_NAME)
          .map((name) => caches.delete(name))
      );
    })
  );
  self.clients.claim();
});

// Fetch event - never cache authenticated or API responses
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET, cross-origin, authenticated, and API requests
  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    request.headers.has('authorization')
  ) {
    return;
  }

  // Pages - network first, cache only when offline. Cache-first kept serving the
  // HTML of whatever build was live when the page was first visited.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match(request)),
    );
    return;
  }

  // Static assets - cache first (Next's build files are content-hashed, so a new
  // build asks for new URLs)
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      return cachedResponse || fetch(request).then((networkResponse) => {
        if (networkResponse && networkResponse.ok) {
          const responseToCache = networkResponse.clone();
          caches.open(STATIC_CACHE_NAME).then((cache) => {
            cache.put(request, responseToCache);
          });
        }
        return networkResponse;
      });
    })
  );
});

// Background sync for failed requests
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-posts') {
    event.waitUntil(syncFailedRequests());
  }
});

async function syncFailedRequests() {
  // Retry failed POST/PUT/DELETE requests
  try {
    const cache = await caches.open('failed-requests');
    const requests = await cache.keys();

    for (const request of requests) {
      try {
        await fetch(request);
        await cache.delete(request);
      } catch (err) {
        // Will retry on next sync
        console.log('Retry failed for request:', request.url);
      }
    }
  } catch (err) {
    console.log('Sync failed requests error:', err);
  }
}

// Message handler for manual cache clearing
self.addEventListener('message', (event) => {
  if (event.origin && event.origin !== self.location.origin) {
    return;
  }
  if (event.data && event.data.type === 'CLEAR_CACHE') {
    event.waitUntil(
      caches.keys().then((cacheNames) => {
        return Promise.all(
          cacheNames.map((cacheName) => caches.delete(cacheName))
        );
      }).then(() => {
        event.ports[0].postMessage({ success: true });
      })
    );
  }
});
