/*
 * kid-card-manage-cards.js — card row markup, list rendering, mutation
 * actions, and kid/deck loaders for the kid-card-manage page.
 *
 * Card markup builders compose row HTML for type-I, type-II, type-IV,
 * Chinese, and expanded preview variants. Display flow goes:
 *
 *     loadSharedDeckCards / loadSharedType1Decks
 *         → displayCards(cards) → renderCardsInChunks
 *         → buildCardMarkup / type-specific markup builder per row
 *
 * Click events on the cards grid hit handleCardsGridClick which
 * dispatches to skip toggles, edit, delete, deck pickers, expand, etc.
 *
 * Layout (search for `// === N. ` banners to jump between sections):
 *
 *     1. Card markup builders + format helpers
 *     2. Card list render loop
 *     3. Bulk-input parsers + preview helpers
 *     4. Shared-deck card mutations (skip, recording download)
 *     5. Personal card CRUD (preview, add, edit, delete)
 *     6. Cards grid click handler
 *     7. Kid info + decks loaders + queue settings save
 */

// =====================================================================
// === 1. Card markup builders + format helpers
// =====================================================================
let compactPopoverFrozenOrderIds = null;
let compactPopoverResortPending = false;

function freezeCompactPopoverOrder(cards = currentCards) {
    const cardsInDisplayOrder = Array.isArray(sortedCards) && sortedCards.length > 0
        ? sortedCards
        : getSortedCardsForDisplay(cards);
    compactPopoverFrozenOrderIds = cardsInDisplayOrder
        .map((card) => String(card && card.id ? card.id : '').trim())
        .filter((cardId) => cardId.length > 0);
}

function getCompactPopoverFrozenOrder(cards) {
    if (!Array.isArray(compactPopoverFrozenOrderIds) || compactPopoverFrozenOrderIds.length === 0) {
        return cards;
    }
    const cardsById = new Map(
        cards.map((card) => [String(card && card.id ? card.id : '').trim(), card])
    );
    const orderedCards = compactPopoverFrozenOrderIds
        .map((cardId) => cardsById.get(cardId))
        .filter(Boolean);
    const includedIds = new Set(
        orderedCards.map((card) => String(card && card.id ? card.id : '').trim())
    );
    return [
        ...orderedCards,
        ...cards.filter((card) => !includedIds.has(String(card && card.id ? card.id : '').trim())),
    ];
}

async function closeCompactCardPopover() {
    expandedCompactCardIds.clear();
    compactPopoverFrozenOrderIds = null;
    const shouldResort = compactPopoverResortPending;
    compactPopoverResortPending = false;
    if (shouldResort) {
        await loadSharedDeckCards();
        return;
    }
    displayCards(currentCards);
}

function handleCompactCardPopoverOutsideClick(event) {
    if (currentCardViewMode !== 'short' || expandedCompactCardIds.size === 0) {
        return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
        return;
    }
    if (event.composedPath().some(el => el.classList?.contains('short-expanded-popover'))) {
        return;
    }
    // Let another compact card take over the popover in the grid click handler.
    if (target.closest('.card-compact-pill')) {
        return;
    }
    void closeCompactCardPopover();
}

function buildCardReportHref(card) {
    const qs = new URLSearchParams();
    qs.set('id', String(kidId || ''));
    qs.set('cardId', String(card.id || ''));
    const reportFrom = currentSharedScope === SHARED_SCOPE_LESSON_READING
        ? 'lesson-reading'
        : (currentSharedScope === SHARED_SCOPE_TYPE2 ? 'type2' : 'cards');
    qs.set('from', reportFrom);
    if (categoryKey) {
        qs.set('categoryKey', categoryKey);
    }
    return `/kid-card-report.html?${qs.toString()}`;
}

function buildCardAudioButton(card, label) {
    return `<button type="button" class="card-audio-play" data-action="load-play-audio"
        data-card-id="${escapeHtml(card.id)}" aria-label="${escapeHtml(label)}"
        title="${escapeHtml(label)}">${icon('volume-2', { size: 14 })}</button>`;
}

function buildChineseCardMarkup(card, options = {}) {
    const backText = getChineseCardBackText(card.back);
    const canPlay = isType1ChineseEnglishBackMode() && card.prompt_audio_url;
    const meaning = getChineseCardBackHtml(card.back);
    const secondaryHtml = canPlay ? `
        <div class="card-pronunciation">
            ${buildCardAudioButton(card, 'Play ' + card.front)}
            ${meaning ? `<span>${meaning}</span>` : ''}
        </div>` : meaning;
    return buildCardMarkup(card, {
        cardClassNames: ['type1-chinese-card', ...(Array.isArray(options.cardClassNames) ? options.cardClassNames : [])],
        primaryText: card.front,
        showPrimary: false,
        secondaryHtml,
        showSecondary: Boolean(canPlay) || backText.length > 0,
        prependControlsHtml: options.prependControlsHtml,
        trailingActionHtml: options.trailingActionHtml,
        extraSectionHtml: options.extraSectionHtml,
        queueHighlight: options.queueHighlight,
        collapseCardId: options.collapseCardId,
    });
}

function buildGenericType1CardMarkup(card, options = {}) {
    const secondaryText = String(card && card.back ? card.back : '');
    return buildCardMarkup(card, {
        cardClassNames: [...(Array.isArray(options.cardClassNames) ? options.cardClassNames : [])],
        primaryText: card.front,
        showPrimary: secondaryText.trim().length === 0,
        secondaryText,
        showSecondary: secondaryText.trim().length > 0,
        prependControlsHtml: options.prependControlsHtml,
        trailingActionHtml: options.trailingActionHtml,
        extraSectionHtml: options.extraSectionHtml,
        queueHighlight: options.queueHighlight,
        collapseCardId: options.collapseCardId,
    });
}

function buildWritingPromptContent(card) {
    const secondaryText = String(card.back || card.front || '');
    const thumbDownCount = Number.parseInt(card && card.thumb_down_count, 10);
    const hasThumbDown = Number.isInteger(thumbDownCount) && thumbDownCount > 0;
    const thumbDownBadgeHtml = hasThumbDown
        ? `<span class="type2-prompt-thumb-down-badge" title="Kid disliked this prompt ${thumbDownCount} time${thumbDownCount === 1 ? '' : 's'}">${icon('thumbs-down', { size: 12, strokeWidth: 2.2 })}<span>${thumbDownCount}</span></span>`
        : '';
    return `
        <span>${escapeHtml(secondaryText)}</span>
        <button type="button" class="type2-prompt-edit" data-action="edit-back"
            data-card-id="${escapeHtml(card.id)}" aria-label="Edit prompt" title="Edit prompt"
        >${icon('pencil', { size: 12, stroke: 2.2 })}</button>
        ${thumbDownBadgeHtml}
    `;
}

function buildType2CardMarkup(card, options = {}) {
    const promptHtml = `
        <div class="card-pronunciation">
            ${buildCardAudioButton(card, 'Play prompt')}
            ${buildWritingPromptContent(card)}
        </div>
    `;
    return buildCardMarkup(card, {
        cardClassNames: ['type2-card', ...(Array.isArray(options.cardClassNames) ? options.cardClassNames : [])],
        showPrimary: false,
        secondaryHtml: promptHtml,
        showSecondary: true,
        extraSectionHtml: options.extraSectionHtml,
        prependControlsHtml: options.prependControlsHtml,
        trailingActionHtml: options.trailingActionHtml,
        queueHighlight: options.queueHighlight,
        collapseCardId: options.collapseCardId,
    });
}

function formatMetricPercent(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
        return '-';
    }
    const normalized = Math.max(0, Math.min(100, numeric));
    const rounded = Math.round(normalized * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

function formatMillisecondsAsSecondsOrMinutes(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) {
        return '-';
    }
    const seconds = numeric / 1000;
    if (seconds >= 60) {
        const minutes = seconds / 60;
        const roundedMinutes = Math.round(minutes * 10) / 10;
        return Number.isInteger(roundedMinutes) ? `${roundedMinutes} min` : `${roundedMinutes.toFixed(1)} min`;
    }
    const roundedSeconds = Math.round(seconds * 10) / 10;
    return Number.isInteger(roundedSeconds) ? `${roundedSeconds}s` : `${roundedSeconds.toFixed(1)}s`;
}

function getCardOverallWrongRateValue(card) {
    const attempts = Number.parseInt(card && card.lifetime_attempts, 10);
    if (Number.isInteger(attempts) && attempts <= 0) {
        return null;
    }

    const explicit = Number(card && card.overall_wrong_rate);
    if (Number.isFinite(explicit)) {
        return explicit;
    }
    return null;
}

function getCardOverallCorrectRateValue(card) {
    const wrongRate = getCardOverallWrongRateValue(card);
    if (!Number.isFinite(wrongRate)) {
        return null;
    }
    return 100 - wrongRate;
}

function getCardLastResponseTimeValue(card) {
    const explicit = Number(card && card.last_response_time_ms);
    if (Number.isFinite(explicit) && explicit > 0) {
        return explicit;
    }
    return null;
}

