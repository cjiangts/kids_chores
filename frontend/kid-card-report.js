/*
 * kid-card-report.js — single-card history page
 *
 * Layout:
 *   1. DOM refs + module constants + DOMContentLoaded bootstrap
 *   2. Report data fetch
 *   3. Hero block (card header + stats card)
 *   4. Trend chart + period selector
 *   5. History list rendering
 *   6. Scroll-to-target + attempt classifiers
 *   7. Attempt prompt / answer / logged-choice accessors
 *   8. Formatting helpers (response time, date, type label)
 *   9. Error display
 */

// =====================================================================
// === 1. DOM refs + module constants + DOMContentLoaded bootstrap
// =====================================================================

const API_BASE = `${window.location.origin}/api`;

const params = new URLSearchParams(window.location.search);
const kidId = params.get('id');
const cardId = params.get('cardId');
const from = params.get('from');
const categoryKey = window.DeckCategoryCommon.normalizeCategoryKey(params.get('categoryKey'));
const hashResultMatch = String(window.location.hash || '').match(/^#result-(\d+)$/);
const targetResultId = Number.parseInt(
    params.get('resultId')
    || (hashResultMatch ? hashResultMatch[1] : ''),
    10
);
const BEHAVIOR_TYPE_I = 'type_i';
const BEHAVIOR_TYPE_II = 'type_ii';
const BEHAVIOR_TYPE_III = 'type_iii';
const BEHAVIOR_TYPE_IV = 'type_iv';

const pageTitle = document.getElementById('pageTitle');
const errorMessage = document.getElementById('errorMessage');
const cardReportHero = document.getElementById('cardReportHero');
const trendChart = document.getElementById('trendChart');
const trendLegend = document.getElementById('trendLegend');
const trendZoomResetBtn = document.getElementById('trendZoomResetBtn');
const trendFootnote = document.getElementById('trendFootnote');
const historyList = document.getElementById('historyList');
const historyFilterBtns = document.getElementById('historyFilterBtns');
let currentTrendAttempts = [];
let currentQueuePreview = null;
let currentHistoryAttempts = [];
let currentTrendZoomRange = null;
let historyErrorsOnly = true;
let reportTimezone = '';
let currentKidName = '';
let currentCardFront = '';
let currentCardBack = '';
let currentDeckName = '';

document.addEventListener('DOMContentLoaded', async () => {
    if (!kidId || !cardId) {
        window.location.href = '/admin.html';
        return;
    }

    await loadCardReport();
});

historyFilterBtns?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-history-filter]');
    if (!button || !historyFilterBtns.contains(button)) return;
    historyErrorsOnly = button.dataset.historyFilter === 'errors';
    historyFilterBtns.querySelectorAll('[data-history-filter]').forEach((item) => {
        const active = item === button;
        item.classList.toggle('active', active);
        item.setAttribute('aria-pressed', String(active));
    });
    renderHistory(currentHistoryAttempts);
});

trendZoomResetBtn?.addEventListener('click', () => {
    currentTrendZoomRange = null;
    renderTrend(currentTrendAttempts, currentQueuePreview);
});

// =====================================================================
// === 2. Report data fetch
// =====================================================================

async function loadCardReport() {
    try {
        showError('');
        await loadReportTimezone();
        const reportParams = new URLSearchParams();
        if (categoryKey) {
            reportParams.set('categoryKey', categoryKey);
        }
        const reportQuery = reportParams.toString();
        const response = await fetch(
            `${API_BASE}/kids/${kidId}/report/cards/${cardId}${reportQuery ? `?${reportQuery}` : ''}`
        );
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();
        const kidName = String(data.kid?.name || '').trim();
        const card = data.card || {};
        const attempts = Array.isArray(data.attempts) ? data.attempts : [];
        currentKidName = String(kidName || '').trim();
        currentCardFront = String(card.front || '').trim();
        currentCardBack = String(card.back || '').trim();
        currentDeckName = String(card.deck_name || '').trim();
        const targetAttempt = Number.isFinite(targetResultId) && targetResultId > 0
            ? attempts.find((item) => Number(item?.result_id) === targetResultId)
            : null;
        historyErrorsOnly = !attempts.some(isType3Attempt)
            && !(targetAttempt && resolveCorrectness(targetAttempt) === 'right');
        historyFilterBtns?.querySelectorAll('[data-history-filter]').forEach((button) => {
            const active = (button.dataset.historyFilter === 'errors') === historyErrorsOnly;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        });

        window.PracticeUiCommon?.applyKidPageTitle({
            titleEl: pageTitle?.closest('h1'),
            iconEl: pageTitle?.closest('h1')?.querySelector('.page-title-icon'),
            labelEl: pageTitle,
            kid: data.kid,
            label: 'Card History',
        });
        document.title = `${kidName || 'Kid'} - Card History - The Mommy App`;

        currentQueuePreview = data.queue_preview || null;
        renderHero(card, attempts, currentQueuePreview);
        renderTrend(attempts, currentQueuePreview);
        renderHistory(attempts);
        scrollToTargetAttempt();
        if (window.hydrateIcons) window.hydrateIcons(document);
    } catch (error) {
        console.error('Error loading card report:', error);
        showError('Failed to load card report.');
        document.title = 'Card History - The Mommy App';
    }
}

async function loadReportTimezone() {
    const response = await fetch(`${API_BASE}/parent-settings/timezone`);
    if (!response.ok) {
        throw new Error(`Timezone request failed (${response.status})`);
    }
    const data = await response.json().catch(() => ({}));
    const tz = String(data.familyTimezone || '').trim();
    if (!tz) {
        throw new Error('familyTimezone missing from timezone response');
    }
    reportTimezone = tz;
}

// =====================================================================
// === 3. Hero block (card header + stats card)
// =====================================================================

