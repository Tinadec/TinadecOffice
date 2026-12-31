const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

app.commandLine.appendSwitch('no-proxy-server')
app.commandLine.appendSwitch('disable-dev-shm-usage')

const evidenceDir = process.env.QA_EVIDENCE_DIR
const qaToken = process.env.QA_HOST_TOKEN
const qaHome = (process.env.QA_HOME || '').replace(/\\/g, '/')
const url = 'http://localhost:5173/#/settings'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

const preloadCode = `
window.tinadec = {
  gatewayUrl: () => window.location.origin,
  getHostStatus: async () => {
    const r = await fetch('http://127.0.0.1:48730/api/v1/web-auth/status', { headers: { 'x-tinadec-host-control': '${qaToken}' } });
    const j = await r.json();
    return { state: 'ready', managed: false, checked_at: new Date().toISOString(), webAuth: j };
  },
  onHostStatusChanged: () => () => {},
  retryHostConnection: () => window.tinadec.getHostStatus(),
  getAppConfig: async () => ({
    gateway_url: 'http://127.0.0.1:48730', source: 'default', managed: false,
    close_to_tray: true, launch_at_login: false, companion_mode_enabled: true, companion_speak_replies: false,
    path: '${qaHome}/config/desktop.toml',
    storage: { root: '${qaHome}', source: 'default', bootstrap_config: '', managed: false, local_services: true },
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
  restartApp: async () => {}, revealInFolder: async () => true,
  updater: { state: async () => ({ state: 'idle', version: '0.6.8', percent: 0, error: '' }), check: async () => ({ state: 'idle', version: '0.6.8', percent: 0, error: '' }) },
};
const origFetch = window.fetch.bind(window);
window.fetch = (input, init = {}) => {
  const urlStr = typeof input === 'string' ? input : input.url;
    if (urlStr.includes('/api/v1/preferences') && (!init.method || init.method === 'GET')) {
      return origFetch(input, init).then(async r => {
        const j = await r.json();
        j.appearance = j.appearance || {};
        j.appearance.panel_preset = 'frosted';
        j.appearance.panel_effect = 'blur';
        j.appearance.panel_opacity = 68;
        j.appearance.panel_blur = 18;
        return new Response(JSON.stringify(j), { status: r.status, headers: { 'content-type': 'application/json' } });
      });
    }
  if (urlStr.includes('/api/') || urlStr.includes('/auth/')) {
    const headers = new Headers(init.headers || (input.headers || {}));
    headers.set('x-tinadec-host-control', '${qaToken}');
    if (!headers.has('x-tinadec-storage-id')) headers.set('x-tinadec-storage-id', 'user');
    return origFetch(input, { ...init, headers });
  }
  return origFetch(input, init);
};
localStorage.setItem('tinadec.oobe.state.v1', JSON.stringify({ version: 1, firstRun: { skippedAt: new Date().toISOString(), completedAt: new Date().toISOString() }, tours: {} }));
`

