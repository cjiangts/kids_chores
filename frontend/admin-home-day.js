// Home stores its selected day in the URL; session reviews retain that day.
window.AdminHomeDay = (() => {
    const requestedDay = new URLSearchParams(location.search).get('day');
    let selectedDay = '', today = '';
    const navigation = window.DayNavigation.create('adminHome', {
        onSelect(day) {
            const url = new URL(location.href);
            if (!day || day === today) url.searchParams.delete('day');
            else url.searchParams.set('day', day);
            location.assign(url.href);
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
        url.searchParams.set('day', requestedDay || selectedDay || 'today');
        return url.href;
    }
    function reviewHref(path) {
        if (window.OfflineParentClient?.active || !selectedDay || selectedDay === today) return path;
        const url = new URL(path, location.origin);
        url.searchParams.set('homeDay', selectedDay);
        return url.href;
    }
    return { update, setKid: navigation.setKid, showLoading: () => navigation.showLoading(requestedDay), withDay, reviewHref, requestedDay,
        historicalDay: () => selectedDay && selectedDay !== today ? selectedDay : null };
})();
