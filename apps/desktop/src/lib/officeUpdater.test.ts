import { afterEach, describe, expect, it, vi } from 'vitest'
import { version as desktopVersion } from '../../package.json'
import { highlightsFromReleaseNotes, refreshOfficeUpdateReminder } from './officeUpdater'
import { __resetOfficeUpdateReminderForTests, officeUpdateState, triggerOfficeUpdateInstall } from './updateReminderState'

type Updater = NonNullable<Window['tinadec']['updater']>

const IDLE = { state: 'idle' as const, version: '', percent: 0, error: '', releaseName: '', releaseNotes: null, releaseDate: '', skippedReason: '' }

/** An updater bridge whose `check()` answers `next`; every call to it is counted. */
function fakeUpdater(next: Partial<UpdaterState>): Updater & { calls: { download: number; install: number } } {
  const calls = { download: 0, install: 0 }
  return {
    calls,
    state: async () => null,
    check: async () => ({ ...IDLE, ...next }),
    download: async () => {
      calls.download++
      return null
    },
    install: async () => {
      calls.install++
      return true
    },
  }
}

describe('highlightsFromReleaseNotes', () => {
  it('keeps bullet lines without their marker and drops titles and blank lines', () => {
    expect(highlightsFromReleaseNotes('## Title\n\n- a\n* b\ntext')).toEqual(['a', 'b', 'text'])
  })

  it('reads structured notes', () => {
    expect(highlightsFromReleaseNotes([{ note: 'n1' }, { note: 'n2' }])).toEqual(['n1', 'n2'])
  })

  it('returns nothing when there are no notes', () => {
    expect(highlightsFromReleaseNotes(null)).toEqual([])
    expect(highlightsFromReleaseNotes(undefined)).toEqual([])
  })

  it('shows at most five lines', () => {
    const notes = Array.from({ length: 6 }, (_, index) => `- line ${index + 1}`)
    expect(highlightsFromReleaseNotes(notes.join('\n'))).toEqual(['line 1', 'line 2', 'line 3', 'line 4', 'line 5'])
  })
})

describe('refreshOfficeUpdateReminder', () => {
  afterEach(() => {
    __resetOfficeUpdateReminderForTests()
  })

  it('feeds an available update into the reminder and installs it on request', async () => {
    const updater = fakeUpdater({
      state: 'available',
      version: '9.9.9',
      releaseName: 'X',
      releaseNotes: '- a',
      releaseDate: '2026-01-01T00:00:00.000Z',
    })
    await refreshOfficeUpdateReminder(updater)

    const reminder = officeUpdateState.value
    expect(reminder?.currentVersion).toBe(desktopVersion)
    expect(reminder?.latestVersion).toBe('9.9.9')
    expect(reminder?.releaseTitle).toBe('X')
    expect(reminder?.highlights).toEqual(['a'])
    expect(reminder?.releaseUrl).toBe('https://github.com/Tinadec/TinadecOffice/releases')
    expect(reminder?.publishedAt).toBe('2026-01-01T00:00:00.000Z')

    triggerOfficeUpdateInstall()
    await vi.waitFor(() => {
      expect(updater.calls.download).toBe(1)
      expect(updater.calls.install).toBe(1)
    })
  })

  it('installs an already downloaded update without downloading again', async () => {
    const updater = fakeUpdater({ state: 'downloaded', version: '9.9.9' })
    await refreshOfficeUpdateReminder(updater)
    expect(officeUpdateState.value?.latestVersion).toBe('9.9.9')

    triggerOfficeUpdateInstall()
    await vi.waitFor(() => {
      expect(updater.calls.download).toBe(0)
      expect(updater.calls.install).toBe(1)
    })
  })

  it('clears a previous reminder when no update is available', async () => {
    await refreshOfficeUpdateReminder(fakeUpdater({ state: 'available', version: '9.9.9' }))
    expect(officeUpdateState.value?.latestVersion).toBe('9.9.9')

    await refreshOfficeUpdateReminder(fakeUpdater({ state: 'idle' }))
    expect(officeUpdateState.value).toBeNull()
  })

  it('leaves the reminder untouched when the main process answers null', async () => {
    await refreshOfficeUpdateReminder(fakeUpdater({ state: 'available', version: '9.9.9' }))
    const updater: Updater = { ...fakeUpdater({}), check: async () => null }

    await refreshOfficeUpdateReminder(updater)
    expect(officeUpdateState.value?.latestVersion).toBe('9.9.9')
  })
})
