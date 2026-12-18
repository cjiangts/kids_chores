/*
 * chinese-bank.js — Chinese character / vocabulary bank admin page
 *
 * Layout:
 *   1. DOM refs + mode config + module state
 *   2. Mode chrome + super-family visibility + util helpers
 *   3. Load page + render stats + table
 *   4. Pagination + thumb feedback
 *   5. CSV preview + save
 *   6. Sort updated-th + CSV editor
 */

// =====================================================================
// === 1. DOM refs + mode config + module state
// =====================================================================

const API_BASE = `${window.location.origin}/api`;

const MODE = (() => {
    const raw = (new URLSearchParams(window.location.search).get('mode') || '').trim().toLowerCase();
    return raw === 'english' ? 'english' : 'pinyin';
})();
const INITIAL_SEARCH = (new URLSearchParams(window.location.search).get('search') || '').trim();

const MODE_CONFIG = {
    pinyin: {
        title: 'Manage Characters',
        viewTitle: 'View Characters',
        keyHeader: 'Char',
        valueHeader: 'Pinyin',
        searchPlaceholder: 'Search character or pinyin...',
        csvPlaceholder: 'Char,Pinyin',
        unitSingular: 'char',
        unitPlural: 'chars',
    },
    english: {
        title: 'Manage Vocabulary',
        viewTitle: 'View Vocabulary',
        keyHeader: 'Word',
        valueHeader: 'English',
        searchPlaceholder: 'Search word or meaning...',
        csvPlaceholder: 'Word,English',
        unitSingular: 'word',
        unitPlural: 'words',
    },
};
const cfg = MODE_CONFIG[MODE];

const searchInput = document.getElementById('searchInput');
const filterVerifiedGroup = document.getElementById('filterVerifiedGroup');
let filterVerifiedValue = 'all';
const bankTableBody = document.getElementById('bankTableBody');
const prevPageBtn = document.getElementById('prevPageBtn');
const nextPageBtn = document.getElementById('nextPageBtn');
const pageInfo = document.getElementById('pageInfo');
const saveBar = document.getElementById('saveBar');
const saveChangesBtn = document.getElementById('saveChangesBtn');
const pendingCount = document.getElementById('pendingCount');
const errorMessage = document.getElementById('errorMessage');
const refreshUsedBtn = document.getElementById('refreshUsedBtn');
const sortUpdatedTh = document.getElementById('sortUpdatedTh');
const csvToggleBtn = document.getElementById('csvToggleBtn');
const csvPreviewBtn = document.getElementById('csvPreviewBtn');
const csvEditor = document.getElementById('csvEditor');
const csvClearBtn = document.getElementById('csvClearBtn');
const csvCopyClearBtn = document.getElementById('csvCopyClearBtn');
const keyColumnHeader = document.getElementById('keyColumnHeader');
const valueColumnHeader = document.getElementById('valueColumnHeader');

let currentPage = 1;
const perPage = 50;
let totalCount = 0;
const csvPreviewUpdates = new Map();
let csvPreviewActive = false;
let saveReturnCountdownTimer = null;
let debounceTimer = null;
let sortUpdated = ''; // '', 'asc', 'desc'
let currentPageRows = [];
let csvVisible = false;
let isSuper = false;

// =====================================================================
// === 2. Mode chrome + super-family visibility + util helpers
// =====================================================================

function applyModeChrome() {
    document.body.classList.add(`bank-mode-${MODE}`);
    keyColumnHeader.textContent = cfg.keyHeader;
    valueColumnHeader.textContent = cfg.valueHeader;
    searchInput.placeholder = cfg.searchPlaceholder;
    csvEditor.placeholder = cfg.csvPlaceholder;
    document.title = `${cfg.title} - The Mommy App`;
    const h1 = document.querySelector('h1');
    if (h1) {
        h1.innerHTML = `<span class="icon page-title-icon" data-icon="book-text" data-icon-size="28"></span> ${escapeHtml(cfg.title)}`;
        if (typeof hydrateIcons === 'function') hydrateIcons(h1);
    }
}

function applySuperVisibility() {
    const adminActions = document.getElementById('bankAdminActions');
    const superOnly = [refreshUsedBtn, csvToggleBtn, adminActions];
    for (const el of superOnly) {
        if (el) el.style.display = isSuper ? '' : 'none';
    }
    if (!isSuper) {
        const h1 = document.querySelector('h1');
        if (h1) {
            h1.innerHTML = `<span class="icon page-title-icon" data-icon="book-text" data-icon-size="28"></span> ${escapeHtml(cfg.viewTitle)}`;
            if (typeof hydrateIcons === 'function') hydrateIcons(h1);
        }
        document.title = `${cfg.viewTitle} - The Mommy App`;
    }
}

