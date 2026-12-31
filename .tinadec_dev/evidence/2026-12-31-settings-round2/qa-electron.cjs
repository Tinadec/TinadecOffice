const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

app.commandLine.appendSwitch('no-proxy-server')
app.commandLine.appendSwitch('disable-dev-shm-usage')

const evidenceDir = process.env.QA_EVIDENCE_DIR
const qaToken = process.env.QA_HOST_TOKEN
const url = 'http://localhost:5173/#/settings'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

// Minimal Electron host bridge so isElectronHost() is true and backend requests carry
// the isolated host-control token + user storage scope (Core remains source of truth).
const preloadCode = `
window.tinadec = {
  gatewayUrl: () => 'http://127.0.0.1:48730',
  getHostStatus: async () => {
    const r = await fetch('http://127.0.0.1:48730/api/v1/web-auth/status', { headers: { 'x-tinadec-host-control': '${qaToken}' } });
    const j = await r.json();
    return { state: 'ready', managed: false, checked_at: new Date().toISOString(), webAuth: j };
  },
  onHostStatusChanged: () => () => {},
  retryHostConnection: () => window.tinadec.getHostStatus(),
  getAppConfig: async () => ({
    gateway_url: 'http://127.0.0.1:48730', source: 'default', managed: false,
    close_to_tray: false, launch_at_login: false, companion_mode_enabled: true, companion_speak_replies: false,
    path: '${(process.env.QA_HOME || '').replace(/\\/g, '/')}/config/desktop.toml',
    storage: { root: '${(process.env.QA_HOME || '').replace(/\\/g, '/')}', source: 'default', bootstrap_config: '', managed: false, local_services: true },
  }),
  saveCloseToTray: async (enabled) => ({ close_to_tray: enabled }),
  saveLaunchAtLogin: async (enabled) => ({ launch_at_login: enabled }),
  saveCompanionMode: async (enabled) => ({ companion_mode_enabled: enabled }),
  saveCompanionCapsuleStyle: async (style) => ({ companion_capsule_style: style }),
  saveCompanionCapsuleReveal: async (reveal) => ({ companion_capsule_reveal: reveal }),
  saveCompanionSpeakReplies: async (v) => ({ companion_speak_replies: v }),
  onCloseToTrayChanged: () => () => {},
  onLaunchAtLoginChanged: () => () => {},
  onCompanionSpeakRepliesChanged: () => () => {},
  setInterfaceLocale: () => {},
  minimizeWindow: () => {}, maximizeWindow: () => {}, closeWindow: () => {},
  restartApp: async () => {},
  revealInFolder: async () => true,
  updater: { state: async () => ({ state: 'idle', version: '0.6.8', percent: 0, error: '' }), check: async () => ({ state: 'idle', version: '0.6.8', percent: 0, error: '' }) },
};
const origFetch = window.fetch.bind(window);
window.fetch = (input, init = {}) => {
  const urlStr = typeof input === 'string' ? input : input.url;
  if (urlStr.includes('127.0.0.1:48730')) {
    const headers = new Headers(init.headers || (input.headers || {}));
    headers.set('x-tinadec-host-control', '${qaToken}');
    if (!headers.has('x-tinadec-storage-id')) headers.set('x-tinadec-storage-id', 'user');
    return origFetch(input, { ...init, headers });
  }
  return origFetch(input, init);
};
`

