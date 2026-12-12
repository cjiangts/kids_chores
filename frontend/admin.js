/*
 * admin.js — family home page (admin.html).
 *
 * Renders the deck-category opt-in matrix with a per-kid daily-progress
 * ring, the "start practice" jump button, edit-mode delete overlay, and
 * the deck-browse modal.
 *
 * Edit mode is the matrix's "rearrange" view: it lets the parent
 * toggle category opt-ins per kid (with debounced saves per row) and
 * delete a kid via the trash overlay on the avatar.
 *
 * Layout (search for `// === N. ` banners to jump between sections):
 *
 *     1. DOM refs + auth + DOMContentLoaded
 *     2. Display helpers (escape, initial, hashing, last-viewed-kid)
 *     3. Kid CRUD + cache + load
 *     4. Review helpers
 *     5. Opt-in matrix render
 *     6. Matrix edit mode + per-kid debounced save
 *     7. Per-subject menu
 *     8. Deck browse modal
 */

// API Configuration
const API_BASE = `${window.location.origin}/api`;

// DOM Elements
const adminOptinPanel = document.getElementById('adminOptinPanel');
const adminMatrix = document.getElementById('adminMatrix');
const adminKidAvatarSwitcher = document.getElementById('adminKidAvatarSwitcher');
const adminOffAppPanel = document.getElementById('adminOffAppPanel');
const adminOffAppList = document.getElementById('adminOffAppList');
const adminEmptyState = document.getElementById('adminEmptyState');
const getEditToggleBtn = () => document.getElementById('editToggleBtn');
const errorMessage = document.getElementById('errorMessage');

const {
    normalizeCategoryKey,
    getOptedInDeckCategorySet,
    getCategoryValueMap,
    getDeckCategoryMetaMap,
    getCategoryDisplayName,
    renderCategorySubjectIcon,
    normalizeBehaviorType,
} = window.DeckCategoryCommon;

const VALID_BEHAVIOR_TYPES = new Set(['type_i', 'type_ii', 'type_iii', 'type_iv']);
const KID_AVATAR_TONE_COUNT = 6;
const PARENT_NAV_CACHE_KEY_PREFIX = 'parent_admin_nav_cache_v1';
const CURRENT_FAMILY_ID_STORAGE_KEY = 'current_family_id_v1';
const LAST_VIEWED_KID_STORAGE_KEY = 'parent_admin_last_kid_id_v1';
const PARENT_NAV_CACHE_TTL_MS = 2 * 60 * 1000;

let currentKids = [];
let kidsLoaded = false;
let adminDayVersion = 0;
let selectedAdminKidId = '';
let adminCategoryMetaByKey = {};
let adminOffAppRuleCatalog = [];
let currentFamilyId = '';
let editMode = false;
let editState = null;
let isExitingEditMode = false;
const pendingSaveTimers = new Map();
const inFlightSaves = new Map();
const savingKids = new Set();
const KID_AUTOSAVE_DELAY_MS = 450;
let offAppReviewPendingByKidId = new Map();
let typeIIIReviewPendingByKidId = new Map();
const adminOffAppByKidId = new Map();
const adminOffAppLoadingKidIds = new Set();
const adminOffAppDraftByKey = new Map();
const adminOffAppSavingKeys = new Set();
const adminOffAppToggleSavingKeys = new Set();
const adminOffAppEditingKeys = new Set();
let isAddingAdminOffAppChore = false;
let adminOffAppCreateDraft = { emoji: '', name: '' };
let inAppUnaddedExpanded = false;
let offAppUnaddedExpanded = false;
let offAppInactiveExpanded = false;

// =====================================================================
// === 1. DOM refs + auth + DOMContentLoaded
// =====================================================================
document.addEventListener('DOMContentLoaded', async () => {
    await window.AppRuntime.ready;
    if (window.AppRuntime.blocked) return;
    await window.OfflineParentClient?.ready;
    if (window.OfflineParentClient?.blocked) return;
    if (!window.OfflineParentClient?.active) window.AdminHomeDay?.showLoading();
    const roster = !window.OfflineParentClient?.active && window.FamilyKidsCache?.read();
    if (roster) {
        ensureSelectedAdminKidId(roster);
        renderAdminKidTabs(roster);
    }
    if (typeof window.hydrateIcons === 'function') {
        window.hydrateIcons(document);
    }
    loadKids({ preferNavigationCache: true });
    bindEvents();
});

function bindEvents() {
    if (adminOptinPanel) {
        adminOptinPanel.addEventListener('click', (e) => {
            const btn = e.target && e.target.closest ? e.target.closest('#editToggleBtn') : null;
            if (!btn) return;
            if (editMode) {
                exitEditMode();
            } else {
                enterEditMode();
            }
        });
    }
    if (adminOffAppPanel) {
        adminOffAppPanel.addEventListener('click', handleAdminOffAppClick);
        adminOffAppPanel.addEventListener('input', handleAdminOffAppInput);
    }
    window.addEventListener('resize', syncAdminStatusColumnWidth);
}

