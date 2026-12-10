// Home stores its selected day in the URL; session reviews retain that day.
window.AdminHomeDay = (() => {
    const initialRequestedDay = new URLSearchParams(location.search).get('day');
    let selectedDay = '', today = '';
    const navigation = window.DayNavigation.create('adminHome', {
        onSelect(day) {
            void window.AdminHomeDay.onSelect?.(day);
        },
        async loadMarkers(kidId, month) {
            const response = await fetch(`/api/kids/${encodeURIComponent(kidId)}/home-calendar?month=${month}`);
            if (!response.ok) throw new Error();
            return (await response.json()).pendingDays;
        },
    });
    function update(kid) {
        if (window.OfflineParentClient?.active || !kid?.homeDate) return;
        selectedDay = kid.homeDate;
        today = kid.todayDate;
        navigation.update(selectedDay, today);
    }
    function withDay(path) {
        if (window.OfflineParentClient?.active) return path;
        const url = new URL(path, location.origin);
        url.searchParams.set('day', selectedDay || initialRequestedDay || 'today');
        return url.href;
    }
    function reviewHref(path) {
        if (window.OfflineParentClient?.active || !selectedDay || selectedDay === today) return path;
        const url = new URL(path, location.origin);
        url.searchParams.set('homeDay', selectedDay);
        return url.href;
    }
    function setDay(day, { updateUrl = true } = {}) {
        if (window.OfflineParentClient?.active || !today || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today) return false;
        selectedDay = day;
        navigation.close();
        navigation.update(day, today);
        if (updateUrl) {
            const url = new URL(location.href);
            if (day === today) url.searchParams.delete('day');
            else url.searchParams.set('day', day);
            history.pushState(null, '', url);
        }
        return true;
    }
    return { update, setDay, setKid: navigation.setKid, showLoading: () => navigation.showLoading(initialRequestedDay), withDay, reviewHref,
        get requestedDay() { return selectedDay ? (selectedDay === today ? null : selectedDay) : initialRequestedDay; },
        get todayDate() { return today; },
        historicalDay: () => selectedDay && selectedDay !== today ? selectedDay : null };
})();
