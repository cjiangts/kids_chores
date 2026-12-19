// Type-IV generator: Ace code viewer setup, modal rendering, sample preview, run-example API call.
//
// Layout:
//   1. Generator message banners
//   2. Generator card lookup + Ace code-viewer setup
//   3. Sample renderer + modal renderer + preview request
//   4. Modal opener + run-example action + opt-in help text

const type4GeneratorPanel = type4GeneratorModal?.querySelector('.manage-popup-modal-body');
const type4GeneratorPanelHome = type4GeneratorPanel?.parentElement;
const type4GeneratorSamplesHome = type4GeneratorSamples?.parentElement;
const type4GeneratorRerunHome = runType4GeneratorPreviewBtn?.parentElement;
let type4GeneratorPreviewCardId = '';

function placeType4GeneratorRerun() {
    if (type4GeneratorSamples && runType4GeneratorPreviewBtn) {
        type4GeneratorSamples.appendChild(runType4GeneratorPreviewBtn);
    }
    requestAnimationFrame(() => updateCompactPopoverLayout?.());
}

function restoreType4GeneratorPanel() {
    for (const code of [type4GeneratorCodeText, type4GeneratorCodeEditor]) {
        code?.style.removeProperty('height');
        code?.style.removeProperty('max-height');
    }
    if (runType4GeneratorPreviewBtn) type4GeneratorRerunHome.appendChild(runType4GeneratorPreviewBtn);
    if (type4GeneratorSamples && type4GeneratorSamples.parentElement !== type4GeneratorSamplesHome) {
        type4GeneratorSamplesHome.appendChild(type4GeneratorSamples);
    }
    if (type4GeneratorPanel && type4GeneratorPanel.parentElement !== type4GeneratorPanelHome) {
        type4GeneratorPanelHome.appendChild(type4GeneratorPanel);
    }
}

function mountType4GeneratorInline(card, host) {
    if (!host || !type4GeneratorPanel) return;
    host.appendChild(type4GeneratorPanel);
    const samplesHost = host.closest('.card-item')?.querySelector('.type4-generator-inline-samples');
    if (samplesHost && type4GeneratorSamples) samplesHost.appendChild(type4GeneratorSamples);
    activeType4GeneratorCardId = String(card.id || '');
    renderType4GeneratorModal(card);
    requestAnimationFrame(() => {
        const source = host.closest('.card-item')?.querySelector('.card-deck-meta');
        if (source && type4GeneratorAceViewer) {
            type4GeneratorAceViewer.setOption('fontSize', getComputedStyle(source).fontSize);
        }
        type4GeneratorAceViewer?.resize();
    });
    if (!String(card.type4_generator_code || '').trim()) {
        void runType4GeneratorPreview().catch((error) => {
            if (getCurrentType4GeneratorCard() === card) {
                showType4GeneratorMessage(error.message || 'Failed to load generator.', true);
            }
        });
    }
}

// =====================================================================
// === 1. Generator message banners
// =====================================================================

function showType4GeneratorMessage(message, isError = false) {
    if (!type4GeneratorMessage) {
        return;
    }
    const text = String(message || '').trim();
    if (!text) {
        type4GeneratorMessage.textContent = '';
        type4GeneratorMessage.classList.add('hidden');
        type4GeneratorMessage.classList.remove('error');
        type4GeneratorMessage.classList.add('success');
        return;
    }
    type4GeneratorMessage.textContent = text;
    type4GeneratorMessage.classList.remove('hidden');
    type4GeneratorMessage.classList.toggle('error', !!isError);
    type4GeneratorMessage.classList.toggle('success', !isError);
}

// =====================================================================
// === 2. Generator card lookup + Ace code-viewer setup
// =====================================================================

function getCurrentType4GeneratorCard() {
    if (!activeType4GeneratorCardId) {
        return null;
    }
    return (Array.isArray(currentCards) ? currentCards : []).find(
        (card) => String(card && card.id ? card.id : '') === String(activeType4GeneratorCardId)
    ) || null;
}