// =====================================================================
// === 2. Display helpers (escape, initial, hashing, last-viewed-kid)
// =====================================================================
function escapeHtml(text) {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatBytesShort(bytes) {
    const v = Number(bytes);
    if (!Number.isFinite(v) || v <= 0) return '0 B';
    if (v < 1024) return `${Math.round(v)} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    if (v < 1024 * 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
    return `${(v / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getKidInitial(name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) {
        return '?';
    }
    const codePoint = trimmed.codePointAt(0);
    return String.fromCodePoint(codePoint).toUpperCase();
}

function hashStringToIndex(value, modulo) {
    const s = String(value || '');
    let hash = 0;
    for (let i = 0; i < s.length; i++) {
        hash = ((hash << 5) - hash) + s.charCodeAt(i);
        hash |= 0;
    }
    const m = Math.max(1, modulo);
    return ((hash % m) + m) % m;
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
    try {
        if (!window.sessionStorage) return;
        const normalized = String(kidId || '').trim();
        if (!normalized) {
            window.sessionStorage.removeItem(LAST_VIEWED_KID_STORAGE_KEY);
            return;
        }
        window.sessionStorage.setItem(LAST_VIEWED_KID_STORAGE_KEY, normalized);
    } catch (error) {
        // ignore
    }
}

function getMostRecentKidId(kids) {
    const list = Array.isArray(kids) ? kids : [];
    if (list.length === 0) return '';
    const lastId = readLastViewedKidId();
    if (lastId && list.some((kid) => String(kid?.id || '') === lastId)) {
        return lastId;
    }
    const lastKid = list[list.length - 1];
    return String(lastKid?.id || '');
}

function readKidsFromParentNavigationCache() {
    try {
        if (!window.sessionStorage) return null;
        const familyId = String(currentFamilyId || readCurrentFamilyNavigationPointer() || '').trim();
        if (!familyId) return null;
        const requestedDay = window.AdminHomeDay?.requestedDay || '';
        const raw = window.sessionStorage.getItem(buildParentNavCacheKey(familyId, requestedDay));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (String(parsed?.familyId || '').trim() !== familyId) return null;
        const roster = window.FamilyKidsCache?.read();
        if (roster && (roster.length !== parsed?.kids?.length
            || roster.some((kid) => !parsed.kids.some((item) => String(item.id) === String(kid.id))))) return null;
        const cachedAtMs = Number(parsed?.cachedAtMs || 0);
        if (!Number.isFinite(cachedAtMs) || cachedAtMs <= 0) return null;
        if ((Date.now() - cachedAtMs) > PARENT_NAV_CACHE_TTL_MS) return null;
        const firstKid = parsed?.kids?.[0];
        let today = '';
        if (firstKid?.homeDate) {
            today = new Intl.DateTimeFormat('en-CA', {
                timeZone: firstKid.familyTimezone, year: 'numeric', month: '2-digit', day: '2-digit',
            }).format(new Date());
            if (firstKid.homeDate !== (requestedDay || today)) return null;
        } else if (requestedDay) {
            return null;
        }
        adminCategoryMetaByKey = (parsed?.categoryMetaByKey && typeof parsed.categoryMetaByKey === 'object')
            ? parsed.categoryMetaByKey
            : {};
        adminOffAppRuleCatalog = Array.isArray(parsed?.pointRuleCatalog) ? parsed.pointRuleCatalog : [];
        return Array.isArray(parsed?.kids)
            ? parsed.kids.map((kid) => {
                const profile = roster?.find((item) => String(item.id) === String(kid.id));
                return {
                    ...kid,
                    ...(profile ? { name: profile.name, avatarUrl: profile.avatarUrl } : {}),
                    ...(today ? { todayDate: today } : {}),
                };
            })
            : null;
    } catch (error) {
        return null;
    }
}

function cacheKidsForParentNavigation(kids) {
    try {
        if (!window.sessionStorage) return;
        const list = Array.isArray(kids) ? kids : [];
        const familyId = inferFamilyIdFromKids(list) || String(currentFamilyId || '').trim();
        if (!familyId) return;
        currentFamilyId = familyId;
        persistCurrentFamilyNavigationPointer(familyId);
        const day = list[0]?.homeDate || window.AdminHomeDay?.requestedDay || '';
        const payload = JSON.stringify({
            familyId,
            cachedAtMs: Date.now(),
            categoryMetaByKey: adminCategoryMetaByKey,
            pointRuleCatalog: adminOffAppRuleCatalog,
            kids: list,
        });
        if (day) window.sessionStorage.setItem(buildParentNavCacheKey(familyId, day), payload);
        // Historical snapshots must never replace the ordinary Home cache.
        if (!day || day === list[0]?.todayDate) {
            window.sessionStorage.setItem(buildParentNavCacheKey(familyId), payload);
        }
    } catch (error) {
        // ignore
    }
}

async function prefetchPreviousAdminDay(kids) {
    if (window.OfflineParentClient?.active || !kids[0]?.homeDate || !window.sessionStorage) return;
    try {
        const date = new Date(`${kids[0].homeDate}T12:00:00Z`);
        date.setUTCDate(date.getUTCDate() - 1);
        const day = date.toISOString().slice(0, 10);
        const familyId = inferFamilyIdFromKids(kids);
        if (!familyId) return;
        const cached = JSON.parse(window.sessionStorage.getItem(buildParentNavCacheKey(familyId, day)) || 'null');
        if (cached?.familyId === familyId && Date.now() - Number(cached.cachedAtMs || 0) < PARENT_NAV_CACHE_TTL_MS) return;
        const response = await fetch(`${API_BASE}/kids?view=admin_compact&day=${day}`);
        if (!response.ok) return;
        const previousKids = await response.json();
        if (currentFamilyId === familyId && Array.isArray(previousKids) && previousKids.length
            && previousKids.every((kid) => kid.homeDate === day && String(kid.familyId) === familyId)) {
            cacheKidsForParentNavigation(previousKids);
        }
    } catch (_) {
        // Prefetch is optional; normal navigation still loads fresh data.
    }
}

function buildCategoryMetaByKey(categories) {
    const output = {};
    (Array.isArray(categories) ? categories : []).forEach((category) => {
        const key = normalizeCategoryKey(category?.category_key);
        if (!key) return;
        output[key] = {
            behavior_type: normalizeBehaviorType(category?.behavior_type),
            has_chinese_specific_logic: Boolean(category?.has_chinese_specific_logic),
            is_shared_with_non_super_family: Boolean(category?.is_shared_with_non_super_family),
            display_name: String(category?.display_name || '').trim(),
            chinese_back_content: String(category?.chinese_back_content || '').trim().toLowerCase(),
        };
    });
    return output;
}

function getAdminDeckCategoryMetaMap(kid) {
    const fromKid = getDeckCategoryMetaMap(kid);
    return Object.keys(fromKid).length > 0 ? fromKid : adminCategoryMetaByKey;
}

function inferFamilyIdFromKids(kids) {
    const list = Array.isArray(kids) ? kids : [];
    for (const kid of list) {
        const familyId = String(kid?.familyId || '').trim();
        if (familyId) return familyId;
    }
    return '';
}

function buildParentNavCacheKey(familyId, day = '') {
    return `${PARENT_NAV_CACHE_KEY_PREFIX}::${String(familyId || '').trim()}${day ? `::${day}` : ''}`;
}

function readCurrentFamilyNavigationPointer() {
    try {
        if (!window.sessionStorage) return '';
        return String(window.sessionStorage.getItem(CURRENT_FAMILY_ID_STORAGE_KEY) || '').trim();
    } catch (error) {
        return '';
    }
}

function persistCurrentFamilyNavigationPointer(familyId) {
    try {
        if (!window.sessionStorage) return;
        const normalized = String(familyId || '').trim();
        if (!normalized) {
            window.sessionStorage.removeItem(CURRENT_FAMILY_ID_STORAGE_KEY);
            return;
        }
        window.sessionStorage.setItem(CURRENT_FAMILY_ID_STORAGE_KEY, normalized);
    } catch (error) {
        // ignore
    }
}

// =====================================================================
// === 3. Kid CRUD + cache + load
// =====================================================================

// Transient failures (mobile network blips, Railway cold-start 502/503) are
// common; retry a couple times with backoff before surfacing an error so a
// single hiccup doesn't pop the scary dialog. 4xx won't recover — fail fast.
async function fetchOkWithRetry(url, { retries = 3, delayMs = 500 } = {}) {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
            const response = await fetch(url);
            if (response.ok) return response;
            if (response.status >= 400 && response.status < 500) {
                throw new Error(`HTTP ${response.status}`);
            }
            lastError = new Error(`HTTP ${response.status}`);
        } catch (error) {
            lastError = error;
        }
        if (attempt < retries) {
            await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
        }
    }
    throw lastError || new Error('Request failed');
}

async function loadKids(options = {}) {
    const version = adminDayVersion;
    const preferNavigationCache = Boolean(options?.preferNavigationCache) && !window.OfflineParentClient?.active;
    let usedNavigationCache = false;
    try {
        showError('');
        if (preferNavigationCache) {
            const cachedKids = readKidsFromParentNavigationCache();
            if (cachedKids) {
                currentKids = cachedKids;
                window.AdminHomeDay?.update(currentKids[0]);
                kidsLoaded = true;
                renderAll();
                usedNavigationCache = true;
            }
        }
        if (!usedNavigationCache && adminOptinPanel) {
            adminOptinPanel.classList.add('hidden');
        }
        const [kidsResponse, categoriesResponse, pointRulesResponse] = await Promise.all([
            fetchOkWithRetry(window.AdminHomeDay?.withDay(`${API_BASE}/kids?view=admin_compact`) || `${API_BASE}/kids?view=admin_compact`),
            fetchOkWithRetry(`${API_BASE}/shared-decks/categories`),
            fetchOkWithRetry(`${API_BASE}/points/rules?includeInactive=1`),
        ]);
        const kids = await kidsResponse.json();
        const categoryData = await categoriesResponse.json().catch(() => ({}));
        const pointRulesData = await pointRulesResponse.json().catch(() => ({}));
        if (version !== adminDayVersion) return;
        adminCategoryMetaByKey = buildCategoryMetaByKey(categoryData.categories);
        adminOffAppRuleCatalog = normalizeAdminOffAppRuleCatalog(pointRulesData.rules);
        currentKids = Array.isArray(kids) ? kids : [];
        if (!window.OfflineParentClient?.active) window.FamilyKidsCache?.write(currentKids);
        window.AdminHomeDay?.update(currentKids[0]);
        kidsLoaded = true;
        if (!window.OfflineParentClient?.active) cacheKidsForParentNavigation(currentKids);
        offAppReviewPendingByKidId = new Map();
        typeIIIReviewPendingByKidId = new Map();
        renderAll();
        void prefetchPreviousAdminDay(currentKids);
        Promise.allSettled([
            loadOffAppReviewPending(),
            loadTypeIIIReviewPending(),
        ]).then(() => {
            renderReviewBanner();
        });
    } catch (error) {
        if (version !== adminDayVersion) return;
        console.error('Error loading kids:', error);
        if (!usedNavigationCache) {
            currentKids = [];
            kidsLoaded = true;
            showError('Couldn’t reach the server. Check your connection and tap Home again.');
            renderAll();
        }
    }
}

async function selectAdminHomeDay(day, { updateUrl = true } = {}) {
    if (window.OfflineParentClient?.active || isExitingEditMode
        || adminOffAppSavingKeys.size || adminOffAppToggleSavingKeys.size) return;
    if (editMode) await exitEditMode();
    if (!window.AdminHomeDay?.setDay(day, { updateUrl })) return;
    const version = ++adminDayVersion;
    showError('');
    adminOffAppByKidId.clear();
    adminOffAppLoadingKidIds.clear();
    adminOffAppDraftByKey.clear();
    adminOffAppEditingKeys.clear();
    isAddingAdminOffAppChore = false;
    inAppUnaddedExpanded = false;
    offAppUnaddedExpanded = false;
    offAppInactiveExpanded = false;
    const cachedKids = readKidsFromParentNavigationCache();
    const apply = (kids) => {
        currentKids = Array.isArray(kids) ? kids : [];
        window.AdminHomeDay.update(currentKids[0]);
        kidsLoaded = true;
        renderMatrix({ renderKidTabs: false });
    };
    if (cachedKids) apply(cachedKids);
    else {
        adminMatrix.innerHTML = '<tbody><tr><td role="status">Loading activity…</td></tr></tbody>';
        adminOffAppList.innerHTML = '';
    }
    adminMatrix.setAttribute('aria-busy', 'true');
    try {
        const response = await fetchOkWithRetry(window.AdminHomeDay.withDay(`${API_BASE}/kids?view=admin_compact`));
        const kids = await response.json();
        if (version !== adminDayVersion) return;
        apply(kids);
        window.FamilyKidsCache?.write(currentKids);
        cacheKidsForParentNavigation(currentKids);
        void prefetchPreviousAdminDay(currentKids);
    } catch (error) {
        if (version !== adminDayVersion) return;
        if (!cachedKids) adminMatrix.innerHTML = '';
        showError('Couldn’t load this day. Choose the date again to retry.');
    } finally {
        if (version === adminDayVersion) adminMatrix.setAttribute('aria-busy', 'false');
    }
}

if (window.AdminHomeDay) window.AdminHomeDay.onSelect = selectAdminHomeDay;
window.addEventListener('popstate', () => {
    const day = new URLSearchParams(location.search).get('day') || window.AdminHomeDay?.todayDate;
    void selectAdminHomeDay(day, { updateUrl: false });
});

async function loadOffAppReviewPending() {
    const list = Array.isArray(currentKids) ? currentKids : [];
    if (!list.length) {
        offAppReviewPendingByKidId = new Map();
        return;
    }
    try {
        const response = await fetch(`${API_BASE}/kids/off-app-chores/pending-summary`);
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const payload = await response.json().catch(() => ({}));
        const rows = Array.isArray(payload?.kids) ? payload.kids : [];
        offAppReviewPendingByKidId = new Map(rows
            .map((row) => {
                const kidId = String(row?.kidId || '').trim();
                const pendingCount = Number.parseInt(row?.pendingCount, 10);
                if (!kidId) return null;
                return [kidId, Number.isInteger(pendingCount) && pendingCount > 0 ? pendingCount : 0];
            })
            .filter(Boolean));
    } catch (error) {
        offAppReviewPendingByKidId = new Map();
    }
}

async function loadTypeIIIReviewPending() {
    const list = Array.isArray(currentKids) ? currentKids : [];
    if (!list.length) {
        typeIIIReviewPendingByKidId = new Map();
        return;
    }
    try {
        const response = await fetch(`${API_BASE}/kids/type-iii/pending-summary`);
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const payload = await response.json().catch(() => ({}));
        const rows = Array.isArray(payload?.kids) ? payload.kids : [];
        typeIIIReviewPendingByKidId = new Map(rows
            .map((row) => {
                const kidId = String(row?.kidId || '').trim();
                const pendingCount = Number.parseInt(row?.pendingCount, 10);
                if (!kidId) return null;
                return [kidId, Number.isInteger(pendingCount) && pendingCount > 0 ? pendingCount : 0];
            })
            .filter(Boolean));
    } catch (error) {
        typeIIIReviewPendingByKidId = new Map();
    }
}

async function deleteKid(kidId, kidName) {
    try {
        const result = await window.PracticeManageCommon.requestWithPasswordDialog(
            `deleting ${kidName}`,
            (password) => fetch(`${API_BASE}/kids/${kidId}`, {
                method: 'DELETE',
                headers: window.PracticeManageCommon.buildPasswordHeaders(password, false),
            }),
            { warningMessage: 'This will permanently delete this kid and all practice data.' }
        );
        if (result.cancelled) return;
        if (!result.ok) throw new Error(result.error || 'Failed to delete kid.');
        window.FamilyKidsCache?.invalidate();
        await loadKids();
    } catch (error) {
        console.error('Error deleting kid:', error);
        showError(error.message || 'Failed to delete kid. Please try again.');
    }
}

async function goToLatestTypeIIIReviewSession(kidId) {
    try {
        showError('');
        const response = await fetch(`${API_BASE}/kids/${kidId}/report/type-iii/next-to-grade`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json().catch(() => ({}));
        const targetSessionId = Number(data.session_id);
        if (!Number.isFinite(targetSessionId) || targetSessionId <= 0) {
            const latestSessionId = Number(data.latest_session_id);
            if (Number.isFinite(latestSessionId) && latestSessionId > 0) {
                showError('No Type-III cards need grading right now.');
            } else {
                showError('No Type-III session found yet for this kid.');
            }
            return;
        }
        persistLastViewedKidId(kidId);
        window.location.href = `/kid-session-report.html?id=${encodeURIComponent(kidId)}&sessionId=${encodeURIComponent(targetSessionId)}`;
    } catch (error) {
        console.error('Error opening latest Type-III session:', error);
        showError('Failed to open latest Type-III session.');
    }
}

function isHistoricalHome() {
    return Boolean(!window.OfflineParentClient?.active && window.AdminHomeDay?.historicalDay());
}

function getCategoryRowsForFamily(kids) {
    // All kids in the same family share the same category meta map.
    const list = Array.isArray(kids) ? kids : [];
    const aggregated = {};
    list.forEach((kid) => {
        const meta = getAdminDeckCategoryMetaMap(kid);
        Object.entries(meta || {}).forEach(([rawKey, value]) => {
            const key = normalizeCategoryKey(rawKey);
            if (!key) return;
            const behaviorType = String(value?.behavior_type || '').trim().toLowerCase();
            if (!VALID_BEHAVIOR_TYPES.has(behaviorType)) return;
            if (!aggregated[key]) {
                aggregated[key] = value;
            }
        });
    });
    const rows = Object.entries(aggregated)
        .map(([categoryKey, meta]) => ({
            categoryKey,
            displayName: getCategoryDisplayName(categoryKey, aggregated) || categoryKey,
            behaviorType: normalizeBehaviorType(meta?.behavior_type),
            chineseBackContent: String(meta?.chinese_back_content || '').trim().toLowerCase(),
        }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName));
    return rows;
}

function adminPointActivityReportHref(ruleId) {
    if (window.OfflineParentClient?.active) return '';
    const normalizedRuleId = Number.parseInt(ruleId, 10);
    return Number.isInteger(normalizedRuleId) && normalizedRuleId > 0
        ? `/point-activity-report.html?ruleId=${encodeURIComponent(normalizedRuleId)}`
        : '';
}

function buildEditStateFromKids(kids) {
    const state = {};
    (Array.isArray(kids) ? kids : []).forEach((kid) => {
        const kidId = String(kid?.id || '');
        if (!kidId) return;
        const optedInSet = getOptedInDeckCategorySet(kid);
        const meta = getAdminDeckCategoryMetaMap(kid);
        state[kidId] = {};
        const allKeys = new Set();
        Object.keys(meta || {}).forEach((rawKey) => {
            const key = normalizeCategoryKey(rawKey);
            if (key) allKeys.add(key);
        });
        optedInSet.forEach((key) => allKeys.add(key));
        allKeys.forEach((key) => {
            state[kidId][key] = optedInSet.has(key);
        });
    });
    return state;
}

function renderAll() {
    renderReviewBanner();
    renderMatrix();
    if (window.KidAppNavigation) {
        if (selectedAdminKidId && typeof window.KidAppNavigation.setKidId === 'function') {
            window.KidAppNavigation.setKidId(selectedAdminKidId);
        } else {
            window.KidAppNavigation.setKids(currentKids);
        }
    }
}

// =====================================================================
// === 4. Review helpers
// =====================================================================
function renderReviewBanner() {
    // Review shortcuts are intentionally hidden on the redesigned admin home.
}

function pickKidWithReviewAudio(kids) {
    const list = Array.isArray(kids) ? kids : [];
    const hasPending = (kidId) => {
        const pendingCount = Number.parseInt(typeIIIReviewPendingByKidId.get(String(kidId || '')), 10);
        return Number.isInteger(pendingCount) && pendingCount > 0;
    };
    const lastId = readLastViewedKidId();
    if (lastId && hasPending(lastId)) {
        return list.find((kid) => String(kid?.id || '') === lastId) || null;
    }
    for (let i = list.length - 1; i >= 0; i--) {
        const kid = list[i];
        if (hasPending(kid?.id)) {
            return kid;
        }
    }
    return null;
}

function pickKidWithOffAppReview(kids) {
    const list = Array.isArray(kids) ? kids : [];
    const hasPending = (kidId) => {
        const pendingCount = Number.parseInt(offAppReviewPendingByKidId.get(String(kidId || '')), 10);
        return Number.isInteger(pendingCount) && pendingCount > 0;
    };
    const lastId = readLastViewedKidId();
    if (lastId && hasPending(lastId)) {
        return list.find((kid) => String(kid?.id || '') === lastId) || null;
    }
    for (let i = list.length - 1; i >= 0; i--) {
        const kid = list[i];
        if (hasPending(kid?.id)) {
            return kid;
        }
    }
    return null;
}

// =====================================================================
// === 5. Opt-in matrix render
// =====================================================================
function renderMatrix(options = {}) {
    const shouldRenderOffApp = options.renderOffApp !== false;
    const shouldRenderKidTabs = options.renderKidTabs !== false;
    if (!adminMatrix || !adminOptinPanel || !adminEmptyState) return;
    const list = Array.isArray(currentKids) ? currentKids : [];
    if (list.length === 0) {
        adminOptinPanel.classList.add('hidden');
        if (shouldRenderKidTabs) renderAdminKidTabs(list);
        if (shouldRenderOffApp) renderAdminOffAppSection(list);
        if (kidsLoaded) adminEmptyState.classList.remove('hidden');
        else adminEmptyState.classList.add('hidden');
        return;
    }
    adminEmptyState.classList.add('hidden');
    adminOptinPanel.classList.remove('hidden');
    ensureSelectedAdminKidId(list);
    window.AdminHomeDay?.setKid(getSelectedAdminKids(list)[0]);
    if (shouldRenderKidTabs) renderAdminKidTabs(list);

    const rows = getCategoryRowsForFamily(list);
    if (rows.length === 0) {
        adminMatrix.innerHTML = `<tbody><tr><td class="admin-empty-state">No subjects available.</td></tr></tbody>`;
        syncAdminStatusColumnWidth();
        if (shouldRenderOffApp) renderAdminOffAppSection(list);
        const eb = getEditToggleBtn();
        if (eb) eb.disabled = true;
        return;
    }
    adminOptinPanel.classList.toggle('is-editing', editMode);
    adminMatrix.classList.toggle('is-editable', editMode);

    const matrixKids = getSelectedAdminKids(list);
    const showTodayStatusColumn = matrixKids.length === 1;
    const columnHtml = `
        <colgroup>
            <col class="admin-matrix-subject-col">
            ${isHistoricalHome() ? '' : matrixKids.map(() => `<col class="admin-matrix-target-col">${window.OfflineParentClient?.active ? '' : '<col class="admin-matrix-opt-col">'}`).join('')}
            ${showTodayStatusColumn ? '<col class="admin-matrix-status-col">' : ''}
        </colgroup>
    `;
    const headerHtml = `
        ${columnHtml}
        <thead>
            <tr>
                <th class="admin-matrix-subject-head"><span class="admin-chore-group-title paradigm-panel-title paradigm-panel-title--inline"><span class="admin-chore-group-title-icon paradigm-panel-title-icon" aria-hidden="true">${(typeof window.icon === 'function') ? window.icon('smartphone', { strokeWidth: 2 }) : ''}</span><span class="paradigm-panel-heading">In-App Chores</span></span></th>
                ${matrixKids.map((kid) => buildKidColumnHeader(kid)).join('')}
                ${showTodayStatusColumn ? buildTodayColumnHeader(matrixKids[0]) : ''}
            </tr>
        </thead>
    `;
    const visibleRows = [];
    const unaddedRows = [];
    rows.forEach((row) => {
        const isUnadded = matrixKids.every((kid) => !getEffectiveKidCategoryOptedIn(kid, row.categoryKey)
            && !hasHomeSession(kid, row.categoryKey));
        if (isUnadded) {
            unaddedRows.push(row);
        } else {
            visibleRows.push(row);
        }
    });
    const renderedRows = !isHistoricalHome() && inAppUnaddedExpanded ? rows : visibleRows;
    const toggleRowHtml = !isHistoricalHome() && unaddedRows.length > 0
        ? buildUnaddedSubjectToggleRow(
            unaddedRows.length,
            inAppUnaddedExpanded,
            matrixKids.length * 2 + 1 + (showTodayStatusColumn ? 1 : 0),
        )
        : '';
    adminOptinPanel.classList.toggle('has-unadded-toggle', !isHistoricalHome() && unaddedRows.length > 0);
    const bodyHtml = `
        <tbody>
            ${renderedRows.map((row) => buildMatrixRow(row, matrixKids, { showTodayStatusColumn })).join('') || (isHistoricalHome() ? '<tr><td colspan="2">No in-app activity.</td></tr>' : '')}
            ${toggleRowHtml}
        </tbody>
    `;
    adminMatrix.innerHTML = headerHtml + bodyHtml;
    if (typeof window.hydrateIcons === 'function') {
        window.hydrateIcons(adminMatrix);
    }
    syncAdminStatusColumnWidth();
    window.requestAnimationFrame(syncAdminStatusColumnWidth);
    if (shouldRenderOffApp) renderAdminOffAppSection(list);

    bindMatrixInteractions(rows, matrixKids);
}

function renderAdminKidTabs(kids) {
    if (!adminKidAvatarSwitcher) return;
    if (window.OfflineParentClient?.active) {
        adminKidAvatarSwitcher.setAttribute('role', 'group');
        window.KidAppNavigation.renderKidAvatarSwitcher(adminKidAvatarSwitcher, kids.slice(0, 1), {
            selectedKidId: String(kids[0]?.id || ''), hideWhenLessThan: 1,
            showPoints: false, readOnly: true,
        });
        return;
    }
    if (window.KidAppNavigation && typeof window.KidAppNavigation.renderKidAvatarSwitcher === 'function') {
        window.KidAppNavigation.renderKidAvatarSwitcher(adminKidAvatarSwitcher, kids, {
            selectedKidId: selectedAdminKidId,
            onSelect: (kidId) => {
                selectedAdminKidId = kidId;
                inAppUnaddedExpanded = false;
                persistLastViewedKidId(kidId);
                if (!kidsLoaded) {
                    renderAdminKidTabs(kids);
                    return;
                }
                renderMatrix();
            },
        });
        return;
    }
    adminKidAvatarSwitcher.innerHTML = '';
    adminKidAvatarSwitcher.classList.add('hidden');
}

function ensureSelectedAdminKidId(kids) {
    const list = Array.isArray(kids) ? kids : [];
    if (selectedAdminKidId && list.some((kid) => String(kid?.id || '') === selectedAdminKidId)) {
        return;
    }
    const lastId = readLastViewedKidId();
    const fallback = list.find((kid) => String(kid?.id || '') === lastId) || list[0];
    selectedAdminKidId = String(fallback?.id || '');
}

function getSelectedAdminKids(kids) {
    const list = Array.isArray(kids) ? kids : [];
    const selected = list.find((kid) => String(kid?.id || '') === selectedAdminKidId);
    return selected ? [selected] : list.slice(0, 1);
}

function normalizeAdminOffAppChorePayload(payload) {
    const chores = Array.isArray(payload?.chores) ? payload.chores : [];
    const pendingItems = Array.isArray(payload?.pending) ? payload.pending : [];
    const pendingByRuleId = new Map();
    const enabledRuleIds = new Set(Array.isArray(payload?.enabledRuleIds) ? payload.enabledRuleIds.map(Number) : []);
    chores.forEach((chore) => {
        const ruleId = Number.parseInt(chore?.ruleId, 10);
        if (Number.isInteger(ruleId) && ruleId > 0 && !Array.isArray(payload?.enabledRuleIds)) {
            enabledRuleIds.add(ruleId);
        }
    });
    pendingItems.forEach((pending) => {
        const ruleId = Number.parseInt(pending?.ruleId, 10);
        if (Number.isInteger(ruleId) && ruleId > 0) {
            pendingByRuleId.set(ruleId, pending);
        }
    });
    chores.forEach((chore) => {
        const ruleId = Number.parseInt(chore?.ruleId, 10);
        if (!Number.isInteger(ruleId) || ruleId <= 0 || pendingByRuleId.has(ruleId)) {
            return;
        }
        if (chore?.pending && typeof chore.pending === 'object') {
            pendingByRuleId.set(ruleId, chore.pending);
        }
    });
    return { chores, pendingByRuleId, enabledRuleIds };
}

function normalizeAdminOffAppRuleCatalog(rules) {
    return (Array.isArray(rules) ? rules : [])
        .filter((rule) => String(rule?.ruleKind || '') === 'off_app_chore')
        .sort((a, b) => (Number.parseInt(a?.ruleId, 10) || 0) - (Number.parseInt(b?.ruleId, 10) || 0));
}

function adminOffAppRowsForState(state) {
    const enabledChores = Array.isArray(state?.chores) ? state.chores : [];
    const enabledByRuleId = new Map(enabledChores
        .map((chore) => [Number.parseInt(chore?.ruleId, 10), chore])
        .filter(([ruleId]) => Number.isInteger(ruleId) && ruleId > 0));
    const enabledRuleIds = state?.enabledRuleIds instanceof Set
        ? state.enabledRuleIds
        : new Set(enabledByRuleId.keys());
    const catalog = adminOffAppRuleCatalog.length ? adminOffAppRuleCatalog : enabledChores;
    return catalog.map((rule) => {
        const ruleId = Number.parseInt(rule?.ruleId, 10);
        const enabled = enabledRuleIds.has(ruleId);
        const enabledChore = enabledByRuleId.get(ruleId) || {};
        const pending = state?.pendingByRuleId?.get?.(ruleId) || enabledChore.pending || null;
        return {
            ...rule,
            ...enabledChore,
            pending,
            enabled,
            creditedToday: Boolean(enabledChore.creditedToday),
            creditedEvent: enabledChore.creditedEvent || null,
        };
    });
}

async function loadAdminOffAppChores(kidId) {
    const normalizedKidId = String(kidId || '').trim();
    if (!normalizedKidId || adminOffAppLoadingKidIds.has(normalizedKidId)) return;
    adminOffAppLoadingKidIds.add(normalizedKidId);
    const version = adminDayVersion;
    try {
        const state = await fetchAdminOffAppChoreState(normalizedKidId);
        if (version === adminDayVersion) adminOffAppByKidId.set(normalizedKidId, state);
    } catch (error) {
        if (version !== adminDayVersion) return;
        adminOffAppByKidId.set(normalizedKidId, {
            chores: [],
            pendingByRuleId: new Map(),
            enabledRuleIds: new Set(),
            error: 'Failed to load off-app chores.',
        });
    } finally {
        if (version === adminDayVersion) {
            adminOffAppLoadingKidIds.delete(normalizedKidId);
            renderMatrix({ renderKidTabs: false });
        }
    }
}

async function fetchAdminOffAppChoreState(kidId) {
    const normalizedKidId = String(kidId || '').trim();
    const response = await fetch(window.AdminHomeDay?.withDay(`${API_BASE}/kids/${encodeURIComponent(normalizedKidId)}/off-app-chores`) || `${API_BASE}/kids/${encodeURIComponent(normalizedKidId)}/off-app-chores`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const normalized = normalizeAdminOffAppChorePayload(await response.json());
    return {
        chores: normalized.chores,
        pendingByRuleId: normalized.pendingByRuleId,
        enabledRuleIds: normalized.enabledRuleIds,
        error: '',
    };
}

async function setSelectedAdminOffAppChoreEnabled(ruleId, enabled) {
    const normalizedRuleId = Number.parseInt(ruleId, 10);
    const selectedKid = getSelectedAdminKids(currentKids)[0] || null;
    const kidId = String(selectedKid?.id || '').trim();
    const state = adminOffAppByKidId.get(kidId);
    if (!kidId || !(normalizedRuleId > 0) || !state) return;
    const savingKey = `toggle:${normalizedRuleId}`;
    if (adminOffAppToggleSavingKeys.has(savingKey)) return;
    const nextRuleIds = new Set(state.enabledRuleIds instanceof Set ? state.enabledRuleIds : []);
    if (enabled) nextRuleIds.add(normalizedRuleId);
    else nextRuleIds.delete(normalizedRuleId);
    adminOffAppToggleSavingKeys.add(savingKey);
    renderAdminOffAppSection(currentKids);
    try {
        const response = await fetch(`${API_BASE}/kids/${encodeURIComponent(kidId)}/off-app-chores`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ruleIds: Array.from(nextRuleIds) }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(payload.error || `HTTP ${response.status}`);
        }
        adminOffAppByKidId.set(kidId, await fetchAdminOffAppChoreState(kidId));
        showError('');
    } catch (error) {
        showError(error.message || 'Failed to save off-app chore setting.');
    } finally {
        adminOffAppToggleSavingKeys.delete(savingKey);
        renderAdminOffAppSection(currentKids);
    }
}

function renderAdminOffAppIcon(chore) {
    const emoji = String(chore?.emoji || '').trim();
    if (emoji) {
        return `<span class="admin-off-app-emoji" aria-hidden="true">${escapeHtml(emoji)}</span>`;
    }
    return (typeof window.icon === 'function') ? window.icon('clipboard-check', { size: 21 }) : '';
}

function adminOffAppDefaultPoints(chore, reviewItem) {
    const rule = (reviewItem?.rule && typeof reviewItem.rule === 'object') ? reviewItem.rule : chore;
    return Math.max(1, Number.parseInt(rule?.maxPoint, 10) || 1);
}

function normalizeAdminOffAppPoints(value) {
    return Math.max(1, Number.parseInt(value, 10) || 1);
}

function adminOffAppReviewKey(reviewKind, id) {
    const normalizedKind = reviewKind === 'event'
        ? 'event'
        : (reviewKind === 'direct' ? 'direct' : 'pending');
    const normalizedId = Number.parseInt(id, 10);
    return Number.isInteger(normalizedId) && normalizedId > 0 ? `${normalizedKind}:${normalizedId}` : '';
}

function getAdminOffAppDraft(reviewKind, reviewItem, chore) {
    const key = adminOffAppReviewKey(
        reviewKind,
        reviewKind === 'event'
            ? reviewItem?.eventId
            : (reviewKind === 'direct' ? chore?.ruleId : reviewItem?.pendingId),
    );
    if (key && adminOffAppDraftByKey.has(key)) {
        return adminOffAppDraftByKey.get(key);
    }
    const defaultPoints = adminOffAppDefaultPoints(chore, reviewItem);
    const eventPoints = Number.parseInt(reviewItem?.pointsDelta, 10);
    const initialPoints = normalizeAdminOffAppPoints(Number.isInteger(eventPoints) ? eventPoints : defaultPoints);
    const initialNote = String(reviewItem?.note || '');
    const draft = {
        pointsDelta: initialPoints,
        note: initialNote,
        initialPointsDelta: initialPoints,
        initialNote,
        isNewReview: reviewKind !== 'event',
    };
    if (key) adminOffAppDraftByKey.set(key, draft);
    return draft;
}

function setAdminOffAppDraftValue(reviewKey, patch) {
    const key = String(reviewKey || '');
    if (!key) return null;
    const previous = adminOffAppDraftByKey.get(key) || { pointsDelta: 0, note: '' };
    const next = { ...previous, ...(patch || {}) };
    if (Object.prototype.hasOwnProperty.call(patch || {}, 'pointsDelta')) {
        next.pointsDelta = normalizeAdminOffAppPoints(next.pointsDelta);
    }
    adminOffAppDraftByKey.set(key, next);
    return next;
}

function cancelOtherAdminOffAppEditors(exceptReviewKey = '') {
    const exceptKey = String(exceptReviewKey || '');
    for (const reviewKey of Array.from(adminOffAppEditingKeys)) {
        if (reviewKey === exceptKey) continue;
        adminOffAppDraftByKey.delete(reviewKey);
        adminOffAppEditingKeys.delete(reviewKey);
    }
}

function isAdminOffAppDraftDirty(draft) {
    if (!draft) return false;
    if (draft.isNewReview) return true;
    const currentPoints = Number.parseInt(draft.pointsDelta, 10);
    const initialPoints = Number.parseInt(draft.initialPointsDelta, 10);
    return currentPoints !== initialPoints || String(draft.note || '') !== String(draft.initialNote || '');
}

function updateAdminOffAppSaveButtonState(reviewKey) {
    const key = String(reviewKey || '');
    if (!key || !adminOffAppPanel) return;
    const draft = adminOffAppDraftByKey.get(key);
    const button = adminOffAppPanel.querySelector(`[data-off-app-grade-submit][data-review-key="${key}"]`);
    if (!button) return;
    const isSaving = adminOffAppSavingKeys.has(key);
    const isDirty = isAdminOffAppDraftDirty(draft);
    button.disabled = isSaving || !isDirty;
    button.setAttribute('aria-label', 'Save off-app chore grade');
    button.textContent = isSaving ? 'Saving…' : 'Confirm';
}

function updateAdminOffAppCreateSaveButtonState() {
    const button = adminOffAppPanel?.querySelector('[data-off-app-create-save]');
    if (!button) return;
    const saving = Boolean(adminOffAppCreateDraft?.saving);
    button.disabled = saving || !String(adminOffAppCreateDraft?.name || '').trim();
    button.textContent = saving ? 'Saving…' : 'Confirm';
}

function buildAdminOffAppGradeFormHtml(chore, reviewKind, reviewItem) {
    const id = reviewKind === 'event'
        ? Number.parseInt(reviewItem?.eventId, 10)
        : (reviewKind === 'direct'
            ? Number.parseInt(chore?.ruleId, 10)
            : Number.parseInt(reviewItem?.pendingId, 10));
    const reviewKey = adminOffAppReviewKey(reviewKind, id);
    if (!reviewKey) {
        return '<span class="admin-off-app-status admin-off-app-status--pending paradigm-status-pill">Reviewing</span>';
    }
    const draft = getAdminOffAppDraft(reviewKind, reviewItem, chore);
    const note = String(draft?.note || '');
    const isSaving = adminOffAppSavingKeys.has(reviewKey);
    const isDirty = isAdminOffAppDraftDirty(draft);
    const canDelete = reviewKind === 'pending' || reviewKind === 'event';
    return `
        <div class="admin-off-app-grade" data-off-app-review-key="${escapeHtml(reviewKey)}" data-off-app-review-kind="${escapeHtml(reviewKind)}">
            <textarea class="paradigm-input paradigm-compact-input paradigm-multiline-input admin-off-app-note-input" rows="1" placeholder="Note" data-off-app-note-input data-review-key="${escapeHtml(reviewKey)}" aria-label="Note for ${escapeHtml(String(chore?.name || 'task'))}"${isSaving ? ' disabled' : ''}>${escapeHtml(note)}</textarea>
            <span class="admin-off-app-grade-actions paradigm-edit-actions${canDelete ? ' paradigm-edit-actions--with-delete' : ''}">
                ${canDelete ? `<button type="button" class="paradigm-edit-action paradigm-edit-action--delete" data-off-app-grade-reject data-review-key="${escapeHtml(reviewKey)}" aria-label="${reviewKind === 'pending' ? 'Reject request' : 'Delete score'} for ${escapeHtml(String(chore?.name || 'task'))}" title="${reviewKind === 'pending' ? 'Reject request' : 'Delete score'}"${isSaving ? ' disabled' : ''}>Delete</button>` : ''}
                <button type="button" class="paradigm-edit-action paradigm-edit-action--cancel" data-off-app-grade-cancel data-review-key="${escapeHtml(reviewKey)}" aria-label="Cancel editing off-app chore grade"${isSaving ? ' disabled' : ''}>
                    Cancel
                </button>
                <button type="button" class="paradigm-edit-action paradigm-edit-action--confirm" data-off-app-grade-submit data-review-key="${escapeHtml(reviewKey)}" data-review-kind="${escapeHtml(reviewKind)}" aria-label="Save off-app chore grade"${(isSaving || !isDirty) ? ' disabled' : ''}>
                    ${isSaving ? 'Saving…' : 'Confirm'}
                </button>
            </span>
        </div>
    `;
}

function buildAdminOffAppPointStepperHtml(chore, reviewKind, reviewItem) {
    const id = reviewKind === 'event'
        ? Number.parseInt(reviewItem?.eventId, 10)
        : (reviewKind === 'direct'
            ? Number.parseInt(chore?.ruleId, 10)
            : Number.parseInt(reviewItem?.pendingId, 10));
    const reviewKey = adminOffAppReviewKey(reviewKind, id);
    if (!reviewKey) return '';
    const draft = getAdminOffAppDraft(reviewKind, reviewItem, chore);
    const points = Number.parseInt(draft?.pointsDelta, 10);
    const isSaving = adminOffAppSavingKeys.has(reviewKey);
    const safePoints = normalizeAdminOffAppPoints(points);
    return `
        <div class="admin-off-app-point-stepper paradigm-compact-stepper paradigm-compact-stepper--wide" aria-label="Points" data-off-app-review-key="${escapeHtml(reviewKey)}">
            <button type="button" class="admin-off-app-step-btn paradigm-compact-stepper-button" data-off-app-point-step="-1" data-review-key="${escapeHtml(reviewKey)}" aria-label="Decrease points"${(isSaving || safePoints <= 1) ? ' disabled' : ''}>${(typeof window.icon === 'function') ? window.icon('minus') : '-'}</button>
            <input class="admin-off-app-points-input paradigm-compact-stepper-value" type="number" inputmode="numeric" min="1" value="${safePoints}" data-off-app-points-input data-review-key="${escapeHtml(reviewKey)}" aria-label="Points for ${escapeHtml(String(chore?.name || 'task'))}"${isSaving ? ' disabled' : ''}>
            <button type="button" class="admin-off-app-step-btn paradigm-compact-stepper-button" data-off-app-point-step="1" data-review-key="${escapeHtml(reviewKey)}" aria-label="Increase points"${isSaving ? ' disabled' : ''}>${(typeof window.icon === 'function') ? window.icon('plus') : '+'}</button>
        </div>
    `;
}

function formatAdminOffAppPillPoints(points) {
    const value = Number.parseInt(points, 10);
    return Number.isInteger(value) ? `+${value}` : '+0';
}

function buildAdminOffAppResultPillHtml(chore, reviewKind, reviewItem) {
    const id = reviewKind === 'event'
        ? Number.parseInt(reviewItem?.eventId, 10)
        : Number.parseInt(reviewItem?.pendingId, 10);
    const reviewKey = adminOffAppReviewKey(reviewKind, id);
    if (!reviewKey) {
        return '<span class="admin-off-app-status admin-off-app-status--pending">Reviewing</span>';
    }
    const draft = getAdminOffAppDraft(reviewKind, reviewItem, chore);
    const points = formatAdminOffAppPillPoints(draft?.pointsDelta);
    const isSaving = adminOffAppSavingKeys.has(reviewKey);
    const checkHtml = (typeof window.icon === 'function') ? window.icon('check', { size: 15, strokeWidth: 2.8 }) : '';
    const reviewHtml = (typeof window.icon === 'function') ? window.icon('clipboard-check', { size: 15, strokeWidth: 2.5 }) : '';
    const editHtml = (typeof window.icon === 'function') ? window.icon('pencil', { size: 13, strokeWidth: 2.5 }) : '';
    const taskName = String(chore?.name || 'task');
    const isPendingReview = reviewKind === 'pending';
    const mainContent = isPendingReview
        ? `${reviewHtml}<span>Review</span>`
        : `${checkHtml}<span>${escapeHtml(points)}</span>`;
    return `
        <button type="button" class="admin-off-app-result-pill paradigm-status-pill${isPendingReview ? ' is-review' : ' is-credited'}${isSaving ? ' is-saving' : ''}" data-off-app-edit data-review-key="${escapeHtml(reviewKey)}" aria-label="${isPendingReview ? `Review ${escapeHtml(taskName)}` : `Edit ${escapeHtml(points)} points for ${escapeHtml(taskName)}`}"${isSaving ? ' disabled' : ''}>
            <span class="admin-off-app-result-pill-main">${mainContent}</span>
            <span class="admin-off-app-result-pill-edit" aria-hidden="true">
                ${editHtml}
            </span>
        </button>
    `;
}

function buildAdminOffAppNotePreviewHtml(reviewKind, reviewItem, chore) {
    const draft = getAdminOffAppDraft(reviewKind, reviewItem, chore);
    const note = String(draft?.note || '').trim();
    if (!note) return '';
    return `<span class="admin-off-app-note-preview">${escapeHtml(note)}</span>`;
}

function buildAdminOffAppStatusHtml(chore, directReviewKey = '') {
    const readyHtml = (typeof window.icon === 'function') ? window.icon('circle-dashed', { size: 15, strokeWidth: 2.8 }) : '';
    const editHtml = (typeof window.icon === 'function') ? window.icon('pencil', { size: 13, strokeWidth: 2.5 }) : '';
    return `
        <button type="button" class="admin-off-app-status admin-off-app-status--ready paradigm-status-pill" data-off-app-edit data-review-key="${escapeHtml(directReviewKey)}" aria-label="Log result for ${escapeHtml(String(chore?.name || 'task'))}">
            <span class="admin-off-app-status-main">${readyHtml}<span>Not Started</span></span>
            <span class="admin-off-app-status-edit" aria-hidden="true">${editHtml}</span>
        </button>
    `;
}

function buildAdminOffAppOptInCell(chore) {
    if (window.OfflineParentClient?.active || isHistoricalHome()) return '';
    const ruleId = Number.parseInt(chore?.ruleId, 10);
    const enabled = Boolean(chore?.enabled);
    const savingKey = `toggle:${ruleId}`;
    const isSaving = adminOffAppToggleSavingKeys.has(savingKey);
    const name = String(chore?.name || 'off-app chore').trim() || 'off-app chore';
    const label = enabled ? `Remove ${name}` : `Add ${name}`;
    return `
        <td class="admin-off-app-opt-cell admin-matrix-cell">
            <button type="button" role="checkbox" class="admin-matrix-row-check admin-off-app-row-check${enabled ? ' is-checked' : ''}" data-off-app-opt-toggle data-rule-id="${escapeHtml(ruleId)}" aria-checked="${enabled ? 'true' : 'false'}" aria-label="${escapeHtml(label)}"${isSaving || window.OfflineParentClient?.active ? ' disabled' : ''}>
                <span class="admin-matrix-row-check-box paradigm-selection-check${enabled ? ' is-checked' : ''}" aria-hidden="true">${enabled && typeof window.icon === 'function' ? window.icon('check', { size: 13, strokeWidth: 3 }) : ''}</span>
            </button>
        </td>
    `;
}

function buildAdminOffAppRow(chore, state) {
    const ruleId = Number.parseInt(chore?.ruleId, 10);
    if (!Number.isInteger(ruleId) || ruleId <= 0) return '';
    const inactive = !isHistoricalHome() && chore?.isActive === false;
    const name = String(chore?.name || '').trim() || 'Task';
    const pending = state.pendingByRuleId.get(ruleId) || null;
    const creditedEvent = chore?.creditedEvent && typeof chore.creditedEvent === 'object' ? chore.creditedEvent : null;
    const reviewKind = pending ? 'pending' : (chore?.creditedToday || creditedEvent ? 'event' : 'direct');
    const reviewItem = pending || creditedEvent || chore;
    const isReviewable = Boolean(reviewKind && reviewItem);
    const reviewId = reviewKind === 'event'
        ? Number.parseInt(reviewItem?.eventId, 10)
        : (reviewKind === 'direct'
            ? ruleId
            : Number.parseInt(reviewItem?.pendingId, 10));
    const reviewKey = isReviewable ? adminOffAppReviewKey(reviewKind, reviewId) : '';
    const isEditing = Boolean(reviewKey && adminOffAppEditingKeys.has(reviewKey));
    const stepperHtml = isReviewable && isEditing ? buildAdminOffAppPointStepperHtml(chore, reviewKind, reviewItem) : '';
    const reportHref = adminPointActivityReportHref(ruleId);
    const taskIconHtml = renderAdminOffAppIcon(chore);
    const taskTileHtml = reportHref && !isHistoricalHome()
        ? `<a class="admin-off-app-tile admin-point-report-icon" href="${escapeHtml(reportHref)}" aria-label="View all activity for ${escapeHtml(name)}" title="View activity history">${taskIconHtml}</a>`
        : `<span class="admin-off-app-tile" aria-hidden="true">${taskIconHtml}</span>`;
    const taskContentHtml = `
        <span class="admin-off-app-task-cell">
            ${taskTileHtml}
            <span class="admin-off-app-title-wrap">
                <span class="admin-off-app-title-line">
                    <span class="admin-off-app-name activity-timeline-title">${escapeHtml(name)}</span>
                    ${stepperHtml}
                </span>
                ${isReviewable && reviewKind !== 'direct' && !isEditing ? buildAdminOffAppNotePreviewHtml(reviewKind, reviewItem, chore) : ''}
            </span>
        </span>
    `;
    const actionCellHtml = inactive
        ? ''
        : reviewKind === 'direct'
        ? buildAdminOffAppStatusHtml(chore, reviewKey)
        : buildAdminOffAppResultPillHtml(chore, reviewKind, reviewItem);
    if (isReviewable && isEditing) {
        return `
            <tr class="admin-off-app-row is-reviewable is-editing paradigm-editing-row" data-off-app-rule-id="${ruleId}">
                <th class="admin-off-app-name-cell" scope="row" colspan="${window.OfflineParentClient?.active || isHistoricalHome() ? 2 : 3}">
                    <div class="admin-off-app-edit-stack">
                        ${taskContentHtml}
                        ${buildAdminOffAppGradeFormHtml(chore, reviewKind, reviewItem)}
                    </div>
                </th>
            </tr>
        `;
    }
    return `
        <tr class="admin-off-app-row${isReviewable ? ' is-reviewable' : ''}${inactive ? ' is-inactive' : ''}" data-off-app-rule-id="${ruleId}">
            <th class="admin-off-app-name-cell" scope="row">
                ${taskContentHtml}
            </th>
            ${inactive ? '<td class="admin-off-app-opt-cell admin-matrix-cell"></td>' : buildAdminOffAppOptInCell(chore)}
            <td class="admin-off-app-action-cell paradigm-status-column">
                ${actionCellHtml}
            </td>
        </tr>
    `;
}

function buildAdminOffAppTable(bodyHtml) {
    const iconHtml = (typeof window.icon === 'function') ? window.icon('clipboard-check', { strokeWidth: 2 }) : '';
    const addIconHtml = (typeof window.icon === 'function') ? window.icon('plus', { size: 20, strokeWidth: 2.6 }) : '';
    return `
        <table class="admin-matrix admin-off-app-matrix">
            <colgroup>
                <col class="admin-matrix-subject-col">
                ${window.OfflineParentClient?.active || isHistoricalHome() ? '' : '<col class="admin-off-app-opt-col">'}
                <col class="admin-matrix-status-col">
            </colgroup>
            <thead>
                <tr>
                    <th class="admin-matrix-subject-head"><span class="admin-chore-group-title paradigm-panel-title paradigm-panel-title--inline"><span class="admin-chore-group-title-icon paradigm-panel-title-icon" aria-hidden="true">${iconHtml}</span><span class="paradigm-panel-heading">Off-App Chores</span></span></th>
                    ${window.OfflineParentClient?.active || isHistoricalHome() ? '' : '<th class="admin-off-app-opt-head"></th>'}
                    <th class="admin-matrix-status-head admin-off-app-action-cell paradigm-status-column admin-off-app-add-head">${window.OfflineParentClient?.active || isHistoricalHome() ? '' : `<button type="button" class="paradigm-subject-icon admin-point-report-icon admin-off-app-add-btn" data-off-app-add-open aria-label="Add off-app chore" title="Add off-app chore"><span class="subject-icon subject-blue" aria-hidden="true">${addIconHtml}</span></button>`}</th>
                </tr>
            </thead>
            <tbody>${bodyHtml}</tbody>
        </table>
    `;
}

function buildAdminOffAppCreateRow() {
    if (window.OfflineParentClient?.active || isHistoricalHome()) return '';
    if (!isAddingAdminOffAppChore) return '';
    const saving = Boolean(adminOffAppCreateDraft?.saving);
    const hasName = Boolean(String(adminOffAppCreateDraft?.name || '').trim());
    return `
        <tr class="admin-off-app-create-row">
            <td colspan="3">
                <div class="admin-off-app-create-form">
                    <input class="admin-off-app-create-emoji" type="text" maxlength="8" value="${escapeHtml(adminOffAppCreateDraft.emoji || '')}" placeholder="🙂" data-off-app-create-emoji aria-label="Chore emoji"${saving ? ' disabled' : ''}>
                    <input class="admin-off-app-create-name" type="text" maxlength="80" value="${escapeHtml(adminOffAppCreateDraft.name || '')}" placeholder="New off-app chore" data-off-app-create-name aria-label="Chore name"${saving ? ' disabled' : ''}>
                    <span class="admin-off-app-create-actions paradigm-edit-actions">
                        <button type="button" class="paradigm-edit-action paradigm-edit-action--cancel" data-off-app-create-cancel aria-label="Cancel adding off-app chore"${saving ? ' disabled' : ''}>Cancel</button>
                        <button type="button" class="paradigm-edit-action paradigm-edit-action--confirm" data-off-app-create-save aria-label="Add off-app chore"${(saving || !hasName) ? ' disabled' : ''}>${saving ? 'Saving…' : 'Confirm'}</button>
                    </span>
                </div>
            </td>
        </tr>
    `;
}

function buildAdminOffAppMessageRow(message) {
    return `<tr><td class="admin-off-app-empty" colspan="${window.OfflineParentClient?.active || isHistoricalHome() ? 2 : 3}">${escapeHtml(message)}</td></tr>`;
}

function buildAdminOffAppVisibilityToggleRow(unaddedCount, inactiveCount) {
    if (window.OfflineParentClient?.active) return '';
    const safeUnadded = Math.max(0, Number.parseInt(unaddedCount, 10) || 0);
    const safeInactive = Math.max(0, Number.parseInt(inactiveCount, 10) || 0);
    if (!safeUnadded && !safeInactive) return '';
    const disclosureIcon = typeof window.icon === 'function'
        ? window.icon(offAppUnaddedExpanded ? 'chevron-up' : 'chevron-down', { size: 18, strokeWidth: 2.6 })
        : '';
    const unaddedButton = safeUnadded ? `
        <button type="button" class="admin-matrix-unadded-toggle" data-unadded-subject-toggle aria-expanded="${offAppUnaddedExpanded ? 'true' : 'false'}">
            <span class="admin-matrix-unadded-toggle-icon" aria-hidden="true">${disclosureIcon}</span>
            <span>${isHistoricalHome()
                ? (offAppUnaddedExpanded ? 'Hide other chores' : `Show ${safeUnadded} more chores`)
                : (offAppUnaddedExpanded ? 'Hide chores not added' : `${safeUnadded} more chore${safeUnadded === 1 ? '' : 's'} not added`)}</span>
        </button>
    ` : '<span></span>';
    const inactiveButton = safeInactive ? `
        <button type="button" class="admin-off-app-inactive-toggle" data-off-app-inactive-toggle aria-expanded="${offAppInactiveExpanded ? 'true' : 'false'}">${offAppInactiveExpanded ? 'Hide inactive' : `Show ${safeInactive} inactive`}</button>
    ` : '';
    return `<tr class="admin-off-app-visibility-row"><td colspan="${isHistoricalHome() ? 2 : 3}"><div class="admin-off-app-visibility-tools">${unaddedButton}${inactiveButton}</div></td></tr>`;
}

function handleAdminOffAppInput(event) {
    const target = event.target;
    if (!target || !target.matches) return;
    const reviewKey = target.getAttribute('data-review-key') || '';
    if (target.matches('[data-off-app-points-input]')) {
        const points = normalizeAdminOffAppPoints(target.value);
        target.value = String(points);
        setAdminOffAppDraftValue(reviewKey, { pointsDelta: points });
        updateAdminOffAppSaveButtonState(reviewKey);
        return;
    }
    if (target.matches('[data-off-app-note-input]')) {
        window.Paradigm?.autoSizeMultilineInput?.(target);
        setAdminOffAppDraftValue(reviewKey, { note: target.value || '' });
        updateAdminOffAppSaveButtonState(reviewKey);
        return;
    }
    if (target.matches('[data-off-app-create-emoji]')) {
        adminOffAppCreateDraft.emoji = target.value || '';
        return;
    }
    if (target.matches('[data-off-app-create-name]')) {
        adminOffAppCreateDraft.name = target.value || '';
        updateAdminOffAppCreateSaveButtonState();
    }
}

function handleAdminOffAppClick(event) {
    const target = event.target && event.target.closest
        ? event.target.closest('[data-off-app-add-open], [data-off-app-create-save], [data-off-app-create-cancel], [data-off-app-opt-toggle], [data-unadded-subject-toggle], [data-off-app-inactive-toggle], [data-off-app-edit], [data-off-app-point-step], [data-off-app-grade-submit], [data-off-app-grade-cancel], [data-off-app-grade-reject]')
        : null;
    if (!target) return;
    if (target.hasAttribute('data-off-app-add-open')) {
        cancelOtherAdminOffAppEditors();
        isAddingAdminOffAppChore = true;
        adminOffAppCreateDraft = { emoji: '', name: '' };
        renderAdminOffAppSection(currentKids);
        window.requestAnimationFrame(() => adminOffAppPanel?.querySelector('[data-off-app-create-name]')?.focus());
        return;
    }
    if (target.hasAttribute('data-off-app-create-cancel')) {
        isAddingAdminOffAppChore = false;
        adminOffAppCreateDraft = { emoji: '', name: '' };
        renderAdminOffAppSection(currentKids);
        return;
    }
    if (target.hasAttribute('data-off-app-create-save')) {
        void createAdminOffAppChore();
        return;
    }
    if (target.hasAttribute('data-unadded-subject-toggle')) {
        event.preventDefault();
        offAppUnaddedExpanded = !offAppUnaddedExpanded;
        renderAdminOffAppSection(currentKids);
        return;
    }
    if (target.hasAttribute('data-off-app-inactive-toggle')) {
        event.preventDefault();
        offAppInactiveExpanded = !offAppInactiveExpanded;
        renderAdminOffAppSection(currentKids);
        return;
    }
    if (target.hasAttribute('data-off-app-opt-toggle')) {
        event.preventDefault();
        const ruleId = Number.parseInt(target.getAttribute('data-rule-id') || '', 10);
        const enabled = target.getAttribute('aria-checked') !== 'true';
        void setSelectedAdminOffAppChoreEnabled(ruleId, enabled);
        return;
    }
    const reviewKey = target.getAttribute('data-review-key') || '';
    if (target.hasAttribute('data-off-app-grade-reject')) {
        void deleteAdminOffAppRecord(reviewKey);
        return;
    }
    if (target.hasAttribute('data-off-app-edit')) {
        cancelOtherAdminOffAppEditors(reviewKey);
        isAddingAdminOffAppChore = false;
        adminOffAppCreateDraft = { emoji: '', name: '' };
        adminOffAppEditingKeys.add(reviewKey);
        renderAdminOffAppSection(currentKids);
        return;
    }
    if (target.hasAttribute('data-off-app-point-step')) {
        const step = Number.parseInt(target.getAttribute('data-off-app-point-step'), 10);
        const row = target.closest('.admin-off-app-row');
        const input = row?.querySelector('[data-off-app-points-input]');
        const current = Number.parseInt(input?.value, 10);
        const nextPoints = normalizeAdminOffAppPoints(
            (Number.isInteger(current) ? current : 1) + (Number.isInteger(step) ? step : 0),
        );
        if (input) input.value = String(nextPoints);
        setAdminOffAppDraftValue(reviewKey, { pointsDelta: nextPoints });
        updateAdminOffAppSaveButtonState(reviewKey);
        renderAdminOffAppSection(currentKids);
        return;
    }
    if (target.hasAttribute('data-off-app-grade-cancel')) {
        adminOffAppDraftByKey.delete(reviewKey);
        adminOffAppEditingKeys.delete(reviewKey);
        renderAdminOffAppSection(currentKids);
        return;
    }
    if (target.hasAttribute('data-off-app-grade-submit')) {
        void submitAdminOffAppGrade(reviewKey);
    }
}

async function createAdminOffAppChore() {
    const name = String(adminOffAppCreateDraft?.name || '').trim();
    const emoji = String(adminOffAppCreateDraft?.emoji || '').trim();
    const selectedKid = getSelectedAdminKids(currentKids)[0] || null;
    const kidId = String(selectedKid?.id || '').trim();
    if (!name) {
        showError('Enter a chore name.');
        adminOffAppPanel?.querySelector('[data-off-app-create-name]')?.focus();
        return;
    }
    if (!kidId || adminOffAppCreateDraft?.saving) return;
    adminOffAppCreateDraft = { emoji, name, saving: true };
    renderAdminOffAppSection(currentKids);
    try {
        const response = await fetch(`${API_BASE}/points/rules`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name,
                emoji,
                ruleKind: 'off_app_chore',
                maxPoint: 1,
                isActive: true,
            }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'Failed to add off-app chore.');
        adminOffAppRuleCatalog = normalizeAdminOffAppRuleCatalog([...adminOffAppRuleCatalog, payload.rule]);
        isAddingAdminOffAppChore = false;
        adminOffAppCreateDraft = { emoji: '', name: '' };
        await setSelectedAdminOffAppChoreEnabled(payload.rule?.ruleId, true);
        showError('');
    } catch (error) {
        adminOffAppCreateDraft = { emoji, name };
        showError(error.message || 'Failed to add off-app chore.');
        renderAdminOffAppSection(currentKids);
    }
}

async function deleteAdminOffAppRecord(reviewKey) {
    const [kind, recordId] = String(reviewKey).split(':');
    const kidId = String(getSelectedAdminKids(currentKids)[0]?.id || '');
    if (!['pending', 'event'].includes(kind) || !kidId || !Number.isInteger(Number(recordId)) || Number(recordId) <= 0
        || adminOffAppSavingKeys.has(reviewKey)) return;
    adminOffAppSavingKeys.add(reviewKey);
    renderAdminOffAppSection(currentKids);
    try {
        const path = kind === 'event' ? 'points/events' : 'off-app-chores/pending';
        const response = await fetch(`${API_BASE}/kids/${encodeURIComponent(kidId)}/${path}/${recordId}`, { method: 'DELETE' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'Could not delete this record.');
        adminOffAppDraftByKey.delete(reviewKey);
        adminOffAppEditingKeys.delete(reviewKey);
        adminOffAppByKidId.delete(kidId);
        await loadAdminOffAppChores(kidId);
        if (kind === 'event' && !window.OfflineParentClient?.active) await window.KidAppNavigation?.refreshKidAvatarPointBalances?.(kidId);
        showError('');
    } catch (error) {
        showError(error.message || 'Could not delete this record.');
    } finally {
        adminOffAppSavingKeys.delete(reviewKey);
        renderAdminOffAppSection(currentKids);
    }
}

async function submitAdminOffAppGrade(reviewKey) {
    const normalizedReviewKey = String(reviewKey || '');
    const [reviewKind, rawId] = normalizedReviewKey.split(':');
    const reviewId = String(Number.parseInt(rawId, 10) || '');
    const selectedKid = getSelectedAdminKids(currentKids)[0] || null;
    const kidId = String(selectedKid?.id || '').trim();
    if (!kidId || !reviewId || adminOffAppSavingKeys.has(normalizedReviewKey)) {
        return;
    }
    const draft = adminOffAppDraftByKey.get(normalizedReviewKey) || { pointsDelta: 0, note: '' };
    const pointsDelta = normalizeAdminOffAppPoints(draft.pointsDelta);
    if (!Number.isInteger(pointsDelta) || pointsDelta <= 0) {
        showError('Enter a positive point value before grading.');
        return;
    }
    adminOffAppSavingKeys.add(normalizedReviewKey);
    renderAdminOffAppSection(currentKids);
    try {
        const isEventUpdate = reviewKind === 'event';
        const isDirectCreate = reviewKind === 'direct';
        const url = isEventUpdate
            ? `${API_BASE}/kids/${encodeURIComponent(kidId)}/points/events/${encodeURIComponent(reviewId)}`
            : (isDirectCreate
                ? `${API_BASE}/kids/${encodeURIComponent(kidId)}/points/events`
                : `${API_BASE}/kids/${encodeURIComponent(kidId)}/off-app-chores/pending/${encodeURIComponent(reviewId)}/review`);
        const response = await fetch(url, {
            method: isEventUpdate ? 'PATCH' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ...(isDirectCreate ? { ruleId: reviewId } : {}),
                ...(isDirectCreate && !window.OfflineParentClient?.active && window.AdminHomeDay?.historicalDay()
                    ? { day: window.AdminHomeDay?.historicalDay() } : {}),
                pointsDelta,
                note: String(draft.note || '').trim(),
            }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(payload.error || `HTTP ${response.status}`);
        }
        adminOffAppDraftByKey.delete(normalizedReviewKey);
        adminOffAppEditingKeys.delete(normalizedReviewKey);
        adminOffAppByKidId.delete(kidId);
        await loadAdminOffAppChores(kidId);
        if (!window.OfflineParentClient?.active) await window.KidAppNavigation?.refreshKidAvatarPointBalances?.(kidId);
        showError('');
    } catch (error) {
        showError(error.message || 'Failed to save off-app chore grade.');
    } finally {
        adminOffAppSavingKeys.delete(normalizedReviewKey);
        renderAdminOffAppSection(currentKids);
    }
}

function renderAdminOffAppSection(kids) {
    if (!adminOffAppPanel || !adminOffAppList) return;
    const selectedKid = getSelectedAdminKids(kids)[0] || null;
    const kidId = String(selectedKid?.id || '').trim();
    if (!kidId) {
        adminOffAppPanel.classList.add('hidden');
        adminOffAppList.innerHTML = '';
        return;
    }
    adminOffAppPanel.classList.remove('hidden');
    const state = adminOffAppByKidId.get(kidId);
    if (!state) {
        adminOffAppList.innerHTML = buildAdminOffAppTable(buildAdminOffAppMessageRow('Loading off-app chores...'));
        void loadAdminOffAppChores(kidId);
        return;
    }
    if (state.error) {
        adminOffAppList.innerHTML = buildAdminOffAppTable(buildAdminOffAppMessageRow(state.error));
        return;
    }
    const allChores = adminOffAppRowsForState(state).filter(Boolean);
    if (isHistoricalHome()) {
        const hasRecord = (chore) => Boolean(chore.pending || chore.creditedToday || chore.creditedEvent);
        const recorded = allChores.filter(hasRecord);
        const otherChores = allChores.filter((chore) => !hasRecord(chore) && chore.isActive !== false);
        const visible = offAppUnaddedExpanded ? [...recorded, ...otherChores] : recorded;
        adminOffAppPanel.classList.toggle('has-unadded-toggle', otherChores.length > 0);
        adminOffAppList.innerHTML = buildAdminOffAppTable(
            (visible.map((chore) => buildAdminOffAppRow(chore, state)).join('') || buildAdminOffAppMessageRow('No off-app activity.'))
                + buildAdminOffAppVisibilityToggleRow(otherChores.length, 0),
        );
        adminOffAppList.querySelectorAll('[data-off-app-note-input]').forEach((input) => window.Paradigm?.autoSizeMultilineInput?.(input));
        return;
    }
    const activeChores = allChores.filter((chore) => chore.isActive !== false);
    const inactiveChores = allChores.filter((chore) => chore.isActive === false);
    if (activeChores.length <= 0 && !offAppInactiveExpanded) {
        adminOffAppList.innerHTML = buildAdminOffAppTable(
            `${buildAdminOffAppCreateRow()}${buildAdminOffAppMessageRow('No off-app chores available.')}${buildAdminOffAppVisibilityToggleRow(0, inactiveChores.length)}`,
        );
        return;
    }
    const visibleChores = [];
    const unaddedChores = [];
    activeChores.forEach((chore) => {
        if (chore?.enabled || chore?.pending || chore?.creditedToday || chore?.creditedEvent) {
            visibleChores.push(chore);
        } else {
            unaddedChores.push(chore);
        }
    });
    const renderedChores = [
        ...(offAppUnaddedExpanded ? activeChores : visibleChores),
        ...(offAppInactiveExpanded ? inactiveChores : []),
    ];
    const toggleRowHtml = buildAdminOffAppVisibilityToggleRow(unaddedChores.length, inactiveChores.length);
    adminOffAppPanel.classList.toggle('has-unadded-toggle', unaddedChores.length > 0);
    adminOffAppList.innerHTML = buildAdminOffAppTable(
        `${buildAdminOffAppCreateRow()}${renderedChores.map((chore) => buildAdminOffAppRow(chore, state)).join('')}${toggleRowHtml}`,
    );
    adminOffAppList.querySelectorAll('[data-off-app-note-input]').forEach((input) => window.Paradigm?.autoSizeMultilineInput?.(input));
}

function syncAdminStatusColumnWidth() {
    [adminOptinPanel, adminOffAppPanel].forEach((panel) => {
        panel?.style.removeProperty('--admin-status-column-width');
    });
}

function buildKidColumnHeader(kid) {
    if (isHistoricalHome()) return '';
    const kidId = String(kid?.id || '');
    const name = String(kid?.name || '');
    if (!editMode) {
        return `<th colspan="${window.OfflineParentClient?.active ? 1 : 2}" class="admin-matrix-kid-head admin-matrix-cards-head" data-kid-id="${escapeHtml(kidId)}"></th>`;
    }
    const initial = getKidInitial(name);
    const tone = hashStringToIndex(kidId || name, KID_AVATAR_TONE_COUNT);
    const savingClass = savingKids.has(kidId) ? ' is-saving' : '';
    const progress = computeKidDailyProgress(kid);
    const ringSegmentsHtml = buildKidRingSegmentsHtml(progress);
    let avatarContentHtml;
    let avatarModeClass = '';
    if (editMode) {
        avatarContentHtml = icon('trash', { size: 16, strokeWidth: 2 });
        avatarModeClass = ' admin-matrix-kid-avatar--mode-delete';
    } else {
        avatarContentHtml = escapeHtml(initial);
    }
    const avatarHtml = `
        <span class="admin-matrix-kid-ring-wrap">
            <svg class="admin-matrix-kid-ring-svg" viewBox="0 0 100 100" aria-hidden="true">
                <circle class="admin-matrix-kid-ring-track" cx="50" cy="50" r="46" />
                ${ringSegmentsHtml}
            </svg>
            <span class="admin-matrix-kid-avatar admin-matrix-kid-avatar--tone-${tone}${avatarModeClass}" aria-hidden="true">${avatarContentHtml}</span>
        </span>
        <span class="admin-matrix-kid-name">${escapeHtml(name)}</span>
    `;
    let interactiveHtml;
    if (editMode) {
        interactiveHtml = `
            <button type="button" class="admin-matrix-kid-head-btn" data-kid-delete data-kid-id="${escapeHtml(kidId)}" aria-label="Delete ${escapeHtml(name)}">
                ${avatarHtml}
            </button>
        `;
    } else {
        interactiveHtml = `<span class="admin-matrix-kid-head-static">${avatarHtml}</span>`;
    }
    return `
        <th colspan="2" class="admin-matrix-kid-head${savingClass}" data-kid-id="${escapeHtml(kidId)}">
            ${interactiveHtml}
        </th>
    `;
}

function computeKidDailyProgress(kid) {
    const optedInKeys = Array.from(getOptedInDeckCategorySet(kid));
    const meta = getAdminDeckCategoryMetaMap(kid);
    const practiceTargets = getCategoryValueMap(kid?.practiceTargetByDeckCategory);
    const dailyStarTiers = (kid && typeof kid.dailyStarTiersByDeckCategory === 'object')
        ? kid.dailyStarTiersByDeckCategory || {}
        : {};
    const assigned = optedInKeys.filter((key) => {
        const target = Number.parseInt(practiceTargets[key], 10);
        if (!(Number.isInteger(target) && target > 0)) return false;
        const behaviorType = normalizeBehaviorType(meta?.[key]?.behavior_type);
        return VALID_BEHAVIOR_TYPES.has(behaviorType);
    });
    let complete = 0;
    let inProgress = 0;
    assigned.forEach((key) => {
        const tiers = Array.isArray(dailyStarTiers[key]) ? dailyStarTiers[key] : [];
        if (tiers.some((tier) => String(tier || '').toLowerCase() === 'gold')) {
            complete += 1;
        } else if (tiers.length > 0) {
            inProgress += 1;
        }
    });
    return { total: assigned.length, complete, inProgress };
}

function buildKidRingSegmentsHtml({ total, complete, inProgress }) {
    if (!Number.isInteger(total) || total <= 0) return '';
    const radius = 46;
    const circumference = 2 * Math.PI * radius;
    const completeLen = circumference * (complete / total);
    const inProgressLen = circumference * (inProgress / total);
    const segments = [];
    if (completeLen > 0) {
        segments.push(`<circle class="admin-matrix-kid-ring-seg complete" cx="50" cy="50" r="${radius}" stroke-dasharray="${completeLen} ${circumference - completeLen}" stroke-dashoffset="0" />`);
    }
    if (inProgressLen > 0) {
        segments.push(`<circle class="admin-matrix-kid-ring-seg in-progress" cx="50" cy="50" r="${radius}" stroke-dasharray="${inProgressLen} ${circumference - inProgressLen}" stroke-dashoffset="${-completeLen}" />`);
    }
    return segments.join('');
}

function buildTodayColumnHeader(kid) {
    if (window.OfflineParentClient?.active || isHistoricalHome()) return '<th class="admin-matrix-status-head paradigm-status-column"></th>';
    const href = '/point-activity-report.html?ruleId=0';
    const eyeIconHtml = typeof window.icon === 'function'
        ? window.icon('eye', { size: 21, strokeWidth: 1.9 })
        : '';
    return `
        <th class="admin-matrix-status-head admin-matrix-all-report-head paradigm-status-column">
            <a href="${escapeHtml(href)}" class="paradigm-subject-icon admin-point-report-icon admin-matrix-all-report-btn" aria-label="View all in-app activity" title="View all in-app activity"><span class="admin-matrix-all-report-eye" aria-hidden="true">${eyeIconHtml}</span></a>
        </th>
    `;
}

function buildUnaddedSubjectToggleRow(count, expanded, colSpan) {
    if (window.OfflineParentClient?.active) return '';
    const safeCount = Math.max(0, Number.parseInt(count, 10) || 0);
    if (safeCount <= 0) return '';
    const iconName = expanded ? 'chevron-up' : 'chevron-down';
    const iconHtml = (typeof window.icon === 'function')
        ? window.icon(iconName, { size: 18, strokeWidth: 2.6 })
        : '';
    const label = expanded
        ? 'Hide chores not added'
        : `${safeCount} more chore${safeCount === 1 ? '' : 's'} not added`;
    return `
        <tr class="admin-matrix-unadded-toggle-row">
            <td colspan="${Math.max(1, Number.parseInt(colSpan, 10) || 1)}">
                <button type="button" class="admin-matrix-unadded-toggle" data-unadded-subject-toggle aria-expanded="${expanded ? 'true' : 'false'}">
                    <span class="admin-matrix-unadded-toggle-icon" aria-hidden="true">${iconHtml}</span>
                    <span>${escapeHtml(label)}</span>
                </button>
            </td>
        </tr>
    `;
}

function buildMatrixRow(row, kids, options = {}) {
    const subjectIconHtml = renderCategorySubjectIcon(row.categoryKey);
    // A report remains useful before a family has configured its first point rule.
    // Filter by category directly rather than making the icon conditional on ruleId.
    const reportParams = new URLSearchParams({
        categoryKey: String(row.categoryKey || ''),
        categoryName: String(row.displayName || ''),
    });
    const reportHref = `/point-activity-report.html?${reportParams.toString()}`;
    const subjectIcon = window.OfflineParentClient?.active || isHistoricalHome()
        ? `<span class="paradigm-subject-icon">${subjectIconHtml}</span>`
        : `<a class="paradigm-subject-icon admin-point-report-icon" href="${escapeHtml(reportHref)}" aria-label="View activity for ${escapeHtml(row.displayName)}" title="View activity history">${subjectIconHtml}</a>`;
    const cellsHtml = kids.map((kid) => buildMatrixCell(row, kid)).join('');
    const showTodayStatusColumn = Boolean(options?.showTodayStatusColumn);
    const todayStatusCellHtml = showTodayStatusColumn ? buildTodayStatusCell(row, kids[0]) : '';
    return `
        <tr data-category-key="${escapeHtml(row.categoryKey)}">
            <th scope="row">
                <div class="paradigm-subject-cell">
                    ${subjectIcon}
                    <span class="paradigm-subject-name">${escapeHtml(row.displayName)}</span>
                </div>
            </th>
            ${cellsHtml}
            ${todayStatusCellHtml}
        </tr>
    `;
}

function hasHomeSession(kid, categoryKey) {
    const status = kid?.todaySessionStatusByDeckCategory?.[categoryKey];
    return Number(status?.sessionId ?? status?.session_id) > 0;
}

function buildTodayStatusCell(row, kid) {
    const kidId = String(kid?.id || '');
    if (!getEffectiveKidCategoryOptedIn(kid, row.categoryKey) && !hasHomeSession(kid, row.categoryKey)) {
        return '<td class="paradigm-status-column"></td>';
    }
    const statusMap = (kid && typeof kid.todaySessionStatusByDeckCategory === 'object')
        ? kid.todaySessionStatusByDeckCategory || {}
        : {};
    const statusInfo = statusMap[row.categoryKey] || {};
    const rawStatus = String(statusInfo.status || 'not_started').trim().toLowerCase();
    const status = rawStatus === 'done' || rawStatus === 'in_progress' ? rawStatus : 'not_started';
    const labelByStatus = {
        not_started: 'Not Started',
        in_progress: 'In Progress',
        done: 'Done',
    };
    const mistakeCount = Math.max(0, Number.parseInt(statusInfo.mistakeCount ?? statusInfo.mistake_count, 10) || 0);
    const ungradedCount = Math.max(0, Number.parseInt(statusInfo.ungradedCount ?? statusInfo.ungraded_count, 10) || 0);
    const needsReview = Boolean(statusInfo.pendingReview) || (status === 'done' && row.behaviorType === 'type_iii' && ungradedCount > 0);
    const earnedPoints = Number.parseInt(statusInfo.earnedPoints ?? statusInfo.earned_points, 10) || 0;
    const label = statusInfo.pendingReview ? 'Review' : window.OfflineParentClient?.active && status === 'done' ? 'Done' : status === 'done'
        ? `+${earnedPoints}`
        : (labelByStatus[status] || labelByStatus.not_started);
    const sessionId = Number.parseInt(statusInfo.sessionId ?? statusInfo.session_id, 10);
    const leadingIconNameByStatus = {
        not_started: 'circle-dashed',
        in_progress: 'clock',
        done: 'check',
    };
    const leadingIconName = needsReview ? 'clipboard-check' : (leadingIconNameByStatus[status] || '');
    const leadingIconHtml = leadingIconName && typeof window.icon === 'function'
        ? window.icon(leadingIconName, { size: 15, strokeWidth: 2.8 })
        : '';
    const hasMistakes = status === 'done' && !needsReview && mistakeCount > 0;
    const resultPhrase = needsReview ? (statusInfo.pendingReview ? '' : 'review') : (hasMistakes ? `${mistakeCount} wrong` : '');
    const resultClassName = needsReview
        ? 'admin-today-pill-review'
        : 'admin-today-pill-wrong';
    const mistakeIconHtml = hasMistakes && typeof window.icon === 'function'
        ? window.icon('x', { size: 13, strokeWidth: 3 })
        : '×';
    const resultLabelHtml = status === 'done' && resultPhrase
        ? `<span class="admin-today-pill-sep" aria-hidden="true">·</span><span class="${resultClassName}">${hasMistakes ? `${mistakeIconHtml}<span>${mistakeCount}</span>` : resultPhrase}</span>`
        : '';
    const mainHtml = `${leadingIconHtml}<span>${escapeHtml(label)}</span>${resultLabelHtml}`;
    const viewIconHtml = !window.OfflineParentClient?.active && (typeof window.icon === 'function') ? window.icon('eye', { size: 14, strokeWidth: 2.4 }) : '';
    if (Number.isInteger(sessionId) && sessionId > 0) {
        const href = window.AdminHomeDay?.reviewHref(`/kid-session-report.html?id=${encodeURIComponent(kidId)}&sessionId=${encodeURIComponent(sessionId)}`) || `/kid-session-report.html?id=${encodeURIComponent(kidId)}&sessionId=${encodeURIComponent(sessionId)}`;
        const ariaLabel = window.OfflineParentClient?.active ? `${label}. Review session.` : status === 'done'
            ? `Done, ${earnedPoints} points${resultPhrase ? `, ${resultPhrase}` : ''}. View latest session.`
            : `${label}. View session.`;
        const resultClass = status === 'done' && !needsReview ? 'is-credited' : 'is-review';
        return `
            <td class="paradigm-status-column">
                <a href="${escapeHtml(href)}" class="admin-off-app-result-pill ${resultClass} admin-today-pill paradigm-status-pill admin-today-pill--${escapeHtml(status)}" data-session-link data-kid-id="${escapeHtml(kidId)}" aria-label="${escapeHtml(ariaLabel)}">
                    <span class="admin-off-app-result-pill-main">${mainHtml}</span>
                    <span class="admin-off-app-result-pill-edit" aria-hidden="true">${viewIconHtml}</span>
                </a>
            </td>
        `;
    }
    if (status === 'not_started') {
        return `
            <td class="paradigm-status-column">
                <span class="admin-off-app-status admin-off-app-status--ready admin-today-pill paradigm-status-pill admin-today-pill--not_started">
                    <span class="admin-off-app-status-main">${mainHtml}</span>
                    <span class="admin-off-app-status-edit" aria-hidden="true"></span>
                </span>
            </td>
        `;
    }
    const resultClass = status === 'done' && !needsReview ? 'is-credited' : 'is-review';
    return `
        <td class="paradigm-status-column">
            <span class="admin-off-app-result-pill ${resultClass} admin-today-pill paradigm-status-pill admin-today-pill--${escapeHtml(status)}">
                <span class="admin-off-app-result-pill-main">${mainHtml}</span>
                <span class="admin-off-app-result-pill-edit" aria-hidden="true"></span>
            </span>
        </td>
    `;
}

function buildRowOptInCheckbox(row, kid) {
    const kidId = String(kid?.id || '');
    const optedIn = getEffectiveKidCategoryOptedIn(kid, row.categoryKey);
    const label = optedIn ? 'Opt out' : 'Opt in';
    return `
        <button type="button" role="checkbox" class="admin-matrix-row-check${optedIn ? ' is-checked' : ''}" data-row-opt-toggle data-kid-id="${escapeHtml(kidId)}" data-category-key="${escapeHtml(row.categoryKey)}" aria-checked="${optedIn ? 'true' : 'false'}" aria-label="${label} ${escapeHtml(row.displayName)}"${window.OfflineParentClient?.active ? ' disabled' : ''}>
            <span class="admin-matrix-row-check-box paradigm-selection-check${optedIn ? ' is-checked' : ''}" aria-hidden="true">${optedIn && typeof window.icon === 'function' ? window.icon('check', { size: 13, strokeWidth: 3 }) : ''}</span>
        </button>
    `;
}

function getEffectiveKidCategoryOptedIn(kid, categoryKey) {
    if (isHistoricalHome()) return Boolean(kid?.todaySessionStatusByDeckCategory?.[categoryKey]?.sessionId);
    const kidId = String(kid?.id || '');
    const key = String(categoryKey || '');
    if (editState && editState[kidId] && Object.prototype.hasOwnProperty.call(editState[kidId], key)) {
        return !!editState[kidId][key];
    }
    return getOptedInDeckCategorySet(kid).has(key);
}

function buildMatrixCell(row, kid) {
    if (isHistoricalHome()) return '';
    const kidId = String(kid?.id || '');
    const baselineOptedIn = getEffectiveKidCategoryOptedIn(kid, row.categoryKey);
    const optedIn = baselineOptedIn;
    const rowCheckboxHtml = buildRowOptInCheckbox(row, kid);
    if (window.OfflineParentClient?.active) {
        const target = Number(kid.practiceTargetByDeckCategory?.[row.categoryKey]) || 0;
        return `<td class="admin-matrix-target-cell admin-matrix-cell"><div class="admin-matrix-value-wrap"><span class="admin-matrix-value"><span class="admin-matrix-value-num">${target}</span></span></div></td>`;
    }

    if (!editMode) {
        const targets = getCategoryValueMap(kid?.practiceTargetByDeckCategory);
        const sheetStatus = kid?.todaySessionStatusByDeckCategory?.[row.categoryKey] || {};
        const configuredCount = Number.isInteger(targets[row.categoryKey]) ? targets[row.categoryKey] : 0;
        // This link edits the daily target, not an already generated sheet session.
        const cardsPerDay = configuredCount;
        const shortageTitle = sheetStatus.taskDeliveryMode === 'sheet' && sheetStatus.sheetShortage
            ? 'Printed question stock is below the daily target'
            : sheetStatus.onlineShortage
                ? `Only ${sheetStatus.onlineAvailableCount} online cards available for a daily target of ${sheetStatus.onlineTargetCount}`
                : '';
        const shortageMark = shortageTitle
            ? ` <span class="printed-question-shortage" role="img" aria-label="${escapeHtml(shortageTitle)}" title="${escapeHtml(shortageTitle)}">&#9888;&#65038;</span>`
            : '';
        const params = new URLSearchParams({ id: kidId, categoryKey: row.categoryKey, view: 'queue' });
        const href = `/kid-card-manage.html?${params.toString()}`;
        const editIconHtml = (typeof window.icon === 'function') ? window.icon('pencil', { size: 12, strokeWidth: 2.5 }) : '';
        const valueClass = `admin-matrix-value admin-matrix-value--link${baselineOptedIn ? '' : ' is-off'}`;
        const kidLabel = String(kid?.name || kidId || 'this kid');
        return `<td class="admin-matrix-target-cell admin-matrix-cell"><div class="admin-matrix-value-wrap"><a class="${valueClass}" href="${escapeHtml(href)}" data-cell-link data-kid-id="${escapeHtml(kidId)}" aria-label="Configure ${escapeHtml(row.displayName)} for ${escapeHtml(kidLabel)}"><span class="admin-matrix-value-num" title="Daily target: ${configuredCount}">${cardsPerDay}${shortageMark}</span><span class="admin-matrix-value-chev" aria-hidden="true">${editIconHtml}</span></a></div></td><td class="admin-matrix-opt-cell admin-matrix-cell">${rowCheckboxHtml}</td>`;
    }

    const valueClass = optedIn ? 'admin-matrix-value' : 'admin-matrix-value is-off';
    const label = optedIn ? 'On' : 'Off';
    return `
        <td class="admin-matrix-target-cell admin-matrix-cell">
            <div class="admin-matrix-value-wrap">
                <button type="button" class="${valueClass}" data-cell-toggle data-kid-id="${escapeHtml(kidId)}" data-category-key="${escapeHtml(row.categoryKey)}" aria-pressed="${optedIn ? 'true' : 'false'}">${label}</button>
            </div>
        </td>
        <td class="admin-matrix-opt-cell admin-matrix-cell">${rowCheckboxHtml}</td>
    `;
}

function bindMatrixInteractions(rows, kids) {
    if (isHistoricalHome()) return;
    if (!adminMatrix) return;
    adminMatrix.querySelectorAll('[data-cell-toggle]').forEach((btn) => {
        btn.addEventListener('click', (event) => {
            const target = event.currentTarget;
            const kidId = target.getAttribute('data-kid-id') || '';
            const categoryKey = target.getAttribute('data-category-key') || '';
            toggleCellOptedIn(kidId, categoryKey);
        });
    });
    adminMatrix.querySelectorAll('[data-row-opt-toggle]').forEach((btn) => {
        btn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const target = event.currentTarget;
            const kidId = target.getAttribute('data-kid-id') || '';
            const categoryKey = target.getAttribute('data-category-key') || '';
            toggleKidCategoryOptedIn(kidId, categoryKey);
        });
    });
    adminMatrix.querySelectorAll('[data-cell-link]').forEach((link) => {
        link.addEventListener('click', (event) => {
            persistLastViewedKidId(event.currentTarget.getAttribute('data-kid-id') || '');
        });
    });
    adminMatrix.querySelectorAll('[data-session-link]').forEach((link) => {
        link.addEventListener('click', (event) => {
            persistLastViewedKidId(event.currentTarget.getAttribute('data-kid-id') || '');
        });
    });
    adminMatrix.querySelectorAll('[data-unadded-subject-toggle]').forEach((btn) => {
        btn.addEventListener('click', (event) => {
            event.preventDefault();
            inAppUnaddedExpanded = !inAppUnaddedExpanded;
            renderMatrix({ renderOffApp: false, renderKidTabs: false });
        });
    });
    adminMatrix.querySelectorAll('[data-kid-delete]').forEach((btn) => {
        btn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const target = event.currentTarget;
            const kidId = target.getAttribute('data-kid-id') || '';
            const kid = currentKids.find((item) => String(item?.id || '') === kidId);
            const name = String(kid?.name || '').trim();
            deleteKid(kidId, name);
        });
    });
}

