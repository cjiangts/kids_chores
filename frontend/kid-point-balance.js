// Share in-flight balance reads only. Completed results are never cached here.
window.KidPointBalance = (() => {
    const pending = new Map();

    function fromPointData(data) {
        const totals = data?.rewardBucketTotals;
        const bucket = totals && typeof totals === 'object'
            ? Object.keys(totals).find((key) => key.trim()) : undefined;
        if (bucket !== undefined) {
            const entry = totals[bucket];
            return Number.parseInt(entry?.totalPoints ?? entry ?? 0, 10) || 0;
        }
        return data && Object.prototype.hasOwnProperty.call(data, 'totalPoints')
            ? Number.parseInt(data.totalPoints, 10) || 0 : null;
    }

    function invalidate(kidId) {
        const id = String(kidId || '').trim();
        const previous = pending.get(id);
        if (previous) previous.obsolete = true;
        pending.delete(id);
    }

    function read(kidId, { refresh = false } = {}) {
        const id = String(kidId || '').trim();
        if (!id || window.AppRuntime?.isOffline || window.OfflinePracticeClient?.active) {
            return Promise.resolve(null);
        }
        if (refresh) invalidate(id);
        if (pending.has(id)) return pending.get(id).promise;
        const entry = { obsolete: false, promise: null };
        entry.promise = (async () => {
            try {
                const response = await fetch(`/api/kids/${encodeURIComponent(id)}/points?limit=1`, {
                    headers: { Accept: 'application/json' },
                });
                const data = await response.json().catch(() => ({}));
                if (entry.obsolete) return null;
                if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
                return fromPointData(data);
            } catch (error) {
                if (entry.obsolete) return null;
                throw error;
            } finally {
                if (pending.get(id) === entry) pending.delete(id);
            }
        })();
        pending.set(id, entry);
        return entry.promise;
    }

    return { read, invalidate, fromPointData };
})();
