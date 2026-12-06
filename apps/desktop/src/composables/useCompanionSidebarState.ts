import { ref, type Ref } from 'vue'

export const COMPANION_SIDEBAR_COLLAPSED_KEY = 'tinadec.companion.sidebarCollapsed.v1'

/**
 * Width tokens for the Companion Center left sidebar island:
 * - Expanded matches the main flat/spatial nav column (270px, 240px on narrower viewports).
 * - Collapsed switches to a compact avatar rail (60px) so CompanionAvatar icons, unread dots,
 *   and AppSidebar's stacked footer icons all align cleanly along one vertical axis.
 */
export const COMPANION_SIDEBAR_EXPANDED_WIDTH = 270
export const COMPANION_SIDEBAR_COLLAPSED_WIDTH = 60

export function readCompanionSidebarCollapsed(storage: Storage | null = typeof window !== 'undefined' ? window.localStorage : null): boolean {
  if (!storage) return false
  try {
    return storage.getItem(COMPANION_SIDEBAR_COLLAPSED_KEY) === 'true'
  } catch {
    return false
  }
}

export function writeCompanionSidebarCollapsed(collapsed: boolean, storage: Storage | null = typeof window !== 'undefined' ? window.localStorage : null): void {
  if (!storage) return
  try {
    storage.setItem(COMPANION_SIDEBAR_COLLAPSED_KEY, collapsed ? 'true' : 'false')
  } catch {
    // Storage may be unavailable in private/sandboxed hosts; keep in-memory toggle usable.
  }
}

export interface CompanionSidebarState {
  collapsed: Ref<boolean>
  setCollapsed: (next: boolean) => void
  toggleCollapsed: () => void
}

/**
 * Persisted expanded/collapsed rail state for CompanionCenterPage's unified AppSidebar shell.
 */
export function useCompanionSidebarState(storage?: Storage | null): CompanionSidebarState {
  const collapsed = ref<boolean>(readCompanionSidebarCollapsed(storage))

  function setCollapsed(next: boolean): void {
    const normalized = Boolean(next)
    collapsed.value = normalized
    writeCompanionSidebarCollapsed(normalized, storage)
  }

  function toggleCollapsed(): void {
    setCollapsed(!collapsed.value)
  }

  return {
    collapsed,
    setCollapsed,
    toggleCollapsed,
  }
}