app.whenReady().then(async () => {
  fs.mkdirSync(evidenceDir, { recursive: true })
  const preloadPath = path.join(evidenceDir, '_preload.cjs')
  fs.writeFileSync(preloadPath, preloadCode, 'utf8')
  app.on('before-quit', () => { try { fs.unlinkSync(preloadPath) } catch {} })

  const win = new BrowserWindow({
    width: 1223, height: 735, show: true,
    webPreferences: {
      preload: preloadPath, contextIsolation: false, nodeIntegration: false,
      sandbox: false, backgroundThrottling: false,
    },
  })
  const js = expr => win.webContents.executeJavaScript(expr, true)
  const results = { viewport: { width: 1223, height: 735 }, assertions: {}, screenshots: [] }

  async function snap(name) {
    win.setContentSize(1223, 735)
    await delay(400)
    const img = await win.webContents.capturePage()
    const file = path.join(evidenceDir, name)
    fs.writeFileSync(file, img.toPNG())
    results.screenshots.push(file)
  }

  async function clickNav(key) {
    await js(`(() => {
      const btn = document.querySelector('[data-testid="nav-${key}"]');
      if (btn) { btn.scrollIntoView({ block: 'center' }); btn.click(); }
    })()`)
    await delay(800)
  }

  try {
    await win.loadURL(url)
    // Pre-seed OOBE completed so the wizard never overlays settings.
    await js(`(() => {
      localStorage.setItem('tinadec.oobe.state.v1', JSON.stringify({ version: 1, firstRun: { skippedAt: new Date().toISOString(), completedAt: new Date().toISOString() }, tours: {} }));
    })()`)
    await win.reload()
    // Wait for splash to lift
    for (let i = 0; i < 80; i++) {
      await delay(500)
      const ready = await js(`Boolean(document.querySelector('.settings-page'))`)
      if (ready) break
    }
    await delay(1200)
    // Dismiss any lingering OOBE dialog if still mounted.
    await js(`(() => {
      const skip = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('稍后配置') || b.textContent.includes('跳过'));
      if (skip) skip.click();
    })()`)
    await delay(500)

    // Turn close-to-tray ON via GeneralSection UI to test enabled switch row.
    await clickNav('general')
    await js(`(() => { const sw = document.querySelector('#close-to-tray'); if (sw && sw.getAttribute('aria-checked') !== 'true' && sw.getAttribute('data-state') !== 'checked') sw.click(); })()`)
    await delay(400)
    results.assertions.general = await js(`(() => {
      const closeSwitch = document.querySelector('#close-to-tray');
      const row = closeSwitch ? closeSwitch.closest('.sr-row') : null;
      const headers = document.querySelectorAll('.settings-content-header');
      const navTopText = document.querySelector('.settings-nav-top')?.innerText || '';
      const content = document.querySelector('.settings-content');
      const cs = getComputedStyle(content);
      return {
        hasCloseSwitch: Boolean(closeSwitch),
        closeSwitchChecked: closeSwitch?.getAttribute('aria-checked') || closeSwitch?.getAttribute('data-state'),
        rowHasDot: row ? Boolean(row.querySelector('.sr-dot, [class*="dot"]')) : null,
        rowHtmlSnippet: row ? row.innerHTML.slice(0, 260) : null,
        rightHeaderCount: headers.length,
        navTopText,
        navTopHasCtrlComma: navTopText.includes('Ctrl') || navTopText.includes('⌘'),
        contentBackground: cs.backgroundColor,
        contentBackdropFilter: cs.backdropFilter,
        contentBorderWidth: cs.borderWidth,
        contentBorderRadius: cs.borderRadius,
        h2Texts: Array.from(document.querySelectorAll('.settings-content-scroll h2')).map(h => ({ text: h.textContent, pos: getComputedStyle(h).position, bg: getComputedStyle(h).backgroundColor })),
        navBtnCount: document.querySelectorAll('.settings-nav-btn').length,
        navGroupCount: document.querySelectorAll('.settings-nav-group').length,
      };
    })()`)
    await snap('01-general-dark-1223x735.png')

    // Switch material to blur/frosted via localStorage panel style and verify right content has no blur band.
    await js(`(() => {
      const raw = localStorage.getItem('tinadec.panelStyle');
      const obj = raw ? JSON.parse(raw) : {};
      obj.effect = 'blur'; obj.preset = 'frosted'; obj.blur = 20; obj.opacity = 85;
      localStorage.setItem('tinadec.panelStyle', JSON.stringify(obj));
    })()`)
    await win.reload()
    for (let i = 0; i < 80; i++) {
      await delay(500)
      if (await js(`Boolean(document.querySelector('.settings-page'))`)) break
    }
    await delay(1500)
    results.assertions.blurMaterialContent = await js(`(() => {
      const content = document.querySelector('.settings-content');
      const cs = getComputedStyle(content);
      return { bg: cs.backgroundColor, backdropFilter: cs.backdropFilter, inlineStyle: content.getAttribute('style'), hasDataPanelEffect: content.hasAttribute('data-panel-effect') };
    })()`)
    await snap('02-general-blur-material-1223x735.png')

    // Reset material back to opaque/default
    await js(`(() => {
      const raw = localStorage.getItem('tinadec.panelStyle');
      const obj = raw ? JSON.parse(raw) : {};
      obj.effect = 'opaque'; obj.preset = 'solid'; obj.blur = 0; obj.opacity = 100;
      localStorage.setItem('tinadec.panelStyle', JSON.stringify(obj));
    })()`)

    await clickNav('permissions')
    await snap('03-permissions-1223x735.png')
    await clickNav('runtimePolicy')
    await snap('04-runtime-policy-1223x735.png')
    await clickNav('contextPolicy')
    await snap('05-context-policy-1223x735.png')
    await clickNav('toolBehavior')
    await snap('06-tool-behavior-1223x735.png')
    await clickNav('shortcuts')
    await snap('07-shortcuts-1223x735.png')
    await clickNav('updates')
    await snap('08-updates-1223x735.png')

    fs.writeFileSync(path.join(evidenceDir, 'assertions.json'), JSON.stringify(results, null, 2), 'utf8')
    console.log('QA OK', JSON.stringify(results.assertions, null, 2))
  } catch (err) {
    console.error('QA ERROR', err)
    fs.writeFileSync(path.join(evidenceDir, 'assertions.json'), JSON.stringify({ error: String(err), results }, null, 2))
  } finally {
    app.quit()
  }
})