function formatDeckPillName(rawName) {
    const text = String(rawName || '').trim();
    if (!text) {
        return '-';
    }
    return text
        .replace(/\s*\/\s*/g, '_')
        .replace(/\s+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');
}

function formatCardLastResult(card) {
    const value = String(card && card.last_result || '').toLowerCase();
    if (value === 'right') {
        return 'Right';
    }
    if (value === 'wrong') {
        return 'Wrong';
    }
    if (value === 'ungraded') {
        return 'Ungraded';
    }
    return '-';
}

function looksChineseText(rawText) {
    return /[\u3400-\u9fff]/u.test(String(rawText || ''));
}

function buildExpandedCardPreviewMarkup(card, options = {}) {
    const text = getCompactCardText(card) || '(empty)';
    const totalPracticed = Math.max(0, Number.parseInt(card && card.lifetime_attempts, 10) || 0);
    const classes = ['expanded-card-preview'];
    if (card && card.skip_practice) {
        classes.push('skipped');
    }
    const queueHighlight = String(options.queueHighlight || '').trim().toLowerCase();
    if (queueHighlight) {
        classes.push(`queue-${queueHighlight}`);
    }
    if (looksChineseText(text)) {
        classes.push('chinese');
    }
    const innerHtml = `
        <span class="${isType4Behavior() ? 'paradigm-row-label' : 'expanded-card-preview-text'}">${renderMathHtml(text)}</span>
        <span class="expanded-card-preview-badge">${escapeHtml(String(totalPracticed))}</span>
    `;
    const reportHref = String(options.reportHref || '').trim();
    if (reportHref) {
        classes.push('is-report-link');
        return `
            <a
                href="${escapeHtml(reportHref)}"
                class="${classes.join(' ')}"
                title="View history"
                aria-label="View history for ${escapeHtml(text)}"
            >${innerHtml}</a>
        `;
    }
    return `
        <div class="${classes.join(' ')}" aria-hidden="true">${innerHtml}</div>
    `;
}

function buildSourceDeckEditLink(card) {
    const deckId = Number(card?.type4_shared_deck_id);
    if (!Number.isInteger(deckId) || deckId <= 0) return '';
    return `<a class="card-source-edit-link" href="/deck-view.html?deckId=${encodeURIComponent(deckId)}" aria-label="Edit source deck" title="Edit source deck">${icon('pencil', { size: 13, strokeWidth: 2 })}</a>`;
}

function buildCardMarkup(card, options = {}) {
    const classes = ['card-item', 'expanded-detail-card', ...(Array.isArray(options.cardClassNames) ? options.cardClassNames : [])];
    if (card.skip_practice) {
        classes.push('skipped');
    }
    const supportsSkipControl = !isType4Behavior();
    const primaryText = String(options.primaryText || '');
    const secondaryText = String(options.secondaryText || '');
    const secondaryHtml = String(options.secondaryHtml || '');
    const showPrimary = options.showPrimary !== false && primaryText.trim().length > 0;
    const showSecondary = options.showSecondary !== false
        && (secondaryHtml.trim().length > 0 || secondaryText.trim().length > 0);
    const secondaryPlainText = (secondaryText && secondaryText.trim())
        || (secondaryHtml ? secondaryHtml.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() : '');
    const secondaryLength = secondaryPlainText.length;
    const cardBackSizeClass = secondaryLength > 60 ? ' size-xs'
        : secondaryLength > 40 ? ' size-sm'
        : secondaryLength > 22 ? ' size-md'
        : '';
    const extraSectionHtml = `${String(options.extraSectionHtml || '')}${buildPracticePriorityScoreSection(card)}`;
    const prependControlsHtml = String(options.prependControlsHtml || '');
    const trailingActionHtml = String(options.trailingActionHtml || '');
    const collapseCardId = String(options.collapseCardId || '').trim();
    const sourceRaw = resolveCardSourceDeckName(card);
    const sourceDisplay = escapeHtml(
        sourceRaw === getPersonalDeckDisplayName()
            ? sourceRaw
            : formatDeckPillName(sourceRaw)
    );
    const rankMetaHtml = buildPracticePriorityRankMeta(card);
    const heroAsideHtml = buildPracticePriorityHeroAside(card, {
        actionControlsHtml: buildExpandedCardHeroActionsMarkup(card, supportsSkipControl, trailingActionHtml),
    });
    const deckRowExtraHtml = String(options.deckRowExtraHtml || '');
    const showPreviewPill = options.showPreviewPill !== false;
    return `
        <div class="${classes.filter(Boolean).join(' ')}">
            ${prependControlsHtml}
            <div class="expanded-card-hero${heroAsideHtml ? ' has-aside' : ''}">
                ${showPreviewPill ? buildExpandedCardPreviewMarkup(card, {
                    queueHighlight: options.queueHighlight,
                    reportHref: collapseCardId ? buildCardReportHref(card) : '',
                }) : ''}
                <div class="expanded-card-main">
                    ${showPrimary ? `<div class="card-front">${renderMathHtml(primaryText)}</div>` : ''}
                    ${showSecondary ? `<div class="card-back${showPrimary ? '' : ' standalone'}${cardBackSizeClass}">${secondaryHtml || escapeHtml(secondaryText)}</div>` : ''}
                    <div class="card-deck-row">
                        <span class="card-deck-meta" title="${escapeHtml(sourceRaw)}">${icon('layers', { size: 13, strokeWidth: 2.3 })}<span>${sourceDisplay}</span>${buildSourceDeckEditLink(card)}</span>
                        ${rankMetaHtml}
                        ${deckRowExtraHtml}
                    </div>
                    ${String(options.mainExtraHtml || '')}
                </div>
                ${heroAsideHtml}
            </div>
            ${extraSectionHtml}
            ${supportsSkipControl && card.skip_practice ? '<div class="skipped-note">Skipped from practice</div>' : ''}
            ${heroAsideHtml || options.showActions === false ? '' : `<div class="card-actions">
                <a class="paradigm-btn" href="${buildCardReportHref(card)}">${icon('history', { size: 16 })}<span>History</span></a>
                ${supportsSkipControl ? `<a
                    class="paradigm-btn"
                    href="#"
                    data-action="toggle-skip"
                    data-card-id="${card.id}"
                    data-skipped="${card.skip_practice ? 'true' : 'false'}"
                >${card.skip_practice ? `${icon('undo-2', { size: 16 })}<span>Unskip</span>` : `${icon('ban', { size: 16 })}<span>Skip</span>`}</a>` : ''}
                ${trailingActionHtml}
            </div>`}
        </div>
    `;
}

function buildType4RepresentativeCardMarkup(card, options = {}) {
    const isMultichoiceOnly = Boolean(card && card.type4_is_multichoice_only);
    const multichoiceChipHtml = isMultichoiceOnly
        ? '<span class="type4-multichoice-chip" title="This card is generated as multiple choice only">Multi-choice only</span>'
        : '';
    return buildCardMarkup(card, {
        ...options,
        showPrimary: false,
        showSecondary: false,
        deckRowExtraHtml: multichoiceChipHtml,
        showActions: false,
        trailingActionHtml: '',
        mainExtraHtml: '<div class="type4-generator-inline-samples"></div>',
        extraSectionHtml: '<div class="type4-generator-inline"></div>',
    });
}

function getCompactCardText(card) {
    const text = String(card && (card.front || card.back || '')).trim();
    if (!isType4Behavior()) return text;
    const tags = Array.isArray(card?.source_deck_tags) ? card.source_deck_tags : [];
    return tags.length > 1
        ? tags.slice(1).map((raw) => window.DeckCategoryCommon.parseDeckTagInput(raw).comment || String(raw)).join(' · ')
        : stripCategoryFirstTagFromName(text);
}

function buildCompactCardMarkup(card, options = {}) {
    const text = getCompactCardText(card) || '(empty)';
    const classes = ['card-compact-pill'];
    if (card && card.skip_practice) {
        classes.push('skipped');
    }
    if (isChineseSpecificLogic) {
        classes.push('chinese');
    }
    const queueHighlight = String(options.queueHighlight || '').trim().toLowerCase();
    if (queueHighlight) {
        classes.push(`queue-${queueHighlight}`);
    }
    const scoreValue = usesPracticePriorityDisplay() ? getPracticePriorityScoreValue(card) : null;
    const totalPracticed = Math.max(0, Number.parseInt(card && card.lifetime_attempts, 10) || 0);
    const cardId = getCardIdText(card);
    const isSelected = isCardsSelectModeOn && cardId && selectedCardIds.has(cardId);
    const isExpanded = !isCardsSelectModeOn && cardId && expandedCompactCardIds.has(cardId);
    if (isSelected) {
        classes.push('selected');
    }
    if (isExpanded) {
        classes.push('is-expanded');
    }
    const highlightHint = queueHighlight === 'last-failed'
        ? ' • Next session: last failed'
        : (queueHighlight === 'least'
            ? ' • Next session: least practiced'
            : (
                queueHighlight === PRACTICE_PRIORITY_REASON_MISSED
                    ? ' • Practice queue: missed recently'
                    : (
                        queueHighlight === PRACTICE_PRIORITY_REASON_SLOW
                            ? ' • Practice queue: slow / hesitant'
                            : (
                                queueHighlight === PRACTICE_PRIORITY_REASON_LEARNING
                                    ? (
                                        isNeverPracticedPriorityCard(card)
                                            ? ' • Practice queue: new card'
                                            : ' • Practice queue: still learning'
                                    )
                                    : (
                                        queueHighlight === PRACTICE_PRIORITY_REASON_DUE
                                            ? ' • Practice queue: due for review'
                                            : ''
                                    )
                            )
                    )
            ));
    const sheetHint = {
        'sheet-next': ' • In next session',
        'sheet-printed': ' • Printed but not in next session',
        'sheet-unprinted': ' • Not printed',
    }[queueHighlight] || '';
    const scoreHint = Number.isFinite(scoreValue)
        ? ` • Priority score: ${formatPracticePriorityScore(scoreValue)}`
        : '';
    const action = isCardsSelectModeOn ? 'toggle-select' : 'expand-compact';
    const titleAttr = isCardsSelectModeOn
        ? escapeHtml(`${isSelected ? 'Deselect' : 'Select'} • Front: ${text}`)
        : escapeHtml(`Open details • Front: ${text}${sheetHint}${highlightHint}${scoreHint}`);
    const ariaLabel = isCardsSelectModeOn
        ? escapeHtml(`${isSelected ? 'Deselect' : 'Select'} card: ${text}`)
        : escapeHtml(`Open card details: ${text}${highlightHint}${scoreHint}`);
    const selectAttrs = isCardsSelectModeOn
        ? ` aria-pressed="${isSelected ? 'true' : 'false'}" data-select-card-id="${escapeHtml(cardId)}"`
        : '';
    return `
        <button
            type="button"
            class="${classes.join(' ')}"
            data-action="${action}"
            data-card-id="${escapeHtml(cardId)}"
            title="${titleAttr}"
            aria-label="${ariaLabel}"${selectAttrs}${isCardsSelectModeOn ? '' : ` aria-expanded="${isExpanded ? 'true' : 'false'}"`}
        >
            <span class="card-compact-pill-check" aria-hidden="true">${icon('check', { size: 12, strokeWidth: 3 })}</span>
            <span class="card-compact-pill-text">${window.ChineseStrokes.renderText(text)}</span>
            <span class="card-compact-count-badge" aria-hidden="true">${totalPracticed}</span>
        </button>
    `;
}

function canDeleteExpandedCard(card) {
    return supportsPersonalDeckEditor()
        && Boolean(card && card.source_is_orphan)
        && Number.isInteger(Number.parseInt(card && card.id, 10));
}

function hasPracticedCardAttempts(card) {
    return Number.parseInt(card && card.lifetime_attempts, 10) > 0;
}

function buildExpandedCardDeleteButtonMarkup(card) {
    if (!canDeleteExpandedCard(card)) {
        return '';
    }
    const cardId = String(card && card.id ? card.id : '').trim();
    if (!cardId) {
        return '';
    }
    const isDisabled = hasPracticedCardAttempts(card);
    const title = isDisabled
        ? 'Cannot delete a card that already has practice history'
        : 'Delete this Personal Deck card';
    return `
        <button
            type="button"
            class="paradigm-icon-btn is-danger expanded-card-hero-action"
            data-action="delete-personal-card"
            data-card-id="${escapeHtml(cardId)}"
            title="${escapeHtml(title)}"
            aria-label="${escapeHtml(title)}"
            ${isDisabled ? 'disabled aria-disabled="true"' : ''}
        >${icon('trash', { size: 16 })}</button>
    `;
}

function buildExpandedCardHeroActionsMarkup(card, supportsSkipControl, trailingActionHtml) {
    const skipTitle = card.skip_practice ? 'Unskip from practice' : 'Skip from practice';
    return `
        <div class="expanded-card-hero-actions" aria-label="Card actions">
            ${supportsSkipControl ? `<button
                type="button"
                class="paradigm-icon-btn expanded-card-hero-action"
                data-action="toggle-skip"
                data-card-id="${card.id}"
                data-skipped="${card.skip_practice ? 'true' : 'false'}"
                title="${skipTitle}"
                aria-label="${skipTitle}"
            >${card.skip_practice ? icon('eye', { size: 16 }) : icon('eye-off', { size: 16 })}</button>` : ''}
            ${trailingActionHtml}
        </div>
    `;
}

function buildLongCardMarkup(card, options = {}) {
    if (isType4Behavior()) {
        return buildType4RepresentativeCardMarkup(card, options);
    }
    if (isType2Behavior()) {
        return buildType2CardMarkup(card, options);
    }
    return isChineseSpecificLogic
        ? buildChineseCardMarkup(card, options)
        : buildGenericType1CardMarkup(card, options);
}

// =====================================================================
// === 2. Card list render loop
// =====================================================================
function applyChineseCardFrontUniformSize() {
    if (!isChineseSpecificLogic || !cardsGrid) {
        return;
    }
    const hasChineseFront = !!cardsGrid.querySelector('.type1-chinese-card .card-front');
    if (!hasChineseFront) {
        cardsGrid.style.removeProperty('--type1-chinese-front-size-rem');
        return;
    }
    cardsGrid.style.setProperty('--type1-chinese-front-size-rem', `${CHINESE_FIXED_FRONT_SIZE_REM}rem`);
}

const CARD_RENDER_CHUNK_SIZE = 20;
let activeCardChunkObserver = null;
let updateCompactPopoverLayout = null;

window.addEventListener('resize', () => updateCompactPopoverLayout?.());
window.addEventListener('scroll', () => updateCompactPopoverLayout?.(), { passive: true });
window.visualViewport?.addEventListener('resize', () => updateCompactPopoverLayout?.());

function renderCompactCardPopover(card, queueHighlight) {
    if (!cardsGrid || !card) {
        return;
    }
    const cardId = String(card.id || '').trim();
    if (!cardId) {
        return;
    }
    cardsGrid.insertAdjacentHTML('beforeend', `
        <div class="short-expanded-popover" data-expanded-card-id="${escapeHtml(cardId)}">
            ${buildLongCardMarkup(card, {
                collapseCardId: cardId,
                trailingActionHtml: buildExpandedCardDeleteButtonMarkup(card),
                queueHighlight,
            })}
        </div>
    `);
    if (isType4Behavior()) {
        const host = cardsGrid.querySelector('.short-expanded-popover .type4-generator-inline');
        mountType4GeneratorInline(card, host);
    }
    const placePopover = () => {
        const popover = cardsGrid.querySelector(`.short-expanded-popover[data-expanded-card-id="${CSS.escape(cardId)}"]`);
        const trigger = cardsGrid.querySelector(`.card-compact-pill[data-card-id="${CSS.escape(cardId)}"]`);
        if (!popover || !trigger) {
            return;
        }
        const gridRect = cardsGrid.getBoundingClientRect();
        const triggerRect = trigger.getBoundingClientRect();
        const popoverWidth = popover.getBoundingClientRect().width;
        const maxLeft = Math.max(0, gridRect.width - popoverWidth);
        const preferredLeft = triggerRect.left - gridRect.left;
        popover.style.left = `${Math.max(0, Math.min(preferredLeft, maxLeft))}px`;
        const belowTop = triggerRect.bottom - gridRect.top + 8;
        const mobileNav = window.matchMedia?.('(max-width: 899px)').matches
            ? document.querySelector('.kid-app-nav')
            : null;
        const viewport = window.visualViewport;
        const viewportTop = viewport?.offsetTop || 0;
        const viewportBottom = viewportTop + (viewport?.height || window.innerHeight) - 12;
        const availableBottom = mobileNav
            ? Math.min(mobileNav.getBoundingClientRect().top - 8, viewportBottom)
            : viewportBottom;
        if (isType4Behavior()) {
            const spaceBelow = Math.max(0, availableBottom - triggerRect.bottom - 8);
            const spaceAbove = Math.max(0, triggerRect.top - viewportTop - 20);
            const opensUp = spaceBelow < Math.min(240, spaceAbove);
            const height = opensUp ? spaceAbove : spaceBelow;
            const top = opensUp ? triggerRect.top - gridRect.top - height - 8 : belowTop;
            popover.classList.toggle('opens-up', opensUp);
            popover.style.setProperty('--type4-popover-height', `${height}px`);
            popover.style.top = `${top}px`;
            const code = popover.querySelector('.type4-generator-code-editor:not(.hidden), .type4-generator-code:not(.hidden)');
            if (code) {
                const bottomPadding = parseFloat(getComputedStyle(code.closest('.card-item')).paddingBottom) || 0;
                code.style.height = `${Math.max(80, height - (code.getBoundingClientRect().top - popover.getBoundingClientRect().top) - bottomPadding - 2)}px`;
                code.style.maxHeight = 'none';
            }
            type4GeneratorAceViewer?.resize();
            return;
        }
        const popoverHeight = popover.getBoundingClientRect().height;
        const belowBottom = gridRect.top + belowTop + popoverHeight;
        const opensUp = belowBottom > availableBottom;
        const top = opensUp
            ? Math.max(0, triggerRect.top - gridRect.top - popoverHeight - 8)
            : belowTop;
        popover.classList.toggle('opens-up', opensUp);
        popover.style.top = `${top}px`;
    };
    updateCompactPopoverLayout = placePopover;
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(placePopover);
    } else {
        placePopover();
    }
}

