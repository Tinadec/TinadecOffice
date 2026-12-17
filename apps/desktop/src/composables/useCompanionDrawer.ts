import { ref } from 'vue'
import { selectCompanion } from '@/lib/companionStore'

export interface OpenCompanionControlWindowOptions {
  companionId?: string | null
  tab?: 'roster' | 'groups' | 'plans' | 'autonomy' | 'stage'
}

/**
 * Shared singleton state for the main-window Grok-style Companion Fast Drawer
 * and helper to open the independent Pop-out Companion Control Window (`/companion?mode=overview`).
 */
export const companionDrawerOpen = ref(false)

export function openCompanionDrawer(companionId?: string | null): void {
  if (companionId) {
    selectCompanion(companionId)
  }
  companionDrawerOpen.value = true
}

export function closeCompanionDrawer(): void {
  companionDrawerOpen.value = false
}

export function toggleCompanionDrawer(companionId?: string | null): void {
  if (companionId) {
    selectCompanion(companionId)
  }
  companionDrawerOpen.value = !companionDrawerOpen.value
}

/**
 * Launch or focus the upgraded Pop-out Companion Control Window.
 * In Electron, calls the dedicated child-window IPC (`openCompanionControlWindow`).
 * In bare web mode, opens `#/companion?mode=overview` in a new browser window/tab.
 */
export async function openCompanionPopoutWindow(
  options: OpenCompanionControlWindowOptions = {},
): Promise<boolean> {
  if (options.companionId) {
    selectCompanion(options.companionId)
  }
  const bridge = typeof window !== 'undefined' ? window.tinadec : undefined
  if (bridge && typeof bridge.openCompanionControlWindow === 'function') {
    try {
      await bridge.openCompanionControlWindow({
        ...(options.companionId ? { companionId: options.companionId } : {}),
        ...(options.tab ? { tab: options.tab } : {}),
      })
      return true
    } catch {
      // Fall through to web popout fallback when running under web shim.
    }
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    const params = new URLSearchParams({ mode: 'overview' })
    if (options.companionId) params.set('companionId', options.companionId)
    if (options.tab) params.set('tab', options.tab)
    const base = `${window.location.origin}${window.location.pathname}`
    window.open(`${base}?splash=0#/companion?${params.toString()}`, 'tinadec-companion-control', 'width=1080,height=740,resizable=yes')
    return true
  }
  return false
}

export function useCompanionDrawer() {
  return {
    open: companionDrawerOpen,
    openDrawer: openCompanionDrawer,
    closeDrawer: closeCompanionDrawer,
    toggleDrawer: toggleCompanionDrawer,
    openPopoutWindow: openCompanionPopoutWindow,
  }
}
