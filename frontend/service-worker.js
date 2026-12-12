/* Online UI stays cached until the Home refresh button clears it. No offline dependencies. */
var APP_CACHE = 'kids-chores-app-__APP_RELEASE__';
var pendingAssets = new Map();
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
    var url = new URL(event.request.url);
    if (url.origin === self.location.origin) event.respondWith(serveRequest(event.request));
});
async function serveRequest(request) {
    if (request.headers.has('X-Offline-Parent')) {
        return Response.json({ error: 'Offline mode has ended. Reopen the page.' }, { status: 409 });
    }
    var url = new URL(request.url);
    if (request.method !== 'GET' || request.headers.get('X-Offline-Download') === '1'
        || url.pathname === '/service-worker.js' || url.pathname === '/offline-worker.js'
        || url.pathname.startsWith('/app-workers/') || url.pathname.startsWith('/api/')
            && !(/^\/api\/kids\/[^/]+\/avatar$/.test(url.pathname) && url.searchParams.get('v'))
        || url.pathname === '/') return fetch(request);
    var cache = await caches.open(APP_CACHE);
    var key = url.pathname.startsWith('/api/') ? url.href : url.origin + url.pathname;
    var cached = await cache.match(key);
    if (cached) return cached;
    var pending = pendingAssets.get(key);
    if (!pending) {
        pending = (async () => {
            var response = await fetch(request);
            if (response.ok && !response.redirected && response.type === 'basic') {
                try { await cache.put(key, response.clone()); } catch (_) { /* Storage is optional online. */ }
            }
            return response;
        })();
        pendingAssets.set(key, pending);
    }
    try { return (await pending).clone(); }
    finally { if (pendingAssets.get(key) === pending) pendingAssets.delete(key); }
}