function renderCardsInChunks(totalCount, buildItemHtml, postBatchHook, options = {}) {
    if (activeCardChunkObserver) {
        activeCardChunkObserver.disconnect();
        activeCardChunkObserver = null;
    }
    cardsGrid.innerHTML = '';
    if (totalCount <= 0) {
        return;
    }

    const renderAll = !!options.renderAll;

    if (renderAll) {
        const parts = [];
        for (let i = 0; i < totalCount; i += 1) {
            parts.push(buildItemHtml(i));
        }
        cardsGrid.insertAdjacentHTML('beforeend', parts.join(''));
        if (typeof postBatchHook === 'function') {
            postBatchHook();
        }
        return;
    }

    const sentinel = document.createElement('div');
    sentinel.className = 'cards-chunk-sentinel';
    sentinel.style.gridColumn = '1 / -1';
    sentinel.style.height = '1px';
    sentinel.setAttribute('aria-hidden', 'true');
    cardsGrid.appendChild(sentinel);

    let renderedCount = 0;
    const renderNextChunk = () => {
        if (renderedCount >= totalCount) {
            return;
        }
        const end = Math.min(renderedCount + CARD_RENDER_CHUNK_SIZE, totalCount);
        const parts = [];
        for (let i = renderedCount; i < end; i += 1) {
            parts.push(buildItemHtml(i));
        }
        sentinel.insertAdjacentHTML('beforebegin', parts.join(''));
        renderedCount = end;
        if (typeof postBatchHook === 'function') {
            postBatchHook();
        }
        if (renderedCount >= totalCount) {
            if (activeCardChunkObserver) {
                activeCardChunkObserver.disconnect();
                activeCardChunkObserver = null;
            }
            sentinel.remove();
        }
    };

    renderNextChunk();

    while (renderedCount < totalCount) {
        const rect = sentinel.getBoundingClientRect();
        if (rect.top > window.innerHeight + 600) {
            break;
        }
        renderNextChunk();
    }

    if (renderedCount < totalCount) {
        if (typeof IntersectionObserver === 'function') {
            activeCardChunkObserver = new IntersectionObserver((entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) {
                        renderNextChunk();
                    }
                }
            }, { rootMargin: '600px 0px 600px 0px' });
            activeCardChunkObserver.observe(sentinel);
        } else {
            while (renderedCount < totalCount) {
                renderNextChunk();
            }
        }
    }
}

