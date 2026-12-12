/* Only a click on Prepare offline loads the offline management implementation. */
document.addEventListener('click', async event => {
    const trigger = event.target.closest('[data-action="prepare-offline"]');
    if (!trigger || trigger.disabled || window.OfflineEntry) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    trigger.disabled = true;
    try {
        await window.AppRuntime.loadManagement();
        window.OfflineEntry.init({
            onReady(kid, setup) {
                location.href = `/offline/home.html?${new URLSearchParams({ id: kid.id, packageId: setup.id })}`;
            },
        });
        trigger.disabled = false;
        trigger.click();
    } catch (error) {
        (window.showError || window.alert)(error.message);
    } finally { trigger.disabled = false; }
}, true);
