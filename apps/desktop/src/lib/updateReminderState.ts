import { computed, readonly, ref } from 'vue'

/**
 * Reserved Office update reminder state contract.
 *
 * Intentionally offline-first: this module performs ZERO outbound network requests.
 * Until a real update checker feeds a release payload into `setOfficeUpdateReminder()`,
 * `officeUpdateState` stays `null` and all three reserved UI slots remain cleanly hidden
 * (Settings gear dot, bottom-right floating island, and Settings -> About update delta).
 */
export interface OfficeUpdateReminderState {
  currentVersion: string
  latestVersion: string
  releaseTitle?: string | null
  highlights: string[]
  releaseUrl?: string | null
  publishedAt?: string | null
  severity?: 'normal' | 'recommended'
  onInstall?: (() => void | Promise<void>) | null
}

const stateRef = ref<OfficeUpdateReminderState | null>(null)
const dismissedVersionRef = ref<string | null>(null)

export const officeUpdateState = readonly(stateRef)

export const hasOfficeUpdate = computed(() => stateRef.value !== null)

export const showOfficeUpdateIsland = computed(() => {
  const current = stateRef.value
  if (!current) return false
  return dismissedVersionRef.value !== current.latestVersion
})

export function setOfficeUpdateReminder(next: OfficeUpdateReminderState | null): void {
  if (!next) {
    stateRef.value = null
    dismissedVersionRef.value = null
    return
  }
  if (dismissedVersionRef.value && dismissedVersionRef.value !== next.latestVersion) {
    dismissedVersionRef.value = null
  }
  stateRef.value = {
    ...next,
    highlights: [...next.highlights],
  }
}

export function dismissOfficeUpdateReminder(): void {
  if (!stateRef.value) return
  dismissedVersionRef.value = stateRef.value.latestVersion
}

export function triggerOfficeUpdateInstall(): void {
  const current = stateRef.value
  if (!current) return
  if (typeof current.onInstall === 'function') {
    void current.onInstall()
    return
  }
  if (current.releaseUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(current.releaseUrl, '_blank', 'noopener,noreferrer')
  }
}

export function __resetOfficeUpdateReminderForTests(): void {
  stateRef.value = null
  dismissedVersionRef.value = null
}