function displayCards(cards) {
    updateCompactPopoverLayout = null;
    syncSourceDeckFilterMenu();
    restoreType4GeneratorPanel();
    sortedCards = getSortedCardsForDisplay(cards);
    const queueHighlightMap = getQueueHighlightMap(cards);
    updateCardsQueueLegendVisibility(sortedCards.length);

    if (sortedCards.length === 0) {
        if (activeCardChunkObserver) {
            activeCardChunkObserver.disconnect();
            activeCardChunkObserver = null;
        }
        const hasPersonalEditor = supportsPersonalDeckEditor();
        const optInChip = '<strong class="empty-state-action"><span data-icon="layers" data-icon-size="16" data-icon-stroke="2.2"></span> Manage Deck Opt-in</strong>';
        const personalChip = '<strong class="empty-state-action"><span data-icon="pencil" data-icon-size="16" data-icon-stroke="2.2"></span> Personal Deck Editor</strong>';
        const emptyStateHint = hasPersonalEditor
            ? `Click ${optInChip} above to enable shared decks, or ${personalChip} to add your own cards.`
            : `Click ${optInChip} above to enable shared decks for this subject.`;
        cardsGrid.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1;"><h3>No cards in bank</h3><p>${emptyStateHint}</p></div>`;
        if (window.hydrateIcons) window.hydrateIcons(cardsGrid);
        cardsGrid.classList.remove('short-view');
        cardsGrid.style.removeProperty('--type1-chinese-front-size-rem');
        renderCardsSelectionBar();
        return;
    }

    const hasCompactPopover = currentCardViewMode === 'short' && expandedCompactCardIds.size > 0;
    const visibleCards = hasCompactPopover
        ? getCompactPopoverFrozenOrder(sortedCards)
        : sortedCards;
    if (currentCardViewMode === 'long') {
        cardsGrid.classList.remove('short-view');
        renderCardsInChunks(
            visibleCards.length,
            (index) => {
                const card = visibleCards[index];
                const cardId = String(card && card.id ? card.id : '');
                return buildLongCardMarkup(card, {
                    trailingActionHtml: buildExpandedCardDeleteButtonMarkup(card),
                    queueHighlight: queueHighlightMap.get(cardId) || '',
                });
            },
            applyChineseCardFrontUniformSize,
        );
        renderCardsSelectionBar();
        return;
    }

    const visibleIds = new Set(
        visibleCards
            .map((card) => String(card && card.id ? card.id : ''))
            .filter((value) => value.length > 0)
    );
    for (const expandedId of [...expandedCompactCardIds]) {
        if (!visibleIds.has(expandedId)) {
            expandedCompactCardIds.delete(expandedId);
        }
    }

    const expandedCard = visibleCards.find((card) => expandedCompactCardIds.has(String(card && card.id ? card.id : '')));
    const hasExpandedCards = Boolean(expandedCard);
    cardsGrid.classList.add('short-view');
    if (!hasExpandedCards) {
        cardsGrid.style.removeProperty('--type1-chinese-front-size-rem');
    }
    renderCardsInChunks(
        visibleCards.length,
        (index) => {
            const card = visibleCards[index];
            return buildCompactCardMarkup(card, {
                queueHighlight: queueHighlightMap.get(String(card && card.id ? card.id : '')) || '',
            });
        },
        null,
        { renderAll: true },
    );
    if (expandedCard) {
        renderCompactCardPopover(
            expandedCard,
            queueHighlightMap.get(String(expandedCard.id || '')) || '',
        );
        applyChineseCardFrontUniformSize();
    }
    renderCardsSelectionBar();
}

function resetAndDisplayCards(cards) {
    refreshSourceDeckFilterMenu();
    displayCards(cards);
}

// =====================================================================
// === 3. Bulk-input parsers + preview helpers
// =====================================================================
function updateAddReadingButtonCount() {
    if (!addReadingBtn || !chineseCharInput) {
        return;
    }
    addReadingBtn.textContent = 'Confirm';
    if (isReadingBulkAdding) {
        addReadingBtn.disabled = true;
        if (personalDeckPreviewSummary) personalDeckPreviewSummary.textContent = personalDeckMode === 'preview' ? 'Adding…' : 'Preparing preview…';
        return;
    }
    if (typeof personalDeckMode !== 'undefined' && personalDeckMode === 'preview') {
        addReadingBtn.disabled = false;
        if (personalDeckPreviewSummary) {
            const count = personalDeckPreviewTableBody?.rows.length || 0;
            personalDeckPreviewSummary.textContent = `${count} card${count === 1 ? '' : 's'} ready`;
        }
        return;
    }
    const englishBackMode = isType1ChineseEnglishBackMode();
    const type2Mode = isType2Behavior();
    let dedupStats;
    if (englishBackMode) {
        dedupStats = getType1EnglishBackBulkInputStats(chineseCharInput.value);
    } else if (type2Mode) {
        dedupStats = isChineseSpecificLogic
            ? getType2ChineseBulkInputStats(chineseCharInput.value)
            : getType2GenericBulkInputStats(chineseCharInput.value);
    } else {
        dedupStats = getType1ChineseBulkInputStats(chineseCharInput.value);
    }
    const hasInput = String(chineseCharInput.value || '').trim().length > 0;
    if (addCardStatusMessage && addCardStatusMessage.textContent === TYPE2_MIXED_FORMAT_ERROR) {
        showStatusMessage('');
    }
    if (dedupStats.mixedFormat) {
        addReadingBtn.disabled = !hasInput;
        if (personalDeckPreviewSummary) personalDeckPreviewSummary.textContent = 'Mixed input formats';
        return;
    }
    addReadingBtn.disabled = englishBackMode ? !hasInput : dedupStats.uniqueCount <= 0;
    if (personalDeckPreviewSummary) {
        const count = dedupStats.uniqueCount;
        const duplicates = dedupStats.dedupedCount;
        personalDeckPreviewSummary.textContent = `${count} card${count === 1 ? '' : 's'} ready`
            + (duplicates > 0 ? ` · ${duplicates} duplicate${duplicates === 1 ? '' : 's'} removed` : '');
    }
}

function setReadingBulkAddBusy(isBusy) {
    if (!addReadingBtn || !chineseCharInput) {
        return;
    }
    isReadingBulkAdding = !!isBusy;
    addReadingBtn.disabled = isReadingBulkAdding;
    chineseCharInput.disabled = isReadingBulkAdding;
    if (personalDeckClearBtn) personalDeckClearBtn.disabled = isReadingBulkAdding;
    if (personalDeckBackBtn) personalDeckBackBtn.disabled = isReadingBulkAdding;
    updateAddReadingButtonCount();
}