function renderHero(card, attempts, queuePreview) {
    if (!cardReportHero) return;

    const subjectName = resolveSubjectDisplayName(attempts);
    const manageCategoryKey = categoryKey || window.DeckCategoryCommon.normalizeCategoryKey(
        attempts.at(-1)?.session_type
    );
    const cardLabel = getCardDisplayLabel(card?.front, card?.back)
        || `#${card?.id || cardId}`;
    const labelText = String(cardLabel || '');
    const hasType3Attempts = attempts.some(isType3Attempt);
    const heroLabelHtml = hasType3Attempts
        ? renderReadingCardHero(card, labelText)
        : `<span class="${getCardReportHeroLabelClasses(labelText)}">${window.ChineseStrokes.renderText(labelText)}</span>`;
    const heroReadingClass = hasType3Attempts ? ' card-report-hero-icon--reading' : '';
    const chineseBankMode = getChineseBankMode(card?.chinese_back_content);
    const heroIconHtml = !isKidMode() && chineseBankMode && labelText
        ? `<a class="card-report-hero-icon card-report-hero-icon-link${heroReadingClass}" href="${escapeHtml(buildChineseBankUrl(chineseBankMode, labelText))}" aria-label="Search Chinese Bank for ${escapeHtml(labelText)}">
                ${heroLabelHtml}
            </a>`
        : `<div class="card-report-hero-icon${heroReadingClass}">
                ${heroLabelHtml}
            </div>`;

    const counts = { right: 0, fixed: 0, wrong: 0 };
    attempts.forEach((item) => {
        const correctness = resolveCorrectness(item);
        if (Object.prototype.hasOwnProperty.call(counts, correctness)) {
            counts[correctness] += 1;
        }
    });

    const sourceDeckLabel = hasType3Attempts
        ? window.ReadingReportCommon.sourceLabelParts(card?.deck_tags).join(' · ')
        : formatSourceDeckLabel(currentDeckName);
    const metaBits = [];
    if (subjectName) {
        const subjectIcon = window.icon ? window.icon('book-open', { size: 12, strokeWidth: 2.4 }) : '';
        metaBits.push(`<span class="report-hero-meta-item"><span class="report-hero-meta-icon">${subjectIcon}</span><span class="report-hero-meta-value">${escapeHtml(subjectName)}</span></span>`);
    }
    if (sourceDeckLabel) {
        const deckIcon = window.icon ? window.icon('layers', { size: 12, strokeWidth: 2.4 }) : '';
        metaBits.push(`<span class="report-hero-meta-item"><span class="report-hero-meta-icon">${deckIcon}</span><span class="report-hero-meta-value">${escapeHtml(sourceDeckLabel)}</span></span>`);
    }
    const addedDate = formatHeroDate(card?.created_at);
    if (addedDate) {
        const calendarIcon = window.icon ? window.icon('calendar', { size: 12, strokeWidth: 2.4 }) : '';
        metaBits.push(`<span class="report-hero-meta-item"><span class="report-hero-meta-icon">${calendarIcon}</span><span class="report-hero-meta-value">Added ${escapeHtml(addedDate)}</span></span>`);
    }
    const lastPracticeAgo = formatDaysAgo(attempts.at(-1)?.timestamp);
    if (lastPracticeAgo) {
        const historyIcon = window.icon ? window.icon('history', { size: 12, strokeWidth: 2.4 }) : '';
        metaBits.push(`<span class="report-hero-meta-item"><span class="report-hero-meta-icon">${historyIcon}</span><span class="report-hero-meta-value">${escapeHtml(lastPracticeAgo)}</span></span>`);
    }
    const rawSpeedPercentile = queuePreview?.speed_percentile;
    const speedPercentile = rawSpeedPercentile === null || rawSpeedPercentile === undefined
        ? NaN
        : Number(rawSpeedPercentile);
    if (Number.isFinite(speedPercentile)) {
        const speedIcon = window.icon ? window.icon('clock', { size: 12, strokeWidth: 2.4 }) : '';
        const queueResponseTime = formatQueueResponseTime(queuePreview?.queue_response_time_ms);
        const speedText = `${queueResponseTime ? `${queueResponseTime} · ` : ''}p${speedPercentile}`;
        metaBits.push(`<span class="report-hero-meta-item"><span class="report-hero-meta-icon">${speedIcon}</span><span class="report-hero-meta-value">${escapeHtml(speedText)}</span></span>`);
    }
    const queueRank = Number(queuePreview?.queue_rank);
    const queueTotal = Number(queuePreview?.queue_total);
    if (Number.isInteger(queueRank) && queueRank > 0 && Number.isInteger(queueTotal) && queueTotal > 0) {
        const queueIcon = window.icon ? window.icon('list-ordered', { size: 12, strokeWidth: 2.4 }) : '';
        metaBits.push(`<span class="report-hero-meta-item"><span class="report-hero-meta-icon">${queueIcon}</span><span class="report-hero-meta-value">${escapeHtml(`${queueRank} / ${queueTotal}`)}</span></span>`);
    }
    if (typeof queuePreview?.in_next_session === 'boolean') {
        const statusIcon = window.icon
            ? window.icon(queuePreview.in_next_session ? 'circle-check' : 'circle-x', { size: 12, strokeWidth: 2.4 })
            : '';
        const statusText = queuePreview.in_next_session ? 'In next session' : 'Not in next session';
        metaBits.push(`<span class="report-hero-meta-item"><span class="report-hero-meta-icon">${statusIcon}</span><span class="report-hero-meta-value">${statusText}</span></span>`);
    }
    metaBits.push(...buildCardReportStatMetaItems(counts));
    const metaHtml = metaBits.length
        ? `<div class="report-hero-meta">${metaBits.join('')}</div>`
        : '';
    const manageCardsHtml = !isKidMode() && manageCategoryKey
        ? `<a class="card-report-manage-link" href="${escapeHtml(buildCardManageHref(manageCategoryKey))}" aria-label="Manage ${escapeHtml(subjectName || 'subject')} cards" title="Manage cards">
                ${window.DeckCategoryCommon.renderCategorySubjectIcon(manageCategoryKey, { size: 36 })}
           </a>`
        : '';
    cardReportHero.innerHTML = `
        <div class="card-report-hero">
            ${heroIconHtml}
            <div class="card-report-hero-content">
                <div class="report-hero-meta-row">
                    ${metaHtml}
                </div>
            </div>
            ${manageCardsHtml}
        </div>
    `;
}

function renderReadingCardHero(card, title) {
    const { label, value } = window.ReadingReportCommon.splitPageReference(card?.back);
    return `<span class="card-report-reading-page-label">${escapeHtml(label)}</span>
        <span class="card-report-reading-page-value">${escapeHtml(value)}</span>
        <span class="card-report-reading-title">${escapeHtml(title)}</span>`;
}

