'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createAppUpdater } = require('./appUpdater.cjs')

function fakeAutoUpdater() {
  const listeners = new Map()
  const calls = { checkForUpdates: 0, downloadUpdate: 0, quitAndInstall: 0 }
  return {
    calls,
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowDowngrade: true,
    on(name, fn) {
      listeners.set(name, [...(listeners.get(name) ?? []), fn])
      return this
    },
    emit(name, payload) {
      for (const fn of listeners.get(name) ?? []) fn(payload)
    },
    checkForUpdates() {
      calls.checkForUpdates++
      return Promise.resolve()
    },
    downloadUpdate() {
      calls.downloadUpdate++
      return Promise.resolve()
    },
    quitAndInstall() {
      calls.quitAndInstall++
    },
  }
}

test('unpackaged builds report disabled and never touch autoUpdater', async () => {
  const updater = createAppUpdater({ autoUpdater: null, isPackaged: false })
  assert.equal(updater.state().state, 'disabled')
  assert.equal(updater.state().skippedReason, 'unpackaged_dev')
  assert.equal(await updater.check(), updater.state())
  assert.equal(await updater.download(), updater.state())
  assert.equal(await updater.install(), false)
})

test('packaged builds start idle with automatic download and install-on-quit switched off', () => {
  const autoUpdater = fakeAutoUpdater()
  const updater = createAppUpdater({ autoUpdater, isPackaged: true })
  assert.equal(updater.state().state, 'idle')
  assert.equal(updater.state().skippedReason, '')
  assert.equal(autoUpdater.autoDownload, false)
  assert.equal(autoUpdater.autoInstallOnAppQuit, false)
  assert.equal(autoUpdater.allowDowngrade, false)
})

test('update-available exposes the release metadata but install waits for the download', () => {
  const autoUpdater = fakeAutoUpdater()
  const updater = createAppUpdater({ autoUpdater, isPackaged: true })
  autoUpdater.emit('checking-for-update')
  assert.equal(updater.state().state, 'checking')
  autoUpdater.emit('update-available', {
    version: '9.9.9', releaseName: 'X', releaseNotes: '- a', releaseDate: '2026-01-01T00:00:00.000Z',
  })
  const state = updater.state()
  assert.equal(state.state, 'available')
  assert.equal(state.version, '9.9.9')
  assert.equal(state.releaseName, 'X')
  assert.equal(state.releaseNotes, '- a')
  assert.equal(state.releaseDate, '2026-01-01T00:00:00.000Z')
  assert.equal(updater.install(), false)
  assert.equal(autoUpdater.calls.quitAndInstall, 0)
})

test('an available update downloads on request, reports rounded progress and installs once downloaded', async () => {
  const autoUpdater = fakeAutoUpdater()
  const updater = createAppUpdater({ autoUpdater, isPackaged: true })
  autoUpdater.emit('update-available', { version: '9.9.9' })
  await updater.download()
  assert.equal(autoUpdater.calls.downloadUpdate, 1)
  autoUpdater.emit('download-progress', { percent: 49.6 })
  assert.equal(updater.state().state, 'downloading')
  assert.equal(updater.state().percent, 50)
  assert.equal(updater.install(), false)
  autoUpdater.emit('update-downloaded', { version: '9.9.9' })
  assert.equal(updater.state().state, 'downloaded')
  assert.equal(updater.state().percent, 100)
  assert.equal(updater.install(), true)
  assert.equal(autoUpdater.calls.quitAndInstall, 1)
})

test('a download is only requested while an update is available', async () => {
  const autoUpdater = fakeAutoUpdater()
  const updater = createAppUpdater({ autoUpdater, isPackaged: true })
  await updater.download()
  assert.equal(autoUpdater.calls.downloadUpdate, 0)
  autoUpdater.emit('update-available', { version: '9.9.9' })
  autoUpdater.emit('update-not-available')
  assert.equal(updater.state().state, 'idle')
  assert.equal(updater.state().version, '')
  await updater.download()
  assert.equal(autoUpdater.calls.downloadUpdate, 0)
})

test('updater errors land in state and check() resolves with it instead of rejecting', async () => {
  const autoUpdater = fakeAutoUpdater()
  const updater = createAppUpdater({ autoUpdater, isPackaged: true })
  autoUpdater.emit('error', new Error('offline'))
  assert.equal(updater.state().state, 'error')
  assert.equal(updater.state().error, 'offline')
  autoUpdater.checkForUpdates = () => {
    autoUpdater.calls.checkForUpdates++
    return Promise.reject(new Error('no feed'))
  }
  assert.equal(await updater.check(), updater.state())
  assert.equal(autoUpdater.calls.checkForUpdates, 1)
})
