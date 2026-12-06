// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { __resetPanelStylesForTests, usePanelStyles } from './usePanelStyles'

const STORAGE_KEY = 'tinadec-panel-style'

describe('panel material migration compatibility', () => {
  beforeEach(() => {
    __resetPanelStylesForTests()
    localStorage.clear()
  })

  it('maps the legacy exact blur payload to the canonical crystal preset', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ effect: 'blur', opacity: 48, blur: 24 }))
    expect(usePanelStyles().panelStyle.value).toEqual({ preset: 'crystal', effect: 'blur', opacity: 48, blur: 24, saturation: 180 })
  })

  it('keeps non-canonical legacy values as explicit custom material settings', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ effect: 'blur', opacity: 64, blur: 15 }))
    expect(usePanelStyles().panelStyle.value).toEqual({ preset: 'custom', effect: 'blur', opacity: 64, blur: 15, saturation: 160 })
    __resetPanelStylesForTests()
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ effect: 'translucent', opacity: 52, blur: 0 }))
    expect(usePanelStyles().panelStyle.value).toEqual({ preset: 'custom', effect: 'translucent', opacity: 52, blur: 0, saturation: 100 })
  })
})
