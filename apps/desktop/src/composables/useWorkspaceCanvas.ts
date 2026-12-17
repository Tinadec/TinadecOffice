import { readonly, ref } from 'vue'

export interface ExpandCanvasOptions {
  boardId?: string | null
  sessionId?: string | null
  focusObjectId?: string | null
}

const canvasExpanded = ref(false)
const expandedBoardId = ref<string | null>(null)
const expandedFocusObjectId = ref<string | null>(null)
const expandedSessionId = ref<string | null>(null)
const petOnCanvas = ref(false)

export function setWorkspaceCanvasPetActive(active: boolean): void {
  petOnCanvas.value = active
}

export function expandWorkspaceCanvas(options: ExpandCanvasOptions = {}): void {
  if (typeof options.boardId === 'string' && options.boardId.trim()) {
    expandedBoardId.value = options.boardId.trim()
  }
  if (typeof options.sessionId === 'string' && options.sessionId.trim()) {
    expandedSessionId.value = options.sessionId.trim()
  }
  if (typeof options.focusObjectId === 'string' && options.focusObjectId.trim()) {
    expandedFocusObjectId.value = options.focusObjectId.trim()
  }
  canvasExpanded.value = true
}

export function collapseWorkspaceCanvas(): void {
  canvasExpanded.value = false
  expandedFocusObjectId.value = null
  petOnCanvas.value = false
}

export function toggleWorkspaceCanvas(options: ExpandCanvasOptions = {}): void {
  if (canvasExpanded.value) {
    collapseWorkspaceCanvas()
  } else {
    expandWorkspaceCanvas(options)
  }
}

export function resetWorkspaceCanvasState(): void {
  canvasExpanded.value = false
  expandedBoardId.value = null
  expandedFocusObjectId.value = null
  expandedSessionId.value = null
  petOnCanvas.value = false
}

export function useWorkspaceCanvas() {
  return {
    expanded: readonly(canvasExpanded),
    boardId: readonly(expandedBoardId),
    focusObjectId: readonly(expandedFocusObjectId),
    sessionId: readonly(expandedSessionId),
    petOnCanvas: readonly(petOnCanvas),
    setPetOnCanvas: setWorkspaceCanvasPetActive,
    expand: expandWorkspaceCanvas,
    collapse: collapseWorkspaceCanvas,
    toggle: toggleWorkspaceCanvas,
    reset: resetWorkspaceCanvasState,
  }
}
