import { describe, expect, it } from 'vitest'
import {
  TOOL_BEHAVIOR_FIELDS,
  countAdvancedOverrides,
  getByPath,
  isToolFieldOverridden,
  parseToolNumberDraft,
  setToolFieldOverride,
  toolFieldValue,
} from './toolBehaviorFields'

describe('tool behavior sparse overrides', () => {
  const defaults = {
    shell: { enabled: true, shell: 'auto', timeout_ms: 600000 },
    search: { max_results: 50, case_sensitive: false },
  }

  it('falls back to defaults when no override exists, and detects custom overrides', () => {
    const sparse = { search: { max_results: 120 } }
    expect(toolFieldValue(sparse, defaults, 'search.max_results')).toBe(120)
    expect(toolFieldValue(sparse, defaults, 'search.case_sensitive')).toBe(false)
    expect(toolFieldValue(sparse, defaults, 'shell.timeout_ms')).toBe(600000)
    expect(isToolFieldOverridden(sparse, 'search.max_results')).toBe(true)
    expect(isToolFieldOverridden(sparse, 'search.case_sensitive')).toBe(false)
  })

  it('only mutates the target field and preserves unknown / sibling fields in sparse settings', () => {
    const original = {
      shell: { timeout_ms: 30000, max_timeout_ms: 90000 },
      git: { protected_branches: ['main', 'release'], allow_hooks: false },
    }
    const next = setToolFieldOverride(original, 'shell.timeout_ms', 45000)
    expect(getByPath(next, 'shell.timeout_ms')).toBe(45000)
    expect(getByPath(next, 'shell.max_timeout_ms')).toBe(90000)
    expect(next.git).toEqual(original.git)
    // original is not mutated
    expect(getByPath(original, 'shell.timeout_ms')).toBe(30000)
  })

  it('removes override and prunes empty parent section on reset so keys inherit defaults', () => {
    const sparse = { shell: { shell: 'bash' }, search: { max_results: 80 } }
    const next = setToolFieldOverride(sparse, 'shell.shell', undefined)
    expect(next.shell).toBeUndefined()
    expect(next.search).toEqual({ max_results: 80 })
    expect(JSON.stringify(next)).not.toContain('bash')
  })

  it('validates integer bounds strictly without accepting NaN, decimals or out-of-range numbers', () => {
    expect(parseToolNumberDraft('45000', { min: 1, max: 1800000 })).toEqual({ value: 45000 })
    expect(parseToolNumberDraft('', { min: 1, max: 100 }).issue?.kind).toBe('integer')
    expect(parseToolNumberDraft('abc', { min: 1, max: 100 }).issue?.kind).toBe('integer')
    expect(parseToolNumberDraft('1.5', { min: 1, max: 100 }).issue?.kind).toBe('integer')
    expect(parseToolNumberDraft('0', { min: 1, max: 100 }).issue).toMatchObject({ kind: 'range', min: 1, max: 100 })
    expect(parseToolNumberDraft('1001', { min: 1, max: 1000 }).issue?.kind).toBe('range')
  })

  it('keeps security-sensitive fields in the advanced disclosure block and counts overrides there', () => {
    const advancedPaths = TOOL_BEHAVIOR_FIELDS.filter(f => f.advanced).map(f => f.path)
    expect(advancedPaths).toEqual(expect.arrayContaining(['shell.allow_long_lived', 'git.allow_hooks', 'browser.allow_private_hosts']))
    const settings = setToolFieldOverride({}, 'git.allow_hooks', true)
    expect(countAdvancedOverrides(settings, TOOL_BEHAVIOR_FIELDS)).toBe(1)
    // Validating against Core's validateSettings rules: sparse partial document must pass with sparse=true.
  })
})
