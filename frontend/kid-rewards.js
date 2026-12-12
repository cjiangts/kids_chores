const API_BASE = `${window.location.origin}/api`;

const kidRewardAvatarSwitcher = document.getElementById('kidRewardAvatarSwitcher');
const kidRewardsError = document.getElementById('kidRewardsError');
const kidRewardsRaceTitle = document.getElementById('kidRewardsRaceTitle');
const kidRewardsWeekMeta = document.getElementById('kidRewardsWeekMeta');
const kidRewardsDaysLeft = document.getElementById('kidRewardsDaysLeft');
const kidRewardsBalanceRace = document.getElementById('kidRewardsBalanceRace');
const kidRewardsRaceCards = document.getElementById('kidRewardsRaceCards');
const kidPointHistory = document.getElementById('kidPointHistory');
const params = new URLSearchParams(window.location.search);
const requestedKidId = String(params.get('id') || params.get('kidId') || '').trim();
const requestedHistoryDayKey = /^\d{4}-\d{2}-\d{2}$/.test(String(params.get('day') || '')) ? String(params.get('day')) : '';
const requestedHistoryEventId = Number.parseInt(params.get('eventId') || '', 10);

let kids = [];
let selectedKidId = '';
let pointData = { totalPoints: 0, events: [] };
const pointDataByKid = new Map();
const pointHistoryBuffer = window.PointHistoryBuffer.create({ fetchJson });
let pointLoadVersion = 0;
let raceLoadVersion = 0;
let loadedRaceWeek = '';
let selectedHistoryDayKey = '';
let raceLoading = true;
let raceLoadError = false;
const kidRewardsDayNavigation = window.DayNavigation.create('kidRewards', {
    loadPointMarkers(kidId, month) {
        return fetchJson(`${API_BASE}/kids/${encodeURIComponent(kidId)}/points/calendar?month=${month}`);
    },
    onSelect: (day) => selectHistoryDay(day),
});
kidRewardsDayNavigation.showLoading(requestedHistoryDayKey);
const cachedRoster = window.FamilyKidsCache?.read();
if (cachedRoster) {
    kids = cachedRoster;
    selectedKidId = initialKidId();
    renderKids();
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function showMessage(node, text) {
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('hidden', !text);
}

function showError(text) {
    showMessage(kidRewardsError, text || '');
}

async function fetchJson(url, options = {}) {
    const response = await fetch(url, {
        headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        ...options,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(data.error || `Request failed (${response.status})`);
    }
    return data;
}

function selectedFamilyTimezone() {
    const kid = kids.find((item) => String(item?.id || '') === selectedKidId);
    return String(kid?.familyTimezone || '').trim();
}

function parseDate(value) {
    const text = String(value || '').trim();
    return text ? new Date(/(?:z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}Z`) : new Date(Number.NaN);
}

function dayKey(date, timezone) {
    return window.PointHistoryCommon.dateKeyInTimezone(date, timezone);
}

function dateFromKey(key) {
    const [year, month, day] = String(key || '').split('-').map(Number);
    return year && month && day ? new Date(Date.UTC(year, month - 1, day)) : null;
}

function addDays(key, days) {
    const date = dateFromKey(key);
    if (!date) return '';
    date.setUTCDate(date.getUTCDate() + days);
    return dayKey(date, 'UTC');
}

function weekStart(key) {
    return window.PointHistoryCommon.weekStartKey(key);
}

function weekLabel(startKey) {
    const start = dateFromKey(startKey);
    const end = dateFromKey(addDays(startKey, 6));
    if (!start || !end) return '';
    const startText = start.toLocaleDateString([], { timeZone: 'UTC', month: 'short', day: 'numeric' });
    const endText = end.toLocaleDateString([], {
        timeZone: 'UTC',
        month: start.getUTCMonth() === end.getUTCMonth() ? undefined : 'short',
        day: 'numeric',
    });
    return `${startText} - ${endText}`;
}

function relativeWeekLabel(startKey, currentStartKey) {
    const start = dateFromKey(startKey);
    const currentStart = dateFromKey(currentStartKey);
    if (!start || !currentStart) return 'This week';
    const diffWeeks = Math.round((currentStart.getTime() - start.getTime()) / (7 * 24 * 60 * 60 * 1000));
    if (diffWeeks === 0) return 'This week';
    if (diffWeeks === 1) return 'Last week';
    return diffWeeks > 1 ? `-${diffWeeks} weeks` : `+${Math.abs(diffWeeks)} weeks`;
}

function formatPoints(value) { return `${(Number.parseInt(value, 10) || 0).toLocaleString()} pts`; }
function formatSignedPoints(value) { const number = Number.parseInt(value, 10) || 0; return `${number >= 0 ? '+' : ''}${number.toLocaleString()} pts`; }
function formatCompactSignedPoints(value) {
    const number = Number.parseInt(value, 10) || 0;
    if (Math.abs(number) < 1000) return formatSignedPoints(number);
    return `${number >= 0 ? '+' : '-'}${(Math.abs(number) / 1000).toFixed(1).replace(/\.0$/, '')}k`;
}
function formatCompactLostPoints(value) {
    const number = Math.abs(Number.parseInt(value, 10) || 0);
    if (number < 1000) return `-${number.toLocaleString()} pts`;
    return `-${(number / 1000).toFixed(1).replace(/\.0$/, '')}k`;
}
function formatPercent(value) { return `${Math.abs(Math.round(Number(value) || 0))}%`; }
function sameStatValue(a, b) { return Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.0001; }
function racePillClass(theme) { return theme === 'lost' || theme === 'closest' ? 'negative' : 'positive'; }

function balanceAtWeekEnd(points) {
    const [entry] = Object.values(points?.dayRewardBucketTotals || {});
    return Number.parseInt(entry?.totalPoints ?? entry ?? points?.dayClosingBalance, 10) || 0;
}

function periodSummary(events, startKey, endKey, timezone) {
    return (events || []).reduce((summary, event) => {
        const key = dayKey(parseDate(event?.createdAt), timezone);
        if (!key || key < startKey || key >= endKey) return summary;
        const delta = Number.parseInt(event?.pointsDelta, 10) || 0;
        if (delta > 0) summary.earned += delta;
        if (delta < 0 && String(event?.rule?.ruleKind || '') !== 'redeemed_reward') summary.lost += Math.abs(delta);
        return summary;
    }, { earned: 0, lost: 0 });
}

function avatar(kid, crowned = false) {
    const name = String(kid?.name || 'Kid').trim();
    const url = String(kid?.avatarUrl || '').trim();
    const content = url ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(name)}">` : `<span>${escapeHtml(name.charAt(0).toUpperCase())}</span>`;
    return `<span class="kid-rewards-race-avatar">${content}${crowned ? '<b aria-hidden="true">👑</b>' : ''}</span>`;
}

function currentRaceWeekStart(timezone) { return weekStart(dayKey(new Date(), timezone)); }

function weekTimeLeftLabel(now, timezone) {
    const currentKey = dayKey(now, timezone);
    const dayIndex = dateFromKey(currentKey)?.getUTCDay() ?? 1;
    const daysLeft = Math.max(0, 6 - ((dayIndex + 6) % 7));
    if (daysLeft > 0) return `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left`;
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone || undefined, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const elapsedSeconds = ((Number.parseInt(values.hour, 10) || 0) * 3600) + ((Number.parseInt(values.minute, 10) || 0) * 60) + (Number.parseInt(values.second, 10) || 0);
    const hoursLeft = Math.max(0, Math.ceil((86400 - elapsedSeconds) / 3600));
    return `${hoursLeft} ${hoursLeft === 1 ? 'hour' : 'hours'} left`;
}

function rowsForRace(startKey, timezone) {
    const next = addDays(startKey, 7);
    const previous = addDays(startKey, -7);
    return kids.map((kid) => {
        const points = pointDataByKid.get(String(kid.id)) || {};
        const current = periodSummary(points.events, startKey, next, timezone);
        const last = periodSummary(points.events, previous, startKey, timezone);
        const ratio = (now, before) => before <= 0 ? (now > 0 ? 100 : 0) : (now / before) * 100;
        return { kid, total: balanceAtWeekEnd(points), earned: current.earned, lost: current.lost, earnedRatio: ratio(current.earned, last.earned), lostRatio: ratio(current.lost, last.lost) };
    });
}

function renderRaceCard(theme, icon, title, rows, getter, formatter, higherWins = true) {
    const winner = [...rows].sort((a, b) => higherWins ? getter(b) - getter(a) : getter(a) - getter(b))[0];
    const hasWinner = winner && rows.filter((row) => sameStatValue(getter(row), getter(winner))).length === 1;
    return `<article class="kid-rewards-race-card kid-rewards-race-card--${escapeHtml(theme)}"><h3><span class="icon" data-icon="${icon}" data-icon-size="16" aria-hidden="true"></span>${escapeHtml(title)}</h3><div>${rows.map((row) => `<div class="kid-rewards-mini-racer${hasWinner && winner.kid.id === row.kid.id ? ' is-leader' : ''}">${avatar(row.kid, hasWinner && winner.kid.id === row.kid.id)}<span><b>${escapeHtml(row.kid.name)}</b><em class="point-rule-delta paradigm-pill ${racePillClass(theme)}">${escapeHtml(formatter(getter(row)))}</em></span></div>`).join('')}</div></article>`;
}

function balanceRaceScale(rows) {
    const totals = rows.map((row) => Number(row?.total) || 0);
    const minimum = Math.min(...totals);
    const maximum = Math.max(...totals);
    if (minimum >= 0) {
        const scale = Math.max(1, maximum);
        return {
            positionFor: (value) => Math.min(100, Math.max(0, (Number(value) / scale) * 100)),
            zeroPosition: 0,
        };
    }
    if (maximum <= 0) {
        const scale = Math.max(1, Math.abs(minimum));
        return {
            positionFor: (value) => Math.min(100, Math.max(0, 100 - ((Math.abs(Number(value)) / scale) * 100))),
            zeroPosition: 100,
        };
    }
    const negativeMagnitude = Math.abs(minimum);
    const positiveMagnitude = maximum;
    const zeroPosition = (negativeMagnitude / (negativeMagnitude + positiveMagnitude)) * 100;
    return {
        positionFor: (value) => {
            const number = Number(value) || 0;
            if (number < 0) return zeroPosition - ((Math.abs(number) / negativeMagnitude) * zeroPosition);
            return zeroPosition + ((number / positiveMagnitude) * (100 - zeroPosition));
        },
        zeroPosition,
    };
}

function renderBalanceRaceBar(total, scale) {
    const value = Number(total) || 0;
    const zeroPosition = Number(scale?.zeroPosition) || 0;
    const valuePosition = Number(scale?.positionFor?.(value)) || 0;
    const left = value < 0 ? valuePosition : zeroPosition;
    const width = value < 0 ? zeroPosition - valuePosition : valuePosition - zeroPosition;
    const tone = value < 0 ? 'is-negative' : 'is-positive';
    const barStyle = `--zero-position:${zeroPosition.toFixed(2)}%`;
    if (width <= 0) {
        return `<i class="kid-rewards-balance-bar" style="${barStyle}" aria-hidden="true"></i>`;
    }
    return `<i class="kid-rewards-balance-bar" style="${barStyle}" aria-hidden="true"><span class="${tone}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%"></span></i>`;
}

function renderRace() {
    if (!kids.length) return;
    const timezone = selectedFamilyTimezone();
    const currentWeekStart = currentRaceWeekStart(timezone);
    const raceWeekStart = weekStart(selectedHistoryDayKey) || currentWeekStart;
    const isCurrentWeek = raceWeekStart === currentWeekStart;
    kidRewardsRaceTitle.textContent = relativeWeekLabel(raceWeekStart, currentWeekStart);
    kidRewardsWeekMeta.textContent = weekLabel(raceWeekStart);
    kidRewardsDaysLeft.innerHTML = isCurrentWeek
        ? `<span class="icon" data-icon="calendar" data-icon-size="13" data-icon-stroke="2.2" aria-hidden="true"></span><span>${escapeHtml(weekTimeLeftLabel(new Date(), timezone))}</span>`
        : `<span class="icon" data-icon="circle-check" data-icon-size="13" data-icon-stroke="2.2" aria-hidden="true"></span><span>Completed</span>`;
    hydrateIcons(kidRewardsDaysLeft);
    if (raceLoading) {
        kidRewardsBalanceRace.innerHTML = '<div class="kid-rewards-race-loading"><span class="app-spinner" aria-hidden="true"></span><span>Loading race…</span></div>';
        kidRewardsRaceCards.innerHTML = '';
        return;
    }
    if (raceLoadError) {
        kidRewardsBalanceRace.innerHTML = '<div class="point-empty">Couldn’t load this week’s race. Please reload to retry.</div>';
        kidRewardsRaceCards.innerHTML = '';
        return;
    }
    const rows = rowsForRace(raceWeekStart, timezone);
    const sorted = [...rows].sort((a, b) => b.total - a.total);
    const raceScale = balanceRaceScale(sorted);
    const lead = sorted[0] && sorted[1] ? sorted[0].total - sorted[1].total : 0;
    kidRewardsBalanceRace.innerHTML = `<div class="kid-rewards-racer-list">${sorted.map((row, index) => `<div class="kid-rewards-racer-row">${avatar(row.kid, lead > 0 && index === 0)}<div class="kid-rewards-racer-meta"><b>${escapeHtml(row.kid.name)}</b><em class="point-rule-delta paradigm-pill balance">${escapeHtml(formatPoints(row.total))}</em></div>${renderBalanceRaceBar(row.total, raceScale)}</div>`).join('')}</div><div class="kid-rewards-race-lead"><strong>${lead > 0 ? `${escapeHtml(sorted[0].kid.name)} ${isCurrentWeek ? 'leads' : 'wins'}` : 'All tied'}</strong>${lead > 0 && isCurrentWeek ? `<span>by ${escapeHtml(formatPoints(lead))}</span>` : ''}</div>`;
    kidRewardsRaceCards.innerHTML = [renderRaceCard('earned', 'thumbs-up', 'Most earned this week', rows, (row) => row.earned, formatCompactSignedPoints), renderRaceCard('lost', 'thumbs-down', 'Fewest points lost', rows, (row) => row.lost, formatCompactLostPoints, false), renderRaceCard('improved', 'trending-up', 'Earned vs last week', rows, (row) => row.earnedRatio, formatPercent), renderRaceCard('closest', 'trending-down', 'Lost vs last week', rows, (row) => row.lostRatio, formatPercent, false)].join('');
    hydrateIcons(kidRewardsRaceCards);
}

function rememberedKidId() {
    return String(window.KidAppNavigation?.getKidId?.() || '').trim();
}

function isKidUserMode() {
    return window.KidAppNavigation?.getMode?.() === 'kid';
}

function initialKidId() {
    const candidates = [requestedKidId, rememberedKidId()];
    const match = candidates.find((kidId) => kidId && kids.some((kid) => String(kid?.id || '') === kidId));
    return match || String(kids[0]?.id || '');
}

function syncSelectedKidNavigation() {
    if (window.KidAppNavigation && selectedKidId) {
        window.KidAppNavigation.setKidId(selectedKidId);
    }
}

function renderKids() {
    if (!kidRewardAvatarSwitcher) return;
    if (isKidUserMode() || !window.KidAppNavigation?.renderKidAvatarSwitcher) {
        kidRewardAvatarSwitcher.innerHTML = '';
        kidRewardAvatarSwitcher.classList.add('hidden');
        return;
    }
    window.KidAppNavigation.renderKidAvatarSwitcher(kidRewardAvatarSwitcher, kids, {
        selectedKidId,
        onSelect: async (kidId) => {
            if (!kidId || kidId === selectedKidId) return;
            selectedKidId = kidId;
            syncSelectedKidNavigation();
            if (!selectedHistoryDayKey) {
                renderKids();
                return;
            }
            showError('');
            try {
                if (await loadPointsForSelectedKid()) render();
            } catch (error) {
                showError(error.message || 'Failed to load rewards.');
            }
        },
    });
}

function renderHistory() {
    kidRewardsDayNavigation.setKid({ id: selectedKidId });
    selectedHistoryDayKey = window.PointHistoryCommon.render(kidPointHistory, {
        selectedKidId,
        events: window.PointHistoryCommon.eventsWithBalance(pointData),
        selectedDayKey: selectedHistoryDayKey,
        familyTimezone: selectedFamilyTimezone(),
        showDelete: false,
        showRowActions: false,
        showBalance: true,
        highlightEventId: requestedHistoryEventId,
        mode: 'all',
        sortOrder: 'asc',
        emptyDay: 'No point activity for this day.',
    });
    if (selectedHistoryDayKey && selectedKidId) {
        kidRewardsDayNavigation.update(selectedHistoryDayKey, dayKey(new Date(), selectedFamilyTimezone()));
    }
}

function render() {
    renderKids();
    renderHistory();
    renderRace();
    hydrateIcons(document);
}


async function loadPointsForSelectedKid() {
    if (!selectedKidId) {
        pointData = { totalPoints: 0, events: [] };
        return;
    }
    const day = selectedHistoryDayKey || dayKey(new Date(), selectedFamilyTimezone());
    const kidId = selectedKidId;
    const version = ++pointLoadVersion;
    const data = await pointHistoryBuffer.loadDay(kidId, day, selectedFamilyTimezone());
    if (version !== pointLoadVersion || kidId !== selectedKidId || day !== selectedHistoryDayKey) return false;
    pointData = data;
    window.KidAppNavigation?.cacheKidAvatarPointData?.(selectedKidId, pointData);
    return true;
}

async function selectHistoryDay(day, { updateUrl = true } = {}) {
    const timezone = selectedFamilyTimezone();
    const today = dayKey(new Date(), timezone);
    if (!selectedKidId || !day || day > today) return;
    const kidId = selectedKidId;
    selectedHistoryDayKey = day;
    raceLoadVersion++;
    kidRewardsDayNavigation.close();
    kidRewardsDayNavigation.update(day, today);
    showError('');
    if (!pointHistoryBuffer.hasDay(kidId, day, timezone)) {
        kidPointHistory.innerHTML = '<div class="point-empty" role="status">Loading activity…</div>';
    }
    kidPointHistory.setAttribute('aria-busy', 'true');
    const version = pointLoadVersion + 1;
    try {
        if (!await loadPointsForSelectedKid()) return;
        renderHistory();
        void loadRacePoints();
        if (updateUrl) {
            const url = new URL(window.location.href);
            url.searchParams.set('id', kidId);
            url.searchParams.delete('kidId');
            if (day === today) url.searchParams.delete('day');
            else url.searchParams.set('day', day);
            url.searchParams.delete('eventId');
            window.history.pushState(null, '', url);
        }
    } catch (error) {
        if (version === pointLoadVersion && day === selectedHistoryDayKey && kidId === selectedKidId) {
            kidPointHistory.innerHTML = '';
            showError(error.message || 'Failed to load points.');
        }
    } finally {
        if (version === pointLoadVersion && day === selectedHistoryDayKey && kidId === selectedKidId) kidPointHistory.setAttribute('aria-busy', 'false');
    }
}

window.addEventListener('popstate', () => {
    const params = new URLSearchParams(window.location.search);
    const kidId = params.get('id') || params.get('kidId');
    if (kids.some((kid) => String(kid.id) === kidId)) {
        selectedKidId = kidId;
        syncSelectedKidNavigation();
        renderKids();
    }
    void selectHistoryDay(params.get('day') || dayKey(new Date(), selectedFamilyTimezone()), { updateUrl: false });
});

async function loadRacePoints() {
    const week = weekStart(selectedHistoryDayKey);
    const version = ++raceLoadVersion;
    if (week === loadedRaceWeek) {
        raceLoading = false;
        raceLoadError = false;
        renderRace();
        return;
    }
    const day = selectedHistoryDayKey;
    const timezone = selectedFamilyTimezone();
    raceLoading = !kids.every((kid) => pointHistoryBuffer.hasWeek(String(kid.id), day, timezone));
    if (raceLoading) renderRace();
    try {
        const entries = await Promise.all(kids.map(async (kid) => [
            String(kid.id),
            await pointHistoryBuffer.loadWeek(String(kid.id), day, timezone),
        ]));
        if (version !== raceLoadVersion) return;
        entries.forEach(([kidId, data]) => {
            pointDataByKid.set(kidId, data);
            window.KidAppNavigation?.cacheKidAvatarPointData?.(kidId, data);
        });
        loadedRaceWeek = week;
        raceLoadError = false;
    } catch (error) {
        if (version !== raceLoadVersion) return;
        raceLoadError = true;
    } finally {
        if (version === raceLoadVersion) {
            raceLoading = false;
            renderRace();
        }
    }
}

async function loadInitialData() {
    await window.AppRuntime.ready;
    if (window.AppRuntime.blocked) return;
    showError('');
    const kidsData = await window.FamilyKidsCache.load(fetchJson);
    kids = Array.isArray(kidsData) ? kidsData : [];
    selectedKidId = kids.some((kid) => String(kid.id) === selectedKidId) ? selectedKidId : initialKidId();
    syncSelectedKidNavigation();
    selectedHistoryDayKey = requestedHistoryDayKey || dayKey(new Date(), selectedFamilyTimezone());
    if (selectedKidId && selectedHistoryDayKey) {
        kidRewardsDayNavigation.setKid({ id: selectedKidId });
        kidRewardsDayNavigation.update(selectedHistoryDayKey, dayKey(new Date(), selectedFamilyTimezone()));
    }
    await loadPointsForSelectedKid();
    render();
    loadRacePoints();
    if (requestedHistoryEventId > 0) {
        window.requestAnimationFrame(() => {
            kidPointHistory.querySelector(`[data-event-id="${requestedHistoryEventId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
    }
}

loadInitialData().catch((error) => {
    showError(error.message || 'Failed to load rewards.');
});
