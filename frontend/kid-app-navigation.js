(function initKidAppNavigation(window, document) {
    const API_BASE = `${window.location.origin}/api`;
    const LAST_VIEWED_KID_STORAGE_KEY = 'parent_admin_last_kid_id_v1';
    const CURRENT_USER_MODE_STORAGE_KEY = 'family_current_user_mode_v1';
    const CURRENT_USER_NAME_STORAGE_KEY = 'family_current_user_name_v1';
    const CURRENT_USER_AVATAR_STORAGE_KEY = 'family_current_user_avatar_v1';
    const REFRESH_AFTER_HISTORY_RETURN_STORAGE_KEY = 'parent_admin_refresh_after_history_return_v1';
    const NAV_ID = 'kidAppNavigation';
    const MOBILE_NAV_QUERY = '(max-width: 899px)';
    const PAGE_PATHS = {
        home: '/admin.html',
        rewards: '/point-log.html?tab=rewards',
        practice: '/kid-practice-home.html',
        kid_rewards: '/kid-rewards.html',
        settings: '/parent-settings.html',
    };
    const PARENT_ITEMS = [
        { key: 'home', label: 'Home', icon: 'home' },
        { key: 'rewards', label: 'Points', icon: 'star' },
        { key: 'settings', label: 'Settings', icon: 'settings' },
    ];
    const KID_ITEMS = [
        { key: 'practice', label: 'Practice', icon: 'graduation-cap' },
        { key: 'rewards', label: 'Points', icon: 'star', path: PAGE_PATHS.kid_rewards },
    ];

    const state = {
        kidId: readKidIdFromUrl() || readLastViewedKidId(),
        suppressed: false,
    };
    let kidAvatarPointsRequestId = 0;
    // Keep the last known balances while a page re-renders its kid picker.
    // Several parent views re-render after selecting a child; without this,
    // each render briefly removes every balance before its request completes.
    const kidAvatarPointBalances = new Map();
    const freshKidAvatarBalances = new Set();
    const pendingKidAvatarBalances = new Map();

    function readKidIdFromUrl() {
        try {
            const params = new URLSearchParams(window.location.search || '');
            return String(params.get('id') || params.get('kidId') || '').trim();
        } catch (error) {
            return '';
        }
    }

    function readCurrentUserMode() {
        try {
            if (!window.sessionStorage) return '';
            const mode = String(window.sessionStorage.getItem(CURRENT_USER_MODE_STORAGE_KEY) || '').trim().toLowerCase();
            return mode === 'kid' || mode === 'parent' ? mode : '';
        } catch (error) {
            return '';
        }
    }

    function readSessionValue(key) {
        try {
            return String(window.sessionStorage?.getItem(key) || '').trim();
        } catch (_) {
            return '';
        }
    }

    function persistCurrentUserMode(mode) {
        const normalized = String(mode || '').trim().toLowerCase();
        if (normalized !== 'kid' && normalized !== 'parent') return;
        try {
            if (window.sessionStorage) {
                window.sessionStorage.setItem(CURRENT_USER_MODE_STORAGE_KEY, normalized);
            }
        } catch (error) {
            // best-effort identity mode memory
        }
    }

    function requestRefreshAfterHistoryReturn() {
        try {
            window.sessionStorage?.setItem(REFRESH_AFTER_HISTORY_RETURN_STORAGE_KEY, '1');
        } catch (error) {
            // A normal history navigation still reloads when BFCache is unavailable.
        }
    }

    window.addEventListener('pageshow', (event) => {
        if (!event.persisted) return;
        try {
            if (window.sessionStorage?.getItem(REFRESH_AFTER_HISTORY_RETURN_STORAGE_KEY) !== '1') return;
            window.sessionStorage.removeItem(REFRESH_AFTER_HISTORY_RETURN_STORAGE_KEY);
            const refreshEvent = new CustomEvent('paradigm:history-return-refresh', { cancelable: true });
            window.dispatchEvent(refreshEvent);
            if (!refreshEvent.defaultPrevented) {
                window.location.reload();
            }
        } catch (error) {
            // Best effort only: cached pages without session storage keep their current view.
        }
    });

    function isParentOnlyPage() {
        const path = window.location.pathname || '';
        return document.body.classList.contains('parent-admin-page')
            || path.endsWith('/admin.html')
            || path.endsWith('/point-log.html')
            || path.endsWith('/parent-rewards.html')
            || path.endsWith('/parent-settings.html');
    }

    function navigationMode() {
        if (isParentOnlyPage()) return 'parent';
        return readCurrentUserMode() === 'kid' ? 'kid' : 'parent';
    }

    function shouldSuppressNavigation() {
        return state.suppressed;
    }

    function itemsForMode() {
        if (navigationMode() === 'parent' && window.OfflineParentClient?.active) {
            return [PARENT_ITEMS[0], { key: 'offline', label: 'Offline', icon: 'cloud-off', path: '/offline/home.html' }];
        }
        if (navigationMode() === 'kid' && window.OfflinePracticeClient?.active) {
            return KID_ITEMS.filter((item) => item.key !== 'rewards');
        }
        return navigationMode() === 'kid' ? KID_ITEMS : PARENT_ITEMS;
    }

    function readLastViewedKidId() {
        try {
            if (!window.sessionStorage) return '';
            return String(window.sessionStorage.getItem(LAST_VIEWED_KID_STORAGE_KEY) || '').trim();
        } catch (error) {
            return '';
        }
    }

    function persistLastViewedKidId(kidId) {
        const normalized = String(kidId || '').trim();
        try {
            if (!window.sessionStorage || !normalized) return;
            window.sessionStorage.setItem(LAST_VIEWED_KID_STORAGE_KEY, normalized);
        } catch (error) {
            // best-effort navigation memory
        }
    }

    function activeKey() {
        const path = window.location.pathname || '';
        if (path === '/offline/home.html') return 'offline';
        if (path.endsWith('/kid-practice-home.html')) return 'practice';
        if (path.endsWith('/point-log.html')) return 'rewards';
        if (path.endsWith('/parent-settings.html')) return 'settings';
        if (
            path.endsWith('/kid-rewards.html')
            || path.endsWith('/parent-rewards.html')
        ) return 'rewards';
        // Detail, report, and management pages are outside the bottom-nav
        // destinations.  They should not masquerade as the Home page.
        if (path.endsWith('/admin.html')) return 'home';
        return '';
    }

    function hrefFor(item) {
        if (item.key === 'home') return PAGE_PATHS.home;
        if (item.key === 'settings') return PAGE_PATHS.settings;
        const basePath = item.path || PAGE_PATHS[item.key];
        const kidId = String(state.kidId || '').trim();
        if (!kidId) return basePath;
        return `${basePath}${basePath.includes('?') ? '&' : '?'}id=${encodeURIComponent(kidId)}`;
    }

    function iconHtml(name) {
        if (typeof window.icon !== 'function') return '';
        return window.icon(name, {
            className: 'kid-app-nav__icon',
            size: 24,
            strokeWidth: 2,
        });
    }

    function switchUserIconHtml() {
        if (typeof window.icon !== 'function') return '↔';
        return window.icon('users', {
            className: 'kid-app-nav__user-switch-icon',
            size: 15,
            strokeWidth: 2.25,
        });
    }

    function parentAvatarIconHtml() {
        if (typeof window.icon !== 'function') return 'Parent';
        return window.icon('user-cog', {
            className: 'kid-app-nav__parent-icon',
            size: 29,
            strokeWidth: 2.1,
        });
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function escapeCssIdent(value) {
        if (window.CSS && typeof window.CSS.escape === 'function') {
            return window.CSS.escape(String(value ?? ''));
        }
        return String(value ?? '').replace(/["\\]/g, '\\$&');
    }

    function kidName(kid) {
        return String(kid?.name || '').trim() || '...';
    }

    function normalizeRewardBucketTotals(value) {
        const source = value && typeof value === 'object' ? value : {};
        const result = {};
        Object.entries(source).forEach(([bucket, entry]) => {
            const normalized = String(bucket || '').trim().toLowerCase();
            if (!normalized) return;
            result[normalized] = Number.parseInt(entry?.totalPoints ?? entry ?? 0, 10) || 0;
        });
        return result;
    }

    function currentBalanceFromPointData(data) {
        const rewardTotals = normalizeRewardBucketTotals(data?.rewardBucketTotals);
        const firstRewardBucket = Object.keys(rewardTotals)[0];
        if (firstRewardBucket) return rewardTotals[firstRewardBucket];
        if (data && Object.prototype.hasOwnProperty.call(data, 'totalPoints')) {
            return Number.parseInt(data.totalPoints, 10) || 0;
        }
        return null;
    }

    function formatPoints(value) {
        return `${Number.parseInt(value, 10) || 0} pts`;
    }

    function cacheKidAvatarPointBalance(kidId, value) {
        const id = String(kidId || '').trim();
        const balance = Number.parseInt(value, 10);
        if (!id || !Number.isFinite(balance)) return;
        kidAvatarPointBalances.set(id, balance);
        freshKidAvatarBalances.add(id);
        window.FamilyKidsCache?.writeBalance(id, balance);
        document.querySelectorAll(`[data-kid-avatar-points="${escapeCssIdent(id)}"]`).forEach((target) => {
            target.textContent = formatPoints(balance);
            target.hidden = false;
        });
        document.querySelectorAll(`[data-kid-app-nav-user-points="${escapeCssIdent(id)}"]`).forEach((target) => {
            target.textContent = formatPoints(balance);
            target.hidden = false;
        });
    }

    function cacheKidAvatarPointData(kidId, pointData) {
        const balance = currentBalanceFromPointData(pointData);
        if (balance !== null) cacheKidAvatarPointBalance(kidId, balance);
    }

    async function fetchKidPointBalance(kidId) {
        const normalizedKidId = String(kidId || '').trim();
        if (!normalizedKidId) return null;
        if (pendingKidAvatarBalances.has(normalizedKidId)) return pendingKidAvatarBalances.get(normalizedKidId);
        const request = (async () => {
            const response = await fetch(`${API_BASE}/kids/${encodeURIComponent(normalizedKidId)}/points?limit=1`, {
                headers: { Accept: 'application/json' },
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
            return currentBalanceFromPointData(data);
        })();
        pendingKidAvatarBalances.set(normalizedKidId, request);
        try { return await request; }
        finally { if (pendingKidAvatarBalances.get(normalizedKidId) === request) pendingKidAvatarBalances.delete(normalizedKidId); }
    }

    async function refreshKidAvatarPointBalances(kidIds) {
        const ids = [...new Set((Array.isArray(kidIds) ? kidIds : [kidIds])
            .map((kidId) => String(kidId || '').trim())
            .filter(Boolean))];
        await Promise.all(ids.map(async (kidId) => {
            try {
                pendingKidAvatarBalances.delete(kidId);
                const balance = await fetchKidPointBalance(kidId);
                if (balance !== null) cacheKidAvatarPointBalance(kidId, balance);
            } catch (_) {
                // The point operation succeeded already; keep its UI usable if
                // this separate display refresh is temporarily unavailable.
            }
        }));
    }

    function hydrateKidAvatarPoints(container, kids, requestId) {
        const list = Array.isArray(kids) ? kids : [];
        list.forEach(async (kid) => {
            const id = String(kid?.id || '').trim();
            if (!id) return;
            if (kid.offlineMode) return;
            // A selected child only changes local UI state.  Do not re-query
            // every child's balance each time that state re-renders.
            if (freshKidAvatarBalances.has(id)) return;
            try {
                const balance = await fetchKidPointBalance(id);
                if (kidAvatarPointsRequestId !== requestId || balance === null || freshKidAvatarBalances.has(id)) return;
                const target = container.querySelector(`[data-kid-avatar-points="${escapeCssIdent(id)}"]`);
                if (!target) return;
                cacheKidAvatarPointBalance(id, balance);
            } catch (error) {
                if (kidAvatarPointsRequestId !== requestId) return;
                const target = container.querySelector(`[data-kid-avatar-points="${escapeCssIdent(id)}"]`);
                if (target && !kidAvatarPointBalances.has(id)) target.hidden = true;
            }
        });
    }

    function getKidInitial(name) {
        const trimmed = String(name || '').trim();
        if (!trimmed) return '?';
        return String.fromCodePoint(trimmed.codePointAt(0)).toUpperCase();
    }

    function hashStringToToneIndex(value, toneCount = 6) {
        const s = String(value || '');
        let hash = 0;
        for (let i = 0; i < s.length; i += 1) {
            hash = ((hash << 5) - hash) + s.charCodeAt(i);
            hash |= 0;
        }
        const m = Math.max(1, toneCount);
        return ((hash % m) + m) % m;
    }

    function kidAvatarHtml(kid) {
        const avatarUrl = String(kid?.avatarUrl || '').trim();
        if (avatarUrl) {
            return `<span class="kid-initial-avatar kid-initial-avatar--photo" style="background-image:url('${avatarUrl.replace(/'/g, '%27')}')" aria-hidden="true"></span>`;
        }
        const initial = getKidInitial(kid?.name);
        const tone = hashStringToToneIndex(kid?.id || kid?.name);
        return `<span class="kid-initial-avatar kid-initial-avatar--tone-${tone}" aria-hidden="true">${escapeHtml(initial)}</span>`;
    }

    function navUserSwitcherHtml(mode) {
        if (mode !== 'kid') {
            return `
                <a class="kid-app-nav__user kid-app-nav__user--parent" href="/family-home.html" aria-label="Switch user from Parent" title="Switch user">
                    <span class="kid-app-nav__user-summary">
                        <span class="kid-app-nav__user-avatar kid-app-nav__user-avatar--parent" aria-hidden="true">${parentAvatarIconHtml()}</span>
                        <span class="kid-app-nav__user-meta"><strong>Parent</strong></span>
                    </span>
                    <span class="kid-app-nav__user-switch" aria-hidden="true">${switchUserIconHtml()}</span>
                </a>
            `;
        }
        const kidId = String(state.kidId || '').trim();
        const name = readSessionValue(CURRENT_USER_NAME_STORAGE_KEY) || 'Kid';
        const avatarUrl = readSessionValue(CURRENT_USER_AVATAR_STORAGE_KEY);
        const cachedBalance = kidAvatarPointBalances.get(kidId);
        const hasCachedBalance = kidAvatarPointBalances.has(kidId) && Number.isFinite(cachedBalance);
        const avatar = avatarUrl
            ? `<img src="${escapeHtml(avatarUrl)}" alt="" class="kid-app-nav__user-avatar">`
            : `<span class="kid-app-nav__user-avatar kid-app-nav__user-avatar--initial" aria-hidden="true">${escapeHtml(getKidInitial(name))}</span>`;
        return `
            <a class="kid-app-nav__user" href="/family-home.html" aria-label="Switch user from ${escapeHtml(name)}" title="Switch user">
                <span class="kid-app-nav__user-summary">
                    ${avatar}
                    <span class="kid-app-nav__user-meta">
                        <strong>${escapeHtml(name)}</strong>
                        ${window.OfflinePracticeClient?.active ? '' : `<span data-kid-app-nav-user-points="${escapeHtml(kidId)}"${hasCachedBalance ? '' : ' hidden'}>${hasCachedBalance ? escapeHtml(formatPoints(cachedBalance)) : ''}</span>`}
                    </span>
                </span>
                <span class="kid-app-nav__user-switch" aria-hidden="true">${switchUserIconHtml()}</span>
            </a>
        `;
    }

    function hydrateNavUserPoints(nav, mode) {
        if (mode !== 'kid' || window.OfflinePracticeClient?.active) return;
        const kidId = String(state.kidId || '').trim();
        if (!kidId || freshKidAvatarBalances.has(kidId)) return;
        fetchKidPointBalance(kidId)
            .then((balance) => { if (balance !== null && nav.isConnected && !freshKidAvatarBalances.has(kidId)) cacheKidAvatarPointBalance(kidId, balance); })
            .catch(() => { /* Keep the switcher available even if points cannot load. */ });
    }

    function renderKidAvatarSwitcher(container, kids, options = {}) {
        if (!container) return;
        const list = Array.isArray(kids) ? kids : [];
        list.forEach((kid) => {
            const id = String(kid?.id || '');
            if (kidAvatarPointBalances.has(id)) return;
            const balance = window.FamilyKidsCache?.readBalance(id);
            if (Number.isFinite(balance)) kidAvatarPointBalances.set(id, balance);
        });
        const showPoints = options.showPoints !== false && !window.OfflinePracticeClient?.active;
        const hideWhenLessThan = Number.isInteger(options.hideWhenLessThan)
            ? options.hideWhenLessThan
            : 2;
        if (list.length < hideWhenLessThan) {
            container.innerHTML = '';
            container.classList.add('hidden');
            container.onclick = null;
            document.documentElement.classList.remove('has-cached-kid-switcher');
            return;
        }
        const selectedKidId = String(options.selectedKidId || state.kidId || '').trim();
        container.innerHTML = list.map((kid) => {
            const id = String(kid?.id || '');
            const isActive = id === selectedKidId;
            const cachedBalance = kidAvatarPointBalances.get(id);
            const hasCachedBalance = kidAvatarPointBalances.has(id) && Number.isFinite(cachedBalance);
            const href = typeof options.hrefForKid === 'function'
                ? String(options.hrefForKid(kid) || '')
                : '';
            const disabled = Boolean(kid.offlineMode) && !options.readOnly;
            const tagName = options.readOnly ? 'span' : href && !isActive && !disabled ? 'a' : 'button';
            const actionAttr = tagName === 'a'
                ? ` href="${escapeHtml(href)}"`
                : tagName === 'button' ? ` type="button"${disabled ? ' disabled' : ''}` : '';
            return `
                <${tagName}${actionAttr} class="kid-avatar-switcher-item${isActive ? ' active' : ''}"${options.readOnly ? '' : ` role="tab" aria-selected="${isActive ? 'true' : 'false'}"`} data-kid-id="${escapeHtml(id)}">
                    ${kidAvatarHtml(kid)}
                    <span class="kid-avatar-switcher-text">
                        <span class="kid-avatar-switcher-name">${escapeHtml(kidName(kid))}</span>
                        ${kid.offlineMode ? '<span class="kid-avatar-switcher-points">Offline</span>' : showPoints ? `<span class="kid-avatar-switcher-points" data-kid-avatar-points="${escapeHtml(id)}"${hasCachedBalance ? '' : ' hidden'}>${hasCachedBalance ? escapeHtml(formatPoints(cachedBalance)) : ''}</span>` : ''}
                    </span>
                </${tagName}>
            `;
        }).join('');
        container.classList.remove('hidden');
        document.documentElement.classList.remove('has-cached-kid-switcher');
        if (options.readOnly) {
            container.onclick = null;
            return;
        }
        if (showPoints) {
            kidAvatarPointsRequestId += 1;
            hydrateKidAvatarPoints(container, list, kidAvatarPointsRequestId);
        }
        container.onclick = (event) => {
            const item = event.target && event.target.closest
                ? event.target.closest('[data-kid-id]')
                : null;
            if (!item) return;
            const kidId = String(item.getAttribute('data-kid-id') || '').trim();
            const kid = list.find((entry) => String(entry?.id || '') === kidId);
            if (!kidId || !kid || kid.offlineMode) return;
            if (options.persist !== false) setKidId(kidId);
            if (typeof options.onSelect === 'function') {
                options.onSelect(kidId, kid, event);
            }
        };
    }

    function render() {
        if (shouldSuppressNavigation()) {
            removeNav();
            return;
        }
        let nav = document.getElementById(NAV_ID);
        if (!nav) {
            nav = document.createElement('nav');
            nav.id = NAV_ID;
            nav.className = 'kid-app-nav';
            nav.setAttribute('aria-label', 'Main kid navigation');
            document.body.classList.add('has-kid-app-nav');
        }
        placeNav(nav);
        const active = activeKey();
        const mode = navigationMode();
        const items = itemsForMode();
        nav.classList.toggle('kid-app-nav--kid-mode', mode === 'kid');
        nav.classList.toggle('kid-app-nav--parent-mode', mode !== 'kid');
        document.body.classList.add('has-kid-app-nav-user-switcher');
        nav.style.setProperty('--kid-app-nav-count', String(items.length));
        nav.setAttribute('aria-label', mode === 'kid' ? 'Kid navigation' : 'Parent navigation');
        nav.innerHTML = navUserSwitcherHtml(mode) + items.map((item) => {
            const isActive = item.key === active;
            return `
                <a class="kid-app-nav__item${isActive ? ' is-active' : ''}" href="${hrefFor(item)}"${isActive ? ' aria-current="page"' : ''}>
                    ${iconHtml(item.icon)}
                    <span class="kid-app-nav__label">${item.label}</span>
                </a>
            `;
        }).join('');
        hydrateNavUserPoints(nav, mode);
    }

    function removeNav() {
        const nav = document.getElementById(NAV_ID);
        if (nav && nav.parentNode) {
            nav.parentNode.removeChild(nav);
        }
        document.body.classList.remove('has-kid-app-nav');
        document.body.classList.remove('has-kid-app-nav-user-switcher');
        const headerRow = document.querySelector('.page-header-with-back .page-header-row');
        if (headerRow) {
            headerRow.classList.remove('kid-app-nav-row');
        }
    }

    function isMobileNavLayout() {
        try {
            return Boolean(window.matchMedia && window.matchMedia(MOBILE_NAV_QUERY).matches);
        } catch (error) {
            return false;
        }
    }

    function placeNav(nav) {
        const headerRow = document.querySelector('.page-header-with-back .page-header-row');
        if (headerRow) headerRow.classList.remove('kid-app-nav-row');
        if (nav.parentNode !== document.body) {
            document.body.appendChild(nav);
        }
    }

    function setKidId(kidId) {
        const normalized = String(kidId || '').trim();
        if (!normalized || normalized === state.kidId) {
            if (!state.kidId && normalized) state.kidId = normalized;
            render();
            return;
        }
        state.kidId = normalized;
        persistLastViewedKidId(normalized);
        render();
    }

    function setKids(kids) {
        const list = Array.isArray(kids) ? kids : [];
        if (state.kidId && list.some((kid) => String(kid?.id || '') === state.kidId)) {
            render();
            return;
        }
        const lastId = readLastViewedKidId();
        const fallback = list.find((kid) => String(kid?.id || '') === lastId) || list[list.length - 1];
        setKidId(String(fallback?.id || ''));
    }

    function getKidId() {
        return String(state.kidId || '').trim();
    }

    function setSuppressed(value) {
        state.suppressed = Boolean(value);
        if (state.suppressed) {
            removeNav();
            return;
        }
        render();
    }

    function watchViewport() {
        try {
            if (!window.matchMedia) return;
            const mq = window.matchMedia(MOBILE_NAV_QUERY);
            const handler = () => render();
            if (typeof mq.addEventListener === 'function') {
                mq.addEventListener('change', handler);
            } else if (typeof mq.addListener === 'function') {
                mq.addListener(handler);
            }
        } catch (error) {
            // best-effort responsive re-homing of the nav
        }
    }

    async function boot() {
        await window.AppRuntime?.ready;
        if (window.AppRuntime?.blocked) return;
        if (isParentOnlyPage()) {
            persistCurrentUserMode('parent');
        }
        const urlKidId = readKidIdFromUrl();
        if (urlKidId) {
            state.kidId = urlKidId;
            persistLastViewedKidId(urlKidId);
        }
        render();
        watchViewport();
    }

    window.KidAppNavigation = {
        getKidId,
        getMode: navigationMode,
        remove: removeNav,
        render,
        renderKidAvatarSwitcher,
        requestRefreshAfterHistoryReturn,
        cacheKidAvatarPointData,
        refreshKidAvatarPointBalances,
        setKidId,
        setKids,
        setSuppressed,
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})(window, document);
