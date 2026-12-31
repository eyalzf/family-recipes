/* Family Recipes service worker.
   Version is stamped at build time (scripts/bundle-worker.mjs), so every
   deploy is a new SW. Updates do not hijack the page mid-use: the new SW
   waits, the app shows "גרסה חדשה זמינה" and only on tap sends
   SKIP_WAITING, then reloads on controllerchange. First install activates
   immediately (no previous controller). Navigations are network-first so
   a reopened PWA always gets the latest index.html when online. */
const VERSION = '__BUILD_VERSION__';
const CACHE = `family-recipes-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(['/'])).catch(() => {})
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((k) => k.startsWith('family-recipes-') && k !== CACHE)
      .map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // API: network only, never cached

  if (request.mode === 'navigate') {
    // Network-first: latest app shell whenever online, cache as offline fallback.
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        // Only the home shell refreshes the offline cache; a /recipe/<id>
        // page carries per-recipe OG tags and must not replace it.
        if (url.pathname === '/' && fresh.ok) {
          const cache = await caches.open(CACHE);
          cache.put('/', fresh.clone());
        }
        return fresh;
      } catch {
        const cache = await caches.open(CACHE);
        return (await cache.match('/')) || Response.error();
      }
    })());
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    // Hashed build assets are immutable: cache-first.
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(request);
      if (hit) return hit;
      const fresh = await fetch(request);
      if (fresh.ok) cache.put(request, fresh.clone());
      return fresh;
    })());
  }
  // Everything else (icons, manifest): default network behavior.
});