function buildCardManageHref(manageCategoryKey) {
    const query = new URLSearchParams({ categoryKey: manageCategoryKey });
    if (kidId) query.set('id', kidId);
    return `/kid-card-manage.html?${query.toString()}`;
}

function getCardReportHeroLabelClasses(labelText) {
    const len = [...String(labelText || '')].length;
    let sizeClass = 'size-xl';
    if (len > 12) sizeClass = 'size-sm';
    else if (len > 6) sizeClass = 'size-md';
    else if (len > 2) sizeClass = 'size-lg';
    const classes = ['card-report-hero-icon-text', sizeClass];
    if (isChineseLikeText(labelText)) classes.push('chinese-specific');
    return classes.join(' ');
}

function getChineseBankMode(value) {
    const mode = String(value || '').trim().toLowerCase();
    return mode === 'pinyin' || mode === 'english' ? mode : '';
}

function buildChineseBankUrl(mode, search) {
    const query = new URLSearchParams({ mode, search });
    return `/chinese-bank.html?${query.toString()}`;
}

function buildCardReportStatMetaItems(counts) {
    const rightCount = safeNum(counts?.right);
    const wrongCount = safeNum(counts?.fixed) + safeNum(counts?.wrong);
    return [
        buildCardReportStatMetaItem({
            tone: 'right',
            iconName: 'check',
            value: rightCount,
            label: 'Right',
        }),
        buildCardReportStatMetaItem({
            tone: 'wrong',
            iconName: 'x',
            value: wrongCount,
            label: 'Wrong or fixed',
        }),
    ];
}

function buildCardReportStatMetaItem({ tone, iconName, value, label }) {
    const iconHtml = window.icon ? window.icon(iconName, { size: 12, strokeWidth: 2.6, className: '' }) : '';
    const count = safeNum(value);
    return `
        <span class="report-hero-meta-item card-report-meta-stat card-report-meta-${tone}" aria-label="${escapeHtml(label)} ${count}">
            <span class="report-hero-meta-icon">${iconHtml}</span>
            <span class="report-hero-meta-value"><span class="card-report-meta-number">${count}</span></span>
        </span>
    `;
}

function resolveSubjectDisplayName(attempts) {
    for (const item of attempts || []) {
        const name = String(item?.session_category_display_name || '').trim();
        if (name) {
            return name;
        }
    }
    const key = String(categoryKey || '').trim();
    if (!key) {
        return '';
    }
    return key.charAt(0).toUpperCase() + key.slice(1);
}

// =====================================================================
// === 4. Trend chart + period selector
// =====================================================================

