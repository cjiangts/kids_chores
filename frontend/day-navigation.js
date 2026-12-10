// Shared day arrows and month picker used by parent Home and Points.
window.DayNavigation = {
    create(prefix, { onSelect, loadMarkers = null, loadPointMarkers = null }) {
        const root = document.getElementById(prefix + 'DayNav');
        root.innerHTML = `
                    <button id="${prefix}PreviousDay" type="button" aria-label="Previous day"><span data-icon="chevron-left" data-icon-size="19"></span></button>
                    <div class="paradigm-day-picker">
                        <button id="${prefix}CalendarToggle" type="button" class="paradigm-day-nav-label" aria-expanded="false" aria-controls="${prefix}Calendar" aria-label="Choose a day">
                            <span data-icon="calendar" data-icon-size="18" aria-hidden="true"></span><span id="${prefix}DayLabel" aria-live="polite"></span><span data-icon="chevron-down" data-icon-size="14" aria-hidden="true"></span>
                        </button>
                        <div id="${prefix}Calendar" class="paradigm-calendar hidden" aria-label="Choose a day">
                            <div class="paradigm-metric-header">
                                <button id="${prefix}PreviousMonth" type="button" class="paradigm-icon-btn" aria-label="Previous month"><span data-icon="chevron-left" data-icon-size="18"></span></button>
                                <strong id="${prefix}CalendarMonth" aria-live="polite"></strong>
                                <button id="${prefix}NextMonth" type="button" class="paradigm-icon-btn" aria-label="Next month"><span data-icon="chevron-right" data-icon-size="18"></span></button>
                            </div>
                            <div id="${prefix}CalendarDays" class="paradigm-calendar-grid"></div>
                            <small id="${prefix}CalendarStatus" role="status"></small>
                        </div>
                    </div>
                    <button id="${prefix}NextDay" type="button" aria-label="Next day" disabled><span data-icon="chevron-right" data-icon-size="19"></span></button>
                `;
        window.hydrateIcons?.(root);
        let selectedDay = '', today = '';
        let kidId = '', month = '', pendingDays = new Set(), requestVersion = 0;
        let lostDays = new Set(), redeemedDays = new Set();
        const get = (name) => document.getElementById(prefix + name);
        const calendar = get('Calendar');
        const toggle = get('CalendarToggle');
        const status = get('CalendarStatus');

        function showLoading(day = '') {
            root.classList.remove('hidden');
            root.setAttribute('aria-busy', 'true');
            const date = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T12:00:00Z`) : null;
            if (date && !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day) {
                const formatted = date.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
                const weekday = date.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' });
                get('DayLabel').textContent = `${formatted} · ${weekday}`;
            } else {
                get('DayLabel').textContent = 'Today';
            }
            get('PreviousDay').disabled = true;
            get('NextDay').disabled = true;
            toggle.disabled = true;
        }

        function closeCalendar() {
            calendar.classList.add('hidden');
            toggle.setAttribute('aria-expanded', 'false');
            requestVersion++;
        }
        function renderCalendar() {
            const first = new Date(`${month}-01T12:00:00Z`);
            get('CalendarMonth').textContent = first.toLocaleDateString('en-US', {
                timeZone: 'UTC', month: 'long', year: 'numeric',
            });
            get('NextMonth').disabled = month >= today.slice(0, 7);
            const grid = get('CalendarDays');
            grid.replaceChildren();
            for (const label of ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']) {
                const heading = document.createElement('span');
                heading.textContent = label;
                grid.append(heading);
            }
            for (let i = 0; i < first.getUTCDay(); i++) grid.append(document.createElement('span'));
            const count = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
            for (let day = 1; day <= count; day++) {
                const date = `${month}-${String(day).padStart(2, '0')}`;
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = day;
                button.disabled = date > today;
                button.classList.toggle('is-selected', date === selectedDay);
                button.classList.toggle('needs-review', pendingDays.has(date));
                const descriptions = [];
                const markers = document.createElement('span');
                markers.className = 'paradigm-calendar-day-markers';
                markers.setAttribute('aria-hidden', 'true');
                for (const [days, kind, description] of [
                    [pendingDays, 'review', 'needs review'],
                    [lostDays, 'lost', 'lost points'],
                    [redeemedDays, 'redeemed', 'redeemed reward'],
                ]) {
                    if (!days.has(date)) continue;
                    const dot = document.createElement('span');
                    dot.className = `paradigm-calendar-dot ${kind}`;
                    markers.append(dot);
                    descriptions.push(description);
                }
                if (descriptions.length) button.append(markers);
                if (date === today) button.setAttribute('aria-current', 'date');
                button.setAttribute('aria-label', [date, ...descriptions].join(', '));
                button.onclick = () => onSelect(date);
                grid.append(button);
            }
        }
        async function loadMonth() {
            const version = ++requestVersion;
            pendingDays = new Set();
            lostDays = new Set();
            redeemedDays = new Set();
            status.classList.toggle('hidden', !loadMarkers && !loadPointMarkers);
            status.textContent = 'Loading calendar markers…';
            renderCalendar();
            if (!loadMarkers && !loadPointMarkers) return;
            try {
                const [days, points] = await Promise.all([
                    loadMarkers ? loadMarkers(kidId, month) : [],
                    loadPointMarkers ? loadPointMarkers(kidId, month) : {},
                ]);
                if (version !== requestVersion) return;
                pendingDays = new Set(days);
                lostDays = new Set(points.lostDays || []);
                redeemedDays = new Set(points.redeemedDays || []);
                status.innerHTML = [
                    loadMarkers ? '<span class="paradigm-calendar-legend-item"><span class="paradigm-calendar-dot review" aria-hidden="true"></span>Needs review</span>' : '',
                    loadPointMarkers ? '<span class="paradigm-calendar-legend-item"><span class="paradigm-calendar-dot lost" aria-hidden="true"></span>Lost</span><span class="paradigm-calendar-legend-item"><span class="paradigm-calendar-dot redeemed" aria-hidden="true"></span>Redeem</span>' : '',
                ].join('');
                renderCalendar();
            } catch (_) {
                if (version === requestVersion) status.textContent = 'Couldn’t load calendar markers. Reopen to retry.';
            }
        }
        function setKid(kid) {
            const next = String(kid?.id || '');
            if (next === kidId) return;
            kidId = next;
            if (!calendar.classList.contains('hidden')) void loadMonth();
        }
        toggle.onclick = () => {
            if (!calendar.classList.contains('hidden')) return closeCalendar();
            month = selectedDay.slice(0, 7);
            calendar.classList.remove('hidden');
            toggle.setAttribute('aria-expanded', 'true');
            void loadMonth();
        };
        for (const [id, offset] of [['PreviousMonth', -1], ['NextMonth', 1]]) {
            get(id).onclick = () => {
                const date = new Date(`${month}-01T12:00:00Z`);
                date.setUTCMonth(date.getUTCMonth() + offset);
                month = date.toISOString().slice(0, 7);
                void loadMonth();
            };
        }
        document.addEventListener('click', (event) => {
            if (!event.target.closest('.paradigm-day-picker')) closeCalendar();
        });
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && !calendar.classList.contains('hidden')) {
                closeCalendar();
                toggle.focus();
            }
        });
        function update(day, todayDate) {
            selectedDay = day;
            today = todayDate;
            root.classList.remove('hidden');
            root.setAttribute('aria-busy', 'false');
            get('PreviousDay').disabled = false;
            toggle.disabled = false;
            const date = new Date(`${selectedDay}T12:00:00Z`);
            const formatted = date.toLocaleDateString('en-US', {
                timeZone: 'UTC', month: 'short', day: 'numeric',
                ...(selectedDay.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}),
            });
            const weekday = date.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' });
            get('DayLabel').textContent = `${selectedDay === today ? `Today, ${formatted}` : formatted} · ${weekday}`;
            get('NextDay').disabled = selectedDay >= today;
            for (const [id, offset] of [['PreviousDay', -1], ['NextDay', 1]]) {
                get(id).onclick = () => {
                    const date = new Date(`${selectedDay}T12:00:00Z`);
                    date.setUTCDate(date.getUTCDate() + offset);
                    onSelect(date.toISOString().slice(0, 10));
                };
            }
        }
        return { update, setKid, showLoading, close: closeCalendar };
    },
};