function getType1ChineseBulkInputStats(text) {
    const matches = String(text || '').match(/\p{Script=Han}/gu);
    const values = Array.isArray(matches) ? matches : [];
    const uniqueValues = [...new Set(values)];
    return {
        totalCount: values.length,
        uniqueCount: uniqueValues.length,
        dedupedCount: Math.max(0, values.length - uniqueValues.length),
        uniqueValues,
    };
}

function getType2ChineseBulkInputStats(text) {
    const normalized = String(text || '').replace(/\uff0c/g, ',');
    const lines = normalized
        .split(/\r?\n/)
        .map((raw) => String(raw || '').trim())
        .filter((line) => line.length > 0);
    if (lines.length === 0) {
        return { totalCount: 0, uniqueCount: 0, dedupedCount: 0, uniqueValues: [], mixedFormat: false };
    }
    const hasCsv = lines.some((line) => line.includes(','));
    const hasBlob = lines.some((line) => !line.includes(','));
    if (hasCsv && hasBlob) {
        return { totalCount: 0, uniqueCount: 0, dedupedCount: 0, uniqueValues: [], mixedFormat: true };
    }
    if (hasCsv) {
        const fronts = [];
        lines.forEach((line) => {
            const idx = line.indexOf(',');
            const front = line.slice(0, idx).trim();
            let back = line.slice(idx + 1).trim();
            if (!back) back = front;
            if (!front || !back) return;
            fronts.push(front);
        });
        const uniqueValues = [...new Set(fronts)];
        return {
            totalCount: fronts.length,
            uniqueCount: uniqueValues.length,
            dedupedCount: Math.max(0, fronts.length - uniqueValues.length),
            uniqueValues,
            mixedFormat: false,
        };
    }
    const matches = String(text || '').match(/[\u3400-\u9FFF\uF900-\uFAFF]+/g);
    const rawValues = Array.isArray(matches) ? matches : [];
    const values = rawValues
        .map((token) => String(token || '').trim())
        .filter((token) => token.length > 0);
    const uniqueValues = [...new Set(values)];
    return {
        totalCount: values.length,
        uniqueCount: uniqueValues.length,
        dedupedCount: Math.max(0, values.length - uniqueValues.length),
        uniqueValues,
        mixedFormat: false,
    };
}

const TYPE2_MIXED_FORMAT_ERROR = 'Mixed formats — use either "word, prompt" on every line or a word blob with no commas, not both.';

function getType2BulkPreviewRows(text, isChinese) {
    const normalized = isChinese ? String(text || '').replace(/\uff0c/g, ',') : String(text || '');
    const lines = normalized
        .split(/\r?\n/)
        .map((raw) => String(raw || '').trim())
        .filter((line) => line.length > 0);
    if (lines.length === 0) {
        return { rows: [], mixedFormat: false, format: null };
    }
    const hasCsv = lines.some((line) => line.includes(','));
    const hasBlob = lines.some((line) => !line.includes(','));
    if (hasCsv && hasBlob) {
        return { rows: [], mixedFormat: true, format: null };
    }
    const rows = [];
    const seen = new Set();
    if (hasCsv) {
        lines.forEach((line) => {
            const idx = line.indexOf(',');
            const front = line.slice(0, idx).trim();
            let back = line.slice(idx + 1).trim();
            if (!back) back = front;
            if (!front) return;
            if (seen.has(front)) return;
            seen.add(front);
            rows.push({ front, back });
        });
        return { rows, mixedFormat: false, format: 'csv' };
    }
    if (isChinese) {
        const matches = String(text || '').match(/[\u3400-\u9FFF\uF900-\uFAFF]+/g) || [];
        matches.forEach((token) => {
            const t = String(token || '').trim();
            if (!t || seen.has(t)) return;
            seen.add(t);
            rows.push({ front: t, back: t });
        });
    } else {
        lines.forEach((line) => {
            line.split(/\s+/).forEach((tok) => {
                const t = String(tok || '').trim();
                if (!t || seen.has(t)) return;
                seen.add(t);
                rows.push({ front: t, back: t });
            });
        });
    }
    return { rows, mixedFormat: false, format: 'blob' };
}

function getType2GenericBulkInputStats(text) {
    const lines = String(text || '')
        .split(/\r?\n/)
        .map((raw) => String(raw || '').trim())
        .filter((line) => line.length > 0);
    if (lines.length === 0) {
        return { totalCount: 0, uniqueCount: 0, dedupedCount: 0, uniqueValues: [], mixedFormat: false };
    }
    const hasCsv = lines.some((line) => line.includes(','));
    const hasBlob = lines.some((line) => !line.includes(','));
    if (hasCsv && hasBlob) {
        return { totalCount: 0, uniqueCount: 0, dedupedCount: 0, uniqueValues: [], mixedFormat: true };
    }
    const fronts = [];
    lines.forEach((line) => {
        if (hasCsv) {
            const idx = line.indexOf(',');
            const front = line.slice(0, idx).trim();
            if (front) fronts.push(front);
        } else {
            line.split(/\s+/).forEach((tok) => {
                const trimmed = String(tok || '').trim();
                if (trimmed) fronts.push(trimmed);
            });
        }
    });
    const uniqueValues = [...new Set(fronts)];
    return {
        totalCount: fronts.length,
        uniqueCount: uniqueValues.length,
        dedupedCount: Math.max(0, fronts.length - uniqueValues.length),
        uniqueValues,
        mixedFormat: false,
    };
}

function getType1EnglishBackBulkInputStats(text) {
    const lines = String(text || '').replace(/\uff0c/g, ',').split(/\r?\n/);
    const entries = [];
    const errors = [];
    const byFront = new Map();
    let dedupedCount = 0;
    lines.forEach((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return;
        const comma = line.indexOf(',');
        const fronts = comma < 0 ? line.split(/\s+/) : [line.slice(0, comma).trim()];
        const back = comma < 0 ? '' : line.slice(comma + 1).trim();
        if (fronts.some(front => !/^[\u3400-\u9FFF\uF900-\uFAFF]+$/.test(front))) {
            errors.push({ lineNumber: idx + 1, line });
            return;
        }
        for (const front of fronts) {
            const existing = byFront.get(front);
            if (existing) {
                dedupedCount += 1;
                if (!existing.back && back) existing.back = back;
                continue;
            }
            const entry = { front, back };
            byFront.set(front, entry);
            entries.push(entry);
        }
    });
    return {
        entries,
        errors,
        totalCount: entries.length + dedupedCount,
        uniqueCount: entries.length,
        dedupedCount,
    };
}

// =====================================================================
// === 4. Shared-deck card mutations (skip, recording download)
// =====================================================================
async function loadSharedDeckCards(options = {}) {
    const requestId = sharedDeckCardsResponseTracker
        ? sharedDeckCardsResponseTracker.begin()
        : 0;
    try {
        const url = new URL(buildSharedDeckApiUrl('shared-decks/cards'));
        const response = await fetch(url.toString());
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.error || `Failed to load merged cards (HTTP ${response.status})`);
        }
        if (sharedDeckCardsResponseTracker && !sharedDeckCardsResponseTracker.shouldApply(requestId)) {
            return;
        }

        const hadQueueSettingChanges = hasQueueSettingsChanges();
        const previousCardCount = Array.isArray(currentCards) ? currentCards.length : 0;
        currentCards = Array.isArray(data.cards) ? data.cards : [];
        currentPracticePrioritySubjectBaseline = data.practice_priority_subject_baseline
            || { p50_correct_time: null, p95_correct_time: null, correct_sample_count: 0 };
        updateSessionCardCountCapFromCardsPayload(data);
        const normalizedSessionCount = normalizeSessionCountInputValue();
        if (!hadQueueSettingChanges) {
            setQueueSettingsBaseline(normalizedSessionCount);
        }
        await maybeAutoSetSessionCountForNewCards(previousCardCount, currentCards.length);
        updateQueueMixLegend();

        const skippedCount = Number.isInteger(Number.parseInt(data.skipped_card_count, 10))
            ? Number.parseInt(data.skipped_card_count, 10)
            : currentCards.filter((card) => !!card.skip_practice).length;
        currentSkippedCardCount = skippedCount;
        resetAndDisplayCards(currentCards);
    } catch (error) {
        console.error('Error loading shared category cards:', error);
        showError(error.message || `Failed to load shared ${getCurrentCategoryDisplayName()} cards.`);
        currentCards = [];
        resetAndDisplayCards(currentCards);
        if (options.throwOnError) throw error;
    }
}

async function updateSharedType1CardSkip(cardId, skipped, options = {}) {
    const reloadCards = options.reloadCards !== false;
    const response = await fetch(buildSharedDeckApiUrl(`shared-decks/cards/${cardId}/skip`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skipped })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(result.error || `Failed to update skip (HTTP ${response.status})`);
    }
    if (reloadCards) {
        await loadSharedDeckCards();
    }
    showError('');
}

