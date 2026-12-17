import { homeController } from '@/controllers/HomeController'
import { expandWorkspaceCanvas } from '@/composables/useWorkspaceCanvas'
import type { ExpandSpatialEvent, UiActionEvent } from '@/lib/intelligentUi'

/**
 * Formats a declarative Intelligent UI `ui.action` event into a concise, deterministic
 * structured message that feeds cleanly back into the active Session or Companion thread.
 */
export function formatUiActionMessage(event: UiActionEvent): string {
  const payloadEntries = Object.entries(event.payload ?? {}).filter(
    ([, value]) => value !== undefined && value !== null && value !== '',
  )
  if (payloadEntries.length === 0) {
    return `[ui.action:${event.actionId}]`
  }
  const summary = payloadEntries
    .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(', ')
  return `[ui.action:${event.actionId}] ${summary}`
}

/**
 * Routes an inline `SpatialSlice` expansion straight into HomePage's in-place Spatial Canvas
 * without any `/space` route jump.
 */
export function dispatchInlineSpatialExpand(event: ExpandSpatialEvent): void {
  expandWorkspaceCanvas({
    boardId: event.boardId || null,
    focusObjectId: event.focusNodeId ?? null,
    sessionId: homeController.currentSession.value?.id ?? null,
  })
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('tinadec:expand-spatial-canvas', {
        detail: {
          boardId: event.boardId,
          focusObjectId: event.focusNodeId ?? null,
          sessionId: homeController.currentSession.value?.id ?? null,
        },
      }),
    )
  }
}

/**
 * Routes a `ui.action` event from the Workspace Conversation Stream back into the active Session.
 */
export async function dispatchSessionUiAction(event: UiActionEvent): Promise<void> {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tinadec:ui-action', { detail: event }))
  }
  const message = formatUiActionMessage(event)
  homeController.updateDraft(message)
  if (homeController.selectedSessionId.value) {
    await homeController.sendMessage().catch(() => undefined)
  }
}
