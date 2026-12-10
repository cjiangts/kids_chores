// Family-home seeds the roster once; other pages can paint it before fetching scores.
window.FamilyKidsCache = (() => {
    const TTL = 10 * 60 * 1000;
    const FAMILY_KEY = 'current_family_id_v1';
    const PREFIX = 'family_kids_roster_v1::';
    const BALANCES = 'family_kid_balances_v1::';
    let pending = null;
    let generation = 0;
    const familyId = () => window.sessionStorage?.getItem(FAMILY_KEY) || '';

    function read() {
        try {
            const id = familyId();
            if (!id) return null;
            const cached = JSON.parse(window.sessionStorage.getItem(PREFIX + id) || 'null');
            if (cached?.familyId !== id || !Number.isFinite(cached.updatedAt)
                || Date.now() - cached.updatedAt < 0 || Date.now() - cached.updatedAt >= TTL) return null;
            return Array.isArray(cached.kids) ? cached.kids : null;
        } catch (_) { return null; }
    }

    function write(kids) {
        if (!Array.isArray(kids)) return;
        try {
            const id = String(kids[0]?.familyId || familyId());
            if (!id || kids.some((kid) => kid.familyId && String(kid.familyId) !== id)) return;
            const previous = id === familyId() ? read() || [] : [];
            const roster = kids.map((kid) => {
                const old = previous.find((item) => String(item.id) === String(kid.id));
                return {
                    id: String(kid.id), familyId: id, name: kid.name, avatarUrl: kid.avatarUrl || '',
                    familyTimezone: kid.familyTimezone || old?.familyTimezone || '',
                    offlineMode: kid.offlineMode || null,
                };
            });
            window.sessionStorage.setItem(FAMILY_KEY, id);
            window.sessionStorage.setItem(PREFIX + id, JSON.stringify({ familyId: id, updatedAt: Date.now(), kids: roster }));
        } catch (_) { /* Storage is an optional speedup. */ }
    }

    function invalidate() {
        generation++;
        pending = null;
        try {
            const id = familyId();
            if (!id) return;
            window.sessionStorage.removeItem(PREFIX + id);
            // Do not let an older dashboard snapshot resurrect a removed child.
            const prefix = `parent_admin_nav_cache_v1::${id}`;
            for (let index = window.sessionStorage.length - 1; index >= 0; index--) {
                const key = window.sessionStorage.key(index);
                if (key === prefix || key?.startsWith(prefix + '::')) window.sessionStorage.removeItem(key);
            }
        } catch (_) { /* Storage may be unavailable. */ }
    }

    async function load(fetchJson) {
        const cached = read();
        if (cached && cached.every((kid) => kid.familyTimezone)) return cached;
        if (pending) return pending;
        const version = generation;
        const request = (async () => {
            const kids = await fetchJson('/api/kids?view=reward_nav');
            if (version !== generation) return load(fetchJson);
            write(kids);
            return kids;
        })();
        pending = request;
        try { return await request; }
        finally { if (pending === request) pending = null; }
    }

    function readBalance(kidId) {
        try {
            const cached = JSON.parse(window.sessionStorage?.getItem(BALANCES + familyId()) || '{}')[kidId];
            return cached && Date.now() - cached.updatedAt < TTL ? cached.value : null;
        } catch (_) { return null; }
    }

    function writeBalance(kidId, value) {
        try {
            const id = familyId();
            if (!id) return;
            const balances = JSON.parse(window.sessionStorage.getItem(BALANCES + id) || '{}');
            balances[kidId] = { value, updatedAt: Date.now() };
            window.sessionStorage.setItem(BALANCES + id, JSON.stringify(balances));
        } catch (_) { /* A later score refresh still works without storage. */ }
    }

    // Set the compact header layout before the body is painted, rather than
    // briefly showing the page title until the cached child picker renders.
    const roster = read();
    const path = window.location?.pathname || '';
    let userMode = '';
    try { userMode = window.sessionStorage?.getItem('family_current_user_mode_v1') || ''; } catch (_) {}
    const parentHeader = path.endsWith('/admin.html') || path.endsWith('/point-log.html')
        || (path.endsWith('/kid-rewards.html') && userMode !== 'kid');
    if (parentHeader && roster?.length >= 2 && typeof document !== 'undefined') {
        document.documentElement.classList.add('has-cached-kid-switcher');
    }

    return { read, write, invalidate, load, readBalance, writeBalance };
})();
