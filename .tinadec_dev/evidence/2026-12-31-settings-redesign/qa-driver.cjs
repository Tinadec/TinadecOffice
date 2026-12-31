const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

app.commandLine.appendSwitch('no-proxy-server')
app.commandLine.appendSwitch('disable-dev-shm-usage')

const evidence = process.env.QA_EVIDENCE_DIR
const baseUrl = process.env.QA_URL
const preload = process.env.QA_PRELOAD

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(js, expr, timeoutMs = 60000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      if (await js(expr)) return true
    } catch {}
    await delay(200)
  }
  throw new Error('Timeout waiting for: ' + expr)
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: true,
    webPreferences: {
      preload,
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      offscreen: false,
      backgroundThrottling: false,
    },
  })
  const js = (expr) => win.webContents.executeJavaScript(expr, true)
  const errors = []
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) errors.push(String(message).slice(0, 400))
  })

  const results = { checkedAt: new Date().toISOString(), captures: [], metrics: {}, assertions: {} }

  try {
    await win.loadURL(baseUrl)
    await waitFor(js, 'window.__qaReady === true || Boolean(window.__qaBootError)')
    const bootError = await js('window.__qaBootError || null')
    if (bootError) throw new Error('Boot error: ' + bootError)
    await delay(800)

    async function capture(name, width, height) {
      win.setContentSize(width, height)
      await delay(350)
      const img = await win.webContents.capturePage()
      fs.writeFileSync(path.join(evidence, name), img.toPNG())
      results.captures.push(name)
    }

    // 1. General settings at 1280x860 dark — check geometry.
    results.metrics.general = await js(`(() => {
      const labels = Array.from(document.querySelectorAll('.settings-content-scroll .sr-row-label'));
      const controls = Array.from(document.querySelectorAll('.settings-content-scroll .sr-row-control'));
      const labelsLeft = labels.map(el => Math.round(el.getBoundingClientRect().left));
      const labelsRight = labels.map(el => Math.round(el.getBoundingClientRect().right));
      const content = document.querySelector('.settings-content').getBoundingClientRect();
      const wrapper = document.querySelector('.settings-section-wrapper').getBoundingClientRect();
      return {
        labelLefts: [...new Set(labelsLeft)],
        controlRights: [...new Set(controls.map(el => Math.round(el.getBoundingClientRect().right)))],
        contentLeft: Math.round(content.left),
        contentWidth: Math.round(content.width),
        wrapperWidth: Math.round(wrapper.width),
        hasHorizontalOverflow: document.querySelector('.settings-content-scroll').scrollWidth > document.querySelector('.settings-content-scroll').clientWidth,
        navGroupCount: document.querySelectorAll('.settings-nav-group').length,
        navBtnCount: document.querySelectorAll('.settings-nav-btn').length,
      };
    })()`)
    await capture('01-general-dark-1280.png', 1280, 860)

    // 2. Switch capsule style to grip -> verify reveal row hides (progressive disclosure).
    await js(`document.querySelector('[data-testid="capsule-style-grip"]')?.click()`)
    await delay(300)
    results.assertions.capsuleGripHidesReveal = !(await js(`Boolean(document.querySelector('[data-testid="capsule-reveal-50"]'))`))
    await js(`document.querySelector('[data-testid="capsule-style-peek"]')?.click()`)
    await delay(300)

    // 3. Light theme general.
    await js(`(() => { document.documentElement.dataset.theme = 'light'; document.documentElement.classList.remove('dark'); })()`)
    await capture('02-general-light-1280.png', 1280, 860)
    await js(`(() => { document.documentElement.dataset.theme = 'dark'; document.documentElement.classList.add('dark'); })()`)

    // 4. Narrow window 880x780 — verify no horizontal overflow.
    await capture('03-general-dark-880.png', 880, 780)
    results.metrics.generalNarrowOverflow = await js(`document.querySelector('.settings-content-scroll').scrollWidth > document.querySelector('.settings-content-scroll').clientWidth`)
    await win.setContentSize(1280, 860)
    await delay(300)

    // 5. Search: type "超时" and verify results replace nav, click one keeps query and jumps to tools behavior.
    await js(`(() => {
      const input = document.querySelector('[data-testid="settings-search-input"]');
      input.focus();
      input.value = '超时';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await delay(300)
    results.metrics.searchResultsCount = await js(`document.querySelectorAll('.settings-search-result').length`)
    await capture('04-search-query-results.png', 1280, 860)

    // Click first tool field result.
    await js(`(() => {
      const results = Array.from(document.querySelectorAll('.settings-search-result'));
      const target = results.find(el => el.querySelector('.settings-search-result-crumb') && el.querySelector('.settings-search-result-crumb').innerText.includes('工具')) || results[0];
      target.click();
    })()`)
    await delay(1200)
    results.assertions.searchRetainsQuery = (await js(`document.querySelector('[data-testid="settings-search-input"]').value`)) === '超时'
    results.assertions.landedOnTools = (await js(`document.querySelector('.settings-content-scroll')?.getAttribute('data-section')`)) === 'tools'

    // 6. Tools behavior tab with full form (clear search via Esc first).
    await js(`(() => {
      const input = document.querySelector('[data-testid="settings-search-input"]');
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    })()`)
    await delay(200)
    await js(`window.__qa.requestSettingsTab('tools', 'behavior')`)
    await delay(1000)
    await capture('05-tools-behavior-form.png', 1280, 860)
    results.metrics.toolFieldsVisible = await js(`document.querySelectorAll('[data-testid="tools-behavior-panel"] .sr-row').length`)

    // Edit a number field and verify save PUT body keeps sparse structure.
    await js(`(() => {
      const input = document.querySelector('[data-testid="tool-number-web.timeout_ms"]');
      if (input) {
        const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        nativeSetter.call(input, '25000');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('blur', { bubbles: true }));
      }
    })()`)
    await delay(300)
    results.assertions.modifiedDotAppears = await js(`Boolean((document.querySelector('[data-setting-id="web.timeout_ms"]') || {}).classList?.contains('sr-row--modified'))`)
    // Save via the primary save button inside the behavior panel.
    await js(`(() => {
      const buttons = Array.from(document.querySelectorAll('[data-testid="tools-behavior-panel"] .sr-action-footer button'));
      const saveBtn = buttons[buttons.length - 1];
      if (saveBtn && !saveBtn.disabled) saveBtn.click();
    })()`)
    await delay(700)
    results.putLog = await (await fetch('http://127.0.0.1:5188/__qa_put_log')).json()
    const lastToolPut = [...results.putLog].reverse().find(r => r.path === '/api/v1/tools/settings/defaults')
    results.assertions.toolSaveBody = lastToolPut ? lastToolPut.body : null

    // Open Advanced in tools behavior to show disclosure of sensitive fields.
    await js(`window.__qa.openAdvancedBlocks['tools-behavior-advanced'] = true`)
    await delay(300)
    await js(`(() => { const el = document.querySelector('.sr-advanced[data-state="open"]'); el?.scrollIntoView({ block: 'end' }); })()`)
    await delay(300)
    await capture('06-tools-behavior-advanced-open.png', 1280, 860)

    // 7. Web access section.
    await js(`window.__qa.requestSettingsReveal({ section: 'webAccess' })`)
    await delay(1200)
    await capture('07-web-access-form.png', 1280, 860)
    results.metrics.webAccessRowCount = await js(`document.querySelectorAll('[data-testid="web-access-section"] .sr-row').length`)
    // Verify trust-proxy row exists in advanced after opening it.
    await js(`window.__qa.openAdvancedBlocks['web-access-advanced'] = true`)
    await delay(200)
    results.assertions.webAccessTrustProxyReadonly = await js(`Boolean(document.querySelector('[data-setting-id="trust-proxy"]'))`)
    // Verify revoking web sessions only sends revoke_existing_sessions (not whole form).
    await js(`(() => {
      const btns = Array.from(document.querySelectorAll('[data-testid="web-access-section"] .sr-action-footer button'));
      if (btns[0]) btns[0].click();
    })()`)
    await delay(500)
    // Confirm dialog primary confirm button (rendered in NotificationIslandHost/Confirmation modal on body).
    const confirmClicked = await js(`(() => {
      const btn = document.querySelector('dialog.detail-dialog .detail-dialog__primary');
      if (btn) { btn.click(); return true; }
      return false;
    })()`)
    await delay(500)
    const afterRevokeLog = await (await fetch('http://127.0.0.1:5188/__qa_put_log')).json()
    results.assertions.revokeConfirmFound = confirmClicked
    results.assertions.revokePuts = afterRevokeLog.filter(r => r.path === '/api/v1/web-auth/settings')

    // 8. Appearance section + alignment.
    await js(`window.__qa.requestSettingsReveal({ section: 'appearance', anchor: 'theme' })`)
    await delay(1500)
    // Capture immediately after deep-link landing (highlight active) to verify fresh tile rasterization.
    await capture('08-appearance-form.png', 1280, 860)
    results.metrics.appearanceSection = await js(`document.querySelector('.settings-content-scroll')?.getAttribute('data-section')`)
    results.metrics.appearanceDom = await js(`(() => {
      const w = document.querySelector('.settings-section-wrapper');
      const s = document.querySelector('.appearance-section');
      const cs = w ? getComputedStyle(w) : null;
      const scs = document.querySelector('.settings-content-scroll');
      return {
        wrapperHtmlLen: w ? w.innerHTML.length : -1,
        wrapperRect: w ? w.getBoundingClientRect().toJSON() : null,
        wrapperOpacity: cs ? cs.opacity : null,
        wrapperDisplay: cs ? cs.display : null,
        sectionRect: s ? s.getBoundingClientRect().toJSON() : null,
        scrollHeight: scs ? scs.scrollHeight : 0,
        htmlSnippet: w ? w.innerHTML.slice(0, 500) : '',
        hitAt500_150: (() => {
          const el = document.elementFromPoint(500, 150);
          return el ? { tag: el.tagName, cls: el.className, text: (el.textContent || '').slice(0, 60) } : null;
        })(),
        firstBtnColor: (() => {
          const b = document.querySelector('.appearance-section .theme-option');
          if (!b) return null;
          const c = getComputedStyle(b);
          return { color: c.color, bg: c.backgroundColor, rect: b.getBoundingClientRect().toJSON() };
        })(),
        firstGroup: (() => {
          const g = document.querySelector('.appearance-section .appearance-group');
          if (!g) return null;
          const c = getComputedStyle(g);
          return { rect: g.getBoundingClientRect().toJSON(), bg: c.backgroundColor, opacity: c.opacity, visibility: c.visibility, display: c.display, transform: c.transform, filter: c.filter, clipPath: c.clipPath, scrollParentTop: document.querySelector('.settings-content-scroll').scrollTop };
        })(),
      };
    })()`)

    // 9. Interaction & Storage sections check.
    await js(`window.__qa.requestSettingsReveal({ section: 'interaction', anchor: 'workspace-drop-action' })`)
    await delay(1500)
    await capture('09-interaction-form.png', 1280, 860)
    results.metrics.interactionSection = await js(`document.querySelector('.settings-content-scroll')?.getAttribute('data-section')`)

    await js(`window.__qa.requestSettingsReveal({ section: 'storage' })`)
    await delay(1500)
    await capture('10-storage-form.png', 1280, 860)
    results.metrics.storageSection = await js(`document.querySelector('.settings-content-scroll')?.getAttribute('data-section')`)

    // 10. Search click on a tool row from another section: verify cross-section switch + landing.
    await js(`(() => {
      const input = document.querySelector('[data-testid="settings-search-input"]');
      input.value = '重定向';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await delay(250)
    await js(`document.querySelector('.settings-search-result')?.click()`)
    await delay(1500)
    results.assertions.searchCrossSectionTarget = await js(`document.querySelector('.settings-content-scroll')?.getAttribute('data-section')`)
    results.assertions.searchCrossSectionFoundRow = await js(`Boolean(document.querySelector('[data-setting-id="web.max_redirects"]'))`)
    results.assertions.searchCrossSectionFlashed = await js(`Boolean(document.querySelector('.sr-flash'))`)
    await capture('11-search-cross-section-landing.png', 1280, 860)

    results.consoleErrors = errors.slice(0, 30)
    results.runtimeErrors = await js('window.__qaErrors || []')
    fs.writeFileSync(path.join(evidence, 'qa-results.json'), JSON.stringify(results, null, 2) + '\n')
    console.log('QA COMPLETED', JSON.stringify({ assertions: results.assertions, metrics: results.metrics, runtimeErrors: results.runtimeErrors }, null, 2))
    win.destroy()
    app.exit(0)
  } catch (err) {
    console.error('QA FAILED:', err)
    try {
      fs.writeFileSync(path.join(evidence, 'qa-failure.png'), (await win.webContents.capturePage()).toPNG())
      results.error = String(err.stack || err)
      results.consoleErrors = errors.slice(-30)
      results.runtimeErrors = await js('window.__qaErrors || []')
      results.bootError = await js('window.__qaBootError || null')
      fs.writeFileSync(path.join(evidence, 'qa-results.json'), JSON.stringify(results, null, 2) + '\n')
    } catch {}
    win.destroy()
    app.exit(1)
  }
})