function showError(msg) {
    errorMessage.textContent = msg || '';
}

function escapeHtml(text) {
    const el = document.createElement('span');
    el.textContent = String(text || '');
    return el.innerHTML;
}

function formatDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (isNaN(d)) return escapeHtml(dateStr);
    const startOfDay = (date) => {
        const c = new Date(date);
        c.setHours(0, 0, 0, 0);
        return c.getTime();
    };
    const days = Math.max(0, Math.round((startOfDay(new Date()) - startOfDay(d)) / 86400000));
    if (days === 0) return 'today';
    return `${days}d ago`;
}

function buildPushSummary(title, data, changedKey) {
    const changed = Array.isArray(data[changedKey]) ? data[changedKey] : [];
    const errors = Array.isArray(data.pushErrors) ? data.pushErrors : [];
    const lines = [title];

    if (Number.isFinite(Number(data.verifiedCount))) {
        lines.push(`Verified ${cfg.unitPlural}: ${Number(data.verifiedCount).toLocaleString()}`);
    }
    if (Number.isFinite(Number(data.kidDbCount))) {
        lines.push(`Kid DBs scanned: ${Number(data.kidDbCount).toLocaleString()}`);
    }
    lines.push(`Changed ${cfg.unitPlural}: ${changed.length.toLocaleString()}`);

    if (changed.length > 0) {
        const shown = changed.slice(0, 25).map((c) =>
            `${c.key}: ${c.shared} shared card${c.shared !== 1 ? 's' : ''}, ${c.kid_dbs} kid DB${c.kid_dbs !== 1 ? 's' : ''}`
        );
        lines.push('');
        lines.push(...shown);
        if (changed.length > shown.length) {
            lines.push(`...and ${changed.length - shown.length} more`);
        }
    }

    if (errors.length > 0) {
        lines.push('');
        lines.push(`Errors: ${errors.length}`);
        lines.push(...errors.slice(0, 5).map((e) => `${e.db || 'kid DB'}: ${e.error || 'failed'}`));
        if (errors.length > 5) {
            lines.push(`...and ${errors.length - 5} more errors`);
        }
    }
    return lines.join('\n');
}

// =====================================================================
// === 3. Load page + render stats + table
// =====================================================================

async function loadPage() {
    showError('');
    const params = new URLSearchParams({
        mode: MODE,
        page: currentPage,
        perPage,
    });
    const search = searchInput.value.trim();
    if (search) params.set('search', search);
    if (filterVerifiedValue !== 'all') params.set('verified', filterVerifiedValue);
    if (sortUpdated) params.set('sort', `updated_${sortUpdated}`);

    try {
        const res = await fetch(`${API_BASE}/chinese-bank?${params}`, { cache: 'no-store' });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            if (res.status === 401) {
                window.location.href = '/parent-settings.html';
                return;
            }
            showError(err.error || `Failed to load (HTTP ${res.status})`);
            return;
        }
        const data = await res.json();
        totalCount = data.total;
        currentPageRows = data.rows;
        csvPreviewActive = false;
        csvPreviewUpdates.clear();
        updateCsvPreviewStatus();
        if (data.isSuper !== undefined) {
            isSuper = data.isSuper;
            applySuperVisibility();
        }
        renderStats(data.stats);
        renderTable(currentPageRows);
        renderPagination();
        if (csvVisible) populateCsv();
    } catch (err) {
        showError(err.message || 'Failed to load');
    }
}

function renderStats(stats) {
    const unverifiedCount = Number(stats.usedUnverified) || 0;
    const btnTexts = {
        'unverified': `Used & Unverified (${unverifiedCount.toLocaleString()})`,
        'all': `All (${(stats.total || 0).toLocaleString()})`,
        'thumbed': `👎 Thumbed (${(stats.thumbed || 0).toLocaleString()})`,
    };
    for (const [value, text] of Object.entries(btnTexts)) {
        const btn = filterVerifiedGroup.querySelector(`[data-value="${value}"]`);
        if (btn) btn.textContent = text;
    }
}

