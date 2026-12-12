/* Bundled with the local API engines into an immutable, release-specific worker. */
var APP_CACHE = 'kids-chores-app-__APP_RELEASE__';
var PACKAGE_CACHE_PREFIX = 'offline-package-';
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
    if (new URL(event.request.url).origin === self.location.origin) {
        event.respondWith(serveRequest(event.request, event));
    }
});
async function serveRequest(request, event) {
    // Explicit downloads bypass the ordinary app cache and always read the server.
    if (request.headers.get('X-Offline-Download') === '1') return fetch(request);
    var url = new URL(request.url);
    // Package lifecycle requests always belong to the server, including multipart uploads.
    if (url.pathname.startsWith('/api/offline/')) return fetch(request);
    var setup;
    try { setup = await self.OfflineSetupStore.getBoundSetup(); }
    catch (_) { return new Response('Could not read the local package. Reopen the app.', { status: 503 }); }
    if (setup) {
        var home = '/offline/home.html';
        var login = url.pathname === '/family-login.html';
        var familyHome = setup.status === 'active' && ['/family-home.html', '/'].includes(url.pathname);
        var practiceHome = setup.status === 'active' && ['/kid-practice-home.html', '/kid-practice.html'].includes(url.pathname)
            && url.searchParams.get('id') === String(setup.kidId);
        var sheet = setup.status === 'active' && ['/writing-sheet-print.html', '/math-sheet-print.html'].includes(url.pathname);
        var parent = setup.status === 'active' && (url.pathname === '/admin.html'
            || (url.pathname === '/kid-session-report.html' && url.searchParams.get('id') === String(setup.kidId)));
        if (request.mode === 'navigate' && url.pathname !== home && !login && !sheet && !familyHome && !practiceHome && !parent) {
            return Response.redirect(new URL(home + '?' + new URLSearchParams({ id: setup.kidId, packageId: setup.id }), self.location.origin), 302);
        }
        if (setup.status === 'active' && url.pathname.startsWith('/api/')) {
            // Explicit sign-in after an upload auth failure may contact the server.
            var signingIn = request.referrer && new URL(request.referrer).pathname === '/family-login.html';
            if (url.pathname === '/api/family-auth/status' && signingIn
                || request.method === 'POST' && ['/api/family-auth/login', '/api/family-auth/logout'].includes(url.pathname)) return fetch(request);
            var parentResponse = await self.OfflineParentApi.handle(request, setup);
            if (parentResponse) return parentResponse;
            if (url.pathname === '/api/family-auth/status') return self.OfflinePracticeApi.json({ authenticated: true });
            if (url.pathname === '/api/kids' && ['family_home', 'practice_nav', 'reward_nav'].includes(url.searchParams.get('view'))) {
                return self.OfflinePracticeApi.json([{ id: setup.kidId, name: setup.manifest.kidName,
                    avatarUrl: setup.manifest.practiceConfig?.avatarUrl,
                    offlineMode: { id: setup.id, status: setup.status } }]);
            }
            var local = await self.OfflinePracticeApi.handle(request, setup);
            if (local) return local;
        }
        if (request.method === 'GET') {
            var cache = await caches.open(PACKAGE_CACHE_PREFIX + setup.id);
            var key = url.pathname.startsWith('/api/') ? url.href : url.origin + (url.pathname === '/' ? '/family-home.html' : url.pathname);
            var cached = await cache.match(key);
            // An active package is a fixed snapshot: never refresh or repair it
            // from the server while it is being used.
            if (setup.status === 'active') {
                return cached || new Response('This resource is not included in the offline package.', {
                    status: 503, headers: { 'Content-Type': 'text/plain' },
                });
            }
            if (cached) return cached;
            return fetch(request);
        }
        if (setup.status === 'active') {
            return new Response(JSON.stringify({ error: 'This request is not included in the offline package.' }), {
                status: 503, headers: { 'Content-Type': 'application/json' },
            });
        }
    }
    var cache = await caches.open(APP_CACHE);
    var cached = await cache.match(url.origin + url.pathname);
    return cached || fetch(request);
}

