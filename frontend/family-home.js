const API_BASE = `${window.location.origin}/api`;
const LAST_VIEWED_KID_STORAGE_KEY = 'parent_admin_last_kid_id_v1';
const CURRENT_USER_MODE_STORAGE_KEY = 'family_current_user_mode_v1';
const CURRENT_USER_NAME_STORAGE_KEY = 'family_current_user_name_v1';
const CURRENT_USER_AVATAR_STORAGE_KEY = 'family_current_user_avatar_v1';
const TRUSTED_PARENT_BROWSER_STORAGE_KEY = 'trusted_parent_browser_v1';
const bubbleGrid = document.getElementById('userBubbleGrid');
const errorMessage = document.getElementById('errorMessage');
const logoutBtn = document.getElementById('logoutBtn');
const clearOfflineCacheBtn = document.getElementById('clearOfflineCacheBtn');
let currentKids = [];
let familyHomeRefreshing = false;
let familyHomeBootController = null;
let familyHomeLoggingOut = false;

document.addEventListener('DOMContentLoaded', bootFamilyHome);
logoutBtn?.addEventListener('click', logoutFamily);
clearOfflineCacheBtn?.addEventListener('click', clearOfflineCacheAndRefresh);
async function bootFamilyHome() {
    if (await window.OfflineGate.ready) return;
    const controller = new AbortController();
    familyHomeBootController?.abort();
    familyHomeBootController = controller;
    try {
        const status = await fetchJson(`${API_BASE}/family-auth/status`, { signal: controller.signal });
        if (familyHomeLoggingOut) return;
        if (!status.authenticated) return redirectToFamilyLogin();
        const boundKid = await window.OfflineEntry.getBoundKid();
        const kids = boundKid ? [boundKid] : await fetchJson(`${API_BASE}/kids?view=family_home`, { signal: controller.signal });
        if (familyHomeLoggingOut) return;
        currentKids = Array.isArray(kids) ? kids : [];
        if (!boundKid) window.FamilyKidsCache.write(currentKids);
        renderBubbles();
    } catch (error) {
        if (familyHomeLoggingOut || error?.name === 'AbortError') return;
        if (error?.status === 401) return redirectToFamilyLogin();
        showError(error.message || 'Failed to load family home.');
    } finally {
        if (familyHomeBootController === controller) familyHomeBootController = null;
    }
}

function renderBubbles() {
    bubbleGrid.innerHTML = [renderParentBubble(), ...currentKids.map(renderKidBubble)].join('');
    bubbleGrid.querySelectorAll('[data-user-mode="parent"]').forEach((bubble) => bubble.addEventListener('click', (event) => {
        event.preventDefault(); void enterParentMode(bubble.getAttribute('href') || '/admin.html');
    }));
    bubbleGrid.querySelectorAll('[data-kid-id]').forEach((bubble) => bubble.addEventListener('click', async (event) => {
        event.preventDefault();
        if (bubble.getAttribute('aria-disabled') === 'true') return;
        const id = String(bubble.dataset.kidId || '');
        try {
            showError('');
            await refreshFamilyHomeSnapshot();
            renderBubbles();
            const kid = currentKids.find((item) => String(item?.id || '') === id);
            if (!kid) throw new Error('Child not found. Please refresh.');
            let setup = null;
            if (kid.offlineMode) {
                setup = await window.OfflineSetupStore.getSetup(kid.offlineMode.id, id);
                if (!setup || String(setup.kidId) !== id) {
                    throw new Error(`${kid.name} is using offline mode on another device. Please use that device.`);
                }
            }
            enterKidMode(kid, setup);
        } catch (error) {
            showError(error.message || 'Could not open this child.');
        }
    }));
}

function renderParentBubble() {
    return `<a class="user-bubble user-bubble--parent" href="/admin.html" data-user-mode="parent" aria-label="Parent home"><span class="user-bubble-avatar" aria-hidden="true">${iconHtml('user-cog')}</span><span class="user-bubble-name">Parent</span><span class="user-bubble-role">Parent</span></a>`;
}