async function updateSharedType1CardsSkipBulk(cardIds, skipped) {
    const normalizedIds = [...new Set(
        (Array.isArray(cardIds) ? cardIds : [])
            .map((value) => Number.parseInt(value, 10))
            .filter((value) => Number.isInteger(value))
    )];
    if (normalizedIds.length <= 0) {
        return { updated_count: 0, skip_practice: Boolean(skipped) };
    }
    const response = await fetch(buildSharedDeckApiUrl('shared-decks/cards/skip-bulk'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            card_ids: normalizedIds,
            skipped: Boolean(skipped),
        }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(result.error || `Failed to update skip (HTTP ${response.status})`);
    }
    showError('');
    return result;
}

async function applySelectedCardsSkip(targetSkipped) {
    if (isBulkSkipActionInFlight) {
        return;
    }
    const selectedCards = getSelectedCardObjects();
    const cardsToUpdate = selectedCards.filter((card) => Boolean(card.skip_practice) !== Boolean(targetSkipped));
    if (cardsToUpdate.length <= 0) {
        renderCardsSelectionBar();
        return;
    }
    isBulkSkipActionInFlight = true;
    renderCardsSelectionBar();
    try {
        showError('');
        showSuccess('');
        showCardsBulkActionMessage('');
        const cardIds = cardsToUpdate.map((card) => Number.parseInt(card && card.id, 10)).filter((id) => Number.isInteger(id));
        const result = await updateSharedType1CardsSkipBulk(cardIds, targetSkipped);
        const successCount = Math.max(0, Number.parseInt(result && result.updated_count, 10) || 0);
        const failedCount = Math.max(0, cardIds.length - successCount);
        await loadSharedDeckCards();
        if (failedCount > 0 && successCount > 0) {
            showCardsBulkActionMessage(
                `${targetSkipped ? 'Skipped' : 'Unskipped'} ${successCount} card(s); failed ${failedCount}.`,
                true
            );
        } else if (failedCount > 0) {
            showCardsBulkActionMessage(`Failed to update ${failedCount} card(s).`, true);
        } else if (successCount > 0) {
            showCardsBulkActionMessage(`${targetSkipped ? 'Skipped' : 'Unskipped'} ${successCount} card(s).`, false);
        }
    } catch (error) {
        console.error('Error applying bulk skip to selected cards:', error);
        showCardsBulkActionMessage(error.message || 'Failed to update selected cards.', true);
    } finally {
        isBulkSkipActionInFlight = false;
        renderCardsSelectionBar();
    }
}

async function downloadSelectedType3Recordings() {
    if (!isType3Behavior() || isBulkDownloadInFlight) {
        return;
    }
    const selectedCards = getSelectedCardObjects();
    const cardIds = selectedCards
        .map((card) => Number.parseInt(card && card.id, 10))
        .filter((id) => Number.isInteger(id) && id > 0);
    if (cardIds.length === 0) {
        showCardsBulkActionMessage('Select at least one card to download.', true);
        return;
    }
    isBulkDownloadInFlight = true;
    renderCardsSelectionBar();
    try {
        showError('');
        showSuccess('');
        showCardsBulkActionMessage('');
        const url = `${API_BASE}/kids/${encodeURIComponent(String(kidId))}/lesson-reading/recordings/download-zip`;
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ card_ids: cardIds }),
        });
        if (!response.ok) {
            let message = `Failed to download recordings (HTTP ${response.status}).`;
            try {
                const errorBody = await response.json();
                if (errorBody && errorBody.error) {
                    message = errorBody.error;
                }
            } catch (_e) {}
            throw new Error(message);
        }
        const blob = await response.blob();
        const disposition = response.headers.get('Content-Disposition') || '';
        let filename = 'recordings.zip';
        const match = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
        if (match && match[1]) {
            try {
                filename = decodeURIComponent(match[1]);
            } catch (_e) {
                filename = match[1];
            }
        }
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
        showCardsBulkActionMessage(`Downloaded ${cardIds.length} card(s).`, false);
    } catch (error) {
        console.error('Error downloading selected recordings:', error);
        showCardsBulkActionMessage(error.message || 'Failed to download recordings.', true);
    } finally {
        isBulkDownloadInFlight = false;
        renderCardsSelectionBar();
    }
}

// =====================================================================
// === 5. Personal card CRUD (preview, add, edit, delete)
// =====================================================================
async function previewPersonalDeck() {
    if (!supportsPersonalDeckEditor()) {
        return;
    }
    const text = chineseCharInput ? chineseCharInput.value : '';

    if (isType2Behavior()) {
        const result = getType2BulkPreviewRows(text, isChineseSpecificLogic);
        if (result.mixedFormat) {
            showStatusMessage(TYPE2_MIXED_FORMAT_ERROR, true);
            return;
        }
        if (!result.rows.length) {
            showError(isChineseSpecificLogic
                ? 'Please enter at least one Chinese word/phrase'
                : 'Please enter at least one word');
            return;
        }
        showStatusMessage('');
        showError('');
        showSuccess('');
        renderPersonalDeckPreviewTable(result.rows, { frontLabel: 'Word', backLabel: 'Prompt' });
        setPersonalDeckMode('preview');
        return;
    }

    if (isType1ChineseEnglishBackMode()) {
        const stats = getType1EnglishBackBulkInputStats(text);
        if (stats.errors.length > 0) {
            const badLines = stats.errors.slice(0, 3).map((e) => `line ${e.lineNumber}`).join(', ');
            const more = stats.errors.length > 3 ? ` (+${stats.errors.length - 3} more)` : '';
            showStatusMessage(`Invalid format on ${badLines}${more}. ${TYPE1_ENGLISH_BACK_FORMAT_HINT}`, true);
            return;
        }
        if (stats.entries.length === 0) {
            showError('Please enter at least one Chinese word or phrase.');
            return;
        }
        showStatusMessage('');
        showError('');
        showSuccess('');
        const missing = stats.entries.filter(entry => !entry.back);
        if (missing.length) {
            setReadingBulkAddBusy(true);
            try {
                const meanings = await window.DeckCreateCommon.fetchChineseCharacterBackMap(
                    API_BASE, missing.map(entry => entry.front), 'english'
                );
                for (const entry of missing) {
                    entry.back = String(meanings[entry.front] || '').trim();
                }
            } catch (error) {
                showStatusMessage('English preview unavailable. Missing meanings will be looked up on save.', true);
            } finally {
                setReadingBulkAddBusy(false);
            }
        }
        renderPersonalDeckPreviewTable(stats.entries, { frontLabel: 'Chinese', backLabel: 'English' });
        setPersonalDeckMode('preview');
        return;
    }

    const chineseChars = getType1ChineseBulkInputStats(text).uniqueValues;
    if (chineseChars.length === 0) {
        showError('Please enter at least one Chinese character.');
        return;
    }
    showStatusMessage('');
    showError('');
    showSuccess('');
    try {
        setReadingBulkAddBusy(true);
        const backMap = await window.DeckCreateCommon.fetchChineseCharacterBackMap(
            API_BASE,
            chineseChars,
            'pinyin',
        );
        const rows = chineseChars.map((ch) => ({
            front: ch,
            back: String(backMap[ch] || '').trim(),
        }));
        renderPersonalDeckPreviewTable(rows, { frontLabel: 'Character', backLabel: 'Pinyin (auto)' });
        setPersonalDeckMode('preview');
    } catch (error) {
        console.error('Preview failed:', error);
        showError(error.message || 'Failed to generate pinyin preview.');
    } finally {
        setReadingBulkAddBusy(false);
    }
}

async function addOrphanCards() {
    if (isReadingBulkAdding) {
        return;
    }
    if (!supportsPersonalDeckEditor()) {
        return;
    }
    try {
        setReadingBulkAddBusy(true);
        showStatusMessage('');
        showError('');
        showSuccess('');

        const input = String(chineseCharInput ? chineseCharInput.value : '').trim();
        if (isType2Behavior()) {
            const tokenCount = isChineseSpecificLogic
                ? getType2ChineseBulkInputStats(input).uniqueCount
                : getType2GenericBulkInputStats(input).uniqueCount;
            if (tokenCount === 0) {
                showError(isChineseSpecificLogic
                    ? 'Please enter at least one Chinese word/phrase'
                    : 'Please enter at least one word');
                return;
            }

            const response = await fetch(buildType2ApiUrl('cards/bulk'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    categoryKey,
                    text: input,
                }),
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) {
                throw new Error(result.error || `Failed to add cards (HTTP ${response.status})`);
            }
            addCardForm.reset();
            setPersonalDeckMode('edit');
            updateAddReadingButtonCount();
            await loadSharedType1Decks();
            setManageModalOpen(personalDeckModal, false);
            return;
        }

        let cardsPayload;
        if (isType1ChineseEnglishBackMode()) {
            const stats = getType1EnglishBackBulkInputStats(input);
            if (stats.errors.length > 0) {
                const badLines = stats.errors.slice(0, 3).map((e) => `line ${e.lineNumber}`).join(', ');
                const more = stats.errors.length > 3 ? ` (+${stats.errors.length - 3} more)` : '';
                showStatusMessage(`Invalid format on ${badLines}${more}. ${TYPE1_ENGLISH_BACK_FORMAT_HINT}`, true);
                return;
            }
            if (stats.entries.length === 0) {
                showStatusMessage(`No entries to add. ${TYPE1_ENGLISH_BACK_FORMAT_HINT}`, true);
                return;
            }
            cardsPayload = stats.entries;
        } else {
            const chineseChars = getType1ChineseBulkInputStats(input).uniqueValues;
            if (chineseChars.length === 0) {
                showError('Please enter at least one Chinese character');
                return;
            }
            cardsPayload = chineseChars.map((ch) => ({ front: ch, back: '' }));
        }

        const addUrl = withCategoryKey(new URL(`${API_BASE}/kids/${kidId}/cards/bulk`));
        const response = await fetch(addUrl.toString(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                categoryKey,
                cards: cardsPayload,
            }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(result.error || `Failed to add cards (HTTP ${response.status})`);
        }

        addCardForm.reset();
        setPersonalDeckMode('edit');
        updateAddReadingButtonCount();
        await loadSharedType1Decks();
        setManageModalOpen(personalDeckModal, false);
    } catch (error) {
        console.error('Error adding orphan cards:', error);
        showStatusMessage('');
        showError(error.message || 'Failed to add cards.');
    } finally {
        setReadingBulkAddBusy(false);
    }
}

