import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { DirectGatewayClient, GeneratedContractClient } from './clients.mjs'

const execFileAsync = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const TEMP_DIR_PREFIX = 'tmp-client-port-'
const RETRYABLE_RM_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES', 'EMFILE'])

function traceEvent(trace, event) { trace.push({ at: new Date().toISOString(), ...event }) }

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolvePort(port))
    })
  })
}

function sleep(ms) { return new Promise((resolveSleep) => setTimeout(resolveSleep, ms)) }

async function waitFor(url, predicate = (response) => response.ok, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try { const response = await fetch(url); if (await predicate(response)) return response } catch (error) { lastError = error }
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError?.message || 'unavailable'}`)
}

function spawnProcess(command, commandArgs, options) {
  const child = spawn(command, commandArgs, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env, Version: undefined, 'Ice-Version': undefined },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    // On POSIX, put each child into its own process group so `-pid` tree kills
    // terminate grandchildren reliably without affecting the runner itself.
    detached: process.platform !== 'win32',
  })
  const output = { stdout: '', stderr: '' }
  child.stdout.on('data', (chunk) => { output.stdout += chunk.toString(); if (output.stdout.length > 200_000) output.stdout = output.stdout.slice(-200_000) })
  child.stderr.on('data', (chunk) => { output.stderr += chunk.toString(); if (output.stderr.length > 200_000) output.stderr = output.stderr.slice(-200_000) })
  child.__output = output
  return child
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function defaultExecTaskkill(pid) {
  return execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
}

function defaultSignalKill(pid, signal) {
  process.kill(pid, signal)
}

/**
 * Kills an entire child process tree cleanly:
 * - Windows: `taskkill /PID <pid> /T /F` + waits for exit & OS handle release.
 * - POSIX: `-pid` process-group `SIGTERM` -> `SIGKILL` fallback (with direct `pid` fallback).
 */
export async function killProcessTree(childOrPid, options = {}) {
  const platform = options.platform ?? process.platform
  const graceMs = options.graceMs ?? 2000
  const waitTimeoutMs = options.waitTimeoutMs ?? 3000
  const pollIntervalMs = options.pollIntervalMs ?? 50
  const handleReleaseDelayMs = options.handleReleaseDelayMs ?? (platform === 'win32' ? 150 : 0)
  const execTaskkill = options.execTaskkill ?? defaultExecTaskkill
  const signalKill = options.signalKill ?? defaultSignalKill
  const checkAlive = options.isAlive ?? isProcessAlive
  const sleepFn = options.sleepFn ?? sleep

  const isChildObject = childOrPid && typeof childOrPid === 'object'
  const child = isChildObject ? childOrPid : null
  const pid = isChildObject ? child.pid : Number(childOrPid)

  if (!Number.isInteger(pid) || pid <= 0) return { pid: pid || null, killed: false, alreadyExited: true }
  if (child && (child.exitCode !== null || child.signalCode !== null)) {
    return { pid, killed: false, alreadyExited: true }
  }

  const waitForExit = async (timeoutMs) => {
    const childHasExited = () => Boolean(child && (child.exitCode !== null || child.signalCode !== null))
    if (childHasExited() || !checkAlive(pid)) return true
    const exitEvent = child && typeof child.once === 'function'
      ? new Promise((resolveExit) => {
          const onExit = () => resolveExit(true)
          child.once('exit', onExit)
          child.once('close', onExit)
        })
      : null

    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (childHasExited() || !checkAlive(pid)) return true
      const remaining = Math.max(1, Math.min(pollIntervalMs, deadline - Date.now()))
      if (exitEvent) {
        const hit = await Promise.race([exitEvent, sleepFn(remaining).then(() => false)])
        if (hit) return true
      } else {
        await sleepFn(remaining)
      }
    }
    return childHasExited() || !checkAlive(pid)
  }

  if (platform === 'win32') {
    try {
      await execTaskkill(pid)
    } catch {
      // Fallback to direct kill if taskkill failed or process already exited
      try { child?.kill?.('SIGKILL') } catch {}
    }
    const exited = await waitForExit(waitTimeoutMs)
    if (handleReleaseDelayMs > 0) await sleepFn(handleReleaseDelayMs)
    return { pid, killed: true, exited }
  }

  // POSIX: try process-group kill (`-pid`), then fallback to direct `pid`
  const sendPosixSignal = (signal) => {
    try {
      signalKill(-pid, signal)
      return true
    } catch (groupError) {
      if (groupError?.code === 'ESRCH' || groupError?.code === 'EPERM') {
        try {
          signalKill(pid, signal)
          return true
        } catch {
          return false
        }
      }
      return false
    }
  }

  sendPosixSignal('SIGTERM')
  let exited = await waitForExit(graceMs)
  if (!exited) {
    sendPosixSignal('SIGKILL')
    exited = await waitForExit(waitTimeoutMs)
  }
  if (handleReleaseDelayMs > 0) await sleepFn(handleReleaseDelayMs)
  return { pid, killed: true, exited }
}

/**
 * Removes a temporary directory with exponential backoff on Windows file-lock
 * errors (`EBUSY` / `EPERM` / `ENOTEMPTY` / `EACCES`).
 */
export async function removeDirWithRetry(dirPath, options = {}) {
  if (!dirPath) return { removed: true, attempts: 0 }
  const maxAttempts = options.maxAttempts ?? 6
  const initialDelayMs = options.initialDelayMs ?? 150
  const maxDelayMs = options.maxDelayMs ?? 2000
  const rmFn = options.rmFn ?? ((target) => rm(target, { recursive: true, force: true }))
  const sleepFn = options.sleepFn ?? sleep
  const throwOnError = options.throwOnError ?? false

  let delayMs = initialDelayMs
  let lastError = null
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await rmFn(dirPath)
      return { removed: true, attempts: attempt }
    } catch (error) {
      if (error?.code === 'ENOENT') return { removed: true, attempts: attempt }
      lastError = error
      const retryable = RETRYABLE_RM_CODES.has(error?.code)
      if (!retryable || attempt === maxAttempts) break
      await sleepFn(delayMs)
      delayMs = Math.min(maxDelayMs, delayMs * 2)
    }
  }

  if (throwOnError && lastError) throw lastError
  return { removed: false, attempts: maxAttempts, error: lastError }
}

/**
 * Safely sweeps stale `tmp-client-port-*` directories left behind by crashed
 * prior runs. Skips active directories, directories newer than `minAgeMs`, and
 * any locked directory (best-effort; never throws).
 */
export async function sweepStaleTempDirs(baseDir, options = {}) {
  const minAgeMs = options.minAgeMs ?? 10 * 60 * 1000
  const now = options.now ?? Date.now()
  const activeDirs = new Set((options.activeDirs ?? []).map((p) => resolve(p).toLowerCase()))
  const readdirFn = options.readdirFn ?? ((dir) => readdir(dir, { withFileTypes: true }))
  const statFn = options.statFn ?? stat
  const removeFn = options.removeFn ?? ((target) => removeDirWithRetry(target, { maxAttempts: 3, initialDelayMs: 100 }))

  const removed = []
  const skipped = []
  let entries
  try {
    entries = await readdirFn(baseDir)
  } catch {
    return { removed, skipped }
  }

  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry : entry.name
    const isDir = typeof entry === 'string' ? true : entry.isDirectory()
    if (!isDir || !name.startsWith(TEMP_DIR_PREFIX)) continue

    const fullPath = join(baseDir, name)
    if (activeDirs.has(resolve(fullPath).toLowerCase())) {
      skipped.push({ path: fullPath, reason: 'active' })
      continue
    }

    let info
    try {
      info = await statFn(fullPath)
    } catch {
      skipped.push({ path: fullPath, reason: 'stat-failed' })
      continue
    }

    const ageMs = now - info.mtimeMs
    if (ageMs < minAgeMs) {
      skipped.push({ path: fullPath, reason: 'recent' })
      continue
    }

    const result = await removeFn(fullPath)
    if (result?.removed) {
      removed.push(fullPath)
    } else {
      skipped.push({ path: fullPath, reason: result?.error?.code || 'busy' })
    }
  }

  return { removed, skipped }
}

/**
 * Tracks spawned child processes and created `tmp-client-port-*` directories,
 * ensuring idempotent single-run cleanup in `finally` AND on `SIGINT`, `SIGTERM`,
 * `uncaughtException`, and `unhandledRejection`.
 */
export function createCleanupController(options = {}) {
  const keepArtifacts = Boolean(options.keepArtifacts)
  const killFn = options.killFn ?? killProcessTree
  const removeDirFn = options.removeDirFn ?? removeDirWithRetry
  const onError = options.onError ?? ((msg) => console.error(msg))
  const exitFn = options.exitFn ?? ((code) => process.exit(code))
  const exitOnSignal = options.exitOnSignal ?? true

  const trackedChildren = []
  const trackedTempDirs = new Set()
  let cleanupPromise = null
  let cleanupRuns = 0

  function trackProcess(child, label = 'child') {
    if (child) trackedChildren.push({ child, label })
    return child
  }

  function trackTempDir(dirPath) {
    if (dirPath) trackedTempDirs.add(dirPath)
    return dirPath
  }

  function cleanup(reason = 'finally') {
    if (cleanupPromise) return cleanupPromise
    cleanupRuns += 1
    cleanupPromise = (async () => {
      const results = { reason, killed: [], removedDirs: [], failedDirs: [] }

      // Stop children in reverse spawn order (gateway -> core -> fixture)
      for (const entry of [...trackedChildren].reverse()) {
        try {
          const outcome = await killFn(entry.child)
          results.killed.push({ label: entry.label, ...outcome })
        } catch (error) {
          onError(`[client-port] failed to stop ${entry.label}: ${error?.message || error}`)
        }
      }

      if (!keepArtifacts) {
        for (const dirPath of [...trackedTempDirs]) {
          const outcome = await removeDirFn(dirPath)
          if (outcome?.removed) {
            results.removedDirs.push(dirPath)
          } else {
            results.failedDirs.push({ dirPath, error: outcome?.error })
            onError(`[client-port] failed to remove temp dir ${dirPath}: ${outcome?.error?.message || outcome?.error || 'unknown error'}`)
          }
        }
      }

      return results
    })()
    return cleanupPromise
  }

  function installSignalHandlers(targetProcess = process) {
    const handlers = new Map()

    const handleTermination = (signalName, exitCode, detail) => {
      if (detail) {
        onError(`[client-port] fatal ${signalName}: ${detail instanceof Error ? detail.stack || detail.message : String(detail)}`)
      }
      Promise.resolve(cleanup(signalName))
        .catch((error) => {
          onError(`[client-port] cleanup error during ${signalName}: ${error?.message || error}`)
        })
        .finally(() => {
          if (exitOnSignal) exitFn(exitCode)
        })
    }

    const onSigint = () => handleTermination('SIGINT', 130)
    const onSigterm = () => handleTermination('SIGTERM', 143)
    const onUncaughtException = (error) => handleTermination('uncaughtException', 1, error)
    const onUnhandledRejection = (reason) => handleTermination('unhandledRejection', 1, reason)

    handlers.set('SIGINT', onSigint)
    handlers.set('SIGTERM', onSigterm)
    handlers.set('uncaughtException', onUncaughtException)
    handlers.set('unhandledRejection', onUnhandledRejection)

    for (const [event, fn] of handlers) {
      targetProcess.on(event, fn)
    }

    return function uninstallSignalHandlers() {
      for (const [event, fn] of handlers) {
        targetProcess.off(event, fn)
      }
    }
  }

  return {
    trackProcess,
    trackTempDir,
    cleanup,
    installSignalHandlers,
    get trackedProcessCount() { return trackedChildren.length },
    get trackedTempDirCount() { return trackedTempDirs.size },
    get cleanupRunCount() { return cleanupRuns },
  }
}

async function configureStack(baseUrl, fixtureUrl, workspacePath, hostControlToken, trace) {
  const rootClient = new DirectGatewayClient(baseUrl, 'local', { hostControlToken, storageId: 'user', trace, clientName: 'setup' })
  const projectResponse = await rootClient.post('/api/v1/projects', { name: 'client-port-workspace', path: workspacePath })
  const project = projectResponse.body
  const client = new DirectGatewayClient(baseUrl, 'local', { hostControlToken, storageId: project.storage_id, trace, clientName: 'setup' })
  const provider = await client.post('/api/v1/model-providers', { driver: 'openai', display_name: 'client-port-fixture', connection_kind: 'api-key', base_url: `${fixtureUrl}/v1`, model: 'tinadec-fixture-1', api_key: 'fixture-local-secret' })
  const routes = await client.get('/api/v1/model-routes')
  const chat = routes.body.find((route) => route.purpose === 'chat')
  await client.put('/api/v1/model-routes/chat', { candidates: [{ provider_instance_id: provider.body.id, model: 'tinadec-fixture-1' }] }, chat ? { headers: { 'if-match': `"${chat.revision}"` } } : undefined)
  const probe = await client.post('/api/v1/model-probe?force=true')
  if (probe.body.status !== 'ready') throw new Error(`model probe did not become ready: ${JSON.stringify(probe.body)}`)
  const manifest = {
    api_version: 'tinadec.io/agent-pack/v1alpha1',
    kind: 'AgentPack',
    metadata: { pack_id: 'tinadec.client-port.fixture', owner: 'tinadec.e2e', product_id: 'tinadec.e2e', name: 'Client Port Fixture', version: '0.1.0' },
    compatibility: { minimum_core_version: '0.1.0', required_core_capabilities: [] },
    resources: {
      agents: [
        { resource_key: 'meeting', slug: 'meeting', display_name: 'Fixture Meeting', description: 'Deterministic client-port conversation agent', layer: 'operation', role: 'session_coordinator', capabilities: ['user.respond', 'task.dispatch'], model_strategy: { kind: 'inherit' }, tool_scope: [], system_prompt: 'Return the user-facing answer directly.', enabled: true, base_prompt_pipeline_ref: 'prompt:client-port-prompt' },
        { resource_key: 'worker.general', slug: 'worker.general', display_name: 'Fixture Worker', description: 'Deterministic client-port worker', layer: 'execution', role: 'task_executor', capabilities: ['task.execute'], model_strategy: { kind: 'inherit' }, tool_scope: [], system_prompt: 'Return a concise completion summary.', enabled: true, base_prompt_pipeline_ref: 'prompt:client-port-prompt' },
        { resource_key: 'global_engineering', slug: 'global_engineering', display_name: 'Fixture Engineering', description: 'Frozen manifest compatibility template for the local scenario.', layer: 'execution', role: 'task_executor', capabilities: ['task.execute'], model_strategy: { kind: 'inherit' }, tool_scope: ['ls', 'stat', 'read_file', 'load_skill', 'file_search', 'git_status', 'git_diff', 'git_log', 'git_branch_list', 'write_file', 'replace_lines', 'insert_line', 'delete_line', 'shell', 'git_commit', 'git_push', 'read_attachment', 'recall_evidence', 'recall_conversation_history', 'team_plan', 'team_message', 'browser_navigate', 'browser_snapshot', 'browser_screenshot', 'browser_wait', 'browser_click', 'browser_type', 'browser_press', 'browser_scroll', 'browser_run', 'browser_dialog', 'browser_tabs_list', 'browser_handoff', 'browser_takeover', 'browser_finish'], system_prompt: 'Return a concise completion summary.', enabled: true, base_prompt_pipeline_ref: 'prompt:client-port-prompt' },
      ],
      prompt_pipelines: [{ resource_key: 'client-port-prompt', slug: 'client-port-prompt', display_name: 'Client Port Prompt', description: 'Deterministic client-port prompt', graph: { nodes: [{ id: 'template', type: 'template', config: { content: 'client-port fixture' } }, { id: 'assemble', type: 'assemble', config: {} }], edges: [{ source: 'template', target: 'assemble' }] } }],
      modes: [{ resource_key: 'client-port-mode', slug: 'client-port-mode', display_name: 'Client Port Mode', description: 'A minimal deterministic mode for black-box scenarios', prompt_pipeline_ref: 'prompt:client-port-prompt', orchestration_tier: 'solo_dispatch', default_options: { plan_first: false, spec_enabled: false, multi_agent: false, bulletin_board: false, worktree: false }, nodes: [{ node_key: 'meeting', agent_ref: 'agent:meeting', layer: 'operation', label: 'Fixture Meeting', config: {}, position: null }, { node_key: 'worker', agent_ref: 'agent:worker.general', layer: 'execution', label: 'Fixture Worker', config: {}, position: null }], edges: [], canvas_layout: {} }],
    },
    activation: { workspace_defaults: { agent_ref: 'agent:meeting', mode_ref: 'mode:client-port-mode', prompt_pipeline_ref: 'prompt:client-port-prompt' } },
  }
  const canonical = (value) => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value
  const { createHash } = await import('node:crypto')
  const digest = createHash('sha256').update(JSON.stringify(canonical(manifest)), 'utf8').digest('hex')
  const envelope = { manifest, integrity: { algorithm: 'sha256', digest } }
  const preview = await client.post('/api/v1/agent-packs/install-preview', envelope)
  await client.put(`/api/v1/agent-packs/${encodeURIComponent(manifest.metadata.pack_id)}`, { preview_id: preview.body.preview_id, envelope }, { headers: { 'idempotency-key': `client-port-pack-${Date.now()}` } })
  const modes = await client.get('/api/v1/agent-modes')
  const defaultMode = modes.body.find((mode) => mode.slug === 'solo' || mode.slug === 'fixed_pipeline' || mode.slug === 'plan')
  return { client, project, modeVersionId: defaultMode?.latest_published_mode_version_id || defaultMode?.mode_version_id || defaultMode?.version_id || null }
}

async function runScenario(Client, baseUrl, fixtureUrl, workDir, hostControlToken, trace, clientName) {
  const workspace = join(workDir, 'workspace'); await mkdir(workspace, { recursive: true })
  traceEvent(trace, { type: 'scenario.start', client: clientName, scenario: 'local-send', workspace })
  const configured = await configureStack(baseUrl, fixtureUrl, workspace, hostControlToken, trace)
  const client = new Client(baseUrl, 'local', { hostControlToken, storageId: configured.project.storage_id, trace, clientName })
  const visibleProjects = await client.listProjects()
  if (!visibleProjects.body.some((project) => project.id === configured.project.id)) throw new Error(`created project is not visible to the client adapter: ${JSON.stringify({ created: configured.project, visible: visibleProjects.body })}`)
  // A project scope already binds the implicit project. Sending the project id
  // again makes Core look for that project in the user scope.
  const sessionInput = { title: 'client-port scenario', permission_mode: 'auto-approve', ...(configured.modeVersionId ? { mode_version_id: configured.modeVersionId } : {}) }
  const session = await client.post('/api/v1/sessions', sessionInput)
  const clientMessageId = `client-port-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const interaction = await client.createInteraction(session.body.id, { content: '请完成一次确定性的本地客户端闭环 meeting。', client_message_id: clientMessageId, dispatch_mode: 'queued', permission_mode: 'auto-approve' })
  traceEvent(trace, { type: 'scenario.receipt', client: clientName, sessionId: session.body.id, receipt: interaction.body })
  if (!interaction.body.run_id || interaction.body.client_message_id !== clientMessageId) throw new Error(`incomplete interaction receipt: ${JSON.stringify(interaction.body)}`)
  const runId = interaction.body.run_id
  const deadline = Date.now() + 180_000
  let status = null
  let correctionSent = false
  let awaitingSince = null
  while (Date.now() < deadline) {
    const runs = await client.get(`/api/v1/sessions/${session.body.id}/runs`)
    status = runs.body.find((run) => run.id === runId)?.status || null
    traceEvent(trace, { type: 'run.status', client: clientName, runId, status })
    if (status === 'awaiting_user') {
      awaitingSince ||= Date.now()
      const requests = await client.get(`/api/v1/governance/permission-requests?run_id=${encodeURIComponent(runId)}&status=awaiting_user`)
      traceEvent(trace, { type: 'governance.permission-requests', client: clientName, runId, body: requests.body })
      const pending = Array.isArray(requests.body) ? requests.body.find((request) => request.status === 'awaiting_user' || request.status === 'pending') : null
      if (pending?.id) {
        const decision = await client.post(`/api/v1/governance/permission-requests/${pending.id}/decision`, { approve: true, reason: 'client-port scenario approval' })
        traceEvent(trace, { type: 'governance.permission-decision', client: clientName, runId, requestId: pending.id, body: decision.body })
      }
      if (!pending && !correctionSent) {
        correctionSent = true
        const correction = await client.post(`/api/v1/sessions/${encodeURIComponent(session.body.id)}/interactions`, { content: '继续执行并给出最终确定性答案。', client_message_id: `${clientMessageId}-correction`, dispatch_mode: 'insert', target_run_id: runId, permission_mode: 'auto-approve' })
        traceEvent(trace, { type: 'governance.correction', client: clientName, runId, body: correction.body })
      }
    }
    if (status !== 'awaiting_user') awaitingSince = null
    if (awaitingSince && Date.now() - awaitingSince > 15_000) break
    if (['completed', 'failed', 'cancelled'].includes(status)) break
    await sleep(500)
  }
  if (status === 'awaiting_user') {
    const diagnostics = {}
    for (const [name, path] of [
      ['orchestration', `/api/v1/runs/${runId}/orchestration`],
      ['replay', `/api/v1/runs/${runId}/replay`],
      ['dossier', `/api/v1/runs/${runId}/dossier`],
      ['messages', `/api/v1/sessions/${session.body.id}/messages`],
    ]) {
      try { diagnostics[name] = (await client.get(path)).body } catch (error) { diagnostics[name] = { error: String(error?.message || error), status: error?.status, body: error?.body } }
    }
    try { diagnostics.stream = await client.runStream(runId, 0) } catch (error) { diagnostics.stream = { error: String(error?.message || error) } }
    traceEvent(trace, { type: 'run.awaiting_user.diagnostics', client: clientName, runId, diagnostics })
  }
  if (status !== 'completed') return { projectId: configured.project.id, sessionId: session.body.id, runId, state: status, userActionRequired: status === 'awaiting_user' }
  const frames = await client.runStream(runId, 0)
  const ids = frames.filter((frame) => Number.isFinite(frame.id)).map((frame) => frame.id)
  const done = frames.filter((frame) => frame.event === 'done' || frame.data?.kind === 'done').length
  if (!ids.length || ids.some((id, index) => index > 0 && id <= ids[index - 1]) || done !== 1) throw new Error(`invalid run stream: ${JSON.stringify(frames)}`)
  const replay = await client.createInteraction(session.body.id, { content: '请完成一次确定性的本地客户端闭环。', client_message_id: clientMessageId, dispatch_mode: 'queued' })
  if (replay.body.run_id !== runId) throw new Error(`idempotency replay created a different run: ${JSON.stringify(replay.body)}`)
  const messages = await client.listMessages(session.body.id)
  if (!messages.body.some((message) => message.role === 'assistant')) throw new Error(`no assistant projection: ${JSON.stringify(messages.body)}`)
  return { projectId: configured.project.id, sessionId: session.body.id, runId, frameCount: frames.length, messageCount: messages.body.length }
}