function renderKidBubble(kid, index) {
    const id = String(kid?.id || ''); const name = String(kid?.name || '').trim() || 'Kid';
    const avatar = String(kid?.avatarUrl || '');
    const avatarHtml = avatar ? `<img class="user-bubble-avatar-img" src="${escapeHtml(avatar)}" alt="" loading="lazy">` : `<span class="user-bubble-initials">${escapeHtml(name.slice(0, 2).toUpperCase())}</span>`;
    const offline = kid.offlineMode;
    const showOffline = offline && !document.documentElement.classList.contains('offline-device-active');
    const label = showOffline ? (offline.status === 'preparing' ? 'Offline · Preparing' : 'Offline') : 'Kid';
    const href = offline?.status === 'preparing'
        ? `/offline/home.html?${new URLSearchParams({ id, packageId: offline.id })}`
        : `/kid-practice-home.html?id=${encodeURIComponent(id)}`;
    return `<a class="user-bubble user-bubble--tone-${index % 4}${showOffline ? ' user-bubble--offline' : ''}" ${showOffline ? 'aria-disabled="true" tabindex="-1"' : `href="${escapeHtml(href)}"`} data-kid-id="${escapeHtml(id)}" aria-label="${escapeHtml(`${name} practice home${showOffline ? `, ${label}` : ''}`)}"><span class="user-bubble-avatar" aria-hidden="true">${avatarHtml}</span><span class="user-bubble-name">${escapeHtml(name)}</span><span class="user-bubble-role${showOffline ? ' user-bubble-role--offline' : ''}">${showOffline ? iconHtml('cloud-off', 14) : ''}${escapeHtml(label)}</span></a>`;
}

async function refreshFamilyHomeSnapshot() {
    if (familyHomeRefreshing) return;
    familyHomeRefreshing = true;
    try {
        const boundKid = await window.OfflineEntry.getBoundKid();
        currentKids = boundKid ? [boundKid] : await fetchJson(`${API_BASE}/kids?view=family_home`);
        if (!boundKid) window.FamilyKidsCache.write(currentKids);
    } finally { familyHomeRefreshing = false; }
}

async function logoutFamily() {
    if (familyHomeLoggingOut) return;
    familyHomeLoggingOut = true;
    familyHomeBootController?.abort();
    try { await fetch(`${API_BASE}/family-auth/logout`, { method: 'POST' }); } finally { window.sessionStorage.clear(); window.location.replace('/family-login.html'); }
}

async function clearOfflineCacheAndRefresh() {
    if (!clearOfflineCacheBtn || clearOfflineCacheBtn.disabled) return;
    const binding = await window.OfflineSetupStore.getBoundSetup();
    if (binding) {
        location.replace(window.OfflineGate.homeUrl(binding));
        return;
    }
    clearOfflineCacheBtn.disabled = true;
    clearOfflineCacheBtn.classList.add('is-clearing');
    try {
        if ('caches' in window) {
            const names = await caches.keys();
            await Promise.all(names.map((name) => caches.delete(name)));
        }
        if ('serviceWorker' in navigator) {
            const registrations = await navigator.serviceWorker.getRegistrations();
            await Promise.all(registrations.map((registration) => registration.unregister()));
        }
        window.localStorage.removeItem('kidsChoresOfflineCacheRegistered');
        window.location.replace(window.location.pathname);
    } catch (error) {
        showError('Could not refresh the app cache. Please try again.');
        clearOfflineCacheBtn.disabled = false;
        clearOfflineCacheBtn.classList.remove('is-clearing');
    }
}

async function enterParentMode(targetHref) {
    showError('');
    const offlineSetup = await window.OfflineSetupStore.getBoundSetup();
    if (offlineSetup?.status === 'active') {
        try {
            window.OfflineParentAuth.leave(offlineSetup);
            if (await window.OfflineParentAuth.enter(offlineSetup)) enterParentModeComplete('/admin.html');
        } catch (error) { showError(error.message || 'Could not enter offline parent mode.'); }
        return;
    }
    if (await enterParentModeWithTrustedBrowser(targetHref)) return;

    if (!window.PracticeManageCommon || typeof window.PracticeManageCommon.requestWithPasswordDialog !== 'function') {
        showError('The password dialog is unavailable. Please reload and try again.');
        return;
    }
    try {
        const result = await window.PracticeManageCommon.requestWithPasswordDialog(
            'parent mode',
            (password, inputResult) => fetch(`${API_BASE}/family-auth/confirm-password`, {
                method: 'POST',
                headers: window.PracticeManageCommon.buildPasswordHeaders(password, true),
                body: JSON.stringify({
                    confirmPassword: password,
                    trustBrowser: Boolean(inputResult?.trustBrowser),
                    browserLabel: parseTrustedBrowserLabel(),
                }),
            }),
            { trustOptionLabel: 'Trust this browser for parent mode' },
        );
        if (result.cancelled) return;
        if (!result.ok) throw new Error(result.error || 'Could not enter parent mode.');
        storeTrustedBrowser(result.payload?.trustedBrowser);
        enterParentModeComplete(targetHref);
    } catch (error) { showError(error.message || 'Could not enter parent mode.'); }
}