function editType2CardPrompt(button) {
    if (!isType2Behavior()) return;
    const card = currentCards.find(item => String(item.id) === button.dataset.cardId);
    const row = button.closest('.card-pronunciation');
    if (!card || !row) return;

    const original = String(card.back || card.front || '').trim();
    const form = document.createElement('form');
    form.className = 'writing-prompt-editor';
    form.innerHTML = `
        <input class="paradigm-input" type="text" aria-label="Voice prompt" required>
        <div class="paradigm-edit-actions">
            <button type="button" class="paradigm-edit-action paradigm-edit-action--cancel">Cancel</button>
            <button type="submit" class="paradigm-edit-action paradigm-edit-action--confirm">Confirm</button>
        </div>
        <span class="paradigm-note inline-validation-status is-error hidden" role="alert"></span>
    `;
    const input = form.querySelector('input');
    const cancel = form.querySelector('button[type="button"]');
    const confirm = form.querySelector('button[type="submit"]');
    const errorText = form.querySelector('[role="alert"]');
    const play = row.querySelector('.card-audio-play');
    row.replaceChildren(play, form);
    input.value = original;
    input.focus({ preventScroll: true });
    input.select();
    confirm.disabled = true;

    function finish() {
        play.disabled = false;
        form.remove();
        row.insertAdjacentHTML('beforeend', buildWritingPromptContent(card));
        row.querySelector('.type2-prompt-edit').focus({ preventScroll: true });
    }

    cancel.addEventListener('click', finish);
    form.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !event.isComposing && !cancel.disabled) {
            event.preventDefault();
            event.stopPropagation();
            finish();
        }
    });
    input.addEventListener('input', () => {
        const value = input.value.trim();
        confirm.disabled = !value || value === original;
        errorText.classList.add('hidden');
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (confirm.disabled) return;
        const back = input.value.trim();
        play.disabled = input.disabled = cancel.disabled = confirm.disabled = true;
        try {
            const response = await fetch(buildType2ApiUrl(`cards/${encodeURIComponent(card.id)}`), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ back, categoryKey }),
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
            Object.assign(card, {
                back: payload.back,
                audio_file_name: payload.audio_file_name,
                audio_mime_type: payload.audio_mime_type,
                audio_url: payload.audio_url,
                prompt_audio_url: payload.prompt_audio_url,
                thumb_down_count: 0,
            });
            finish();
        } catch (error) {
            play.disabled = input.disabled = cancel.disabled = confirm.disabled = false;
            errorText.textContent = error.message || 'Failed to update voice prompt';
            errorText.classList.remove('hidden');
            input.focus();
        }
    });
}

async function deleteExpandedPersonalCard(cardId) {
    const targetCard = (Array.isArray(currentCards) ? currentCards : []).find((card) => String(card && card.id) === String(cardId));
    if (!targetCard) {
        showError('Card not found.');
        return;
    }
    if (!canDeleteExpandedCard(targetCard)) {
        showError('Only Personal Deck cards can be deleted here.');
        return;
    }
    if (hasPracticedCardAttempts(targetCard)) {
        showError('Cards with practice history cannot be deleted.');
        return;
    }

    const requestUrl = isType2Behavior()
        ? buildType2ApiUrl(`cards/${encodeURIComponent(cardId)}`)
        : buildType1PersonalCardApiUrl(cardId);
    const response = await fetch(requestUrl, {
        method: 'DELETE',
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        showError(result.error || 'Failed to delete card.');
        return;
    }

    expandedCompactCardIds.delete(String(cardId));
    showError('');
    showSuccess('Card deleted.');
    await loadSharedType1Decks();
}

async function deleteSelectedPersonalCards() {
    if (isBulkDeleteActionInFlight) {
        return;
    }
    const selectedCards = getSelectedCardObjects();
    const deletable = selectedCards.filter(
        (card) => canDeleteExpandedCard(card) && !hasPracticedCardAttempts(card)
    );
    if (deletable.length === 0 || deletable.length !== selectedCards.length) {
        return;
    }
    const confirmed = window.confirm(
        `Delete ${deletable.length} card${deletable.length === 1 ? '' : 's'}? This cannot be undone.`
    );
    if (!confirmed) {
        return;
    }
    isBulkDeleteActionInFlight = true;
    renderCardsSelectionBar();
    let successCount = 0;
    let failedCount = 0;
    try {
        showError('');
        showSuccess('');
        showCardsBulkActionMessage('');
        for (const card of deletable) {
            const cardId = String(card && card.id ? card.id : '').trim();
            if (!cardId) {
                failedCount += 1;
                continue;
            }
            const requestUrl = isType2Behavior()
                ? buildType2ApiUrl(`cards/${encodeURIComponent(cardId)}`)
                : buildType1PersonalCardApiUrl(cardId);
            try {
                const response = await fetch(requestUrl, { method: 'DELETE' });
                if (response.ok) {
                    successCount += 1;
                    expandedCompactCardIds.delete(cardId);
                    selectedCardIds.delete(cardId);
                } else {
                    failedCount += 1;
                }
            } catch (_e) {
                failedCount += 1;
            }
        }
        await loadSharedType1Decks();
        if (failedCount > 0 && successCount > 0) {
            showCardsBulkActionMessage(
                `Deleted ${successCount} card(s); failed ${failedCount}.`,
                true
            );
        } else if (failedCount > 0) {
            showCardsBulkActionMessage(`Failed to delete ${failedCount} card(s).`, true);
        } else if (successCount > 0) {
            showCardsBulkActionMessage(`Deleted ${successCount} card(s).`, false);
        }
    } finally {
        isBulkDeleteActionInFlight = false;
        renderCardsSelectionBar();
    }
}

// =====================================================================
// === 6. Cards grid click handler
// =====================================================================
async function handleCardsGridClick(event) {
    const actionBtn = event.target.closest('[data-action]');
    if (!actionBtn) {
        return;
    }
    const action = actionBtn.dataset.action;

    if (action === 'toggle-select') {
        event.preventDefault();
        toggleCardSelection(actionBtn.dataset.cardId);
        return;
    }

    if (action === 'open-type4-generator') {
        const cardId = String(actionBtn.dataset.cardId || '').trim();
        if (!cardId) {
            return;
        }
        const card = (Array.isArray(currentCards) ? currentCards : []).find(
            (item) => String(item && item.id ? item.id : '') === cardId
        );
        if (!card) {
            showError('Representative card not found.');
            return;
        }
        openType4GeneratorModal(card);
        return;
    }

    if (action === 'open-card-records') {
        const cardId = String(actionBtn.dataset.cardId || '').trim();
        if (!cardId) {
            return;
        }
        const card = (Array.isArray(currentCards) ? currentCards : []).find(
            (item) => String(item && item.id ? item.id : '') === cardId
        );
        if (!card) {
            showError('Card not found.');
            return;
        }
        window.location.href = buildCardReportHref(card);
        return;
    }

    if (action === 'expand-compact') {
        const cardId = String(actionBtn.dataset.cardId || '').trim();
        if (!cardId) {
            return;
        }
        if (expandedCompactCardIds.has(cardId)) {
            await closeCompactCardPopover();
        } else {
            expandedCompactCardIds.clear();
            freezeCompactPopoverOrder(currentCards);
            expandedCompactCardIds.add(cardId);
            displayCards(currentCards);
        }
        return;
    }

    if (action === 'load-play-audio') {
        const cardId = actionBtn.dataset.cardId;
        if (!cardId) {
            return;
        }
        const targetCard = (Array.isArray(currentCards) ? currentCards : []).find((card) => String(card.id) === String(cardId));
        if (!targetCard) {
            showError('Card not found.');
            return;
        }
        if (!promptPreviewPlayer) {
            showError('Audio player unavailable on this page.');
            return;
        }
        const promptUrls = promptPreviewPlayer.buildPromptUrls(targetCard);
        if (promptUrls.length === 0) {
            showError('No audio found for this card.');
            return;
        }
        showError('');
        promptPreviewPlayer.playUrls(promptUrls);
        return;
    }

    if (action === 'edit-back') {
        editType2CardPrompt(actionBtn);
        return;
    }

    if (action === 'delete-personal-card') {
        const cardId = actionBtn.dataset.cardId;
        if (!cardId) {
            return;
        }
        try {
            actionBtn.disabled = true;
            await deleteExpandedPersonalCard(cardId);
        } finally {
            actionBtn.disabled = false;
        }
        return;
    }

    if (action !== 'toggle-skip') {
        return;
    }
    event.preventDefault();

    const cardId = actionBtn.dataset.cardId;
    if (!cardId) {
        return;
    }

    const currentlySkipped = actionBtn.dataset.skipped === 'true';
    const targetSkipped = !currentlySkipped;
    const keepCompactPopoverInPlace = currentCardViewMode === 'short'
        && expandedCompactCardIds.has(String(cardId));
    try {
        actionBtn.disabled = true;
        if (isBulkSkipActionInFlight) {
            return;
        }
        await updateSharedType1CardSkip(cardId, targetSkipped, {
            reloadCards: !keepCompactPopoverInPlace,
        });
        if (keepCompactPopoverInPlace) {
            for (const card of currentCards) {
                if (String(card && card.id ? card.id : '') === String(cardId)) {
                    card.skip_practice = targetSkipped;
                }
            }
            currentSkippedCardCount = Math.max(0, currentSkippedCardCount + (targetSkipped ? 1 : -1));
            compactPopoverResortPending = true;
            displayCards(currentCards);
        }
    } catch (error) {
        console.error('Error updating shared category card skip:', error);
        showError(error.message || 'Failed to update skip status.');
    } finally {
        actionBtn.disabled = false;
    }
}

// =====================================================================
// === 7. Kid info + decks loaders + queue settings save
// =====================================================================
function applyKidInfo(kid) {
    const categoryMetaMap = getDeckCategoryMetaMap(kid);
    const categoryMeta = categoryMetaMap[categoryKey] || {};
    const displayName = String(categoryMeta && categoryMeta.display_name ? categoryMeta.display_name : '').trim();
    const behaviorType = String(categoryMeta && categoryMeta.behavior_type ? categoryMeta.behavior_type : '')
        .trim()
        .toLowerCase();
    if (
        behaviorType !== BEHAVIOR_TYPE_TYPE_I
        && behaviorType !== BEHAVIOR_TYPE_TYPE_II
        && behaviorType !== BEHAVIOR_TYPE_TYPE_III
        && behaviorType !== BEHAVIOR_TYPE_TYPE_IV
    ) {
        throw new Error(`Unsupported manage behavior type: ${behaviorType || 'unknown'}`);
    }
    currentBehaviorType = behaviorType;
    document.body.classList.toggle('type4-manage', behaviorType === BEHAVIOR_TYPE_TYPE_IV);
    currentSharedScope = (
        behaviorType === BEHAVIOR_TYPE_TYPE_IV
            ? SHARED_SCOPE_TYPE4
            : (
                behaviorType === BEHAVIOR_TYPE_TYPE_III
            ? SHARED_SCOPE_LESSON_READING
                    : (behaviorType === BEHAVIOR_TYPE_TYPE_II ? SHARED_SCOPE_TYPE2 : SHARED_SCOPE_CARDS)
            )
    );

    isChineseSpecificLogic = Boolean(categoryMeta && categoryMeta.has_chinese_specific_logic);
    currentChineseBackContent = String(categoryMeta && categoryMeta.chinese_back_content ? categoryMeta.chinese_back_content : '').trim().toLowerCase();
    syncDeckTreeUtilityButtons();
    currentCategoryDisplayName = displayName;
    currentKidName = String(kid.name || '').trim();
    applyCategoryUiText();

    if (window.PracticeUiCommon?.applyKidPageTitle) {
        window.PracticeUiCommon.applyKidPageTitle({
            titleEl: kidNameEl?.closest('h1'),
            iconEl: kidNameEl?.closest('h1')?.querySelector('.page-title-icon'),
            labelEl: kidNameEl,
            kid,
            label: 'Cards',
        });
    } else if (kidNameEl) {
        kidNameEl.textContent = 'Cards';
    }
    includeOrphanByCategory = toCategoryMap(kid[INCLUDE_ORPHAN_BY_CATEGORY_FIELD]);
    baselineIncludeOrphanInQueue = Boolean(includeOrphanByCategory[categoryKey]);
    stagedIncludeOrphanInQueue = baselineIncludeOrphanInQueue;
    const total = getSessionCountFromKid(kid);
    const safeTotal = Number.isInteger(total) ? clampSessionCardCount(total) : 0;
    if (sessionCardCountInput) {
        sessionCardCountInput.value = String(safeTotal);
    }
    syncType4CardOrderOptions();
    setQueueSettingsBaseline(safeTotal);
    applyDrillSpeedSettingsFromKid(kid);
    updateQueueMixLegend();
}

async function loadSharedType1Decks(options = {}) {
    const response = await fetch(buildSharedDeckApiUrl('shared-decks'));
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(result.error || `Failed to load predefined decks (HTTP ${response.status})`);
    }
    allDecks = Array.isArray(result.decks) ? result.decks : [];
    baselineOptedDeckIdSet = new Set(
        allDecks
            .filter((deck) => Boolean(deck.opted_in))
            .map((deck) => Number(deck.deck_id))
            .filter((deckId) => deckId > 0)
    );
    stagedOptedDeckIdSet = new Set(baselineOptedDeckIdSet);
    orphanDeck = result && typeof result.orphan_deck === 'object' && result.orphan_deck
        ? result.orphan_deck
        : null;

    renderDeckPendingInfo();
    updateQueueMixLegend();
    if (!options.skipCards) {
        await loadSharedDeckCards();
    }
}