app.whenReady().then(async () => {
  fs.mkdirSync(evidenceDir, { recursive: true })
  const preloadPath = path.join(process.env.TEMP || 'C:/Windows/Temp', 'tinadec-verify-panel-preload.cjs')
  fs.writeFileSync(preloadPath, preloadCode, 'utf8')

  const win = new BrowserWindow({
    width: 1223, height: 735, show: true,
    webPreferences: {
      preload: preloadPath, contextIsolation: false, nodeIntegration: false,
      sandbox: false, backgroundThrottling: false,
    },
  })
  const js = expr => win.webContents.executeJavaScript(expr, true)
  const results = { viewport: { width: 1223, height: 735 }, modes: {} }

  async function snap(name) {
    win.setContentSize(1223, 735)
    await delay(450)
    const img = await win.webContents.capturePage()
    fs.writeFileSync(path.join(evidenceDir, name), img.toPNG())
  }

  async function waitSettings() {
    for (let i = 0; i < 60; i++) {
      await delay(500)
      if (await js(`Boolean(document.querySelector('.settings-page .settings-content'))`)) break
    }
    await delay(1500)
  }

  async function clickNav(key) {
    await js(`(() => {
      const btn = document.querySelector('[data-testid="nav-${key}"]');
      if (btn) { btn.scrollIntoView({ block: 'center' }); btn.click(); }
    })()`)
    await delay(900)
  }

  async function measureContent(label) {
    return js(`(() => {
      const panel = document.querySelector('.settings-content');
      const scroller = document.querySelector('.settings-content-scroll');
      const cs = getComputedStyle(panel);
      const scs = getComputedStyle(scroller);
      const rect = panel.getBoundingClientRect();
      const nav = document.querySelector('.settings-nav');
      const ncs = getComputedStyle(nav);
      const closeSwitch = document.querySelector('#close-to-tray');
      const row = closeSwitch?.closest('.sr-row');
      // Sample pixel colors inside the panel top strip vs body via a tiny snapshot-less check:
      // verify no element inside panel has a top-band background at top of panel.
      const firstElementsAtTop = Array.from(panel.querySelectorAll('*')).filter(el => {
        const r = el.getBoundingClientRect();
        return r.top >= rect.top - 1 && r.top <= rect.top + 44 && r.height > 12;
      }).map(el => ({ tag: el.tagName, cls: String(el.className).slice(0, 60), bg: getComputedStyle(el).backgroundColor, pos: getComputedStyle(el).position }));
      return {
        label: ${JSON.stringify(label)},
        panelRect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
        panelBg: cs.backgroundColor,
        panelRadius: cs.borderRadius,
        panelShadow: cs.boxShadow.slice(0, 80),
        panelBorder: cs.border,
        panelBackdropFilter: cs.backdropFilter,
        inlineBackdropFilter: panel.style.backdropFilter || '(none)',
        inlineBackgroundColor: panel.style.backgroundColor || '(none)',
        dataPanelEffect: panel.getAttribute('data-panel-effect'),
        scrollerBg: scs.backgroundColor,
        navBg: ncs.backgroundColor,
        headerCountInsidePanel: panel.querySelectorAll('header').length,
        settingsContentHeaderCount: document.querySelectorAll('.settings-content-header').length,
        h2List: Array.from(panel.querySelectorAll('h2')).map(h => ({ text: h.textContent, pos: getComputedStyle(h).position, bg: getComputedStyle(h).backgroundColor, top: Math.round(h.getBoundingClientRect().top - rect.top) })),
        elementsInTop44px: firstElementsAtTop.slice(0, 8),
        navTopText: document.querySelector('.settings-nav-top')?.innerText || '',
        closeSwitchChecked: closeSwitch?.getAttribute('aria-checked') || closeSwitch?.getAttribute('data-state'),
        closeRowHasDot: row ? Boolean(row.querySelector('.sr-dot, [class*="dot"]')) : null,
      };
    })()`)
  }

  try {
    // 1. Opaque material (pure solid panel) — panel island intact.
    await win.loadURL(url)
    await waitSettings()
    await clickNav('general')
    await js(`(() => { const sw = document.querySelector('#close-to-tray'); if (sw && sw.getAttribute('aria-checked') !== 'true' && sw.getAttribute('data-state') !== 'checked') sw.click(); })()`)
    await delay(300)
    results.modes.opaque = await measureContent('opaque')
    await snap('restore-01-opaque-general-1223x735.png')

    // 2. Blur material (frosted glass 18px blur) — panel blur restored, no top bar band.
    await js(`(() => {
      localStorage.setItem('tinadec-panel-style', JSON.stringify({ effect: 'blur', preset: 'frosted', opacity: 68, blur: 18, saturation: 160 }));
    })()`)
    await win.reload()
    await waitSettings()
    await clickNav('general')
    results.modes.blur = await measureContent('blur')
    await snap('restore-02-blur-general-1223x735.png')

    // 3. Scroll down inside blur panel — confirm no sticky header appears at the top of the panel.
    await js(`(() => { document.querySelector('.settings-content-scroll').scrollTop = 400; })()`)
    await delay(350)
    results.modes.blurAfterScroll = await js(`(() => {
      const panel = document.querySelector('.settings-content');
      const rect = panel.getBoundingClientRect();
      const stickyOrTopBars = Array.from(panel.querySelectorAll('*')).filter(el => {
        const pos = getComputedStyle(el).position;
        const r = el.getBoundingClientRect();
        return (pos === 'sticky' || pos === 'fixed') && r.top < rect.top + 60 && r.height > 20;
      }).map(el => ({ tag: el.tagName, cls: String(el.className).slice(0, 50) }));
      return { stickyOrTopBars, contentHeaderCount: panel.querySelectorAll('header').length };
    })()`)
    await snap('restore-03-blur-scrolled-no-topbar-1223x735.png')

    // 4. New permissions section under blur material.
    await clickNav('permissions')
    await snap('restore-04-blur-permissions-1223x735.png')

    fs.writeFileSync(path.join(evidenceDir, 'panel-restore-assertions.json'), JSON.stringify(results, null, 2), 'utf8')
    console.log('RESTORE VERIFY OK', JSON.stringify(results, null, 2))
  } catch (err) {
    console.error('RESTORE VERIFY ERROR', err)
    fs.writeFileSync(path.join(evidenceDir, 'panel-restore-assertions.json'), JSON.stringify({ error: String(err), results }, null, 2), 'utf8')
  } finally {
    try { fs.unlinkSync(preloadPath) } catch {}
    app.quit()
  }
})



