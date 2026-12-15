import { version as desktopVersion } from '../../package.json'
import { setOfficeUpdateReminder } from './updateReminderState'

const MAX_HIGHLIGHTS = 5
const RELEASES_URL = 'https://github.com/Tinadec/TinadecOffice/releases'
const FIRST_CHECK_DELAY_MS = 15_000
const RECHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

type Notes = string | Array<{ note: string }> | null | undefined

/** Bullet lines of the release notes, without their marker; titles and blank lines are dropped. */
export function highlightsFromReleaseNotes(notes: Notes): string[] {
  const lines = Array.isArray(notes)
    ? notes.map((item) => (typeof item === 'string' ? item : item?.note ?? ''))
    : typeof notes === 'string' ? notes.split(/\r?\n/) : []
  return lines
    .map((line) => line.trim().replace(/^[-*]\s+/, ''))
    .filter((line) => line !== '' && !line.startsWith('#'))
    .slice(0, MAX_HIGHLIGHTS)
}

type Updater = NonNullable<Window['tinadec']['updater']>

/**
 * Asks the main process for an update and feeds the answer into the update reminder contract.
 * A failed check (offline, no feed) leaves no reminder rather than an error on screen.
 */
export async function refreshOfficeUpdateReminder(updater: Updater | undefined = window.tinadec?.updater): Promise<void> {
  if (!updater) return
  const next = await updater.check()
  if (!next) return
  if (next.state !== 'available' && next.state !== 'downloaded') {
    setOfficeUpdateReminder(null)
    return
  }
  setOfficeUpdateReminder({
    currentVersion: desktopVersion,
    latestVersion: next.version,
    releaseTitle: next.releaseName || null,
    highlights: highlightsFromReleaseNotes(next.releaseNotes),
    releaseUrl: RELEASES_URL,
    publishedAt: next.releaseDate || null,
    onInstall: async () => {
      if (next.state === 'available') await updater.download()
      await updater.install()
    },
  })
}

export function startOfficeUpdateChecks(): void {
  // The first check waits for the window to settle so startup traffic stays off the critical path.
  setTimeout(() => { void refreshOfficeUpdateReminder() }, FIRST_CHECK_DELAY_MS)
  setInterval(() => { void refreshOfficeUpdateReminder() }, RECHECK_INTERVAL_MS)
}