function isMainModule(metaUrl, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1) return false
  const a = resolve(argv1)
  const b = fileURLToPath(metaUrl)
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const requestedScenario = process.argv.find((arg) => arg.startsWith('--scenario='))?.split('=')[1]
  const requestedClient = process.argv.find((arg) => arg.startsWith('--client='))?.split('=')[1]
  const keepArtifacts = args.has('--keep-artifacts')

  const cleanupController = createCleanupController({ keepArtifacts })
  const uninstallSignals = cleanupController.installSignalHandlers()

  let workDir = null
  let fixture = null
  let core = null
  let gateway = null
  const trace = []
  let record = null

  try {
    // Best-effort sweep of stale tmp-client-port-* leftovers from prior crashed runs
    await sweepStaleTempDirs(root).catch(() => {})

    workDir = await mkdtemp(join(root, TEMP_DIR_PREFIX))
    cleanupController.trackTempDir(workDir)

    const corePort = await freePort()
    const gatewayPort = await freePort()
    const fixturePort = await freePort()
    const hostToken = `client-port-host-${Math.random().toString(36).slice(2)}-${Date.now()}`
    const coreUrl = `http://127.0.0.1:${corePort}`
    const gatewayUrl = `http://127.0.0.1:${gatewayPort}`
    const fixtureUrl = `http://127.0.0.1:${fixturePort}`
    record = { workDir, coreUrl, gatewayUrl, fixtureUrl, scenarios: [], startedAt: new Date().toISOString() }

    const coreDll = join(root, 'TinadecCore/Api/bin/Debug/net11.0/TinadecCore.Api.dll')
    if (!existsSync(coreDll)) throw new Error(`Core build output missing: ${coreDll}`)

    fixture = cleanupController.trackProcess(
      spawnProcess(process.execPath, [join(root, 'scripts/model-fixture.mjs')], {
        cwd: root,
        env: { FIXTURE_PORT: String(fixturePort), FIXTURE_STEP_DELAY_MS: '50' },
      }),
      'fixture',
    )
    core = cleanupController.trackProcess(
      spawnProcess('dotnet', [
        coreDll,
        '--urls', coreUrl,
        `--TinadecPersistence:Sqlite:DatabasePath=${join(workDir, 'tinadec.db')}`,
        `--TinadecPersistence:DataRoot=${join(workDir, 'data')}`,
        `--TinadecStorage:UserRoot=${join(workDir, 'user')}`,
      ], {
        cwd: join(root, 'TinadecCore/Api'),
        env: { TINADEC_HOST_CONTROL_TOKEN: hostToken },
      }),
      'core',
    )
    const bun = process.platform === 'win32'
      ? (existsSync(join(process.env.USERPROFILE || '', '.bun/bin/bun.exe')) ? join(process.env.USERPROFILE, '.bun/bin/bun.exe') : 'bun')
      : 'bun'
    // Pass the repo-absolute entry path so dev-port-guard can unambiguously identify
    // any orphaned gateway process even if this runner is forcefully killed.
    const gatewayEntry = join(root, 'TinadecGateway', 'src', 'index.ts')
    gateway = cleanupController.trackProcess(
      spawnProcess(bun, [gatewayEntry], {
        cwd: join(root, 'TinadecGateway'),
        env: {
          TINADEC_GATEWAY_PORT: String(gatewayPort),
          TINADEC_CORE_URL: coreUrl,
          TINADEC_GATEWAY_MODE: 'local',
          TINADEC_HOST_CONTROL_TOKEN: hostToken,
        },
      }),
      'gateway',
    )

    await waitFor(`${fixtureUrl}/healthz`)
    await waitFor(`${coreUrl}/api/v1/health`)
    await waitFor(`${gatewayUrl}/api/v1/health`)

    const clients = requestedClient ? [requestedClient] : ['direct', 'generated']
    const scenarios = requestedScenario ? [requestedScenario] : ['local-send']
    for (const clientName of clients) {
      for (const scenario of scenarios) {
        if (scenario !== 'local-send') throw new Error(`Unknown client-port scenario: ${scenario}`)
        const Client = clientName === 'generated' ? GeneratedContractClient : DirectGatewayClient
        const result = await runScenario(
          class extends Client {
            constructor(url, endpoint, options) { super(url, endpoint, { ...options, hostControlToken: hostToken }) }
          },
          gatewayUrl,
          fixtureUrl,
          workDir,
          hostToken,
          trace,
          clientName,
        )
        record.scenarios.push({ client: clientName, scenario, ok: true, result })
        console.log(`[PASS] ${clientName}/${scenario}`, result)
      }
    }
    record.ok = true
  } catch (error) {
    if (record) {
      record.ok = false
      record.error = String(error?.stack || error)
      record.errorDetails = { status: error?.status, path: error?.path, body: error?.body }
      record.logs = { core: core?.__output, gateway: gateway?.__output, fixture: fixture?.__output }
    }
    console.error(String(error?.stack || error), { status: error?.status, path: error?.path, body: error?.body })
    process.exitCode = 1
  } finally {
    if (keepArtifacts && workDir && record) {
      record.finishedAt = new Date().toISOString()
      try {
        await writeFile(join(workDir, 'acceptance.json'), JSON.stringify(record, null, 2))
        await writeFile(join(workDir, 'trace.jsonl'), trace.map((event) => JSON.stringify(event)).join('\n') + '\n')
        await writeFile(join(workDir, 'acceptance.html'), renderHtml(record, trace))
        console.log(`client-port acceptance: ${join(workDir, 'acceptance.json')}`)
      } catch (artifactError) {
        console.error(`[client-port] failed to write artifacts: ${artifactError?.message || artifactError}`)
      }
    }
    await cleanupController.cleanup('finally')
    uninstallSignals()
  }
}

if (isMainModule(import.meta.url)) {
  await main()
}

function renderHtml(record, trace) {
  const rows = trace.map((event) => `<tr><td>${escapeHtml(event.at || '')}</td><td>${escapeHtml(event.type || '')}</td><td><pre>${escapeHtml(JSON.stringify(event, null, 2))}</pre></td></tr>`).join('')
  return `<!doctype html><meta charset="utf-8"><title>client-port acceptance</title><style>body{font:14px system-ui;background:#111;color:#eee;padding:24px}table{width:100%;border-collapse:collapse}td{border-bottom:1px solid #333;vertical-align:top;padding:8px}pre{white-space:pre-wrap;max-height:360px;overflow:auto}td:first-child{white-space:nowrap;color:#9cc}</style><h1>Client-port acceptance</h1><pre>${escapeHtml(JSON.stringify(record, null, 2))}</pre><table>${rows}</table>`
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]) }
