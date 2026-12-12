/* Shared bootstrap. Online startup reads one local mode record, never offline modules. */
window.AppRuntime = (() => {
    const release = '__APP_RELEASE__';
    const modeKey = 'app-runtime';
    const scripts = new Map();
    let database;
    const runtime = { release, mode: 'online', blocked: false, isOffline: false };
    function updateMode(mode) { runtime.mode = mode; runtime.isOffline = mode === 'offline'; }

    function open() {
        if (database) return database;
        database = new Promise((resolve, reject) => {
            const request = indexedDB.open('mommy-offline', 1);
            request.onupgradeneeded = () => {
                request.result.createObjectStore('metadata');
                request.result.createObjectStore('setups', { keyPath: 'id' });
            };
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error('Close other app tabs and reopen the app.'));
            request.onsuccess = () => {
                request.result.onversionchange = () => { request.result.close(); database = null; };
                resolve(request.result);
            };
        });
        return database;
    }
    async function readMode() {
        const db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('metadata', 'readonly');
            const request = tx.objectStore('metadata').get(modeKey);
            tx.oncomplete = () => resolve(request.result || { mode: 'online' });
            tx.onabort = () => reject(tx.error);
        });
    }
    async function writeOnline() {
        const db = await open();
        await new Promise((resolve, reject) => {
            const tx = db.transaction('metadata', 'readwrite');
            tx.objectStore('metadata').put({ mode: 'online' }, modeKey);
            tx.oncomplete = resolve;
            tx.onabort = () => reject(tx.error);
        });
    }
    function loadScript(path) {
        if (!scripts.has(path)) scripts.set(path, new Promise((resolve, reject) => {
            const element = document.createElement('script');
            element.src = path;
            element.onload = resolve;
            element.onerror = () => { scripts.delete(path); reject(new Error(`Could not load ${path}.`)); };
            document.head.appendChild(element);
        }));
        return scripts.get(path);
    }
    async function loadScripts(paths) { for (const path of paths) await loadScript(path); }
    function loadStyle(path) {
        if (document.querySelector(`link[href="${path}"]`)) return;
        const element = document.createElement('link');
        element.rel = 'stylesheet'; element.href = path;
        document.head.appendChild(element);
    }
    function workerUrl(mode, version = release) { return `/app-workers/${version}/${mode}.js`; }
    async function switchWorker(mode, version = release) {
        if (!navigator.serviceWorker) throw new Error('Offline support needs a secure browser connection.');
        const expected = new URL(workerUrl(mode, version), location.origin).href;
        let registration = await navigator.serviceWorker.getRegistration('/');
        if (registration?.active?.scriptURL !== expected) {
            registration = await navigator.serviceWorker.register(expected, { scope: '/', updateViaCache: 'all' });
        }
        if (navigator.serviceWorker.controller?.scriptURL === expected) return;
        await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => finish(new Error('The app could not switch modes. Reopen this page and retry.')), 20000);
            function finish(error) {
                clearTimeout(timeout);
                navigator.serviceWorker.removeEventListener('controllerchange', changed);
                error ? reject(error) : resolve();
            }
            function changed() {
                if (navigator.serviceWorker.controller?.scriptURL === expected) finish();
            }
            navigator.serviceWorker.addEventListener('controllerchange', changed);
            changed();
        });
    }
    async function finishOnline() {
        await switchWorker('online');
        await writeOnline();
        runtime.mode = 'online'; runtime.isOffline = false;
    }
    async function refresh() {
        const state = await readMode();
        if (state.mode !== 'online') {
            location.href = packageUrl(state);
            return;
        }
        const registration = await navigator.serviceWorker?.getRegistration('/');
        if (registration) await registration.unregister();
        for (const name of await caches.keys()) {
            if (name.startsWith('kids-chores-app-') || name.startsWith('kids-chores-offline-')) await caches.delete(name);
        }
        location.replace('/family-home.html');
    }
    function packageUrl(state) {
        return `/offline/home.html?${new URLSearchParams({ id: state.kidId, packageId: state.packageId })}`;
    }
    async function loadManagement() {
        loadStyle('/offline/entry.css');
        await loadScripts(['/offline/store.js', '/offline/download.js', '/offline/parent-auth.js', '/offline/entry.js']);
    }
    const domReady = new Promise(resolve => {
        if (document.readyState !== 'loading') resolve();
        else document.addEventListener('DOMContentLoaded', resolve, { once: true });
    });
    runtime.ready = (async () => {
        const state = await readMode();
        runtime.mode = state.mode;
        runtime.isOffline = state.mode === 'offline';
        const path = location.pathname;
        if (state.mode === 'returning') {
            await finishOnline();
            location.replace('/family-home.html'); runtime.blocked = true; return;
        }
        if (state.mode === 'preparing' && path !== '/offline/home.html' && path !== '/family-login.html') {
            location.replace(packageUrl(state)); runtime.blocked = true; return;
        }
        if (state.mode === 'online') {
            if (navigator.serviceWorker) switchWorker('online').catch(error => console.warn(error.message));
            return;
        }
        await domReady;
        await loadScript('/offline/store.js');
        if (state.mode === 'preparing') return;
        document.documentElement.classList.add('offline-device-active');
        await loadScript('/offline/parent-auth.js');
        if (path === '/family-home.html' || path === '/') {
            await loadScript('/offline/entry.js');
        } else if (['/admin.html', '/kid-session-report.html'].includes(path)) {
            loadStyle('/offline/parent.css');
            await loadScript('/offline/parent-client.js');
            await window.OfflineParentClient.ready;
            runtime.blocked = window.OfflineParentClient.blocked;
        } else if (['/kid-practice.html', '/kid-practice-home.html'].includes(path)) {
            await loadScripts(['/offline/practice-client.js', '/offline/routing.js']);
            await window.OfflinePracticeClient.ready;
        } else if (path !== '/offline/home.html' && path !== '/family-login.html'
            && !['/writing-sheet-print.html', '/math-sheet-print.html'].includes(path)) {
            location.replace(packageUrl(state)); runtime.blocked = true;
        }
    })().catch(error => {
        runtime.blocked = true;
        domReady.then(() => {
            const message = document.createElement('p');
            message.className = 'error'; message.textContent = error.message || 'Could not read this device’s app mode.';
            document.body.prepend(message);
        });
        console.error(error);
    });
    // One-time transition notifications; ordinary requests do not read the package database.
    if ('BroadcastChannel' in window) {
        const channel = new BroadcastChannel('mommy-offline-binding');
        channel.onmessage = async () => {
            const state = await readMode();
            if (state.mode !== runtime.mode && location.pathname !== '/offline/home.html') location.replace('/family-home.html');
        };
    }
    window.addEventListener('pageshow', async event => {
        if (event.persisted && (await readMode()).mode !== runtime.mode) location.replace('/family-home.html');
    });
    return Object.assign(runtime, { loadScript, loadScripts, loadManagement, switchWorker, finishOnline, refresh, workerUrl, updateMode });
})();
