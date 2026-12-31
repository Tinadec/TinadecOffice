/**
 * Isolated Settings visual acceptance harness.
 *
 * - Vite dev server on 127.0.0.1:5188 compiles the real SettingsPage.vue + styles.
 * - Middleware serves a minimal HTML host at `/` and read-only JSON fixtures under `/api/*`.
 * - Spawns repository Electron (offscreen) via qa-driver.cjs to capture screenshots and pixel metrics.
 * Writes nothing to `src/` or `dist/` and never touches a running Core/Gateway.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { createServer as createViteServer } from 'vite'

const here = path.dirname(fileURLToPath(import.meta.url))
const evidenceDir = here
const desktopRoot = path.resolve(here, '../../../apps/desktop')
const repoRoot = path.resolve(desktopRoot, '../..')
const tmpDir = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'tinadec-settings-qa-'))
const preloadPath = path.join(tmpDir, 'qa-preload.cjs')
const driverPath = path.join(here, 'qa-driver.cjs')

fs.writeFileSync(preloadPath, `
window.tinadec = {
  gatewayUrl: () => window.location.origin,
  isElectron: true,
  getHostStatus: () => Promise.resolve({ state: 'ready', managed: true, checked_at: new Date().toISOString(), webAuth: { authenticated: true, tier: 'owner', available_providers: ['password'], allow_loopback_auto_login: true, principal: { user_id: 'qa', tenant_id: 't', roles: ['owner'], auth_method: 'electron_host', display_name: 'QA' } } }),
  onHostStatusChanged: () => () => {},
  getAppConfig: () => Promise.resolve({
    gateway_url: window.location.origin, source: 'user', managed: false, path: 'C:/Users/qa/AppData/Roaming/Tinadec/config/desktop.toml',
    close_to_tray: true, launch_at_login: false, companion_mode_enabled: true, companion_capsule_style: 'peek', companion_capsule_reveal: 50, companion_speak_replies: false,
  }),
  saveCloseToTray: (v) => Promise.resolve({ close_to_tray: v }),
  saveLaunchAtLogin: (v) => Promise.resolve({ launch_at_login: v }),
  saveCompanionMode: (v) => Promise.resolve({ companion_mode_enabled: v }),
  saveCompanionCapsuleStyle: (style) => Promise.resolve({ companion_capsule_style: style }),
  saveCompanionCapsuleReveal: (reveal) => Promise.resolve({ companion_capsule_reveal: reveal }),
  saveCompanionSpeakReplies: (v) => Promise.resolve({ companion_speak_replies: v }),
  onCloseToTrayChanged: () => () => {},
  onLaunchAtLoginChanged: () => () => {},
  onCompanionSpeakRepliesChanged: () => () => {},
  setInterfaceLocale: () => {},
  broadcastTheme: () => {},
  minimizeWindow: () => {},
  maximizeWindow: () => {},
  closeWindow: () => {},
  revealInFolder: () => Promise.resolve(true),
  clipboardWriteText: () => Promise.resolve(true),
  clipboardReadText: () => Promise.resolve(''),
  discoverServices: () => Promise.resolve([{ service: 'gateway', url: window.location.origin, core_status: 'ready', current: true, mode: 'local' }]),
};
window.__qaErrors = [];
window.addEventListener('error', (e) => window.__qaErrors.push(String(e.message || e.error)));
window.addEventListener('unhandledrejection', (e) => window.__qaErrors.push('rejection: ' + String(e.reason && e.reason.message || e.reason)));
`, 'utf8')

const qaEntryId = 'virtual:qa-entry.ts'
const qaEntryCode = `
import { createApp, h } from 'vue';
import { createPinia } from 'pinia';
import { createRouter, createMemoryHistory } from 'vue-router';
import '/src/styles.css';
import i18n from '/src/i18n';
import { setHostAccessStatus, setGatewayConnectionLiveness } from '/src/lib/hostAccess';
import SettingsPage from '/src/pages/SettingsPage.vue';
import { requestSettingsTab, requestSettingsReveal, openAdvancedBlocks } from '/src/settings/reveal';
import NotificationDetailDialog from '/src/components/NotificationDetailDialog.vue';

window.__qa = { requestSettingsTab, requestSettingsReveal, openAdvancedBlocks };

async function boot() {
  setHostAccessStatus({ state: 'ready', managed: true, checked_at: new Date().toISOString() });
  setGatewayConnectionLiveness(true, true);
  const app = createApp({
    render: () => h('div', { style: 'height: 100vh; width: 100vw; overflow: hidden; display: flex; flex-direction: column; background: var(--bg-primary)' }, [
      h('div', { style: 'flex: 1; min-height: 0; display: flex; flex-direction: column' }, [h(SettingsPage)]),
      h(NotificationDetailDialog),
    ]),
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { render: () => h('div') } },
      { path: '/settings', name: 'settings', component: SettingsPage },
    ],
  });
  router.push('/settings');
  await router.isReady();
  app.use(router);
  app.use(createPinia());
  app.use(i18n);
  app.mount('#app');
  window.__qaReady = true;
}
boot().catch((err) => {
  window.__qaBootError = String((err && err.stack) || err);
  console.error(err);
});
`

const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head><meta charset="utf-8" /><title>Settings QA</title></head>
<body>
<div id="app"></div>
<script type="module" src="/@id/${qaEntryId}"></script>
</body>
</html>`

const schemaDefaults = {
  shell: { enabled: true, shell: 'auto', timeout_ms: 600000, command_timeout_ms: 30000, max_timeout_ms: 1800000, allow_long_lived: true, max_output_chars: 65536 },
  read: { enabled: true, sentinel_line_limit: 150, directory_page_size: 100, max_file_bytes: null },
  write: { enabled: true, max_file_bytes: null, create_parent_directories: true },
  search: { enabled: true, max_results: 50, timeout_ms: null, rg_path: null, case_sensitive: false, fixed_strings: false, context_lines: 0, include_hidden: false, respect_ignore_files: true },
  git: { enabled: true, timeout_ms: 60000, max_output_chars: 4194304, protected_branches: ['main', 'master'], log_limit: 50, log_list_limit: 100, allow_hooks: false, tool_budgets: {} },
  web: { enabled: true, timeout_ms: 15000, max_bytes: 262144, max_chars: 12000, max_redirects: 3 },
  browser: { enabled: true, driver: 'builtin_electron', profile_id: null, max_snapshot_chars: 24000, action_timeout_ms: 15000, wait_timeout_ms: 30000, allow_private_hosts: false, tool_budgets: {} },
  mcp: { enabled: true, timeout_ms: 30000, server_resource_ids: null },
  skills: { enabled: true, resource_ids: null, search_depth: 2, max_skills: 40, max_index_chars: 8000, max_file_bytes: 262144 },
}
let toolRevision = 4
let toolSettings = { shell: { timeout_ms: 900000 }, search: { max_results: 100 } }
const putLog = []

function sendJson(res, data, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(data))
}

function buildToolSchemaPayload() {
  const ranges = {
    'shell.timeout_ms': [1, 1800000], 'shell.command_timeout_ms': [1, 1800000], 'shell.max_timeout_ms': [1, 1800000], 'shell.max_output_chars': [1, 65536],
    'read.sentinel_line_limit': [0, 100000], 'read.directory_page_size': [1, 500], 'search.max_results': [1, 10000], 'search.context_lines': [0, 1000],
    'git.timeout_ms': [1, 1800000], 'git.max_output_chars': [1, 4194304], 'git.log_limit': [1, 500], 'git.log_list_limit': [1, 10000],
    'web.timeout_ms': [1000, 60000], 'web.max_bytes': [1, 4194304], 'web.max_chars': [1, 60000], 'web.max_redirects': [0, 3],
    'browser.max_snapshot_chars': [2048, 64000], 'browser.action_timeout_ms': [1000, 60000], 'browser.wait_timeout_ms': [100, 60000],
    'mcp.timeout_ms': [1, 1800000], 'skills.max_skills': [0, 1000], 'skills.max_index_chars': [0, 1048576],
  }
  const properties = {}
  for (const [sec, obj] of Object.entries(schemaDefaults)) {
    properties[sec] = { type: 'object', properties: {} }
    for (const [k, v] of Object.entries(obj)) {
      const key = `${sec}.${k}`
      if (key === 'shell.shell') properties[sec].properties[k] = { type: 'string', enum: ['auto', 'cmd', 'powershell', 'pwsh', 'bash'], default: v }
      else if (key === 'browser.driver') properties[sec].properties[k] = { type: 'string', enum: ['builtin_electron', 'ego_lite'], default: v }
      else if (typeof v === 'boolean') properties[sec].properties[k] = { type: 'boolean', default: v }
      else if (ranges[key]) properties[sec].properties[k] = { type: v === null ? ['integer', 'null'] : 'integer', minimum: ranges[key][0], maximum: ranges[key][1], default: v }
    }
  }
  return { schema_version: 1, schema: { type: 'object', properties }, defaults: schemaDefaults }
}

const vite = await createViteServer({
  configFile: path.join(desktopRoot, 'vite.config.ts'),
  root: desktopRoot,
  server: { host: '127.0.0.1', port: 5188, strictPort: true, hmr: false, ws: false },
  logLevel: 'warn',
  plugins: [
    {
      name: 'qa-entry-plugin',
      enforce: 'pre',
      resolveId(id) {
        if (id === qaEntryId || id === `/@id/${qaEntryId}`) return qaEntryId
        return null
      },
      load(id) {
        if (id === qaEntryId) return qaEntryCode
        return null
      },
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          const url = new URL(req.url, 'http://127.0.0.1:5188')
          const pathname = url.pathname

          if (pathname === '/' || pathname === '/index.html') {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
            res.end(await server.transformIndexHtml('/', html))
            return
          }

          if (pathname === '/__qa_put_log') {
            return sendJson(res, putLog)
          }

          if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) {
            let rawBody = ''
            for await (const chunk of req) rawBody += chunk
            let body = null
            try { body = rawBody ? JSON.parse(rawBody) : null } catch {}
            if (req.method === 'PUT' || req.method === 'PATCH' || req.method === 'POST') {
              putLog.push({ method: req.method, path: pathname, query: Object.fromEntries(url.searchParams), body })
            }
            if (pathname === '/api/v1/health') return sendJson(res, { gateway: 'ok', status: 'ok' })
            if (pathname === '/api/v1/tools/settings/schema') return sendJson(res, buildToolSchemaPayload())
            if (pathname === '/api/v1/tools/settings/defaults') {
              if (req.method === 'PUT') {
                toolSettings = (body && body.settings) || {}
                toolRevision += 1
              }
              return sendJson(res, { schema_version: 1, revision: toolRevision, settings: toolSettings, effective_settings: schemaDefaults, settings_hash: 'qa-hash' })
            }
            if (pathname === '/api/v1/web-auth/settings') {
              return sendJson(res, {
                allow_loopback_auto_login: true, password_configured: true, oidc_enabled: true,
                allowed_subjects: ['owner-sub-123'], allowed_emails: ['owner@example.com'],
                cloudflare_access_enabled: false, cloudflare_access_team_domain: '', cloudflare_access_aud: '',
                session_ttl_seconds: 604800, trust_proxy: 'cloudflare', updated_at: '2026-12-31T04:00:00Z',
              })
            }
            if (pathname === '/api/v1/tools/settings/effective' || pathname === '/api/v1/tools/settings/capabilities') {
              return sendJson(res, { settings: schemaDefaults, effective_settings: schemaDefaults, settings_hash: 'qa-hash', status: 'available' })
            }
            if (pathname === '/api/v1/preferences') {
              return sendJson(res, { version: 1, appearance: { theme: 'dark', accent: 'monochrome' }, interaction: { workspace_drop_action: 'link', spatial_promote_mode: 'merge', reduced_motion: 'system' }, file_path: 'C:/Users/qa/.tinadec/preferences.toml', content_hash: 'h1' })
            }
            if (pathname === '/api/v1/model-center/snapshot') {
              return sendJson(res, { parts: { providers: { ok: true, status: 200, data: [] }, templates: { ok: true, status: 200, data: [] }, routes: { ok: true, status: 200, data: [] }, acp_adapters: { ok: true, status: 200, data: [] }, model_readiness: { ok: true, status: 200, data: {} }, catalog_readiness: { ok: true, status: 200, data: {} }, readiness: { ok: true, status: 200, data: {} } } })
            }
            return sendJson(res, [])
          }
          next()
        })
        return () => {}
      },
    },
  ],
})

await vite.listen()
console.log('QA Vite listening on http://127.0.0.1:5188')

const electronBin = path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe')
const env = {
  ...process.env,
  QA_EVIDENCE_DIR: evidenceDir,
  QA_URL: 'http://127.0.0.1:5188/',
  QA_PRELOAD: preloadPath,
  ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
}
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(electronBin, [driverPath, `--user-data-dir=${path.join(tmpDir, 'electron-user-data')}`], {
  cwd: desktopRoot,
  env,
  stdio: 'inherit',
})

const code = await new Promise((resolve) => child.on('exit', resolve))
await vite.close()

// Clean temp preload folder via best-effort unlink of our own temp files.
try {
  fs.unlinkSync(preloadPath)
  fs.rmdirSync(tmpDir, { recursive: true, force: true })
} catch {}
process.exit(code ?? 1)
