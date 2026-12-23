const { contextBridge, ipcRenderer, webUtils } = require('electron');

// `webUtils.getPathForFile` exists from Electron 32; the optional call keeps a preload loaded by an
// older runtime from throwing at require time and taking the whole bridge down.
const electronWebUtils = webUtils ?? null;

contextBridge.exposeInMainWorld('tinadec', {
  gatewayUrl: () => process.env.TINADEC_RESOLVED_GATEWAY_URL ?? process.env.TINADEC_GATEWAY_URL ?? 'http://127.0.0.1:48730',
  updater: {
    state: () => ipcRenderer.invoke('tinadec:updater-state'),
    check: () => ipcRenderer.invoke('tinadec:updater-check'),
    download: () => ipcRenderer.invoke('tinadec:updater-download'),
    install: () => ipcRenderer.invoke('tinadec:updater-install'),
  },
  getAppConfig: () => ipcRenderer.invoke('tinadec:app-config'),
  getHostStatus: () => ipcRenderer.invoke('tinadec:host-status'),
  retryHostConnection: () => ipcRenderer.invoke('tinadec:host-retry'),
  onHostStatusChanged: (callback) => {
    const handler = (_event, status) => callback(status);
    ipcRenderer.on('tinadec:host-status-changed', handler);
    return () => ipcRenderer.removeListener('tinadec:host-status-changed', handler);
  },
  setStorageWritePolicy: (storageId, allow) => ipcRenderer.invoke('tinadec:storage-write-policy', storageId, allow),
  storageAction: (storageId, action, input) => ipcRenderer.invoke('tinadec:storage-action', storageId, action, input),
  saveUserStorageRoot: (root) => ipcRenderer.invoke('tinadec:user-storage-root-save', root),
  saveGatewayUrl: (gatewayUrl) => ipcRenderer.invoke('tinadec:gateway-url-save', gatewayUrl),
  resetGatewayUrl: () => ipcRenderer.invoke('tinadec:gateway-url-reset'),
  discoverServices: () => ipcRenderer.invoke('tinadec:discover-services'),
  restartApp: () => ipcRenderer.invoke('tinadec:restart'),
  selectWorkspaceFolders: (title) => ipcRenderer.invoke('tinadec:select-workspace-folders', title),
  selectCompanionAvatarDirectory: (title) => ipcRenderer.invoke('tinadec:select-companion-avatar-directory', title),
  importWorkspaceFiles: (input) => ipcRenderer.invoke('tinadec:import-workspace-files', input),
  revealInFolder: (targetPath) => ipcRenderer.invoke('tinadec:reveal-in-folder', targetPath),
  // Synchronous by necessity: the absolute path of a dropped file is only reachable during the
  // drop handler, and a Promise could not be awaited before the browser clears the FileList.
  // Empty when Electron gives no path (a synthetic File, a detached window without the bridge).
  pathForFile: (file) => {
    try { return electronWebUtils?.getPathForFile?.(file) ?? ''; } catch { return ''; }
  },
  minimizeWindow: () => ipcRenderer.send('tinadec:minimize'),
  maximizeWindow: () => ipcRenderer.send('tinadec:maximize'),
  closeWindow: () => ipcRenderer.send('tinadec:close'),
  platform: process.platform,
  isFullScreen: () => ipcRenderer.invoke('tinadec:window-is-fullscreen'),
  onFullScreenChanged: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, fullScreen) =>
      callback(typeof fullScreen === 'boolean' ? fullScreen : Boolean(fullScreen?.fullScreen));
    ipcRenderer.on('tinadec:fullscreen-changed', handler);
    return () => ipcRenderer.removeListener('tinadec:fullscreen-changed', handler);
  },
  // --- Logto OIDC login ---
  openLogin: () => ipcRenderer.invoke('tinadec:open-login'),
  logout: () => ipcRenderer.invoke('tinadec:logout'),
  getAuthState: () => ipcRenderer.invoke('tinadec:get-auth-state'),
  updateProfile: (patch) => ipcRenderer.invoke('tinadec:update-profile', patch),
  listDenvNetworks: () => ipcRenderer.invoke('tinadec:list-denv-networks'),
  connectDenvNetwork: (input) => ipcRenderer.invoke('tinadec:connect-denv-network', input),

  // --- Window and tray preferences ---
  saveCloseToTray: (enabled) => ipcRenderer.invoke('tinadec:close-to-tray-save', enabled),
  onCloseToTrayChanged: (callback) => {
    const handler = (_event, value) => callback(value);
    ipcRenderer.on('tinadec:close-to-tray-changed', handler);
    return () => ipcRenderer.removeListener('tinadec:close-to-tray-changed', handler);
  },
  /** Start the app at sign-in; pairs with close-to-tray for running unattended. */
  saveLaunchAtLogin: (enabled) => ipcRenderer.invoke('tinadec:launch-at-login-save', enabled),
  /** Read new companion replies aloud with the platform voice. */
  saveCompanionSpeakReplies: (enabled) => ipcRenderer.invoke('tinadec:companion-speak-replies-save', enabled),
  onCompanionSpeakRepliesChanged: (callback) => {
    const handler = (_event, value) => callback(value);
    ipcRenderer.on('tinadec:companion-speak-replies-changed', handler);
    return () => ipcRenderer.removeListener('tinadec:companion-speak-replies-changed', handler);
  },
  onLaunchAtLoginChanged: (callback) => {
    const handler = (_event, value) => callback(value);
    ipcRenderer.on('tinadec:launch-at-login-changed', handler);
    return () => ipcRenderer.removeListener('tinadec:launch-at-login-changed', handler);
  },
  /** Lets the main process draw the tray menu in the interface language this window is showing. */
  setInterfaceLocale: (locale) => ipcRenderer.send('tinadec:interface-locale', locale),

  // --- Companion mode (docked capsule / panel) & Pop-out Control Window ---
  saveCompanionMode: (enabled) => ipcRenderer.invoke('tinadec:companion-mode-save', enabled),
  saveCompanionCapsuleStyle: (style) => ipcRenderer.invoke('tinadec:companion-capsule-style-save', style),
  saveCompanionCapsuleReveal: (reveal) => ipcRenderer.invoke('tinadec:companion-capsule-reveal-save', reveal),
  openCompanionControlWindow: (payload) => ipcRenderer.invoke('tinadec:companion-control-window-open', payload ?? {}),
  closeCompanionControlWindow: () => ipcRenderer.invoke('tinadec:companion-control-window-close'),
  // The companion page is the only caller that succeeds here; the main process checks the sender.
  companion: {
    api: (method, path, body) => ipcRenderer.invoke('tinadec:companion-api', { method, path, body }),
    getState: () => ipcRenderer.invoke('tinadec:companion-state'),
    expand: () => ipcRenderer.invoke('tinadec:companion-expand'),
    collapse: () => ipcRenderer.invoke('tinadec:companion-collapse'),
    moveTo: (top) => ipcRenderer.invoke('tinadec:companion-move', top),
    setSide: (side) => ipcRenderer.invoke('tinadec:companion-side', side),
    setMode: (mode) => ipcRenderer.invoke('tinadec:companion-mode', mode),
    dragMove: (screenX, screenY) => ipcRenderer.invoke('tinadec:companion-drag-move', screenX, screenY),
    dragEnd: (screenX, screenY) => ipcRenderer.invoke('tinadec:companion-drag-end', screenX, screenY),
    resize: (width, height) => ipcRenderer.invoke('tinadec:companion-resize', width, height),
    openMainSurface: (payload) => ipcRenderer.invoke('tinadec:companion-open-main', payload),
    openOverview: (payload) => ipcRenderer.invoke('tinadec:companion-control-window-open', payload ?? {}),
    onStateChanged: (callback) => {
      const handler = (_event, state) => callback(state);
      ipcRenderer.on('tinadec:companion-state-changed', handler);
      return () => ipcRenderer.removeListener('tinadec:companion-state-changed', handler);
    },
  },
  onNavigateSurface: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, payload) => callback(payload ?? {});
    ipcRenderer.on('tinadec:navigate-surface', handler);
    ipcRenderer.send('tinadec:navigation-ready');
    return () => ipcRenderer.removeListener('tinadec:navigate-surface', handler);
  },

  // --- Agent Browser Live Mirror & Control API ---
  agentBrowser: {
    listSpaces: () => ipcRenderer.invoke('tinadec:agent-browser-list-spaces'),
    capturePreview: (sessionId) => ipcRenderer.invoke('tinadec:agent-browser-capture-preview', sessionId),
    openWindow: (sessionId) => ipcRenderer.invoke('tinadec:agent-browser-open-window', sessionId),
    handOff: (sessionId, reason) => ipcRenderer.invoke('tinadec:agent-browser-handoff', sessionId, reason),
    takeOver: (sessionId) => ipcRenderer.invoke('tinadec:agent-browser-takeover', sessionId),
    onStateChanged: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on('tinadec:agent-browser-state-changed', handler);
      return () => ipcRenderer.removeListener('tinadec:agent-browser-state-changed', handler);
    },
  },

  // --- External TinadecDenv Target Launcher (safe structured deep link / browser fallback) ---
  openDenvTarget: (payload) => ipcRenderer.invoke('tinadec:open-denv-target', payload),

  // --- TinadecUIE layout persistence ---
  layout: {
    load: () => ipcRenderer.invoke('tinadec:layout-load'),
    save: (payload) => ipcRenderer.invoke('tinadec:layout-save', payload),
  },

  // --- Local Pet Window API ---
  pets: {
    create: (petId) => ipcRenderer.invoke('tinadec:pet-create', petId),
    close: (instanceId) => ipcRenderer.invoke('tinadec:pet-close', instanceId),
    list: () => ipcRenderer.invoke('tinadec:pet-list'),
    getWindowPet: (instanceId) => ipcRenderer.invoke('tinadec:pet-window-pet', instanceId),
    getCurrent: () => ipcRenderer.invoke('tinadec:pet-current'),
    setCurrentBounds: (bounds) => ipcRenderer.invoke('tinadec:pet-current-bounds', bounds),
    setCurrentClickThrough: (enabled) => ipcRenderer.invoke('tinadec:pet-current-click-through', enabled),
    closeCurrent: () => ipcRenderer.invoke('tinadec:pet-current-close'),
    onChanged: (callback) => {
      const handler = (_event, pet) => callback(pet);
      ipcRenderer.on('tinadec:pet-changed', handler);
      return () => ipcRenderer.removeListener('tinadec:pet-changed', handler);
    },
    fetchCatalog: (force = false) => ipcRenderer.invoke('tinadec:pet-catalog', force),
    download: (slug) => ipcRenderer.invoke('tinadec:pet-download', slug),
    listDownloaded: () => ipcRenderer.invoke('tinadec:pet-downloaded'),
    setEnabled: (slug, enabled) => ipcRenderer.invoke('tinadec:pet-enabled', slug, enabled),
    openFolder: (slug) => ipcRenderer.invoke('tinadec:pet-open-folder', slug),
    remove: (slug) => ipcRenderer.invoke('tinadec:pet-remove', slug),
    // Agent avatars: the pool, the per-agent preference and the per-instance decision.
    listAvatars: () => ipcRenderer.invoke('tinadec:pet-avatars'),
    loadAvatarState: () => ipcRenderer.invoke('tinadec:pet-avatar-state'),
    setAgentAvatar: (agentId, preference) => ipcRenderer.invoke('tinadec:pet-avatar-preference', agentId, preference),
    saveInstanceAvatar: (input) => ipcRenderer.invoke('tinadec:pet-avatar-instance', input),
    releaseInstanceAvatars: (instanceKeys) => ipcRenderer.invoke('tinadec:pet-avatar-release', instanceKeys),
    onAvatarsChanged: (callback) => {
      const handler = () => callback();
      ipcRenderer.on('tinadec:pet-avatars-changed', handler);
      return () => ipcRenderer.removeListener('tinadec:pet-avatars-changed', handler);
    },
  },

  // --- Per-session desktop partner windows (the work session's main agent embodied) ---
  sessionPartner: {
    toggle: (sessionId, storageId) => ipcRenderer.invoke('tinadec:session-partner-toggle', sessionId, storageId),
    isActive: (sessionId) => ipcRenderer.invoke('tinadec:session-partner-active', sessionId),
    // Called by the partner window: surface approvals through the main-process proxy and jump back.
    agentRequest: (payload) => ipcRenderer.invoke('tinadec:pet-agent-api', payload),
    focus: () => ipcRenderer.invoke('tinadec:session-partner-focus'),
    // Called by the main window: a partner window asked to return to its session.
    onFocusSession: (callback) => {
      const handler = (_event, sessionId) => callback(sessionId);
      ipcRenderer.on('tinadec:focus-session', handler);
      return () => ipcRenderer.removeListener('tinadec:focus-session', handler);
    },
  },

  // --- Background File Selection API ---
  selectBackgroundFile: (type, text) => ipcRenderer.invoke('tinadec:select-background-file', type, text),

  // --- Background Image Read API (Monet color extraction) ---
  readImageAsDataUrl: (source) => ipcRenderer.invoke('tinadec:read-image-data-url', source),

  // --- Clipboard API (selection context menu) ---
  clipboardReadText: () => ipcRenderer.invoke('tinadec:clipboard-read-text'),
  clipboardWriteText: (text) => ipcRenderer.invoke('tinadec:clipboard-write-text', text),

  // --- Terminal API ---
  terminal: {
    create: (options) => ipcRenderer.invoke('terminal:create', options),
    write: (id, data) => ipcRenderer.send('terminal:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('terminal:resize', id, cols, rows),
    destroy: (id) => ipcRenderer.send('terminal:destroy', id),
    snapshot: (id) => ipcRenderer.invoke('terminal:snapshot', id),
    getShells: () => ipcRenderer.invoke('terminal:get-shells'),
    list: () => ipcRenderer.invoke('terminal:list'),
    onData: (id, callback) => {
      const channel = `terminal:data:${id}`;
      const handler = (_e, data) => callback(data);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
    onExit: (id, callback) => {
      const channel = `terminal:exit:${id}`;
      const handler = (_e, info) => callback(info.exitCode, info.signal);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
  },

  // --- Detached Panel Window API ---
  detachPanel: (tabId, type, title, state) =>
    ipcRenderer.invoke('tinadec:detach-panel', tabId, type, title, state),
  reattachPanel: (tabId, type, title, state) =>
    ipcRenderer.invoke('tinadec:reattach-panel', tabId, type, title, state),
  closePanelWindow: (windowId) =>
    ipcRenderer.send('tinadec:close-panel-window', windowId),
  focusPanelWindow: (windowId) =>
    ipcRenderer.send('tinadec:focus-panel-window', windowId),
  getPanelWindows: () =>
    ipcRenderer.invoke('tinadec:get-panel-windows'),
  getCursorScreen: () =>
    ipcRenderer.invoke('tinadec:get-cursor-screen'),
  getMainBounds: () =>
    ipcRenderer.invoke('tinadec:get-main-bounds'),
  broadcastTheme: (theme, accentColor) =>
    ipcRenderer.send('tinadec:broadcast-theme', theme, accentColor),

  // --- Status Notification Broadcast API ---
  broadcastStatusNotification: (payload) =>
    ipcRenderer.send('tinadec:broadcast-status-notification', payload),
  onStatusNotification: (callback) => {
    const handler = (_e, payload) => callback(payload);
    ipcRenderer.on('tinadec:status-notification', handler);
    return () => ipcRenderer.removeListener('tinadec:status-notification', handler);
  },

  // --- Panel event listeners (main window side) ---
  onPanelDetached: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on('panel:detached', handler);
    return () => ipcRenderer.removeListener('panel:detached', handler);
  },
  onPanelReattach: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on('panel:reattach', handler);
    return () => ipcRenderer.removeListener('panel:reattach', handler);
  },
  onPanelClosed: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on('panel:closed', handler);
    return () => ipcRenderer.removeListener('panel:closed', handler);
  },
  onPanelThemeChanged: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on('panel:theme-changed', handler);
    return () => ipcRenderer.removeListener('panel:theme-changed', handler);
  },
});
