// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { computeDropdownPlacement } from '@/lib/dropdownPlacement'
import UiSelectField from './select-field.vue'

const desktopSrcRoot = path.resolve(fileURLToPath(import.meta.url), '../../..')

function extractCssRule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matches = [...source.matchAll(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
  expect(matches.length, `CSS rule ${selector} must exist`).toBeGreaterThan(0)
  return matches.map((m) => m[1]!).join('\n')
}

describe('UiSelectField & scrollable flex-column dropdown compression regression', () => {
  it('enforces flex-shrink: 0, min-height >= 32px, and auto vertical scrolling in styles.css', () => {
    const stylesCss = readFileSync(path.join(desktopSrcRoot, 'styles.css'), 'utf8')

    const menuRule = extractCssRule(stylesCss, '.ui-select-menu')
    expect(menuRule).toMatch(/display:\s*flex/)
    expect(menuRule).toMatch(/flex-direction:\s*column/)
    expect(menuRule).toMatch(/overflow-y:\s*var\(--ui-select-overflow-y,\s*auto\)/)
    expect(menuRule).not.toMatch(/overflow-y:\s*var\(--ui-select-overflow-y,\s*visible\)/)
    expect(menuRule).toMatch(/max-width:\s*min\(460px,\s*calc\(100vw - 16px\)\)/)
    expect(menuRule).toMatch(/gap:\s*1px/)

    const optionRule = extractCssRule(stylesCss, '.ui-select-option')
    expect(optionRule).toMatch(/flex:\s*0\s+0\s+auto/)
    expect(optionRule).toMatch(/flex-shrink:\s*0/)
    expect(optionRule).toMatch(/min-height:\s*32px/)
    expect(optionRule).toMatch(/line-height:\s*1\.35/)
    expect(optionRule).toMatch(/display:\s*flex/)
    expect(optionRule).toMatch(/align-items:\s*center/)
  })

  it('caps dropdownPlacement at 340px and keeps overflowY auto for long lists', () => {
    const placement = computeDropdownPlacement(
      { top: 100, bottom: 134, left: 40, width: 240 },
      1280,
      900,
      { estimatedHeight: 340, minWidth: 240 },
    )
    expect(placement.maxHeight).toBe('340px')
    expect(placement.overflowY).toBe('auto')
  })

  it('renders 60 options in UiSelectField with --ui-select-overflow-y: auto (never visible)', async () => {
    const options = Array.from({ length: 60 }, (_, idx) => ({
      value: `model-${idx + 1}`,
      label: `Provider · model-name-${idx + 1}`,
    }))

    const wrapper = mount(UiSelectField, {
      attachTo: document.body,
      props: {
        value: 'model-1',
        options,
        ariaLabel: 'Model picker',
      },
      global: {
        stubs: { Teleport: true },
      },
    })

    await wrapper.get('.ui-select-trigger').trigger('click')
    await nextTick()

    const menu = wrapper.get('.ui-select-menu')
    expect(menu.attributes('style')).toContain('--ui-select-overflow-y: auto')
    expect(menu.attributes('style')).not.toContain('--ui-select-overflow-y: visible')
    expect(wrapper.findAll('.ui-select-option')).toHaveLength(60)

    wrapper.unmount()
  })

  it('guards key scrollable flex-column row selectors against Flexbox compression', () => {
    const settingsCss = readFileSync(path.join(desktopSrcRoot, 'settings/settings.css'), 'utf8')
    for (const selector of ['.model-discovered-row', '.center-list-row', '.model-center-provider-row']) {
      expect(extractCssRule(settingsCss, selector)).toMatch(/flex-shrink:\s*0/)
    }

    const stylesCss = readFileSync(path.join(desktopSrcRoot, 'styles.css'), 'utf8')
    for (const selector of ['.project-dropdown-item', '.mode-selector-item', '.permission-selector-item']) {
      expect(extractCssRule(stylesCss, selector)).toMatch(/flex-shrink:\s*0/)
    }
  })
})
