// Home keeps one selected day in the URL. Existing grading pages keep their session IDs.
window.AdminHomeDay = (() => {
    const requestedDay = new URLSearchParams(location.search).get('day');
    let selectedDay = '', today = '';
    let kidId = '', month = '', pendingDays = new Set(), requestVersion = 0;
    const calendar = document.getElementById('adminHomeCalendar');
    const toggle = document.getElementById('adminHomeCalendarToggle');
    const status = document.getElementById('adminHomeCalendarStatus');

    function closeCalendar() {
        calendar.classList.add('hidden');
        toggle.setAttribute('aria-expanded', 'false');
        requestVersion++;
    }
    function renderCalendar() {
        const first = new Date(`${month}-01T12:00:00Z`);
        document.getElementById('adminHomeCalendarMonth').textContent = first.toLocaleDateString('en-US', {
            timeZone: 'UTC', month: 'long', year: 'numeric',
        });
        document.getElementById('adminHomeNextMonth').disabled = month >= today.slice(0, 7);
        const grid = document.getElementById('adminHomeCalendarDays');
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
            if (date === today) button.setAttribute('aria-current', 'date');
            button.setAttribute('aria-label', `${date}${pendingDays.has(date) ? ', needs review' : ''}`);
            button.onclick = () => navigate(date);
            grid.append(button);
        }
    }
    async function loadMonth() {
        const version = ++requestVersion;
        pendingDays = new Set();
        status.textContent = 'Loading review markers…';
        renderCalendar();
        try {
            const response = await fetch(`/api/kids/${encodeURIComponent(kidId)}/home-calendar?month=${month}`);
            if (!response.ok) throw new Error();
            const data = await response.json();
            if (version !== requestVersion) return;
            pendingDays = new Set(data.pendingDays);
            status.textContent = '● Needs review';
            renderCalendar();
        } catch (_) {
            if (version === requestVersion) status.textContent = 'Couldn’t load review markers. Reopen to retry.';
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
    for (const [id, offset] of [['adminHomePreviousMonth', -1], ['adminHomeNextMonth', 1]]) {
        document.getElementById(id).onclick = () => {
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
    function navigate(day) {
        const url = new URL(location.href);
        if (!day || day === today) url.searchParams.delete('day');
        else url.searchParams.set('day', day);
        location.assign(url.href);
    }
    function withDay(path) {
        if (window.OfflineParentClient?.active) return path;
        const url = new URL(path, location.origin);
        url.searchParams.set('day', requestedDay || selectedDay || 'today');
        return url.href;
    }
    function update(kid) {
        const controls = document.getElementById('adminHomeDayNav');
        if (!controls || window.OfflineParentClient?.active || !kid?.homeDate) return;
        selectedDay = kid.homeDate;
        today = kid.todayDate;
        controls.classList.remove('hidden');
        const date = new Date(`${selectedDay}T12:00:00Z`);
        const formatted = date.toLocaleDateString('en-US', {
            timeZone: 'UTC', month: 'short', day: 'numeric',
            ...(selectedDay.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}),
        });
        document.getElementById('adminHomeDayLabel').textContent = selectedDay === today
            ? `Today, ${formatted}` : formatted;
        document.getElementById('adminHomeNextDay').disabled = selectedDay >= today;
        for (const [id, offset] of [['adminHomePreviousDay', -1], ['adminHomeNextDay', 1]]) {
            document.getElementById(id).onclick = () => {
                const date = new Date(`${selectedDay}T12:00:00Z`);
                date.setUTCDate(date.getUTCDate() + offset);
                navigate(date.toISOString().slice(0, 10));
            };
        }
    }
    function reviewHref(path) {
        if (window.OfflineParentClient?.active || !selectedDay || selectedDay === today) return path;
        const url = new URL(path, location.origin);
        url.searchParams.set('homeDay', selectedDay);
        return url.href;
    }
    return { update, setKid, withDay, reviewHref, requestedDay,
        historicalDay: () => selectedDay && selectedDay !== today ? selectedDay : null };
})();
