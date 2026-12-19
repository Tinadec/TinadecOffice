// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_PARTNER_DISPLAY_SIZES,
  PARTNER_DISPLAY_PRESETS,
  PARTNER_DISPLAY_SIZE_STORAGE_KEY,
  PARTNER_SIZE_LIMITS,
  resetPartnerDisplaySizesForTests,
  usePartnerDisplaySize,
} from './usePartnerDisplaySize'

afterEach(() => {
  resetPartnerDisplaySizesForTests()
})

describe('usePartnerDisplaySize', () => {
  it('starts at standard defaults and persists clamped custom values', () => {
    const store = usePartnerDisplaySize()
    expect(store.sizes.value).toEqual(DEFAULT_PARTNER_DISPLAY_SIZES)
    expect(store.activePreset.value).toBe('standard')
    expect(store.isDefault.value).toBe(true)

    store.setSize({ composerPx: 500, stagePx: 20 })
    expect(store.sizes.value.composerPx).toBe(PARTNER_SIZE_LIMITS.composerPx.max)
    expect(store.sizes.value.stagePx).toBe(PARTNER_SIZE_LIMITS.stagePx.min)
    expect(store.activePreset.value).toBe('custom')

    const persisted = JSON.parse(localStorage.getItem(PARTNER_DISPLAY_SIZE_STORAGE_KEY) || '{}')
    expect(persisted.composerPx).toBe(PARTNER_SIZE_LIMITS.composerPx.max)
    expect(persisted.stagePx).toBe(PARTNER_SIZE_LIMITS.stagePx.min)
  })

  it('switches cleanly between compact, standard, and large presets and derives responsive format sizes', () => {
    const store = usePartnerDisplaySize()
    store.applyPreset('large')
    expect(store.sizes.value).toEqual(PARTNER_DISPLAY_PRESETS.large)
    expect(store.activePreset.value).toBe('large')
    expect(store.composerLive2dHeightPx.value).toBeGreaterThan(70)
    expect(store.stageSpriteHeightPx.value).toBeGreaterThan(180)
    expect(store.sidebarAvatarPx.value).toBe(44)
    expect(store.floatingStageHeightPx.value).toBe(64)

    store.reset()
    expect(store.activePreset.value).toBe('standard')
    expect(store.sizes.value).toEqual(DEFAULT_PARTNER_DISPLAY_SIZES)
  })
})