function renderTable(rows) {
    bankTableBody.innerHTML = rows.map((r) => {
        const preview = csvPreviewUpdates.get(r.key);
        const value = preview ? preview.value : r.value;
        const verified = preview ? preview.verified : r.verified;
        const hasThumbs = r.thumbDown > 0;
        const thumbCellClasses = ['thumb-down-cell'];
        if (hasThumbs) thumbCellClasses.push('has-thumbs');
        if (hasThumbs && isSuper) thumbCellClasses.push('is-clickable');
        return `<tr data-key="${escapeHtml(r.key)}">
            <td class="char-cell ${verified ? 'verified' : 'unverified'}">${escapeHtml(r.key)}</td>
            <td class="value-cell${preview ? ' edited' : ''}">${isSuper && csvVisible && csvPreviewActive
                ? `<input type="text" class="paradigm-input paradigm-compact-input" data-csv-preview-value aria-label="${escapeHtml(`${cfg.valueHeader} for ${r.key}`)}" value="${escapeHtml(value)}">`
                : escapeHtml(value)}</td>
            <td style="text-align:center;">${r.used ? icon('check', { size: 16 }) : ''}</td>
            <td class="${thumbCellClasses.join(' ')}"${hasThumbs && isSuper ? ' title="Click to dismiss"' : ''}>${hasThumbs ? r.thumbDown : ''}</td>
            <td class="updated-cell">${formatDate(r.lastUpdated)}</td>
        </tr>`;
    }).join('');
}

// =====================================================================
// === 4. Pagination + thumb feedback
// =====================================================================

function renderPagination() {
    const totalPages = Math.max(1, Math.ceil(totalCount / perPage));
    const unit = totalCount === 1 ? cfg.unitSingular : cfg.unitPlural;
    pageInfo.textContent = `Page ${currentPage} of ${totalPages} (${totalCount.toLocaleString()} ${unit})`;
    prevPageBtn.disabled = currentPage <= 1;
    nextPageBtn.disabled = currentPage >= totalPages;
}

function updateCsvPreviewStatus() {
    if (saveReturnCountdownTimer !== null) return;
    const count = csvPreviewUpdates.size;
    const hasEmptyValue = [...csvPreviewUpdates.values()].some((edit) => !edit.value.trim());
    saveBar.classList.toggle('hidden', count === 0 || !isSuper);
    saveChangesBtn.disabled = count === 0 || hasEmptyValue;
    pendingCount.textContent = hasEmptyValue ? 'Values cannot be empty' : count ? `${count} pending change${count === 1 ? '' : 's'}` : '';
}

function resetCsvPreview() {
    csvPreviewActive = false;
    csvPreviewUpdates.clear();
    updateCsvPreviewStatus();
    renderTable(currentPageRows);
}

function returnToPreviousPageAfterSave() {
    let seconds = 3;
    saveBar.classList.remove('hidden');
    saveChangesBtn.disabled = true;
    saveChangesBtn.querySelector('.btn-label').textContent = 'Saved';
    const tick = () => {
        pendingCount.textContent = `Saved · Return to previous page in ${seconds}s`;
        saveReturnCountdownTimer = window.setTimeout(() => {
            seconds -= 1;
            if (seconds === 0) {
                window.KidAppNavigation?.requestRefreshAfterHistoryReturn?.();
                window.history.back();
            } else {
                tick();
            }
        }, 1000);
    };
    tick();
}

async function saveCsvChanges() {
    if (!isSuper || csvPreviewUpdates.size === 0 || saveChangesBtn.disabled) return;
    showError('');
    const controls = [csvEditor, csvPreviewBtn, saveChangesBtn, csvClearBtn, csvCopyClearBtn, csvToggleBtn,
        ...bankTableBody.querySelectorAll('[data-csv-preview-value]')];
    controls.forEach((control) => { control.disabled = true; });
    let returningToPreviousPage = false;
    saveChangesBtn.querySelector('.btn-label').textContent = 'Saving…';
    try {
        const updates = [...csvPreviewUpdates].map(([key, edit]) => ({ key, ...edit }));
        const response = await fetch(`${API_BASE}/chinese-bank`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: MODE, updates }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Failed to save CSV changes');
        csvPreviewUpdates.clear();
        await loadPage();
        if (data.pushErrors?.length) {
            alert(buildPushSummary('Saved with sync errors.', data, 'pushed'));
        }
        returnToPreviousPageAfterSave();
        returningToPreviousPage = true;
    } catch (error) {
        showError(error.message || 'Failed to save CSV changes');
    } finally {
        if (!returningToPreviousPage) {
            controls.forEach((control) => { control.disabled = false; });
            saveChangesBtn.querySelector('.btn-label').textContent = 'Save Changes';
            updateCsvPreviewStatus();
        }
    }
}

