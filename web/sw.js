// Network first, so updates arrive at once; the stored copy is used only when offline.
const CACHE = 'burrow';
self.addEventListener('install', () => self.skipWaiting()); // a new version takes over without closing the tabs
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const mine = event.request.method === 'GET' && url.href.startsWith(self.registration.scope);
  if (!mine || url.pathname.includes('/api/')) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(event.request, { cache: 'no-cache' }); // skip the host's 10-minute cache
      if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
      return response;
    } catch (error) {
      return await cache.match(event.request) ?? Promise.reject(error);
    }
  })());
});
