window.ReadingReportCommon = (() => {
    function splitPageReference(reference) {
        const text = String(reference || '').trim();
        const separator = text.indexOf(' ');
        return {
            label: separator < 0 ? '' : text.slice(0, separator),
            value: (separator < 0 ? text : text.slice(separator + 1)).trim() || '—',
        };
    }

    function sourceLabelParts(tags) {
        return (Array.isArray(tags) ? tags.slice(1) : []).map((tag) => {
            const raw = String(tag || '').trim();
            return window.DeckCategoryCommon.parseDeckTagInput(raw).comment || raw;
        }).filter(Boolean);
    }

    return { splitPageReference, sourceLabelParts };
})();
