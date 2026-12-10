// Page-local date windows shared by parent Points and kid Points.
window.PointHistoryBuffer = {
    create({ fetchJson }) {
        const windows = new Map();
        const pending = new Map();
        let generation = 0;
        const shift = (day, count) => {
            const date = new Date(`${day}T12:00:00Z`);
            date.setUTCDate(date.getUTCDate() + count);
            return date.toISOString().slice(0, 10);
        };
        const today = (timezone) => window.PointHistoryCommon.dateKeyInTimezone(new Date(), timezone);
        const keyFor = (kidId, timezone) => `${kidId}:${timezone}`;

        function find(kidId, timezone, start, end) {
            return (windows.get(keyFor(kidId, timezone)) || [])
                .find((entry) => entry.start <= start && entry.end >= end);
        }

        async function ensure(kidId, day, timezone, start, end) {
            const cached = find(kidId, timezone, start, end);
            if (cached) return cached;
            const key = keyFor(kidId, timezone);
            for (const request of pending.values()) {
                if (request.key === key && request.start <= start && request.end >= end) return request.promise;
            }
            const rangeStart = shift(day, -28);
            const rangeEnd = [shift(day, 8), shift(today(timezone), 1)].sort()[0];
            const requestKey = `${key}:${rangeStart}:${rangeEnd}`;
            const version = generation;
            const request = (async () => {
                const query = new URLSearchParams({ startDay: rangeStart, endDay: rangeEnd });
                const data = await fetchJson(`/api/kids/${encodeURIComponent(kidId)}/points?${query}`);
                const formatter = new Intl.DateTimeFormat('en-CA', {
                    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
                });
                const entries = (data.events || []).map((event) => {
                    const raw = String(event.createdAt || '');
                    const date = new Date(/(?:z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw}Z`);
                    const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
                    return { event, day: `${parts.year}-${parts.month}-${parts.day}` };
                });
                const entry = { start: rangeStart, end: rangeEnd, data, entries, snapshots: new Map() };
                if (version === generation) {
                    windows.set(key, [entry, ...(windows.get(key) || [])].slice(0, 4));
                }
                return entry;
            })();
            const pendingEntry = { key, start: rangeStart, end: rangeEnd, promise: request };
            pending.set(requestKey, pendingEntry);
            try {
                return await request;
            } finally {
                if (pending.get(requestKey) === pendingEntry) pending.delete(requestKey);
            }
        }

        function snapshot(entry, start, end) {
            const key = `${start}:${end}`;
            if (entry.snapshots.has(key)) return entry.snapshots.get(key);
            let closing = Number(entry.data.dayClosingBalance) || 0;
            const buckets = Object.fromEntries(Object.entries(entry.data.dayRewardBucketTotals || {})
                .map(([bucket, value]) => [bucket, { ...value, totalPoints: Number(value?.totalPoints ?? value) || 0 }]));
            const events = [];
            for (const { event, day } of entry.entries) {
                if (day >= start && day < end) events.push(event);
                if (day < end) continue;
                const delta = Number(event.pointsDelta) || 0;
                closing -= delta;
                const redeemed = event.rule?.ruleKind === 'redeemed_reward';
                const rewardType = String(event.rule?.rewardType || '').trim().toLowerCase();
                for (const [bucket, value] of Object.entries(buckets)) {
                    if (!redeemed || !rewardType || bucket.trim().toLowerCase() === rewardType) value.totalPoints -= delta;
                }
            }
            const result = { ...entry.data, events, dayClosingBalance: closing, dayRewardBucketTotals: buckets };
            entry.snapshots.set(key, result);
            return result;
        }

        function weekRange(day, timezone) {
            const monday = window.PointHistoryCommon.weekStartKey(day);
            return [shift(monday, -7), [shift(monday, 7), shift(today(timezone), 1)].sort()[0]];
        }

        return {
            hasDay(kidId, day, timezone) {
                return Boolean(find(kidId, timezone, day, shift(day, 1)));
            },
            async loadDay(kidId, day, timezone) {
                const end = shift(day, 1);
                const entry = await ensure(kidId, day, timezone, day, end);
                return snapshot(entry, day, end);
            },
            hasWeek(kidId, day, timezone) {
                return Boolean(find(kidId, timezone, ...weekRange(day, timezone)));
            },
            async loadWeek(kidId, day, timezone) {
                const [start, end] = weekRange(day, timezone);
                const entry = await ensure(kidId, day, timezone, start, end);
                return snapshot(entry, start, end);
            },
            invalidate() {
                generation++;
                windows.clear();
                pending.clear();
            },
        };
    },
};
