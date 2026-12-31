import { nextTick, reactive, ref } from 'vue'
import type { SettingsSectionKey } from './navigation'

/** Monotonic counter asking SettingsPage to focus the sidebar search input. */
export const settingsSearchFocusRequest = ref(0)

export interface SettingsTabRequest {
  section: SettingsSectionKey
  tab: string
  seq: number
}

/** One-shot request to activate a sub-tab inside a section (e.g. tools → behavior). */
export const settingsTabRequest = ref<SettingsTabRequest | null>(null)

let tabRequestSeq = 0
export function requestSettingsTab(section: SettingsSectionKey, tab: string): void {
  settingsTabRequest.value = { section, tab, seq: ++tabRequestSeq }
}

export interface SettingsRevealRequest {
  section: SettingsSectionKey
  anchor?: string
  tab?: string
  advanced?: string
}

export const settingsReveal = reactive({
  seq: 0,
  section: null as SettingsSectionKey | null,
  anchor: null as string | null,
  tab: null as string | null,
  advanced: null as string | null,
})

/** Session-scoped open state for `<SettingsAdvanced>` blocks, keyed by `advanced` id. */
export const openAdvancedBlocks = reactive<Record<string, boolean>>({})

export function setAdvancedBlockOpen(key: string, open: boolean): void {
  openAdvancedBlocks[key] = open
}

export function isAdvancedBlockOpen(key: string, fallback = false): boolean {
  return openAdvancedBlocks[key] ?? fallback
}

export function requestSettingsReveal(request: SettingsRevealRequest): void {
  settingsReveal.section = request.section
  settingsReveal.anchor = request.anchor ?? null
  settingsReveal.tab = request.tab ?? null
  settingsReveal.advanced = request.advanced ?? null
  if (request.advanced) openAdvancedBlocks[request.advanced] = true
  if (request.tab) requestSettingsTab(request.section, request.tab)
  settingsReveal.seq += 1
}

export function anchorDomId(anchor: string): string {
  return `setting-${anchor.replace(/[^a-zA-Z0-9_-]/g, '-')}`
}

function findAnchorElement(anchor: string, root: ParentNode = document): HTMLElement | null {
  const doc = root instanceof Document ? root : (root.ownerDocument ?? document)
  const byId = doc.getElementById(anchorDomId(anchor))
  if (byId && root !== document && root instanceof Node && !root.contains(byId)) {
    // Element lives outside the passed container (e.g. teleported); still allow it.
  } else if (byId) {
    return byId
  }
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(anchor) : anchor.replace(/"/g, '\\"')
  return root.querySelector<HTMLElement>(`[data-setting-id="${escaped}"]`)
}

function highlightElement(el: HTMLElement): void {
  el.classList.remove('sr-flash')
  // Force reflow so re-triggering the same row restarts the highlight animation.
  void el.offsetWidth
  el.classList.add('sr-flash')
  // Nudge ancestor scroll container by 0px via style invalidation to force Chromium to
  // rasterize freshly scrolled composited tiles immediately after programmatic scrollIntoView.
  const scroller = el.closest<HTMLElement>('.settings-content-scroll')
  if (scroller) {
    scroller.style.transform = 'translate3d(0, 0, 0)'
    requestAnimationFrame(() => {
      scroller.style.transform = ''
    })
  }
  window.setTimeout(() => el.classList.remove('sr-flash'), 2100)
}

/**
 * Reveal a setting inside the active section: open its Advanced block if needed,
 * then scroll it into view and flash it. Retries across async child mounts.
 */
export async function revealSettingsAnchor(
  anchor: string,
  options: { advanced?: string | null; container?: HTMLElement | null } = {},
): Promise<boolean> {
  if (options.advanced) openAdvancedBlocks[options.advanced] = true
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await nextTick()
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 60 * attempt))
    const root = options.container ?? document
    const el = findAnchorElement(anchor, root)
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'auto' })
      highlightElement(el)
      return true
    }
  }
  return false
}
