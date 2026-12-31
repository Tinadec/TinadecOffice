import { reactive, readonly } from 'vue'

export interface EditorPreferences {
  fontSize: number
  tabSize: number
  wordWrap: 'off' | 'on'
  minimap: boolean
  lineNumbers: boolean
  renderWhitespace: 'none' | 'selection' | 'all'
  smoothScrolling: boolean
}

export interface TerminalPreferences {
  fontSize: number
  scrollback: number
  cursorBlink: boolean
  cursorStyle: 'block' | 'bar' | 'underline'
  lineHeight: number
}

export const DEFAULT_EDITOR_PREFERENCES: EditorPreferences = {
  fontSize: 13,
  tabSize: 2,
  wordWrap: 'off',
  minimap: true,
  lineNumbers: true,
  renderWhitespace: 'selection',
  smoothScrolling: true,
}

export const DEFAULT_TERMINAL_PREFERENCES: TerminalPreferences = {
  fontSize: 13,
  scrollback: 10000,
  cursorBlink: true,
  cursorStyle: 'bar',
  lineHeight: 1.2,
}

const EDITOR_KEY = 'tinadec.editor.preferences.v1'
const TERMINAL_KEY = 'tinadec.terminal.preferences.v1'
const CHANGE_EVENT = 'tinadec:editor-terminal-preferences'

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function normalizeEditorPreferences(raw: unknown): EditorPreferences {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const wrap = obj.wordWrap === 'on' || obj.wordWrap === 'off' ? obj.wordWrap : DEFAULT_EDITOR_PREFERENCES.wordWrap
  const ws = obj.renderWhitespace === 'none' || obj.renderWhitespace === 'selection' || obj.renderWhitespace === 'all'
    ? obj.renderWhitespace
    : DEFAULT_EDITOR_PREFERENCES.renderWhitespace
  const tab = obj.tabSize === 2 || obj.tabSize === 4 || obj.tabSize === 8 ? obj.tabSize : DEFAULT_EDITOR_PREFERENCES.tabSize
  return {
    fontSize: clampInt(obj.fontSize, 10, 24, DEFAULT_EDITOR_PREFERENCES.fontSize),
    tabSize: tab,
    wordWrap: wrap,
    minimap: boolOr(obj.minimap, DEFAULT_EDITOR_PREFERENCES.minimap),
    lineNumbers: boolOr(obj.lineNumbers, DEFAULT_EDITOR_PREFERENCES.lineNumbers),
    renderWhitespace: ws,
    smoothScrolling: boolOr(obj.smoothScrolling, DEFAULT_EDITOR_PREFERENCES.smoothScrolling),
  }
}

export function normalizeTerminalPreferences(raw: unknown): TerminalPreferences {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const cursor = obj.cursorStyle === 'block' || obj.cursorStyle === 'bar' || obj.cursorStyle === 'underline'
    ? obj.cursorStyle
    : DEFAULT_TERMINAL_PREFERENCES.cursorStyle
  const lh = typeof obj.lineHeight === 'number' && obj.lineHeight >= 1 && obj.lineHeight <= 2
    ? Math.round(obj.lineHeight * 10) / 10
    : DEFAULT_TERMINAL_PREFERENCES.lineHeight
  return {
    fontSize: clampInt(obj.fontSize, 10, 24, DEFAULT_TERMINAL_PREFERENCES.fontSize),
    scrollback: clampInt(obj.scrollback, 1000, 50000, DEFAULT_TERMINAL_PREFERENCES.scrollback),
    cursorBlink: boolOr(obj.cursorBlink, DEFAULT_TERMINAL_PREFERENCES.cursorBlink),
    cursorStyle: cursor,
    lineHeight: lh,
  }
}

function readStored<T>(key: string, fallback: T, normalize: (v: unknown) => T): T {
  try {
    const raw = localStorage.getItem(key)
    if (raw) return normalize(JSON.parse(raw))
  } catch { /* ignore unavailable storage */ }
  return fallback
}

const editorState = reactive<EditorPreferences>(readStored(EDITOR_KEY, DEFAULT_EDITOR_PREFERENCES, normalizeEditorPreferences))
const terminalState = reactive<TerminalPreferences>(readStored(TERMINAL_KEY, DEFAULT_TERMINAL_PREFERENCES, normalizeTerminalPreferences))

function persist(): void {
  try {
    localStorage.setItem(EDITOR_KEY, JSON.stringify(editorState))
    localStorage.setItem(TERMINAL_KEY, JSON.stringify(terminalState))
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT))
  } catch { /* ignore */ }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === EDITOR_KEY && event.newValue) {
      try { Object.assign(editorState, normalizeEditorPreferences(JSON.parse(event.newValue))) } catch { /* ignore */ }
    }
    if (event.key === TERMINAL_KEY && event.newValue) {
      try { Object.assign(terminalState, normalizeTerminalPreferences(JSON.parse(event.newValue))) } catch { /* ignore */ }
    }
  })
}

export function useEditorPreferences() {
  return {
    preferences: editorState,
    defaults: DEFAULT_EDITOR_PREFERENCES,
    update(patch: Partial<EditorPreferences>) {
      Object.assign(editorState, normalizeEditorPreferences({ ...editorState, ...patch }))
      persist()
    },
    reset() {
      Object.assign(editorState, DEFAULT_EDITOR_PREFERENCES)
      persist()
    },
  }
}

export function useTerminalPreferences() {
  return {
    preferences: terminalState,
    defaults: DEFAULT_TERMINAL_PREFERENCES,
    update(patch: Partial<TerminalPreferences>) {
      Object.assign(terminalState, normalizeTerminalPreferences({ ...terminalState, ...patch }))
      persist()
    },
    reset() {
      Object.assign(terminalState, DEFAULT_TERMINAL_PREFERENCES)
      persist()
    },
  }
}
