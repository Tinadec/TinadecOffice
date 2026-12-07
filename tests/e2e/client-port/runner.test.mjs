import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createCleanupController,
  killProcessTree,
  removeDirWithRetry,
  sweepStaleTempDirs,
} from './runner.mjs'

function fakeChild(pid) {
  const emitter = new EventEmitter()
  emitter.pid = pid
  emitter.exitCode = null
  emitter.signalCode = null
  emitter.kill = () => {}
  return emitter
}

test('killProcessTree uses taskkill /PID <pid> /T /F on Windows and waits for handle release', async () => {
  const child = fakeChild(12345)
  const taskkillCalls = []
  const sleeps = []
  let alive = true

  const result = await killProcessTree(child, {
    platform: 'win32',
    execTaskkill: async (pid) => {
      taskkillCalls.push(pid)
      alive = false
      child.exitCode = 0
      child.emit('exit', 0)
    },
    isAlive: () => alive,
    sleepFn: async (ms) => { sleeps.push(ms) },
    handleReleaseDelayMs: 150,
  })

  assert.deepEqual(taskkillCalls, [12345])
  assert.equal(result.killed, true)
  assert.equal(result.exited, true)
  assert.ok(sleeps.includes(150))
})

test('killProcessTree skips already exited child without killing', async () => {
  const child = fakeChild(555)
  child.exitCode = 0
  let called = false

  const result = await killProcessTree(child, {
    platform: 'win32',
    execTaskkill: async () => { called = true },
  })

  assert.equal(called, false)
  assert.equal(result.alreadyExited, true)
})

test('killProcessTree on POSIX signals -pid with SIGTERM then escalates to SIGKILL when still alive', async () => {
  const child = fakeChild(8888)
  const signals = []
  let alive = true

  const result = await killProcessTree(child, {
    platform: 'linux',
    graceMs: 10,
    waitTimeoutMs: 20,
    pollIntervalMs: 5,
    handleReleaseDelayMs: 0,
    signalKill: (pid, signal) => {
      signals.push([pid, signal])
      if (signal === 'SIGKILL') {
        alive = false
        child.signalCode = 'SIGKILL'
        child.emit('exit', null, 'SIGKILL')
      }
    },
    isAlive: () => alive,
    sleepFn: async (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
  })

  assert.deepEqual(signals, [
    [-8888, 'SIGTERM'],
    [-8888, 'SIGKILL'],
  ])
  assert.equal(result.exited, true)
})

test('removeDirWithRetry retries Windows EBUSY/EPERM errors with backoff before succeeding', async () => {
  let attempts = 0
  const delays = []
  const result = await removeDirWithRetry('C:\\fake\\tmp-client-port-abc', {
    maxAttempts: 5,
    initialDelayMs: 50,
    sleepFn: async (ms) => { delays.push(ms) },
    rmFn: async () => {
      attempts += 1
      if (attempts === 1) { const err = new Error('busy'); err.code = 'EBUSY'; throw err }
      if (attempts === 2) { const err = new Error('perm'); err.code = 'EPERM'; throw err }
    },
  })

  assert.deepEqual(result, { removed: true, attempts: 3 })
  assert.deepEqual(delays, [50, 100])
})

test('sweepStaleTempDirs removes stale tmp-client-port-* dirs while preserving active, recent, and unrelated dirs', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'tinadec-sweep-test-'))
  try {
    const staleDir = join(sandbox, 'tmp-client-port-old111')
    const activeDir = join(sandbox, 'tmp-client-port-act222')
    const recentDir = join(sandbox, 'tmp-client-port-new333')
    const otherDir = join(sandbox, 'keep-me-folder')

    for (const dir of [staleDir, activeDir, recentDir, otherDir]) {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'marker.txt'), 'ok')
    }

    const oldTime = new Date(Date.now() - 60 * 60 * 1000)
    await utimes(staleDir, oldTime, oldTime)
    await utimes(activeDir, oldTime, oldTime)
    await utimes(otherDir, oldTime, oldTime)

    const result = await sweepStaleTempDirs(sandbox, {
      minAgeMs: 10 * 60 * 1000,
      activeDirs: [activeDir],
    })

    assert.deepEqual(result.removed, [staleDir])
    assert.equal(existsSync(staleDir), false)
    assert.equal(existsSync(activeDir), true)
    assert.equal(existsSync(recentDir), true)
    assert.equal(existsSync(otherDir), true)
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})

test('createCleanupController stops children in reverse order, removes temp dirs, and is idempotent across signals & finally', async () => {
  const events = []
  const controller = createCleanupController({
    keepArtifacts: false,
    exitOnSignal: false,
    killFn: async (child) => {
      events.push(`kill:${child.pid}`)
      return { pid: child.pid, killed: true, exited: true }
    },
    removeDirFn: async (dirPath) => {
      events.push(`rm:${dirPath}`)
      return { removed: true, attempts: 1 }
    },
  })

  controller.trackTempDir('/tmp/tmp-client-port-1')
  controller.trackProcess(fakeChild(101), 'fixture')
  controller.trackProcess(fakeChild(102), 'core')
  controller.trackProcess(fakeChild(103), 'gateway')

  const [r1, r2] = await Promise.all([
    controller.cleanup('SIGINT'),
    controller.cleanup('finally'),
  ])

  assert.equal(controller.cleanupRunCount, 1)
  assert.strictEqual(r1, r2)
  assert.deepEqual(events, [
    'kill:103',
    'kill:102',
    'kill:101',
    'rm:/tmp/tmp-client-port-1',
  ])
})

test('createCleanupController installs and cleans up SIGINT, SIGTERM, uncaughtException, and unhandledRejection handlers', async () => {
  const fakeProcess = new EventEmitter()
  const exits = []
  const errors = []
  const controller = createCleanupController({
    keepArtifacts: true,
    exitOnSignal: true,
    exitFn: (code) => exits.push(code),
    onError: (msg) => errors.push(msg),
    killFn: async (child) => ({ pid: child.pid, killed: true, exited: true }),
    removeDirFn: async () => { throw new Error('should not remove dirs when keepArtifacts=true') },
  })

  controller.trackTempDir('/tmp/tmp-client-port-keep')
  controller.trackProcess(fakeChild(201), 'core')

  const uninstall = controller.installSignalHandlers(fakeProcess)
  assert.equal(fakeProcess.listenerCount('SIGINT'), 1)
  assert.equal(fakeProcess.listenerCount('SIGTERM'), 1)
  assert.equal(fakeProcess.listenerCount('uncaughtException'), 1)
  assert.equal(fakeProcess.listenerCount('unhandledRejection'), 1)

  fakeProcess.emit('SIGTERM')
  await new Promise((r) => setTimeout(r, 20))

  assert.equal(controller.cleanupRunCount, 1)
  assert.deepEqual(exits, [143])
  assert.equal(errors.length, 0)

  uninstall()
  assert.equal(fakeProcess.listenerCount('SIGINT'), 0)
  assert.equal(fakeProcess.listenerCount('SIGTERM'), 0)
  assert.equal(fakeProcess.listenerCount('uncaughtException'), 0)
  assert.equal(fakeProcess.listenerCount('unhandledRejection'), 0)
})
