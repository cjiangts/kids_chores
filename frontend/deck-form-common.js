function extractSecondaryTagConfigs(tags, tagLabels) {
    const tagList = Array.isArray(tags) ? tags : [];
    const labelList = Array.isArray(tagLabels) ? tagLabels : [];
    const seen = new Set();
    return tagList
        .slice(1)
        .map((rawTag, index) => {
            const normalizedTag = deckCategoryCommon.parseDeckTagInput(rawTag).tag;
            if (!normalizedTag || seen.has(normalizedTag)) {
                return null;
            }
            const parsed = deckCategoryCommon.parseDeckTagInput(labelList[index + 1] || rawTag);
            seen.add(normalizedTag);
            return {
                tag: normalizedTag,
                comment: parsed.tag === normalizedTag ? parsed.comment : '',
            };
        })
        .filter(Boolean);
}

function renderDeckTagsHtml(tags, tagLabels) {
    const tagList = Array.isArray(tags) ? tags : [];
    if (tagList.length === 0) {
        return '-';
    }
    const labelList = Array.isArray(tagLabels) ? tagLabels : [];
    return tagList.map((tag, index) => {
        const normalizedTag = String(tag || '').trim();
        const parsed = deckCategoryCommon.parseDeckTagInput(labelList[index]);
        const text = parsed.tag === normalizedTag && parsed.label
            ? parsed.label
            : normalizedTag;
        return `<span class="shared-tag-filter-chip">${escapeHtml(text)}</span>`;
    }).join('');
}

function bindType4Highlighting(textarea, container, onEditorChange) {
    const toggle = document.getElementById('type4SyntaxHighlight');
    if (!textarea || !container || !toggle) return;
    if (!window.ace?.edit) {
        toggle.closest('label').classList.add('hidden');
        return;
    }

    let editor = null;
    function updateMode() {
        const enabled = toggle.checked;
        if (enabled && !editor) {
            editor = initializeType4GeneratorEditor(container, textarea.value, (value) => {
                if (!toggle.checked || textarea.value === value) return;
                textarea.value = value;
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
            });
        } else if (enabled && editor.getValue() !== textarea.value) {
            editor.setValue(textarea.value, -1);
        }
        textarea.classList.toggle('hidden', enabled);
        container.classList.toggle('hidden', !enabled);
        container.setAttribute('aria-hidden', String(!enabled));
        onEditorChange(enabled ? editor : null);
        if (enabled) {
            editor.setReadOnly(textarea.disabled || textarea.readOnly);
            editor.resize();
        }
    }

    toggle.checked = !window.matchMedia('(pointer: coarse)').matches;
    toggle.addEventListener('change', updateMode);
    updateMode();
}

function initializeType4GeneratorEditor(container, initialValue, onChange) {
    const editor = window.ace.edit(container);
    editor.setTheme('ace/theme/github_light_default');
    editor.session.setMode('ace/mode/python');
    editor.session.setUseSoftTabs(true);
    editor.session.setTabSize(4);
    editor.session.setUseWrapMode(true);
    editor.setShowPrintMargin(false);
    editor.setHighlightActiveLine(true);
    editor.setOption('fontFamily', 'ui-monospace, SFMono-Regular, Menlo, monospace');
    editor.setOption('fontSize', getComputedStyle(container).fontSize);
    editor.setOption('wrap', true);
    editor.setOption('showLineNumbers', true);
    editor.setOption('useWorker', false);
    editor.renderer.setScrollMargin(10, 10);
    editor.setValue(String(initialValue == null ? '' : initialValue), -1);
    editor.clearSelection();
    if (typeof onChange === 'function') {
        editor.session.on('change', () => {
            onChange(editor.getValue());
        });
    }
    return editor;
}

function mountDeckTagEditor(root, { onAdd, onRemove, onConfirm, onCancel }) {
    root.innerHTML = `
        <div class="deck-tag-entry">
            <input type="text" id="newTagInput" class="paradigm-input" aria-label="Add tag"
                list="existingTagOptions" placeholder="e.g. grade3, unit1, maliping">
            <datalist id="existingTagOptions"></datalist>
            <button type="button" id="addTagBtn" class="paradigm-btn paradigm-btn--pill">Add Tag</button>
        </div>
        <div id="tagsContainer" class="deck-tags"></div>
        <div class="paradigm-note">Generated name: <span id="generatedName" class="paradigm-row-label">(auto)</span></div>
        <div id="nameStatus" role="status" class="paradigm-note inline-validation-status"></div>`;
    const input = root.querySelector('input');
    const addButton = root.querySelector('button');
    const chips = root.querySelector('.deck-tags');
    const options = root.querySelector('datalist');
    const status = root.querySelector('#nameStatus');
    addButton.addEventListener('click', onAdd);
    root.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'Escape' && onCancel) {
            event.preventDefault();
            onCancel();
        } else if (event.key === 'Enter' && event.target === input) {
            event.preventDefault();
            if (onConfirm && (event.ctrlKey || event.metaKey)) onConfirm();
            else onAdd();
        }
    });
    chips.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-tag]');
        if (button && !button.disabled) onRemove(button.dataset.tag);
    });

    let paths = [];
    let currentPath = [];
    let reserved = new Set();
    function suggest() {
        const next = new Set();
        for (const path of paths) {
            if (path[0] !== currentPath[0]) continue;
            const tag = path[currentPath.length];
            if (tag && !reserved.has(tag) && !currentPath.includes(tag)) next.add(tag);
        }
        options.replaceChildren(...Array.from(next).sort().map(tag => new Option(tag, tag)));
    }
    return {
        input, addButton, chips, name: root.querySelector('#generatedName'),
        setStatus(text, state) {
            status.textContent = text;
            status.classList.toggle('is-ok', state === 'ok');
            status.classList.toggle('is-error', state === 'error');
        },
        async loadSuggestions() {
            const response = await fetch('/api/shared-decks/tags');
            if (!response.ok) throw new Error('Failed to load tag suggestions');
            const result = await response.json();
            paths = (Array.isArray(result.tag_paths) ? result.tag_paths : [])
                .filter(Array.isArray)
                .map(path => path.map(deckCreateCommon.normalizeTag).filter(Boolean))
                .filter(path => path.length);
            suggest();
            return paths;
        },
        render(subject, items, reservedTags = new Set()) {
            currentPath = [subject, ...items.map(item => item.tag)].filter(Boolean);
            reserved = reservedTags;
            suggest();
            chips.innerHTML = items.map(item => {
                const label = escapeHtml(deckCategoryCommon.formatDeckTagLabel(item.tag, item.comment));
                if (item.locked) {
                    return `<span class="deck-tag deck-tag-locked" title="Locked by folder prefix">${icon('lock', { size: 12 })} ${label}</span>`;
                }
                return `<span class="deck-tag">${label}<button type="button" data-tag="${escapeHtml(item.tag)}" aria-label="Remove ${label}">${icon('x', { size: 14 })}</button></span>`;
            }).join('') || '<span class="paradigm-note">No additional tags yet.</span>';
        },
    };
}