function renderTrend(attempts, queuePreview = currentQueuePreview) {
    currentTrendAttempts = Array.isArray(attempts) ? attempts.filter((item) => item.delivery_mode !== 'sheet') : [];
    if (trendLegend) trendLegend.innerHTML = '';
    if (trendFootnote) trendFootnote.textContent = '';
    if (!currentTrendAttempts.length) {
        trendChart.innerHTML = `<div class="chart-empty">No timed attempts yet for this card.</div>`;
        return;
    }

    const queueIncludedResultIds = new Set(
        (queuePreview?.queue_included_result_ids || []).map((value) => Number(value))
    );
    const queueExcludedResultIds = new Set(
        (queuePreview?.queue_excluded_result_ids || []).map((value) => Number(value))
    );
    const nowDate = new Date();
    const allItems = currentTrendAttempts.map((item, index) => {
        const ts = item.session_completed_at || item.session_started_at || item.timestamp;
        const dt = parseUtcTimestamp(ts);
        const daysAgo = Number.isNaN(dt.getTime())
            ? 0
            : Math.max(0, calendarDayDiff(nowDate, dt, reportTimezone));
        const ms = getAttemptDisplayResponseMs(item);
        return {
            index,
            resultId: Number(item?.result_id),
            ts,
            ms,
            daysAgo,
            correctness: resolveCorrectness(item),
        };
    });

    const fullSpanDays = Math.max(7, ...allItems.map((it) => it.daysAgo));
    const allQueueItems = allItems.filter((item) => (
        queueIncludedResultIds.has(item.resultId) || queueExcludedResultIds.has(item.resultId)
    ));
    const zoomRange = normalizeTrendZoomRange(currentTrendZoomRange, fullSpanDays);
    currentTrendZoomRange = zoomRange;
    if (trendZoomResetBtn) trendZoomResetBtn.hidden = !zoomRange;
    const items = zoomRange
        ? allItems.filter((it) => it.daysAgo >= zoomRange.newerDays && it.daysAgo <= zoomRange.olderDays)
        : allItems;

    if (!items.length) {
        trendChart.innerHTML = `<div class="chart-empty">No attempts in this period.</div>`;
        return;
    }

    const maxMs = Math.max(...items.map((it) => it.ms), 1);
    const useMinutesUnit = maxMs >= 60000;
    items.forEach((it) => {
        it.title = `#${it.index + 1} · ${formatResponseTime(it.ms)} · ${formatDateTime(it.ts)}`;
    });

    const newerDays = zoomRange ? zoomRange.newerDays : 0;
    const olderDays = zoomRange ? zoomRange.olderDays : fullSpanDays;
    const visibleSpanDays = Math.max(1, olderDays - newerDays);
    const stepMs = pickTrendTimeStepMs(maxMs);
    const yMax = Math.max(stepMs, Math.ceil(maxMs / stepMs) * stepMs);
    const yTicks = [];
    for (let v = 0; v <= yMax + 0.5; v += stepMs) yTicks.push(v);

    const MAX_OFFSET_PX = 180;
    const TOP_PADDING_PX = 14;
    items.forEach((it) => {
        it.xPct = ((olderDays - it.daysAgo) / visibleSpanDays) * 100;
        it.bottomPx = (it.ms / yMax) * MAX_OFFSET_PX;
    });

    const sorted = [...items].sort((a, b) => a.bottomPx - b.bottomPx || a.index - b.index);
    const stageHeight = MAX_OFFSET_PX + TOP_PADDING_PX;

    const queueResponseMs = Number(queuePreview?.queue_response_time_ms);
    const visibleQueueItems = items.filter((item) => (
        queueIncludedResultIds.has(item.resultId) || queueExcludedResultIds.has(item.resultId)
    ));
    const showQueueSummaryMarker = Number.isFinite(queueResponseMs)
        && queueResponseMs > 0
        && queueResponseMs <= yMax
        && newerDays <= 0.5
        && visibleQueueItems.length > 0;
    const queueSummaryMarkerHtml = showQueueSummaryMarker
        ? `<div class="trend-queue-summary-marker" style="bottom:${((queueResponseMs / yMax) * MAX_OFFSET_PX).toFixed(1)}px;" title="Queue ${escapeHtml(formatQueueResponseTime(queueResponseMs))}"></div>`
        : '';

    const markerHtml = sorted.map((it) => {
        const queueState = queueIncludedResultIds.has(it.resultId)
            ? ' queue-included'
            : (queueExcludedResultIds.has(it.resultId) ? ' queue-excluded' : '');
        const queueTitle = queueState === ' queue-included'
            ? ' · used for queue time'
            : (queueState === ' queue-excluded' ? ' · excluded from queue time' : '');
        return `<div class="trend-marker ${it.correctness}${queueState}" style="left:${it.xPct.toFixed(2)}%; bottom:${it.bottomPx.toFixed(1)}px;" title="${escapeHtml(`${it.title}${queueTitle}`)}"></div>`;
    }).join('');

    const chronoItems = [...items].sort((a, b) => {
        const at = parseUtcTimestamp(a.ts).getTime() || 0;
        const bt = parseUtcTimestamp(b.ts).getTime() || 0;
        return at - bt;
    });
    let avgSum = 0;
    let avgCount = 0;
    const avgPoints = chronoItems.map((it) => {
        const isCorrect = it.correctness === 'right';
        if (isCorrect && it.ms > 0) {
            avgSum += it.ms;
            avgCount += 1;
        }
        if (avgCount === 0) return null;
        const avg = avgSum / avgCount;
        const x = it.xPct;
        const y = stageHeight - (avg / yMax) * MAX_OFFSET_PX;
        return { x, y };
    }).filter((p) => p !== null);
    if (avgPoints.length && avgPoints[avgPoints.length - 1].x < 100) {
        const last = avgPoints[avgPoints.length - 1];
        avgPoints.push({ x: 100, y: last.y });
    }
    const avgPathPoints = avgPoints.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(1)}`).join(' ');
    const showAvgLine = avgPoints.length >= 2;
    const avgLineHtml = showAvgLine
        ? `<svg preserveAspectRatio="none" viewBox="0 0 100 ${stageHeight}" style="position:absolute; inset:0; width:100%; height:100%; pointer-events:none;">
            <polyline points="${avgPathPoints}" fill="none" stroke="#5b6acf" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" opacity="0.85" />
           </svg>`
        : '';
    const finalAvgMs = avgCount ? avgSum / avgCount : 0;
    const finalAvgLabel = avgCount ? formatTrendResponseTime(finalAvgMs, useMinutesUnit) : '';

    const tickSegments = 6;
    const oldestQueueAttemptDays = allQueueItems.length
        ? Math.max(...allQueueItems.map((item) => item.daysAgo))
        : 0;
    const queueZoomPaddingDays = Math.max(1, oldestQueueAttemptDays * 0.08);
    const queueZoomOlderDays = Math.min(fullSpanDays, oldestQueueAttemptDays + queueZoomPaddingDays);
    const canZoomToQueue = !zoomRange
        && allQueueItems.length > 0
        && queueZoomOlderDays < fullSpanDays - 0.5;
    const queueZoomButtonHtml = canZoomToQueue
        ? `<button type="button" class="trend-queue-zoom-button" data-trend-zoom-older-days="${queueZoomOlderDays.toFixed(3)}" data-trend-zoom-newer-days="0" aria-label="Zoom to queue attempts" title="Zoom to queue attempts"></button>`
        : '';
    const gridVHtml = Array.from({ length: tickSegments + 1 }, (_, i) => {
        const pct = (i / tickSegments) * 100;
        return `<div class="trend-grid-line-v" style="left:${pct}%"></div>`;
    }).join('');
    const gridHHtml = yTicks.slice(1).map((v) => {
        const posPx = (v / yMax) * MAX_OFFSET_PX;
        return `<div class="trend-grid-line-h" style="bottom:${posPx.toFixed(1)}px;"></div>`;
    }).join('');
    const yLabelHtml = yTicks.map((v) => {
        const posPx = (v / yMax) * MAX_OFFSET_PX;
        return `<div class="trend-yaxis-label" style="bottom:${posPx.toFixed(1)}px;">${escapeHtml(formatTrendResponseTime(v, useMinutesUnit))}</div>`;
    }).join('');
    const tickLabelHtml = Array.from({ length: tickSegments + 1 }, (_, i) => {
        const pct = (i / tickSegments) * 100;
        const dayValue = Math.round(olderDays - (visibleSpanDays * i / tickSegments));
        const isToday = i === tickSegments && newerDays <= 0.5;
        let label;
        if (isToday) {
            label = 'today';
        } else if (i === 0) {
            label = `${dayValue}d ago`;
        } else {
            label = `${dayValue}d`;
        }
        return `<div class="trend-numberline-tick-label${isToday ? ' is-today' : ''}" style="left:${pct}%">${escapeHtml(label)}</div>`;
    }).join('');

    const presentCorrectness = new Set(items.map((it) => it.correctness));
    const legendOrder = [
        ['right', 'Right'],
        ['half', 'Half'],
        ['fixed', 'Fixed'],
        ['wrong', 'Wrong'],
        ['pending', 'Ungraded'],
    ];
    const legendParts = legendOrder
        .filter(([key]) => presentCorrectness.has(key))
        .map(([key, label]) => `<span><span class="trend-legend-dot ${key}"></span>${label}</span>`);
    if (showAvgLine) {
        legendParts.push(`<span><span class="trend-legend-line"></span>Avg <span style="color: #5b6acf;">${escapeHtml(finalAvgLabel)}</span></span>`);
    }
    const queueIncludedCount = queueIncludedResultIds.size;
    const queueExcludedCount = queueExcludedResultIds.size;
    const queueCandidateCount = queueIncludedCount + queueExcludedCount;
    const queueResponseTime = formatQueueResponseTime(queuePreview?.queue_response_time_ms);
    if (queueCandidateCount > 0 && queueResponseTime) {
        legendParts.push(`<span><span class="trend-legend-queue-summary"></span>Queue <span class="trend-legend-queue-value">${escapeHtml(queueResponseTime)}</span></span>`);
        legendParts.push(`<span><span class="trend-legend-queue queue-included"></span>${queueIncludedCount} used</span>`);
        if (queueExcludedCount > 0) {
            legendParts.push(`<span><span class="trend-legend-queue queue-excluded"></span>${queueExcludedCount} excluded</span>`);
        }
    }
    if (trendLegend) {
        trendLegend.innerHTML = legendParts.join('');
    }
    if (trendFootnote) {
        trendFootnote.textContent = queueCandidateCount > 0
            ? `Avg uses all fully-correct attempts. Queue uses ${queueIncludedCount} of the latest ${queueCandidateCount}${queueExcludedCount ? `; ${queueExcludedCount} slowest excluded` : ''}.`
            : 'Avg includes only fully-correct (green) attempts.';
    }

    trendChart.innerHTML = `
        <div class="trend-numberline">
            <div class="trend-numberline-stage">
                <div class="trend-yaxis-col" style="height:${stageHeight}px;">
                    ${yLabelHtml}
                </div>
                <div class="trend-plot-col">
                    <div class="trend-numberline-arrows" style="height:${stageHeight}px;">
                        <div class="trend-grid">${gridHHtml}${gridVHtml}</div>
                        ${avgLineHtml}
                        ${queueSummaryMarkerHtml}
                        ${markerHtml}
                        ${queueZoomButtonHtml}
                    </div>
                    <div class="trend-numberline-axis"></div>
                    <div class="trend-numberline-tick-labels">${tickLabelHtml}</div>
                </div>
            </div>
    </div>`;
    trendChart.querySelectorAll('[data-trend-zoom-older-days]').forEach((button) => {
        button.addEventListener('click', () => {
            currentTrendZoomRange = {
                olderDays: Number(button.dataset.trendZoomOlderDays),
                newerDays: Number(button.dataset.trendZoomNewerDays),
            };
            renderTrend(currentTrendAttempts, currentQueuePreview);
        });
    });
}

function normalizeTrendZoomRange(range, fullSpanDays) {
    const olderDays = Number(range?.olderDays);
    const newerDays = Number(range?.newerDays);
    if (!Number.isFinite(olderDays) || !Number.isFinite(newerDays)) return null;
    const older = Math.min(fullSpanDays, Math.max(0, olderDays));
    const newer = Math.min(older, Math.max(0, newerDays));
    return older - newer > 0.25 ? { olderDays: older, newerDays: newer } : null;
}

function pickTrendTimeStepMs(maxMs) {
    const targetTicks = 4;
    const rough = Math.max(1, maxMs) / targetTicks;
    const candidates = [
        500, 1000, 2000, 2500, 5000, 10000, 15000, 20000, 30000,
        60000, 120000, 180000, 300000, 600000, 1200000,
    ];
    for (const c of candidates) {
        if (c >= rough) return c;
    }
    return Math.ceil(rough / 60000) * 60000;
}

function formatTrendResponseTime(ms, useMinutesUnit) {
    const rawMs = Math.max(0, Number(ms) || 0);
    if (useMinutesUnit) {
        const totalSeconds = Math.round(rawMs / 1000);
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }
    return `${(rawMs / 1000).toFixed(1)}s`;
}

// =====================================================================
// === 5. History list rendering
// =====================================================================

function formatHistoryElapsedSeconds(ms) {
    if (ms == null) return '—';
    const seconds = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
    return `${seconds}s`;
}

function renderCompactHistoryAttempt({ itemOpen, itemClose, correctness, daysAgoLabel, rawMs, pillsHtml, isLink, queueState }) {
    const historyIcon = window.icon ? window.icon('history', { size: 13, strokeWidth: 2.4 }) : '';
    const clockIcon = window.icon ? window.icon('clock', { size: 13, strokeWidth: 2.4 }) : '';
    const queueClass = queueState ? ` queue-${queueState}` : '';
    return `
        ${itemOpen}
            <div class="history-attempt-row">
                <span class="history-result-dot tone-${escapeHtml(correctness || 'pending')}${queueClass}" aria-label="${escapeHtml(correctness || 'pending')}"></span>
                <span class="history-attempt-meta"><span class="history-attempt-meta-icon" aria-hidden="true">${historyIcon}</span><span>${escapeHtml(daysAgoLabel || '-')}</span></span>
                <span class="history-attempt-meta">${rawMs == null ? '' : `<span class="history-attempt-meta-icon" aria-hidden="true">${clockIcon}</span><span>${escapeHtml(formatHistoryElapsedSeconds(rawMs))}</span>`}${renderHistoryQueueBadge(queueState)}</span>
                <span class="history-detail-group submitted-group">${pillsHtml}</span>
                ${isLink ? '<span class="history-attempt-chevron" aria-hidden="true">›</span>' : ''}
            </div>
        ${itemClose}
    `;
}

function renderHistory(attempts) {
    currentHistoryAttempts = Array.isArray(attempts) ? attempts : [];
    if (!currentHistoryAttempts.length) {
        historyList.innerHTML = `<div class="chart-empty">No practice history yet.</div>`;
        return;
    }

    const sorted = [...currentHistoryAttempts].sort((a, b) => {
        const aTime = parseUtcTimestamp(a?.session_completed_at || a?.session_started_at || a?.timestamp).getTime();
        const bTime = parseUtcTimestamp(b?.session_completed_at || b?.session_started_at || b?.timestamp).getTime();
        return bTime - aTime;
    });
    const visibleAttempts = historyErrorsOnly
        ? sorted.filter((item) => resolveCorrectness(item) !== 'right')
        : sorted;
    if (!visibleAttempts.length) {
        historyList.innerHTML = `<div class="chart-empty">No incorrect attempts yet.</div>`;
        return;
    }

    const currentSessionId = sorted.length ? Number(sorted[0]?.session_id) : null;

    historyList.innerHTML = visibleAttempts.map((item) => {
        const rawMs = getAttemptDisplayResponseMs(item);
        const responseTimeLabel = formatResponseTime(rawMs);
        const correctness = resolveCorrectness(item);
        const queueState = getHistoryQueueState(item);
        const itemTimestamp = item.session_completed_at || item.session_started_at || item.timestamp;
        const daysAgoLabel = formatDaysAgo(itemTimestamp);
        const isToday = daysAgoLabel === 'today';
        const daysAgoBadge = daysAgoLabel
            ? `<span class="history-days-badge paradigm-pill${isToday ? ' is-today' : ''}">${escapeHtml(daysAgoLabel)}</span>`
            : '';
        const sessionUrl = buildSessionReportUrl(item);
        const isCurrentSession = currentSessionId !== null
            && Number.isFinite(currentSessionId)
            && Number(item?.session_id) === currentSessionId;
        const currentSessionClass = isCurrentSession ? ' current-session-item' : '';
        const toneClass = correctness ? ` tone-${correctness}` : '';
        if (isType3Attempt(item)) {
            const resultIdAttr = Number.isFinite(Number(item?.result_id)) ? Number(item.result_id) : null;
            const lessonReadingAudioAttrs = ` data-result-id="${Number.isFinite(Number(item.result_id)) ? Number(item.result_id) : ''}" data-response-time-ms="${Math.round(rawMs)}"`;
            const audioBlockHtml = window.AudioHistoryCommon.renderRow({
                item,
                audioExtraAttrs: lessonReadingAudioAttrs,
            });
            return `
                <div class="history-item type3-history-item${currentSessionClass}${toneClass}"${resultIdAttr !== null ? ` id="result-${resultIdAttr}" data-result-id="${resultIdAttr}"` : ''}>
                    <div class="history-head-row">
                        <div class="history-status-side">
                            <span class="history-time-badge paradigm-pill">${escapeHtml(responseTimeLabel)}</span>
                            ${daysAgoBadge}
                            ${renderHistoryQueueBadge(queueState)}
                        </div>
                        <div class="answer-head-actions">
                            ${renderGradingControls(item)}
                        </div>
                    </div>
                    ${audioBlockHtml}
                </div>
            `;
        }
        if (isType4Attempt(item)) {
            const submittedPills = getType4AttemptSubmittedPills(item);
            const prompt = String(item.materialized_prompt || '').trim();
            const promptHtml = prompt ? `<span class="history-question-prompt">${escapeHtml(prompt)}</span>` : '';
            const answerHtml = item.delivery_mode === 'sheet'
                ? `<span class="history-type4-pill paradigm-pill answer-pill" title="Standard answer">${escapeHtml(getType4AttemptAnswer(item))}</span>`
                : '';
            const resultIdAttr = Number.isFinite(Number(item?.result_id)) ? Number(item.result_id) : null;
            const idAttrPart = resultIdAttr !== null ? ` id="result-${resultIdAttr}" data-result-id="${resultIdAttr}"` : '';
            const itemOpen = sessionUrl
                ? `<a class="history-item history-item-link${currentSessionClass}${toneClass}"${idAttrPart} href="${escapeHtml(sessionUrl)}">`
                : `<div class="history-item${currentSessionClass}${toneClass}"${idAttrPart}>`;
            const itemClose = sessionUrl ? '</a>' : '</div>';
            return renderCompactHistoryAttempt({
                itemOpen,
                itemClose,
                correctness,
                daysAgoLabel,
                rawMs,
                pillsHtml: `${promptHtml}${answerHtml}${submittedPills}`,
                isLink: Boolean(sessionUrl),
                queueState,
            });
        }
        const answer = getType1AttemptAnswer(item) || 'n/a';
        const isType2 = String(item?.session_behavior_type || '').trim().toLowerCase() === BEHAVIOR_TYPE_II;
        const submittedPills = getType1AttemptSubmittedPills(item);
        const answerPillHtml = `<span class="history-type4-pill paradigm-pill answer-pill">${escapeHtml(answer)}</span>`;
        const mainPillsHtml = isType2 ? answerPillHtml : submittedPills;
        const resultIdAttr = Number.isFinite(Number(item?.result_id)) ? Number(item.result_id) : null;
        const idAttrPart = resultIdAttr !== null ? ` id="result-${resultIdAttr}" data-result-id="${resultIdAttr}"` : '';
        const itemOpen = sessionUrl
            ? `<a class="history-item history-item-link${currentSessionClass}${toneClass}"${idAttrPart} href="${escapeHtml(sessionUrl)}">`
            : `<div class="history-item${currentSessionClass}${toneClass}"${idAttrPart}>`;
        const itemClose = sessionUrl ? '</a>' : '</div>';
        return renderCompactHistoryAttempt({
            itemOpen,
            itemClose,
            correctness,
            daysAgoLabel,
            rawMs,
            pillsHtml: mainPillsHtml,
            isLink: Boolean(sessionUrl),
            queueState,
        });
    }).join('');

    if (window.LessonReadingDurationBackfill) {
        window.LessonReadingDurationBackfill.attach(historyList, { kidId });
    }
    window.AudioHistoryCommon.attachPlayers(historyList, { rewindSeconds: 5 });
}

function getHistoryQueueState(item) {
    const resultId = Number(item?.result_id);
    if (!Number.isFinite(resultId)) return '';
    if ((currentQueuePreview?.queue_included_result_ids || []).some((value) => Number(value) === resultId)) {
        return 'included';
    }
    if ((currentQueuePreview?.queue_excluded_result_ids || []).some((value) => Number(value) === resultId)) {
        return 'excluded';
    }
    return '';
}

function renderHistoryQueueBadge(queueState) {
    if (queueState === 'included') {
        return '<span class="history-queue-badge queue-included" title="Used for queue time">Queue</span>';
    }
    if (queueState === 'excluded') {
        return '<span class="history-queue-badge queue-excluded" title="Excluded from queue time">Excluded</span>';
    }
    return '';
}

function renderGradingControls(item) {
    if (!isType3Attempt(item) || !window.ReportGradingCommon) return '';
    return window.ReportGradingCommon.render({
        resultId: item?.result_id,
        sessionId: item?.session_id,
        gradeStatus: item?.grade_status,
        readOnly: isKidMode(),
    });
}

function isKidMode() {
    return window.KidAppNavigation?.getMode?.() === 'kid';
}

window.ReportGradingCommon?.attach(document, {
    apiBase: API_BASE,
    kidId,
    isReadOnly: isKidMode,
    onBeforeSave: () => showError(''),
    onSaved: ({ btn, resultId, sessionId, saved }) => {
        const savedScore = Number(saved?.correct_score);
        const historyItem = currentHistoryAttempts.find((item) => Number(item?.result_id) === Number(resultId));
        if (historyItem && Number.isFinite(savedScore)) {
            historyItem.correct_score = savedScore;
            historyItem.grade_status = saved?.grade_status;
            renderHistory(currentHistoryAttempts);
            return;
        }
        const item = btn.closest('.history-item');
        if (item) {
            const score = Number.isFinite(Number(saved?.correct_score)) ? Number(saved.correct_score) : 0;
            const correctness = resolveCorrectness({ correct_score: score });
            item.classList.remove('tone-right', 'tone-fixed', 'tone-half', 'tone-wrong', 'tone-pending');
            item.classList.add(`tone-${correctness}`);
            const gradeRow = item.querySelector('.grade-row');
            if (gradeRow) {
                gradeRow.outerHTML = renderGradingControls({
                    result_id: resultId,
                    session_id: sessionId,
                    grade_status: saved.grade_status,
                    session_behavior_type: BEHAVIOR_TYPE_III,
                });
            }
        }
    },
    onError: (error) => showError(error.message || 'Failed to save grade.'),
});

function buildSessionReportUrl(item) {
    const sessionId = Number(item?.session_id);
    if (!Number.isFinite(sessionId) || sessionId <= 0 || !kidId) {
        return '';
    }
    const fromSuffix = from === 'kid-home' ? '&from=kid-home' : '';
    return `/kid-session-report.html?id=${encodeURIComponent(kidId)}&sessionId=${encodeURIComponent(sessionId)}${fromSuffix}`;
}

// =====================================================================
// === 6. Scroll-to-target + attempt classifiers
// =====================================================================

function scrollToTargetAttempt() {
    if (!Number.isFinite(targetResultId) || targetResultId <= 0 || !historyList) {
        return;
    }
    const targetId = `result-${targetResultId}`;
    const tryScroll = (behavior = 'smooth') => {
        const target = document.getElementById(targetId)
            || historyList.querySelector(`.history-item[data-result-id="${targetResultId}"]`);
        if (!target) {
            return false;
        }
        historyList.querySelectorAll('.history-item.targeted-history-item').forEach((node) => {
            if (node !== target) {
                node.classList.remove('targeted-history-item');
            }
        });
        target.classList.add('targeted-history-item');
        const rect = target.getBoundingClientRect();
        const targetTop = Math.max(
            0,
            rect.top + window.scrollY - Math.max(24, (window.innerHeight - rect.height) / 2)
        );
        window.scrollTo({ top: targetTop, behavior });
        return true;
    };

    window.requestAnimationFrame(() => {
        tryScroll('auto');
        window.setTimeout(() => { tryScroll('smooth'); }, 140);
        window.setTimeout(() => { tryScroll('smooth'); }, 420);
    });
}

function resolveCorrectness(item) {
    const scoreRaw = Number(item?.correct_score);
    if (Number.isFinite(scoreRaw)) {
        if (scoreRaw === 1) return 'right';
        if (scoreRaw === 2) return 'half';
        if (scoreRaw <= -2) return 'fixed';
        if (scoreRaw < 0) return 'wrong';
        return 'pending';
    }
    if (item?.correct === true || item?.correct === 1) {
        return 'right';
    }
    if (item?.correct === false || item?.correct === 0) {
        return 'wrong';
    }
    return 'pending';
}

function getCorrectnessLabel(correctness) {
    if (correctness === 'right') {
        return 'Right';
    }
    if (correctness === 'half') {
        return 'Half';
    }
    if (correctness === 'fixed') {
        return 'Fixed';
    }
    if (correctness === 'wrong') {
        return 'Wrong';
    }
    return 'Ungraded';
}

function getAttemptDisplayResponseMs(item) {
    if (item?.delivery_mode === 'sheet') return null;
    const avgMs = Math.max(0, Number(item?.avg_response_ms) || 0);
    if (avgMs > 0) {
        return avgMs;
    }
    return Math.max(0, Number(item?.response_time_ms) || 0);
}

function isType4Attempt(item) {
    return String(item?.session_behavior_type || '').trim().toLowerCase() === BEHAVIOR_TYPE_IV;
}

function isType3Attempt(item) {
    return String(item?.session_behavior_type || '').trim().toLowerCase() === BEHAVIOR_TYPE_III;
}

// =====================================================================
// === 7. Attempt prompt / answer / logged-choice accessors
// =====================================================================

function getType4AttemptAnswer(item) {
    return String(item?.materialized_answer || '').trim();
}

function getType1AttemptAnswer(item) {
    return String(item?.back || currentCardBack || '').trim();
}

function getLoggedSubmittedAnswers(item) {
    return Array.isArray(item?.submitted_answers)
        ? item.submitted_answers.map((value) => String(value == null ? '' : value))
        : [];
}

function getLoggedSubmittedGrades(item) {
    return Array.isArray(item?.submitted_grades)
        ? item.submitted_grades.map((value) => Number(value))
        : [];
}

function isType1PromptAudioGrade(value) {
    const grade = Math.trunc(Number(value));
    return grade === 3 || grade === -3 || grade === -7;
}

function isType1IdkGrade(value) {
    const grade = Math.trunc(Number(value));
    return grade === -9 || grade === -7;
}

function renderPromptAudioAssistMarker() {
    return `
        <span class="history-audio-assist-marker" title="Read-aloud used" aria-label="Read-aloud used">
            <svg width="11" height="11" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M3.5 7.75h3.7l3.8-3.05a.75.75 0 0 1 1.22.58v9.44a.75.75 0 0 1-1.22.58L7.2 12.25H3.5A1.5 1.5 0 0 1 2 10.75v-1.5a1.5 1.5 0 0 1 1.5-1.5Z"></path>
                <path d="M14.15 7.45a.75.75 0 0 1 1.06.07A3.8 3.8 0 0 1 16.1 10a3.8 3.8 0 0 1-.89 2.48.75.75 0 0 1-1.13-.99A2.3 2.3 0 0 0 14.6 10c0-.56-.19-1.08-.52-1.49a.75.75 0 0 1 .07-1.06Z"></path>
            </svg>
        </span>
    `;
}

function getType4AttemptSubmittedPills(item) {
    const submittedAnswers = getLoggedSubmittedAnswers(item);
    if (submittedAnswers.length === 0) {
        if (item?.delivery_mode === 'sheet') return '';
        return '<span class="history-type4-pill paradigm-pill tried-pill">-</span>';
    }
    const grades = getLoggedSubmittedGrades(item);
    const hasGrades = grades.length > 0;
    const score = Number(item?.correct_score);
    const isResolved = score === 1 || score <= -2;
    const expectedAnswer = getType4AttemptAnswer(item);
    return submittedAnswers
        .map((a, i) => {
            let cls = 'tried-pill';
            if (hasGrades) {
                const grade = Number(grades[i]);
                if (grade === 1 || grade <= -2) cls = 'answer-pill';
                else if (grade === 2) cls = 'partial-pill';
            } else {
                const isLast = i === submittedAnswers.length - 1;
                if (a === expectedAnswer) {
                    cls = isLast && isResolved ? 'answer-pill' : 'answer-pill';
                } else if (isLast && isResolved) {
                    cls = 'partial-pill';
                }
            }
            return `<span class="history-type4-pill paradigm-pill ${cls}">${escapeHtml(a)}</span>`;
        })
        .join('');
}

function getType1AttemptSubmittedPills(item) {
    const submittedAnswers = getLoggedSubmittedAnswers(item);
    if (submittedAnswers.length === 0) {
        return '<span class="history-type4-pill paradigm-pill tried-pill">n/a</span>';
    }
    const grades = getLoggedSubmittedGrades(item);
    return submittedAnswers
        .map((answer, index) => {
            const grade = Number(grades[index]);
            const isIdk = isType1IdkGrade(grade);
            const cls = grade === 2
                ? 'partial-pill'
                : (grade > 0 ? 'answer-pill' : 'tried-pill');
            const audioAssistHtml = isType1PromptAudioGrade(grade) ? renderPromptAudioAssistMarker() : '';
            const displayText = isIdk ? "I don't know" : answer;
            return `
                <span class="history-type4-pill-wrap${audioAssistHtml ? ' has-audio-assist' : ''}">
                    <span class="history-type4-pill paradigm-pill ${cls}${isIdk ? ' idk-pill' : ''}">${escapeHtml(displayText)}</span>
                    ${audioAssistHtml}
                </span>
            `;
        })
        .join('');
}

// =====================================================================
// === 8. Formatting helpers (response time, date, type label)
// =====================================================================

function isChineseLikeText(value) {
    return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(value || ''));
}

function formatQueueResponseTime(ms) {
    const rawMs = Number(ms);
    if (!Number.isFinite(rawMs) || rawMs <= 0) return '';
    const seconds = rawMs / 1000;
    return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
}

function formatResponseTime(ms) {
    const rawMs = Math.max(0, Number(ms) || 0);
    if (from === 'lesson-reading') {
        const totalSeconds = Math.floor(rawMs / 1000);
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        return `${minutes}:${String(seconds).padStart(2, '0')}`;
    }
    return `${(rawMs / 1000).toFixed(2)}s`;
}

function formatType(sessionCategoryDisplayName = '') {
    return String(sessionCategoryDisplayName || '').trim();
}

function getCardDisplayLabel(front, back) {
    const frontText = String(front || '').trim();
    const backText = String(back || '').trim();
    return frontText || backText;
}

function formatSourceDeckLabel(deckName) {
    const text = String(deckName || '').trim();
    if (!text) {
        return '';
    }
    if (categoryKey && text === `${categoryKey}_orphan`) {
        return 'Personal Deck';
    }
    const materializedMatch = text.match(/^shared_deck_\d+__(.+)$/);
    let label = materializedMatch && String(materializedMatch[1] || '').trim()
        ? String(materializedMatch[1]).trim()
        : text;
    if (categoryKey && label.toLowerCase().startsWith(`${categoryKey.toLowerCase()}_`)) {
        label = label.slice(categoryKey.length + 1);
    }
    return label;
}

function formatDateTime(iso) {
    const dt = parseUtcTimestamp(iso);
    if (Number.isNaN(dt.getTime())) return '-';
    return dt.toLocaleString(undefined, {
        timeZone: reportTimezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    });
}

function formatHeroDate(iso) {
    const dt = parseUtcTimestamp(iso);
    if (Number.isNaN(dt.getTime())) return '';
    return dt.toLocaleDateString(undefined, {
        timeZone: reportTimezone,
        month: 'numeric',
        day: 'numeric',
        year: 'numeric',
    });
}

function formatDaysAgo(iso) {
    const dt = parseUtcTimestamp(iso);
    if (Number.isNaN(dt.getTime())) return '';
    const dayDiff = calendarDayDiff(new Date(), dt, reportTimezone);
    if (dayDiff <= 0) return 'today';
    return `${dayDiff}d ago`;
}

function calendarDayDiff(later, earlier, timeZone) {
    const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    });
    const toUtcDay = (d) => {
        const [y, m, day] = fmt.format(d).split('-').map(Number);
        return Date.UTC(y, m - 1, day);
    };
    return Math.round((toUtcDay(later) - toUtcDay(earlier)) / (24 * 60 * 60 * 1000));
}

function parseUtcTimestamp(raw) {
    if (!raw) return new Date(NaN);
    const text = String(raw).trim();
    if (!text) return new Date(NaN);
    const hasZone = /(?:Z|[+\-]\d{2}:\d{2})$/.test(text);
    return new Date(hasZone ? text : `${text}Z`);
}

function safeNum(value) {
    const num = Number(value);
    return Number.isFinite(num) ? num : 0;
}

// =====================================================================
// === 9. Error display
// =====================================================================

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
        if (errorMessage) {
            errorMessage.classList.add('hidden');
        }
    }
}
