// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { __resetThemeForTests, useTheme } from './useTheme'
import { __resetPanelStylesForTests, usePanelStyles } from './usePanelStyles'
import { resetHostAccessForTests, setHostAccessStatus } from '@/lib/hostAccess'
import {
  readSpatialPromotionPreference,
  saveSpatialPromotionPreference,
} from '@/components/board/useProjectBoardView'

const sseState = vi.hoisted(() => ({
  listeners: new Map<string, Set<EventListener>>(),
  closed: false,
}))

const apiMocks = vi.hoisted(() => ({
  getUiPreferences: vi.fn(),
  putUiPreferences: vi.fn(),
  patchUiPreferences: vi.fn(),
  uiPreferencesEventsUrl: vi.fn(() => 'http://127.0.0.1:48730/api/v1/preferences/events'),
}))

vi.mock('@/lib/scopedEventSource', () => {
  class MockScopedEventSource {
    url: string
    constructor(url: string) {
      this.url = url
      sseState.closed = false
    }
    addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
      if (!listener) return
      const fn = typeof listener === 'function' ? listener : (e: Event) => listener.handleEvent(e)
      let bucket = sseState.listeners.get(type)
      if (!bucket) {
        bucket = new Set()
        sseState.listeners.set(type, bucket)
      }
      bucket.add(fn)
    }
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
      if (!listener || typeof listener !== 'function') return
      sseState.listeners.get(type)?.delete(listener)
    }
    close() {
      sseState.closed = true
      sseState.listeners.clear()
    }
  }
  return { ScopedEventSource: MockScopedEventSource }
})

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getUiPreferences: apiMocks.getUiPreferences,
      putUiPreferences: apiMocks.putUiPreferences,
      patchUiPreferences: apiMocks.patchUiPreferences,
      uiPreferencesEventsUrl: apiMocks.uiPreferencesEventsUrl,
    },
    getUiPreferences: apiMocks.getUiPreferences,
    putUiPreferences: apiMocks.putUiPreferences,
    patchUiPreferences: apiMocks.patchUiPreferences,
    uiPreferencesEventsUrl: apiMocks.uiPreferencesEventsUrl,
  }
})

import {
  __resetUiPreferencesForTests,
  DEFAULT_UI_APPEARANCE_PREFERENCES,
  DEFAULT_UI_INTERACTION_PREFERENCES,
  mergeAppearancePreferences,
  normalizeAppearancePreferences,
  UI_PANEL_PRESET_DEFAULTS,
  UI_PREFERENCES_MIGRATED_KEY,
  useUiPreferences,
} from './useUiPreferences'

function emitSsePreferencesUpdated(payload: unknown): void {
  const listeners = sseState.listeners.get('preferences.updated')
  if (!listeners) return
  const event = new MessageEvent('preferences.updated', {
    data: JSON.stringify(payload),
  })
  for (const listener of listeners) {
    listener(event)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  sseState.listeners.clear()
  localStorage.clear()
  delete document.documentElement.dataset.reducedMotion
  __resetUiPreferencesForTests()
  __resetThemeForTests()
  __resetPanelStylesForTests()
  resetHostAccessForTests()

  apiMocks.getUiPreferences.mockResolvedValue({
    version: 1,
    appearance: { ...DEFAULT_UI_APPEARANCE_PREFERENCES },
    interaction: { ...DEFAULT_UI_INTERACTION_PREFERENCES },
    file_path: 'C:/Users/demo/.tinadec/preferences.toml',
    content_hash: 'hash-initial',
  })
  apiMocks.patchUiPreferences.mockImplementation(async (patch) => ({
    version: 1,
    appearance: mergeAppearancePreferences(DEFAULT_UI_APPEARANCE_PREFERENCES, patch?.appearance),
    interaction: {
      ...DEFAULT_UI_INTERACTION_PREFERENCES,
      ...(patch?.interaction ?? {}),
    },
    file_path: 'C:/Users/demo/.tinadec/preferences.toml',
    content_hash: 'hash-patched',
  }))
  apiMocks.putUiPreferences.mockImplementation(async (input) => ({
    version: 1,
    appearance: { ...input.appearance },
    interaction: { ...input.interaction },
    file_path: 'C:/Users/demo/.tinadec/preferences.toml',
    content_hash: 'hash-put',
  }))
})

afterEach(() => {
  __resetUiPreferencesForTests()
  __resetThemeForTests()
  __resetPanelStylesForTests()
  resetHostAccessForTests()
  localStorage.clear()
})

describe('useUiPreferences migration compatibility', () => {
  it('migrates legacy localStorage preferences once onto a fresh server preferences.toml without re-patching', async () => {
    localStorage.setItem('tinadec-theme', 'light')
    localStorage.setItem('tinadec-accent-color', 'warm')
    localStorage.setItem('tinadec-panel-style', JSON.stringify({ effect: 'opaque', opacity: 80, blur: 8 }))
    localStorage.setItem('tinadec.projectBoard.spatialPromotePref.v1', JSON.stringify({ mode: 'parent_with_children', target_status: 'backlog' }))
    setHostAccessStatus({ state: 'ready', managed: true })
    const store = useUiPreferences()
    await flushPromises()
    expect(localStorage.getItem(UI_PREFERENCES_MIGRATED_KEY)).toBe('1')
    expect(apiMocks.patchUiPreferences).toHaveBeenCalledTimes(1)
    expect(store.appearance.theme).toBe('light')
    expect(store.appearance.panel_effect).toBe('solid')
    expect(store.appearance.panel_preset).toBe('solid')
    expect(store.interaction.spatial_promote_mode).toBe('parent_children')
    apiMocks.patchUiPreferences.mockClear()
    await store.refresh()
    expect(apiMocks.patchUiPreferences).not.toHaveBeenCalled()
  })

  it('normalizes legacy appearance payloads into canonical panel presets', () => {
    expect(normalizeAppearancePreferences({ panel_effect: 'solid' })).toMatchObject({ panel_preset: 'solid', panel_opacity: 100, panel_blur: 0, panel_saturation: 100 })
    expect(normalizeAppearancePreferences({ panel_effect: 'blur' })).toMatchObject({ panel_preset: 'frosted', panel_opacity: 68, panel_blur: 18, panel_saturation: 160 })
    expect(normalizeAppearancePreferences({ panel_effect: 'translucent' })).toMatchObject({ panel_preset: 'translucent', panel_opacity: 76, panel_blur: 0, panel_saturation: 100 })
  })
})