let sharedDecksLoadPromise = null;
let sharedDeckCardsLoadPromise = null;
let sharedDeckCardsHaveLoaded = false;

function ensureSharedDecksLoaded() {
    if (!sharedDecksLoadPromise) {
        sharedDecksLoadPromise = loadSharedType1Decks({ skipCards: true })
            .catch((error) => {
                sharedDecksLoadPromise = null;
                throw error;
            });
    }
    return sharedDecksLoadPromise;
}

function ensureSharedDeckCardsLoaded() {
    if (!sharedDeckCardsLoadPromise) {
        sharedDeckCardsLoadPromise = (async () => {
            await ensureSharedDecksLoaded();
            await loadSharedDeckCards({ throwOnError: true });
            sharedDeckCardsHaveLoaded = true;
        })().catch((error) => {
            sharedDeckCardsLoadPromise = null;
            throw error;
        });
    }
    return sharedDeckCardsLoadPromise;
}

async function saveQueueSettings(saveKind = 'session') {
    showError('');

    const total = normalizeSessionCountInputValue();
    const maxSessionCount = getSessionCardCountCap();
    if (total < 0) {
        showError(`${getCurrentCategoryDisplayName()} cards/day must be 0 or more.`);
        return;
    }
    if (maxSessionCount !== null && total > maxSessionCount) {
        showError(`${getCurrentCategoryDisplayName()} cards/day must be between 0 and ${maxSessionCount}.`);
        return;
    }
    const sessionCountChanged = total !== baselineSessionCardCount;
    const drillSpeedChanged = hasDrillSpeedSettingsChanges();
    const saveSessionCount = saveKind === 'session' && sessionCountChanged;
    const saveDrillSpeed = saveKind === 'speed' && drillSpeedChanged;
    if (!saveSessionCount && !saveDrillSpeed) {
        updateQueueSettingsSaveButtonState();
        return;
    }
    const desiredDrillSpeedMs = saveDrillSpeed ? getDrillSpeedTargetInputMs() : null;
    const payload = {};
    if (saveSessionCount) {
        Object.assign(payload, buildSessionCountPayload(total));
    }
    if (saveDrillSpeed) {
        Object.assign(payload, buildDrillSpeedCutoffMsPayload(desiredDrillSpeedMs));
    }
    cancelQueuePreviewReload();
    isQueueSettingsSaving = true;
    queueSettingsSavingKind = saveKind;
    updateQueueSettingsSaveButtonState();
    const response = await fetch(`${API_BASE}/kids/${kidId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    try {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(result.error || `Failed to save settings (HTTP ${response.status})`);
        }
        if (saveSessionCount) {
            applySessionCountFromPayload(result);
            const persistedTotal = getCategoryIntValue(sessionCardCountByCategory);
            sessionCardCountInput.value = String(clampSessionCardCount(persistedTotal));
            setQueueSettingsBaseline(sessionCardCountInput.value);
        }
        if (saveDrillSpeed) {
            applyDrillSpeedCutoffMsFromPayload(result);
            baselineDrillSpeedCutoffMs = clampDrillSpeedCutoffMs(
                getCategoryIntValue(drillSpeedCutoffMsByCategory) || DEFAULT_DRILL_SPEED_CUTOFF_MS
            );
            setDrillSpeedTargetInputMs(baselineDrillSpeedCutoffMs);
        }
        updateQueueMixLegend();
        if (saveSessionCount) {
            await loadSharedDeckCards();
            await window.SheetTaskMode?.load(kidId, categoryKey);
        }
    } finally {
        isQueueSettingsSaving = false;
        queueSettingsSavingKind = '';
        updateQueueSettingsSaveButtonState();
    }
}