bankTableBody.addEventListener('click', (event) => {
    if (!isSuper) return;
    const cell = event.target.closest('td.thumb-down-cell.is-clickable');
    const row = cell?.closest('tr');
    if (row) void dismissThumbsForKey(row.dataset.key, cell);
});

bankTableBody.addEventListener('input', (event) => {
    const input = event.target.closest('[data-csv-preview-value]');
    if (!input || !isSuper || !csvPreviewActive || !csvVisible) return;
    const row = input.closest('tr');
    const key = row.dataset.key;
    const original = currentPageRows.find((item) => item.key === key);
    if (!original) return;
    const value = input.value;
    if (value.trim() === original.value && original.verified) {
        csvPreviewUpdates.delete(key);
    } else {
        csvPreviewUpdates.set(key, { value, verified: true });
    }
    row.querySelector('.value-cell').classList.toggle('edited', csvPreviewUpdates.has(key));
    row.querySelector('.char-cell').classList.remove('unverified');
    row.querySelector('.char-cell').classList.add('verified');
    let found = false;
    const lines = csvEditor.value.split('\n').map((line) => {
        if (line.split(',')[0].trim() !== key) return line;
        found = true;
        return `${key},${value}`;
    });
    if (!found) lines.push(`${key},${value}`);
    csvEditor.value = lines.join('\n');
    updateCsvPreviewStatus();
});

