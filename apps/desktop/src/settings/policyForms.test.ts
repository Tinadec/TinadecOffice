// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import SettingRow from '@/settings/ui/SettingRow.vue'
import { parse } from 'smol-toml'
import {
  buildMinimalTomlDocument,
  hasTomlSection,
  readTomlValue,
  setTomlTextValue,
  type TomlScalar,
} from '@/settings/tomlDocumentForm'
import {
  APPROVAL_GROUPS,
  CONTEXT_POLICY_GROUPS,
  initialPolicyValue,
  validateRuntimeCrossFields,
} from '@/settings/preferences/runtimePolicyFields'
import zhCN from '@/locales/zh-CN'

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhCN } })

describe('minimal-diff TOML editing for policy forms', () => {
  it('setTomlTextValue preserves comments, sibling keys and sub-tables, and appends missing tables cleanly', () => {
    const base = [
      'schema_version = 1',
      '',
      '# comment on spawn',
      '[spawn]',
      'max_depth = 2 # keep inline',
      'max_agents_per_run = 16',
      '',
      '[tools.task_round_overrides]',
      'test = 0',
      '',
    ].join('\n')

    const changed = setTomlTextValue(base, 'spawn', 'max_depth', 4)
    expect(changed).toContain('max_depth = 4 # keep inline')
    expect(changed).toContain('# comment on spawn')
    expect(changed).toContain('max_agents_per_run = 16')
    expect(changed).toContain('[tools.task_round_overrides]\ntest = 0')
    expect(readTomlValue(changed, 'spawn', 'max_depth')).toBe(4)

    const withApproval = setTomlTextValue(changed, 'approval', 'risk_max', 'low')
    expect(hasTomlSection(withApproval, 'approval')).toBe(true)
    expect(readTomlValue(withApproval, 'approval', 'risk_max')).toBe('low')
    // Sub-table must NOT be treated as part of [tools] parent.
    expect(readTomlValue(withApproval, 'tools.task_round_overrides', 'test')).toBe(0)
    expect(() => parse(withApproval)).not.toThrow()
  })

  it('only writes changed keys when [section] already exists', () => {
    const base = [
      'schema_version = 1',
      '[approval]',
      'enabled = true',
      'risk_max = "medium"',
      'human_only_tools = ["git_push", "shell"]',
      '# custom note',
      'max_per_run = 32',
      '',
    ].join('\n')
    const all = APPROVAL_GROUPS.flatMap(g => g.fields)
    const original: Record<string, TomlScalar> = {}
    const draft: Record<string, TomlScalar> = {}
    for (const f of all) {
      const v = initialPolicyValue(f, (s, k) => readTomlValue(base, s, k), hasTomlSection(base, f.section))
      original[f.anchor] = v
      draft[f.anchor] = v
    }
    draft['approval.risk_max'] = 'low'
    const next = buildMinimalTomlDocument(base, all, draft, original)
    expect(readTomlValue(next, 'approval', 'risk_max')).toBe('low')
    expect(readTomlValue(next, 'approval', 'human_only_tools')).toEqual(['git_push', 'shell'])
    expect(next).toContain('# custom note')
    // Untouched delegated_risk_max (absent in baseline) must NOT be injected when section exists.
    expect(readTomlValue(next, 'approval', 'delegated_risk_max')).toBeUndefined()
  })

  it('writes ALL effective fields atomically when creating a missing [approval] table so human_only_tools never becomes []', () => {
    const base = 'schema_version = 1\n[spawn]\nmax_depth = 2\n'
    const all = APPROVAL_GROUPS.flatMap(g => g.fields)
    const original: Record<string, TomlScalar> = {}
    const draft: Record<string, TomlScalar> = {}
    for (const f of all) {
      // Whole table absent: Core uses AutoApproveOptions (enabled=false, max_per_run=5).
      const v = initialPolicyValue(f, () => undefined, false)
      original[f.anchor] = v
      draft[f.anchor] = v
    }
    expect(draft['approval.enabled']).toBe(false)
    expect(draft['approval.max_per_run']).toBe(5)
    const humanOnly = draft['approval.human_only_tools'] as string[]
    expect(humanOnly.length).toBe(15)
    expect(humanOnly).toEqual(expect.arrayContaining(['shell', 'git_push', 'browser_navigate', 'browser_click', 'browser_type', 'browser_press', 'browser_batch']))
    const delegatedBlocked = draft['approval.delegation_blocked_tools'] as string[]
    expect(delegatedBlocked.length).toBe(12)
    expect(delegatedBlocked).toEqual(expect.arrayContaining(['web_fetch', 'mcp_invoke', 'browser_navigate', 'browser_click']))

    // User turns auto-approve ON; every sibling effective value is preserved, human_only_tools intact.
    draft['approval.enabled'] = true
    const next = buildMinimalTomlDocument(base, all, draft, original)
    expect(hasTomlSection(next, 'approval')).toBe(true)
    expect(readTomlValue(next, 'approval', 'enabled')).toBe(true)
    expect(readTomlValue(next, 'approval', 'max_per_run')).toBe(5)
    expect(readTomlValue(next, 'approval', 'human_only_tools')).toEqual(draft['approval.human_only_tools'])
    expect(readTomlValue(next, 'approval', 'delegation_blocked_tools')).toEqual(draft['approval.delegation_blocked_tools'])
    expect(() => parse(next)).not.toThrow()
  })

  it('reads Core loader fallbacks (candidate_only legacy flag, missing keys) accurately', () => {
    const base = 'schema_version = 1\n[memory]\ncandidate_only = true\n[context]\ndefault_token_budget = 131072\n'
    const fields = CONTEXT_POLICY_GROUPS.flatMap(g => g.fields)
    const evo = fields.find(f => f.anchor === 'memory.evolution_mode')!
    const recent = fields.find(f => f.anchor === 'context.recent_message_limit')!
    expect(initialPolicyValue(evo, (s, k) => readTomlValue(base, s, k), true)).toBe('candidate_only')
    expect(initialPolicyValue(recent, (s, k) => readTomlValue(base, s, k), true)).toBe(24)
  })

  it('respects candidate_only=true as effective candidate_only even when evolution_mode is written', () => {
    const base = 'schema_version = 1\n[memory]\ncandidate_only = true\nevolution_mode = "auto_evolve"\n'
    const evo = CONTEXT_POLICY_GROUPS.flatMap(g => g.fields).find(f => f.anchor === 'memory.evolution_mode')!
    expect(initialPolicyValue(evo, (s, k) => readTomlValue(base, s, k), true)).toBe('candidate_only')
  })

  it('buildMinimalTomlDocument keeps candidate_only flag coherent when evolution_mode changes', () => {
    const base = 'schema_version = 1\n[memory]\ncandidate_only = false\n'
    const next = setTomlTextValue(buildMinimalTomlDocument(
      base,
      [{ section: 'memory', key: 'evolution_mode' }],
      { 'memory.evolution_mode': 'candidate_only' },
      { 'memory.evolution_mode': 'auto_evolve' },
    ), 'memory', 'evolution_mode', 'candidate_only')
    const merged = buildMinimalTomlDocument(
      base,
      [{ section: 'memory', key: 'evolution_mode' }],
      { 'memory.evolution_mode': 'candidate_only' },
      { 'memory.evolution_mode': 'auto_evolve' },
    )
    void next
    expect(readTomlValue(merged, 'memory', 'candidate_only')).toBe(true)
  })

  it('validates cross-field invariants for context budget and log rotation', () => {
    expect(validateRuntimeCrossFields({ defaultTokenBudget: 131072, triggerThreshold: 48000 })).toBeNull()
    expect(validateRuntimeCrossFields({ defaultTokenBudget: 48000, triggerThreshold: 48000 })?.key).toBe('triggers.context_token_threshold')
    expect(validateRuntimeCrossFields({ defaultTokenBudget: 131072, triggerThreshold: 48000, rotationBytes: 2048, totalBytes: 999999 })?.key).toBe('logging.total_bytes')
  })
})

describe('SettingRow visual contract (no dots ever)', () => {
  it('never renders a left dot regardless of modified state', async () => {
    const wrapper = mount(SettingRow, {
      props: { label: '关闭窗口后保持运行', modified: true, resetLabel: '恢复默认' },
      slots: { default: '<button role="switch" aria-checked="true">on</button>' },
      global: { plugins: [i18n] },
    })
    await nextTick()
    expect(wrapper.find('.sr-dot').exists()).toBe(false)
    expect(wrapper.find('[class*="dot"]').exists()).toBe(false)
    expect(wrapper.find('button.sr-reset-btn').exists()).toBe(true)
    wrapper.unmount()
  })
})
