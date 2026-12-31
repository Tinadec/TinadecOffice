import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'

const repo = 'C:/git/agent/TinadecOffice'
const qaDir = path.join(repo, '.tinadec_dev/qa-profile-r2')
const logDir = path.join(repo, '.tinadec_dev/reports/settings-r2-qa-logs')
fs.mkdirSync(path.join(qaDir, 'config'), { recursive: true })
fs.mkdirSync(logDir, { recursive: true })

// Seed config TOML copies from the user's config (never modify originals).
const realConfigDir = path.join(process.env.USERPROFILE || 'C:/Users/lincu', '.tinadec/config')
if (fs.existsSync(realConfigDir)) {
  for (const name of fs.readdirSync(realConfigDir).filter(f => f.endsWith('.toml'))) {
    fs.copyFileSync(path.join(realConfigDir, name), path.join(qaDir, 'config', name))
  }
}

const token = crypto.randomBytes(32).toString('base64url')
const cleanEnv = { ...process.env }
delete cleanEnv.Version
delete cleanEnv['Ice-Version']
delete cleanEnv.TinadecOidc__ClientSecret
delete cleanEnv.ELECTRON_RUN_AS_NODE

const children = []
function startDetached(name, command, args, cwd, extraEnv) {
  const out = fs.openSync(path.join(logDir, `${name}.log`), 'a')
  const child = spawn(command, args, {
    cwd,
    env: { ...cleanEnv, ...extraEnv },
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  })
  child.unref()
  children.push({ name, pid: child.pid })
  console.log(`Started ${name} pid=${child.pid}`)
}

// 1. Core on 48731 with isolated TINADEC_HOME
startDetached('core', 'pwsh.exe', [
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
  path.join(repo, 'TinadecCore/scripts/setup-dotnet-env.ps1'),
  'run', '--project', path.join(repo, 'TinadecCore/Api/TinadecCore.Api.csproj'),
  '--no-launch-profile', '--no-build', '--urls', 'http://127.0.0.1:48731',
], repo, {
  TINADEC_HOME: qaDir,
  TINADEC_HOST_CONTROL_TOKEN: token,
  ASPNETCORE_ENVIRONMENT: 'Development',
})

// 2. Gateway on 48730
startDetached('gateway', 'bun', ['src/index.ts'], path.join(repo, 'TinadecGateway'), {
  TINADEC_HOME: qaDir,
  TINADEC_HOST_CONTROL_TOKEN: token,
  TINADEC_GATEWAY_PORT: '48730',
  TINADEC_CORE_URL: 'http://127.0.0.1:48731',
  TINADEC_GATEWAY_MODE: 'local',
})

// 3. Vite dev server on 5173 (listening on 0.0.0.0 / 127.0.0.1 so both localhost & 127.0.0.1 resolve)
startDetached('vite', 'node', [
  path.join(repo, 'node_modules/vite/bin/vite.js'),
  '--host', '127.0.0.1', '--port', '5173', '--strictPort',
], path.join(repo, 'apps/desktop'), {
  TINADEC_HOME: qaDir,
  TINADEC_HOST_CONTROL_TOKEN: token,
})

fs.writeFileSync(path.join(logDir, 'pids.json'), JSON.stringify({ token, children, qaDir, startedAt: new Date().toISOString() }, null, 2))

const sleep = ms => new Promise(r => setTimeout(r, ms))
const deadline = Date.now() + 120000
while (Date.now() < deadline) {
  try {
    const gw = await fetch('http://127.0.0.1:48730/api/v1/health')
    const vite = await fetch('http://127.0.0.1:5173/')
    if (gw.ok && vite.ok) {
      const body = await gw.json()
      console.log('Gateway health:', JSON.stringify(body).slice(0, 200))
      // Verify authenticated config document read via Gateway from loopback browser origin.
      const doc = await fetch('http://127.0.0.1:48730/api/v1/configuration/documents/runtime', {
        headers: { origin: 'http://localhost:5173', 'x-tinadec-storage-id': 'user' },
      })
      console.log('Config doc via loopback proxy:', doc.status, (await doc.text()).slice(0, 120).replace(/\n/g, ' '))
      process.exit(0)
    }
  } catch {}
  await sleep(2000)
}
console.error('Timed out waiting for stack readiness; check logs in', logDir)
process.exit(1)