async function enterParentModeWithTrustedBrowser(targetHref) {
    const trusted = readTrustedBrowser();
    if (!trusted) return false;
    try {
        const response = await fetch(`${API_BASE}/family-auth/trusted-browsers/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trustedBrowserToken: trusted.token }),
        });
        if (!response.ok) {
            clearTrustedBrowser();
            return false;
        }
        enterParentModeComplete(targetHref);
        return true;
    } catch (_) {
        return false;
    }
}

function enterParentModeComplete(targetHref) {
    persist(CURRENT_USER_MODE_STORAGE_KEY, 'parent');
    persist(CURRENT_USER_NAME_STORAGE_KEY, 'Parent');
    persistAvatar('');
    window.location.href = targetHref;
}

function parseTrustedBrowserLabel() {
    const ua = String(navigator.userAgent || '');
    if (/iPad/i.test(ua)) return 'iPad Browser';
    if (/iPhone/i.test(ua)) return 'iPhone Browser';
    if (/Mac OS X|Macintosh/i.test(ua)) return 'Mac Browser';
    if (/Windows/i.test(ua)) return 'Windows Browser';
    if (/Android/i.test(ua)) return 'Android Browser';
    return 'Trusted browser';
}

function readTrustedBrowser() {
    try {
        const parsed = JSON.parse(window.localStorage?.getItem(TRUSTED_PARENT_BROWSER_STORAGE_KEY) || 'null');
        const token = String(parsed?.token || '').trim();
        return token ? { token, id: String(parsed?.id || ''), label: String(parsed?.label || '') } : null;
    } catch (_) { return null; }
}

function storeTrustedBrowser(trustedBrowser) {
    if (!trustedBrowser?.token) return;
    try {
        window.localStorage?.setItem(TRUSTED_PARENT_BROWSER_STORAGE_KEY, JSON.stringify({
            id: String(trustedBrowser.id || ''),
            token: String(trustedBrowser.token),
            label: String(trustedBrowser.label || parseTrustedBrowserLabel()),
        }));
    } catch (_) { /* Best-effort storage only. */ }
}

function clearTrustedBrowser() {
    try { window.localStorage?.removeItem(TRUSTED_PARENT_BROWSER_STORAGE_KEY); } catch (_) { /* ignore */ }
}

function redirectToFamilyLogin() { window.location.replace('/family-login.html?next=/family-home.html'); }
async function fetchJson(url, options = {}) { const response = await fetch(url, options); const data = await response.json().catch(() => ({})); if (!response.ok) { const error = new Error(data.error || `Request failed (${response.status})`); error.status = response.status; throw error; } return data; }
function persist(key, value) { try { window.sessionStorage?.setItem(key, value); } catch (_) {} }
function persistAvatar(value) { try { value ? window.sessionStorage?.setItem(CURRENT_USER_AVATAR_STORAGE_KEY, value) : window.sessionStorage?.removeItem(CURRENT_USER_AVATAR_STORAGE_KEY); } catch (_) {} }
function iconHtml(name, size = 44) { return typeof window.icon === 'function' ? window.icon(name, { className: 'icon', size, strokeWidth: 2.1 }) : ''; }
function showError(message) { if (!errorMessage) return; errorMessage.textContent = message; errorMessage.classList.toggle('hidden', !message); }
function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }

function enterKidMode(kid, offlineSetup = null) {
    if (offlineSetup) window.OfflineParentAuth.leave(offlineSetup);
    const id = String(kid.id);
    persist(LAST_VIEWED_KID_STORAGE_KEY, id);
    persist(CURRENT_USER_MODE_STORAGE_KEY, 'kid');
    persist(CURRENT_USER_NAME_STORAGE_KEY, String(kid.name || 'Kid'));
    persistAvatar(kid.avatarUrl);
    const query = new URLSearchParams({ id });
    if (offlineSetup?.status === 'preparing') {
        window.location.href = `/offline/home.html?${new URLSearchParams({ id, packageId: offlineSetup.id })}`;
        return;
    }
    window.location.href = `/kid-practice-home.html?${query}`;
}
