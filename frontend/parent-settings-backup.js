async function transferBackup(formData = null) {
    const restoring = Boolean(formData);
    const progress = document.getElementById('backupProgress');
    const xhr = new XMLHttpRequest();
    const started = performance.now();
    let message = restoring ? 'Uploading backup…' : 'Creating backup…';
    const render = () => {
        const seconds = Math.floor((performance.now() - started) / 1000);
        const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
        progress.textContent = `${message} · ${elapsed}`;
    };
    xhr.open(restoring ? 'POST' : 'GET', `${API_BASE}/backup/${restoring ? 'restore' : 'download'}`);
    xhr.responseType = restoring ? 'json' : 'blob';
    const stream = restoring ? xhr.upload : xhr;
    stream.onprogress = ({ loaded, total, lengthComputable }) => {
        const action = restoring ? 'Uploading' : 'Downloading';
        message = lengthComputable && total > 0
            ? `${action} ${Math.floor(100 * loaded / total)}% · ${formatBytes(loaded)} / ${formatBytes(total)}`
            : `${action} · ${formatBytes(loaded)}`;
    };
    if (restoring) {
        xhr.upload.onload = () => {
            message = 'Upload complete · Restoring data…';
            render();
        };
    }

    downloadBackupBtn.disabled = restoreBackupBtn.disabled = true;
    progress.classList.remove('hidden');
    render();
    const timer = window.setInterval(render, 1000);
    try {
        await new Promise((resolve, reject) => {
            xhr.onload = resolve;
            xhr.onerror = xhr.onabort = () => reject(new Error('Backup transfer interrupted'));
            xhr.send(formData);
        });
        if (xhr.status === 200 && (restoring ? xhr.response?.success : xhr.response?.size)) {
            message = restoring ? 'Restore complete' : `Download complete · ${formatBytes(xhr.response.size)}`;
            render();
        } else {
            progress.classList.add('hidden');
        }
        return xhr;
    } catch (error) {
        progress.classList.add('hidden');
        throw error;
    } finally {
        window.clearInterval(timer);
        downloadBackupBtn.disabled = restoreBackupBtn.disabled = false;
    }
}

async function downloadBackup() {
    if (!isSuperFamily) {
        showError('Only super family can download backups.');
        return;
    }
    try {
        showError('');
        showSuccess('');
        const response = await transferBackup();
        if (response.status !== 200 || !response.response?.size) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }

        const contentDisposition = response.getResponseHeader('Content-Disposition');
        let filename = 'kids_learning_backup.zip';
        if (contentDisposition) {
            const matches = /filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/.exec(contentDisposition);
            if (matches && matches[1]) {
                filename = matches[1].replace(/['"]/g, '');
            }
        }

        const blob = response.response;
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);

        showSuccess('Backup downloaded successfully.');
    } catch (error) {
        console.error('Error downloading backup:', error);
        showError('Failed to download backup. Please try again.');
    }
}

async function restoreBackup(file, password) {
    if (!isSuperFamily) {
        showError('Only super family can restore backups.');
        return;
    }
    try {
        showError('');
        showSuccess('');
        const formData = new FormData();
        formData.append('backup', file);
        formData.append('confirmPassword', password);
        const response = await transferBackup(formData);
        const result = response.response || {};
        if (response.status !== 200 || !result.success) {
            if (response.status === 400 || response.status === 403) {
                if (window.PracticeManageCommon && typeof window.PracticeManageCommon._showPasswordMessageDialog === 'function') {
                    await window.PracticeManageCommon._showPasswordMessageDialog('restoring backup', result.error || 'Invalid password');
                } else {
                    showError(result.error || 'Invalid password');
                }
            } else {
                showError(result.error || 'Failed to restore backup.');
            }
            backupFileInput.value = '';
            return;
        }

        showSuccess('Backup restored successfully. Reloading...');
        backupFileInput.value = '';
        setTimeout(() => {
            window.location.reload();
        }, 1200);
    } catch (error) {
        console.error('Error restoring backup:', error);
        showError('Failed to restore backup. Please try again.');
        backupFileInput.value = '';
    }
}

async function promptPasswordOnce(actionLabel, warningMessage = '') {
    if (!window.PracticeManageCommon || typeof window.PracticeManageCommon._showPasswordInputDialog !== 'function') {
        showError('Password dialog is unavailable');
        return null;
    }
    const inputResult = await window.PracticeManageCommon._showPasswordInputDialog(actionLabel, { warningMessage });
    if (!inputResult || inputResult.cancelled) {
        return null;
    }
    const password = String(inputResult.password || '').trim();
    if (!password) {
        if (typeof window.PracticeManageCommon._showPasswordMessageDialog === 'function') {
            await window.PracticeManageCommon._showPasswordMessageDialog(actionLabel, 'Password is required.');
        } else {
            showError('Password is required.');
        }
        return null;
    }
    return password;
}

async function loadBackupInfo() {
    if (!isSuperFamily) {
        backupInfo.textContent = '';
        return;
    }
    try {
        const response = await fetch(`${API_BASE}/backup/info`);
        if (!response.ok) {
            return;
        }
        const info = await response.json();
        if (info.total_files > 0) {
            backupInfo.textContent = `${info.total_files} files, ${info.total_size_mb} MB`;
        } else {
            backupInfo.textContent = 'No backup files yet.';
        }
    } catch (error) {
        console.error('Error loading backup info:', error);
    }
}