function toggleCellOptedIn(kidId, categoryKey) {
    if (!editMode || !editState || isExitingEditMode) return;
    toggleKidCategoryOptedIn(kidId, categoryKey);
}

function toggleKidCategoryOptedIn(kidId, categoryKey) {
    if (!kidId || !categoryKey || isExitingEditMode) return;
    if (!editState) {
        editState = buildEditStateFromKids(currentKids);
    }
    if (!editState[kidId]) editState[kidId] = {};
    editState[kidId][categoryKey] = !editState[kidId][categoryKey];
    scheduleKidSave(kidId);
    renderMatrix();
    renderReviewBanner();
}

// =====================================================================
// === 6. Matrix edit mode + per-kid debounced save
// =====================================================================
function enterEditMode() {
    if (isHistoricalHome()) return;
    editMode = true;
    editState = buildEditStateFromKids(currentKids);
    renderMatrix();
}

async function exitEditMode() {
    if (isExitingEditMode) return;
    isExitingEditMode = true;
    try {
        const pendingKidIds = Array.from(pendingSaveTimers.keys());
        pendingKidIds.forEach((kidId) => {
            const handle = pendingSaveTimers.get(kidId);
            if (handle) clearTimeout(handle);
            pendingSaveTimers.delete(kidId);
        });
        await Promise.allSettled(pendingKidIds.map((kidId) => flushKidSave(kidId)));
        if (inFlightSaves.size > 0) {
            await Promise.allSettled(Array.from(inFlightSaves.values()));
        }
        applyEditStateToCurrentKids();
        editMode = false;
        editState = null;
        renderMatrix();
        renderReviewBanner();
    } finally {
        isExitingEditMode = false;
    }
}