function initializeType4GeneratorCodeViewer() {
    if (!type4GeneratorCodeText || !type4GeneratorCodeEditor) {
        return;
    }
    const ace = window.ace;
    if (!ace || typeof ace.edit !== 'function') {
        return;
    }
    type4GeneratorAceViewer = ace.edit(type4GeneratorCodeEditor);
    type4GeneratorAceViewer.setTheme('ace/theme/github_light_default');
    type4GeneratorAceViewer.session.setMode('ace/mode/python');
    type4GeneratorAceViewer.session.setUseSoftTabs(true);
    type4GeneratorAceViewer.session.setTabSize(4);
    type4GeneratorAceViewer.session.setUseWrapMode(true);
    type4GeneratorAceViewer.setReadOnly(true);
    type4GeneratorAceViewer.setHighlightActiveLine(false);
    type4GeneratorAceViewer.setShowPrintMargin(false);
    type4GeneratorAceViewer.setOption('fontFamily', 'ui-monospace, SFMono-Regular, Menlo, monospace');
    type4GeneratorAceViewer.setOption('fontSize', getComputedStyle(type4GeneratorCodeEditor).fontSize);
    type4GeneratorAceViewer.setOption('wrap', true);
    type4GeneratorAceViewer.setOption('showLineNumbers', true);
    type4GeneratorAceViewer.setOption('highlightGutterLine', false);
    type4GeneratorAceViewer.setOption('showFoldWidgets', false);
    type4GeneratorAceViewer.setOption('displayIndentGuides', false);
    type4GeneratorAceViewer.setOption('useWorker', false);
    type4GeneratorAceViewer.renderer.setScrollMargin(8, 8);
    type4GeneratorAceViewer.renderer.$cursorLayer.element.style.display = 'none';
    type4GeneratorCodeText.classList.add('hidden');
    type4GeneratorCodeText.setAttribute('aria-hidden', 'true');
    type4GeneratorCodeEditor.classList.remove('hidden');
    type4GeneratorCodeEditor.setAttribute('aria-hidden', 'false');
}

function setType4GeneratorCodeContent(codeText) {
    const nextCode = String(codeText || '').trim() || 'Generator code unavailable.';
    if (type4GeneratorCodeText) {
        type4GeneratorCodeText.textContent = nextCode;
    }
    if (type4GeneratorAceViewer && typeof type4GeneratorAceViewer.setValue === 'function') {
        type4GeneratorAceViewer.setValue(nextCode, -1);
        type4GeneratorAceViewer.clearSelection();
        type4GeneratorAceViewer.scrollToLine(0, true, false, () => {});
        type4GeneratorAceViewer.gotoLine(1, 0, false);
    }
}

// =====================================================================
// === 3. Sample renderer + modal renderer + preview request
// =====================================================================

function renderType4GeneratorSamples(samples = [], message = '') {
    if (!type4GeneratorSamples) {
        return;
    }
    if (runType4GeneratorPreviewBtn) type4GeneratorRerunHome.appendChild(runType4GeneratorPreviewBtn);
    const items = Array.isArray(samples) ? samples : [];
    if (!items.length) {
        type4GeneratorSamples.innerHTML = `<p class="type4-generator-empty">${escapeHtml(message || 'No example yet.')}</p>`;
        placeType4GeneratorRerun();
        return;
    }
    const sample = items[0] || {};
    const prompt = String(sample && sample.prompt ? sample.prompt : '').trim();
    const answer = String(sample && sample.answer ? sample.answer : '').trim();
    const distractors = Array.isArray(sample && sample.distractors) ? sample.distractors : [];
    const distractorMarkup = distractors.length > 0
        ? distractors.map((item) => `<code>${escapeHtml(String(item || '').trim())}</code>`).join(', ')
        : '<span class="type4-generator-empty">No distractors provided.</span>';
    type4GeneratorSamples.innerHTML = `
        <div class="type4-generator-sample-card">
            <div class="type4-generator-sample-prompt">Prompt: ${escapeHtml(prompt || '(empty prompt)')}</div>
            <div class="type4-generator-sample-answer">Answer: <code>${escapeHtml(answer || '-')}</code></div>
            <div class="type4-generator-sample-answer">Distractors: ${distractorMarkup}</div>
        </div>
    `;
    placeType4GeneratorRerun();
}