async function dismissThumbsForKey(key, cell) {
    const prevText = cell.textContent;
    cell.classList.remove('has-thumbs', 'is-clickable');
    cell.removeAttribute('title');
    cell.textContent = '';
    try {
        const res = await fetch(`${API_BASE}/chinese-bank/dismiss-thumbs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: MODE, keys: [key] }),
        });
        if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            cell.classList.add('has-thumbs', 'is-clickable');
            cell.title = 'Click to dismiss';
            cell.textContent = prevText;
            showError(data.error || `Failed to dismiss (HTTP ${res.status})`);
            return;
        }
        const data = await res.json().catch(() => ({}));
        const errors = Array.isArray(data.errors) ? data.errors : [];
        if (errors.length > 0) {
            cell.classList.add('has-thumbs', 'is-clickable');
            cell.title = 'Click to dismiss';
            cell.textContent = prevText;
            showError(`Failed to dismiss in ${errors.length} kid DB${errors.length !== 1 ? 's' : ''}.`);
        }
    } catch (err) {
        cell.classList.add('has-thumbs', 'is-clickable');
        cell.title = 'Click to dismiss';
        cell.textContent = prevText;
        showError(err.message || 'Failed to dismiss');
    }
}

searchInput.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
        currentPage = 1;
        loadPage();
    }, 300);
});

filterVerifiedGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-value]');
    if (!btn) return;
    filterVerifiedGroup.querySelectorAll('button').forEach((button) => {
        const selected = button === btn;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    filterVerifiedValue = btn.dataset.value;
    currentPage = 1;
    loadPage();
});

prevPageBtn.addEventListener('click', () => {
    if (currentPage > 1) {
        currentPage -= 1;
        loadPage();
    }
});

nextPageBtn.addEventListener('click', () => {
    const totalPages = Math.ceil(totalCount / perPage);
    if (currentPage < totalPages) {
        currentPage += 1;
        loadPage();
    }
});

saveChangesBtn.addEventListener('click', saveCsvChanges);

// =====================================================================
// === 6. Sort updated-th + CSV import (populate + preview)
// =====================================================================

function renderSortUpdatedTh() {
    const arrow = sortUpdated === 'asc' ? '▲' : sortUpdated === 'desc' ? '▼' : '▲▼';
    sortUpdatedTh.innerHTML = `Updated<span class="sort-arrow">${arrow}</span>`;
    sortUpdatedTh.classList.toggle('sort-active', sortUpdated !== '');
}

sortUpdatedTh.addEventListener('click', () => {
    if (sortUpdated === '') sortUpdated = 'desc';
    else if (sortUpdated === 'desc') sortUpdated = 'asc';
    else sortUpdated = '';
    renderSortUpdatedTh();
    currentPage = 1;
    loadPage();
});

refreshUsedBtn.addEventListener('click', async () => {
    showError('');
    refreshUsedBtn.disabled = true;
    refreshUsedBtn.querySelector('.btn-label').textContent = 'Scanning...';
    try {
        const params = new URLSearchParams({ mode: MODE });
        const res = await fetch(`${API_BASE}/chinese-bank/refresh-used?${params}`, { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            showError(data.error || 'Failed to refresh');
            return;
        }
        const lines = [];
        const diff = data.usedCount - data.prevUsedCount;
        lines.push(`Used: ${data.prevUsedCount} → ${data.usedCount} (${diff >= 0 ? '+' : ''}${diff})`);
        if (data.insertedKeys && data.insertedKeys.length > 0) {
            lines.push(`\nNew to bank (inserted): ${data.insertedKeys.join(' ')}`);
        }
        if (data.newlyUsed && data.newlyUsed.length > 0) {
            lines.push(`\nNewly used: ${data.newlyUsed.join(' ')}`);
        }
        if (data.newlyUnused && data.newlyUnused.length > 0) {
            lines.push(`\nNo longer used: ${data.newlyUnused.join(' ')}`);
        }
        if (!data.insertedKeys?.length && !data.newlyUsed?.length && !data.newlyUnused?.length) {
            lines.push('\nNo changes.');
        }
        currentPage = 1;
        await loadPage();
        alert(lines.join(''));
    } catch (err) {
        showError(err.message || 'Failed to refresh');
    } finally {
        refreshUsedBtn.disabled = false;
        refreshUsedBtn.querySelector('.btn-label').textContent = 'Refresh Used';
    }
});

function populateCsv() {
    const lines = currentPageRows.map((r) => {
        const edited = csvPreviewUpdates.get(r.key);
        const value = edited ? edited.value : r.value;
        return `${r.key},${value}`;
    });
    csvEditor.value = lines.join('\n');
}

function applyCsvPreview() {
    if (!isSuper) return;
    resetCsvPreview();
    showError('');
    const lines = csvEditor.value.split('\n').filter((l) => l.trim());
    const originalByKey = {};
    for (const r of currentPageRows) {
        originalByKey[r.key] = r;
    }

    const preview = new Map();
    for (const [index, line] of lines.entries()) {
        const parts = line.split(',');
        if (parts.length < 2) {
            showError(`CSV row ${index + 1}: expected a key and value separated by a comma.`);
            return;
        }
        const key = parts[0].trim();
        const value = parts.slice(1).join(',').trim();
        const orig = originalByKey[key];
        if (!orig || !value) {
            showError(!orig ? `CSV key "${key}" is not on the current page.` : `CSV row ${index + 1}: value cannot be empty.`);
            return;
        }

        const existing = preview.get(key) || {};
        existing.value = value;
        existing.verified = true;
        if (value === orig.value && orig.verified === true) {
            preview.delete(key);
        } else {
            preview.set(key, existing);
        }
    }

    preview.forEach((value, key) => csvPreviewUpdates.set(key, value));
    csvPreviewActive = true;
    renderTable(currentPageRows);
    updateCsvPreviewStatus();
}

const csvEditorSection = document.getElementById('csvEditorSection');

csvToggleBtn.addEventListener('click', () => {
    csvVisible = !csvVisible;
    csvEditorSection.classList.toggle('is-visible', csvVisible);
    csvToggleBtn.querySelector('.btn-label').textContent = csvVisible ? 'Hide CSV' : 'Show CSV';
    if (csvVisible) populateCsv();
    renderTable(currentPageRows);
});

csvCopyClearBtn.addEventListener('click', async () => {
    const text = csvEditor.value;
    if (!text) return;
    const labelEl = csvCopyClearBtn.querySelector('.btn-label');
    const originalLabel = labelEl.textContent;
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
        } else {
            csvEditor.select();
            document.execCommand('copy');
            csvEditor.setSelectionRange(0, 0);
        }
        csvEditor.value = '';
        resetCsvPreview();
        labelEl.textContent = 'Copied';
    } catch (err) {
        showError(err.message || 'Failed to copy');
        return;
    }
    setTimeout(() => { labelEl.textContent = originalLabel; }, 1200);
});

csvEditor.addEventListener('input', resetCsvPreview);

csvPreviewBtn.addEventListener('click', () => {
    applyCsvPreview();
});

csvClearBtn.addEventListener('click', () => {
    resetCsvPreview();
    populateCsv();
});

applyModeChrome();
searchInput.value = INITIAL_SEARCH;
renderSortUpdatedTh();
loadPage();