function applyEditStateToCurrentKids() {
    if (!editState) return;
    currentKids = (Array.isArray(currentKids) ? currentKids : []).map((kid) => {
        const kidId = String(kid?.id || '');
        if (!kidId || !editState[kidId]) return kid;
        const stateForKid = editState[kidId];
        const optedInKeys = Object.keys(stateForKid)
            .filter((key) => !!stateForKid[key])
            .sort((a, b) => a.localeCompare(b));
        return { ...kid, optedInDeckCategoryKeys: optedInKeys };
    });
    cacheKidsForParentNavigation(currentKids);
}

function scheduleKidSave(kidId) {
    if (!kidId) return;
    if (pendingSaveTimers.has(kidId)) {
        clearTimeout(pendingSaveTimers.get(kidId));
    }
    const handle = setTimeout(() => {
        pendingSaveTimers.delete(kidId);
        flushKidSave(kidId);
    }, KID_AUTOSAVE_DELAY_MS);
    pendingSaveTimers.set(kidId, handle);
}

async function flushKidSave(kidId) {
    if (inFlightSaves.has(kidId)) {
        try { await inFlightSaves.get(kidId); } catch (_) { /* prior error already surfaced */ }
    }
    if (!editState || !editState[kidId]) return;
    const stateForKid = editState[kidId];
    const optedInKeys = Object.keys(stateForKid)
        .filter((key) => !!stateForKid[key])
        .sort((a, b) => a.localeCompare(b));
    const promise = doKidCategoriesSave(kidId, optedInKeys);
    inFlightSaves.set(kidId, promise);
    savingKids.add(kidId);
    setKidHeaderSavingClass(kidId, true);
    try {
        await promise;
        if (!editMode) {
            applyEditStateToCurrentKids();
        }
        showError('');
    } catch (error) {
        console.error('Error saving categories for kid', kidId, error);
        showError(error.message || 'Failed to save changes.');
    } finally {
        inFlightSaves.delete(kidId);
        savingKids.delete(kidId);
        setKidHeaderSavingClass(kidId, false);
    }
}

async function doKidCategoriesSave(kidId, optedInKeys) {
    const response = await fetch(`${API_BASE}/kids/${encodeURIComponent(kidId)}/deck-categories`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoryKeys: optedInKeys }),
    });
    if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || `HTTP ${response.status}`);
    }
}

function setKidHeaderSavingClass(kidId, isSaving) {
    if (!adminMatrix) return;
    const heads = adminMatrix.querySelectorAll('.admin-matrix-kid-head');
    heads.forEach((th) => {
        if (th.getAttribute('data-kid-id') === kidId) {
            th.classList.toggle('is-saving', isSaving);
        }
    });
}


function showError(message) {
    if (message) {
        const text = String(message);
        if (errorMessage) {
            errorMessage.textContent = '';
            errorMessage.classList.add('hidden');
        }
        if (showError._lastMessage !== text) {
            window.alert(text);
            showError._lastMessage = text;
        }
    } else {
        showError._lastMessage = '';
        if (errorMessage) errorMessage.classList.add('hidden');
    }
}
