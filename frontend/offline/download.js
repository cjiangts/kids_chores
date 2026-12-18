// Package installation owns downloading, verification and the activation handshake.
// Tasks stay in the existing IndexedDB store; files live in a package-specific cache.
window.OfflineDownload = (() => {
    const cacheName = (setup) => `offline-package-${setup.id}`;
    const homeAssets = ['/offline/home.html', '/offline/home.css', '/offline/home.js',
        '/offline/store.js', '/offline/download.js', '/subject-icons.js', '/kid-point-balance.js', '/family-user-switcher.js'];

    async function within(promise, message) {
        let timer;
        try {
            return await Promise.race([promise, new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(message)), 20000);
            })]);
        } finally { clearTimeout(timer); }
    }

    async function api(setup, action = '', body, signal) {
        const query = new URLSearchParams({ kidId: setup.kidId });
        const response = await fetch(`/api/offline/packages/${encodeURIComponent(setup.id)}${action}?${query}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Offline-Device': setup.deviceId },
            body: body === undefined ? undefined : JSON.stringify(body),
            cache: 'no-store', signal,
        });
        const payload = await response.json();
        if (!response.ok) {
            const error = new Error(payload.error || 'Could not update the offline package.');
            error.status = response.status;
            throw error;
        }
        return payload;
    }

    async function installWorker() {
        if (!('serviceWorker' in navigator) || !('caches' in window)) {
            throw new Error('Offline downloads need a secure browser connection with offline storage enabled.');
        }
        await window.AppRuntime.switchWorker('offline');
    }

    function resourceUrl(path) {
        const url = new URL(path, location.origin);
        if (url.origin !== location.origin) throw new Error('An offline resource is hosted outside this app.');
        return url.href;
    }

    async function start(setup, { signal, onProgress = () => {} } = {}) {
        onProgress({ stage: 'checking', completed: 0, total: 0 });
        const server = await within(api(setup, '', undefined, signal), 'Checking the package timed out. Check your connection and retry.');
        if (server.appRelease !== window.AppRuntime.release || setup.manifest.appRelease !== window.AppRuntime.release) {
            throw new Error('The frontend version has changed. Cancel this preparation, refresh the app from Home, and prepare a new offline package.');
        }
        if (!['preparing', 'active'].includes(server.status)) {
            throw new Error('This package has already ended.');
        }
        if (server.status === 'preparing' && setup.status === 'preparing') {
            onProgress({ stage: 'clearing_storage', completed: 0, total: 0 });
            await window.OfflineSetupStore.resetForDownload(setup, () => {
                onProgress({ stage: 'storage_blocked', completed: 0, total: 0 });
            });
        }
        // Persistence is best effort; a denial must not prevent downloading.
        try { navigator.storage?.persist?.().catch(() => {}); } catch (_) { /* Browser policy. */ }
        onProgress({ stage: 'opening_storage', completed: 0, total: 0 });
        const cache = await within(caches.open(cacheName(setup)), 'The browser could not open offline file storage. Close other app tabs, then reload and retry.');
        const avatar = setup.manifest.practiceConfig?.avatarUrl;
        const urls = [...new Set([...homeAssets, ...(server.assets || []), ...(setup.manifest.assets || []), ...(avatar ? [avatar] : [])].map(resourceUrl))];
        const snapshots = Object.entries(setup.manifest.snapshots || {});
        const total = urls.length + snapshots.length;
        let completed = 0;
        const progress = (stage = 'downloading', file = {}) => onProgress({ stage, completed, total, ...file });
        const fileName = (url) => decodeURIComponent(new URL(url, location.origin).pathname.split('/').pop());
        progress();
        for (const [path, data] of snapshots) {
            signal?.throwIfAborted();
            const json = JSON.stringify(data);
            const file = { fileName: fileName(path), fileSize: new Blob([json]).size };
            progress('downloading', file);
            await cache.put(resourceUrl(path), new Response(json, {
                headers: { 'Content-Type': 'application/json' },
            }));
            completed += 1;
            progress('downloading', file);
        }
        for (const url of urls) {
            signal?.throwIfAborted();
            const file = { fileName: fileName(url), fileSize: null };
            progress('downloading', file);
            const cached = await cache.match(url);
            if (cached) {
                file.fileSize = (await cached.blob()).size;
            } else {
                const response = await fetch(url, {
                    cache: 'no-store', signal, redirect: 'error',
                    headers: { 'X-Offline-Download': '1', 'X-Offline-Package': setup.id, 'X-Offline-Device': setup.deviceId },
                });
                if (!response.ok) {
                    const error = new Error(`Could not download ${new URL(url).pathname} (${response.status}). Please retry.`);
                    error.status = response.status;
                    throw error;
                }
                const type = response.headers.get('Content-Type') || '';
                if (/\.(html|css|js)$/.test(new URL(url).pathname)
                    && response.headers.get('X-App-Release') !== window.AppRuntime.release) {
                    throw new Error('The frontend changed during download. Cancel, refresh the app from Home, and prepare a new package.');
                }
                if (!new URL(url).pathname.endsWith('.html') && type.includes('text/html')) {
                    throw new Error(`The server did not return the expected file: ${new URL(url).pathname}`);
                }
                const length = response.headers.get('Content-Length');
                if (length !== null && !response.headers.get('Content-Encoding')) file.fileSize = Number(length);
                progress('downloading', file);
                let received = 0;
                let lastProgress = 0;
                const body = response.body?.pipeThrough(new TransformStream({
                    transform(chunk, controller) {
                        received += chunk.byteLength;
                        if (Date.now() - lastProgress >= 100) {
                            lastProgress = Date.now();
                            progress('downloading', { ...file, receivedBytes: received });
                        }
                        controller.enqueue(chunk);
                    },
                    flush() { file.fileSize = received; },
                }));
                // Cache.put completes after consuming the entire response body.
                await cache.put(url, body ? new Response(body, {
                    status: response.status, statusText: response.statusText, headers: response.headers,
                }) : response);
            }
            completed += 1;
            progress('downloading', file);
        }
        progress('verifying');
        for (const url of [...urls, ...snapshots.map(([path]) => resourceUrl(path))]) {
            signal?.throwIfAborted();
            if (!(await cache.match(url))) throw new Error('A downloaded file is missing. Please retry.');
        }
        // Commit the local readiness marker before the server may become active.
        const downloaded = { ...setup, downloadedAt: new Date().toISOString(), resourceCount: total,
            parentReady: true };
        await window.OfflineSetupStore.saveSetup(downloaded);
        onProgress({ stage: 'installing', completed, total });
        await installWorker();
        signal?.throwIfAborted();
        progress('activating');
        await api(setup, '/activate', { handoff: setup.manifest.handoff }, signal);
        const active = { ...downloaded, status: 'active' };
        await window.OfflineSetupStore.saveSetup(active);
        progress('complete');
        return active;
    }

    async function cancel(setup) {
        // Server acknowledgement comes first: losing the local copy must never orphan its lock.
        await api(setup, '/cancel', {});
        if ('caches' in window) {
            try { await caches.delete(cacheName(setup)); } catch (error) { console.warn('Could not remove cancelled package cache:', error); }
        }
        await window.OfflineSetupStore.deletePackageData(setup.id);
        await window.AppRuntime.finishOnline();
    }

    return { start, cancel, installWorker };
})();