function renderType4GeneratorModal(card) {
    if (!type4GeneratorHeading || !type4GeneratorDeckText || !type4GeneratorCodeText) {
        return;
    }
    if (runType4GeneratorPreviewBtn) type4GeneratorRerunHome.appendChild(runType4GeneratorPreviewBtn);
    const sourceName = resolveCardSourceDeckName(card);
    type4GeneratorHeading.textContent = String(card && card.front ? card.front : 'Generator');
    type4GeneratorDeckText.innerHTML = `<span>${escapeHtml(String(sourceName || '-'))}</span>${buildSourceDeckEditLink(card)}`;
    const cachedCode = String(card && card.type4_generator_code ? card.type4_generator_code : '').trim();
    const cachedSamples = Array.isArray(card && card.type4_generator_samples) ? card.type4_generator_samples : [];
    setType4GeneratorCodeContent(cachedCode || '// Loading generator…');
    if (!cachedCode && type4GeneratorSamples) {
        type4GeneratorSamples.innerHTML = '<div class="app-spinner-block" role="status" aria-label="Loading example"><span class="app-spinner app-spinner--small" aria-hidden="true"></span></div>';
    } else {
        renderType4GeneratorSamples(cachedSamples, 'No example yet.');
    }
    showType4GeneratorMessage('');
    if (type4GeneratorValidateTestContainer) {
        type4GeneratorValidateTestContainer.classList.add('hidden');
        type4GeneratorValidateTestContainer.innerHTML = '';
    }
    if (runType4GeneratorPreviewBtn) {
        runType4GeneratorPreviewBtn.disabled = !card;
        const label = runType4GeneratorPreviewBtn.querySelector('.run-example-label');
        if (label) label.textContent = 'Rerun Code';
    }
    placeType4GeneratorRerun();
}

async function requestType4GeneratorPreview(card) {
    const response = await fetch(buildSharedDeckApiUrl(`shared-decks/cards/${card.id}/generator-preview`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoryKey }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(result.error || `Failed to run generator (HTTP ${response.status})`);
    }
    return result;
}

// =====================================================================
// === 4. Modal opener + run-example action + opt-in help text
// =====================================================================

function openType4GeneratorModal(card) {
    if (!card) {
        return;
    }
    restoreType4GeneratorPanel();
    activeType4GeneratorCardId = String(card.id || '');
    renderType4GeneratorModal(card);
    setManageModalOpen(type4GeneratorModal, true);
    if (type4GeneratorAceViewer && typeof type4GeneratorAceViewer.resize === 'function') {
        window.setTimeout(() => {
            type4GeneratorAceViewer.resize();
        }, 0);
    }
    if (!String(card.type4_generator_code || '').trim()) {
        void runType4GeneratorPreview().catch((error) => {
            console.error('Error loading generator details:', error);
            showType4GeneratorMessage(error.message || 'Failed to load generator.', true);
        });
    }
}

async function runType4GeneratorPreview() {
    const card = getCurrentType4GeneratorCard();
    if (!card) {
        showType4GeneratorMessage('Representative card not found.', true);
        return;
    }
    const requestCardId = String(card.id);
    if (isType4GeneratorPreviewLoading && type4GeneratorPreviewCardId === requestCardId) {
        return;
    }
    isType4GeneratorPreviewLoading = true;
    type4GeneratorPreviewCardId = requestCardId;
    if (runType4GeneratorPreviewBtn) {
        runType4GeneratorPreviewBtn.disabled = true;
        const label = runType4GeneratorPreviewBtn.querySelector('.run-example-label');
        if (label) label.textContent = 'Running...';
    }
    showType4GeneratorMessage('');
    try {
        const result = await requestType4GeneratorPreview(card);
        if (card) {
            card.type4_generator_code = String(result && result.code ? result.code : '');
            card.type4_generator_samples = Array.isArray(result && result.samples) ? result.samples : [];
        }
        if (getCurrentType4GeneratorCard() !== card) return;
        setType4GeneratorCodeContent(card && card.type4_generator_code ? card.type4_generator_code : '');
        renderType4GeneratorSamples(result.samples || [], 'No example returned.');
        const pmc = window.PracticeManageCommon;
        if (pmc && type4GeneratorValidateTestContainer) {
            const hasValidate = Boolean(result && result.has_validate);
            pmc.showOrHideValidateTestBox(type4GeneratorValidateTestContainer, hasValidate);
            if (hasValidate) {
                const previewSamples = Array.isArray(result && result.samples) ? result.samples : [];
                const previewAnswer = previewSamples.length > 0
                    ? String(previewSamples[0].answer || '').trim()
                    : '';
                pmc.renderValidateTestBox(type4GeneratorValidateTestContainer, {
                    getGeneratorCode: () => String(card && card.type4_generator_code ? card.type4_generator_code : ''),
                    getExpectedAnswer: () => previewAnswer,
                });
            }
        }
    } finally {
        if (type4GeneratorPreviewCardId === requestCardId) {
            isType4GeneratorPreviewLoading = false;
            if (runType4GeneratorPreviewBtn) {
                runType4GeneratorPreviewBtn.disabled = false;
                const label = runType4GeneratorPreviewBtn.querySelector('.run-example-label');
                if (label) label.textContent = 'Rerun Code';
            }
        }
    }
}
