'use strict';
/**
 * Turns electron-updater's events into a plain state object the renderer reads over IPC.
 *
 * Nothing here requires Electron: the autoUpdater is injected, so the state machine is unit-tested
 * with a fake. Updates are never downloaded or installed implicitly; the renderer asks for each
 * step after the user chose it in the update reminder.
 */
function createAppUpdater({ autoUpdater, isPackaged, log = () => {} }) {
  let state = {
    state: isPackaged ? 'idle' : 'disabled', version: '', percent: 0, error: '',
    releaseName: '', releaseNotes: null, releaseDate: '',
    skippedReason: isPackaged ? '' : 'unpackaged_dev',
  };
  const set = (patch) => { state = { ...state, ...patch }; log(`[updater] ${state.state} ${state.version}`); };
  if (autoUpdater) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.on('checking-for-update', () => set({ state: 'checking', error: '' }));
    autoUpdater.on('update-available', (info) => set({
      state: 'available', version: info.version ?? '',
      releaseName: info.releaseName ?? '', releaseNotes: info.releaseNotes ?? null, releaseDate: info.releaseDate ?? '',
    }));
    autoUpdater.on('update-not-available', () => set({ state: 'idle', version: '' }));
    autoUpdater.on('download-progress', (p) => set({ state: 'downloading', percent: Math.round(p.percent ?? 0) }));
    autoUpdater.on('update-downloaded', (info) => set({ state: 'downloaded', version: info.version ?? state.version, percent: 100 }));
    autoUpdater.on('error', (err) => set({ state: 'error', error: err?.message ?? String(err) }));
  }
  return {
    state: () => state,
    check: () => (autoUpdater ? autoUpdater.checkForUpdates().then(() => state, () => state) : Promise.resolve(state)),
    download: () => (autoUpdater && state.state === 'available' ? autoUpdater.downloadUpdate().then(() => state, () => state) : Promise.resolve(state)),
    install: () => {
      if (!autoUpdater || state.state !== 'downloaded') return false;
      autoUpdater.quitAndInstall();
      return true;
    },
  };
}

module.exports = { createAppUpdater };
