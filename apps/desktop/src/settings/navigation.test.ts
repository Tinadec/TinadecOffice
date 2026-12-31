// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  SETTINGS_NAV_GROUPS,
  SETTINGS_SECTIONS,
  isSettingsSectionKey,
  searchSettingsCandidates,
  settingsSectionsByGroup,
  type SettingsSearchCandidate,
} from './navigation'
import { buildSettingsSearchCandidates } from './searchIndex'
import { settingsSections as spotlightSettingsSections } from '@/lib/spotlight'

const LEGACY_KEYS = [
  'personal', 'general', 'storage', 'model', 'agentCenter', 'memoryContext', 'companions', 'tools',
  'tinachat', 'archive', 'appearance', 'interaction', 'companionAvatar', 'webAccess', 'peers', 'apiDocs', 'about',
] as const

const NEW_KEYS = [
  'editor', 'terminal', 'shortcuts', 'toolBehavior', 'permissions', 'runtimePolicy', 'contextPolicy', 'logging', 'updates',
] as const

const ALL_KEYS = [...LEGACY_KEYS, ...NEW_KEYS]

describe('settings navigation registry', () => {
  it('keeps all 17 legacy keys and adds the 9 new top-level categories (26 total, grouped once)', () => {
    expect(SETTINGS_SECTIONS.map(s => s.key).sort()).toEqual([...ALL_KEYS].sort())
    const groupedKeys = settingsSectionsByGroup().flatMap(g => g.items.map(i => i.key))
    expect(groupedKeys.sort()).toEqual([...ALL_KEYS].sort())
    expect(SETTINGS_NAV_GROUPS.length).toBe(6)
    for (const key of ALL_KEYS) expect(isSettingsSectionKey(key)).toBe(true)
    expect(isSettingsSectionKey('nonexistent')).toBe(false)
  })

  it('keeps Spotlight settings entries in sync with all 26 sections', () => {
    expect(spotlightSettingsSections.map(s => s.key).sort()).toEqual([...ALL_KEYS].sort())
  })

  it('ranks exact label matches first and applies multi-token AND across label + keywords', () => {
    const items: SettingsSearchCandidate[] = [
      { id: '1', kind: 'setting', section: 'general', label: '关闭窗口后保持运行', sectionLabel: '常规', keywords: ['tray 托盘'] },
      { id: '2', kind: 'section', section: 'general', label: '常规', sectionLabel: '常规', keywords: ['网关'] },
      { id: '3', kind: 'setting', section: 'webAccess', label: '代理信任', sectionLabel: 'Web 与远程访问', keywords: ['proxy'] },
    ]
    expect(searchSettingsCandidates(items, '关闭 托盘').map(i => i.id)).toEqual(['1'])
    expect(searchSettingsCandidates(items, '代理 proxy').map(i => i.id)).toEqual(['3'])
    expect(searchSettingsCandidates(items, '常规')[0]!.id).toBe('2')
    expect(searchSettingsCandidates(items, '完全不存在的词')).toEqual([])
  })

  it('builds a search index that resolves every row key in zh-CN and en without duplicate ids', async () => {
    const { default: zh } = await import('@/locales/zh-CN')
    const { default: en } = await import('@/locales/en')
    const lookup = (bundle: Record<string, unknown>) => (key: string) => {
      let cur: unknown = bundle
      for (const part of key.split('.')) {
        if (!cur || typeof cur !== 'object' || !(part in (cur as Record<string, unknown>))) {
          throw new Error(`Missing i18n key: ${key}`)
        }
        cur = (cur as Record<string, unknown>)[part]
      }
      expect(typeof cur, `Key ${key} must be a string`).toBe('string')
      return String(cur)
    }
    const zhCandidates = buildSettingsSearchCandidates(lookup(zh as Record<string, unknown>))
    const enCandidates = buildSettingsSearchCandidates(lookup(en as Record<string, unknown>))
    expect(zhCandidates.length).toBe(enCandidates.length)
    expect(zhCandidates.length).toBeGreaterThan(140)
    expect(new Set(zhCandidates.map(c => c.id)).size).toBe(zhCandidates.length)

    // Tool behavior fields resolve to the standalone toolBehavior section.
    expect(searchSettingsCandidates(zhCandidates, '超时').some(c => c.section === 'toolBehavior' && c.anchor === 'shell.timeout_ms')).toBe(true)
    expect(searchSettingsCandidates(enCandidates, 'redirect').some(c => c.anchor === 'web.max_redirects')).toBe(true)
    expect(searchSettingsCandidates(zhCandidates, 'gitignore')[0]!.anchor).toBe('search.respect_ignore_files')
    // New policy sections resolve via Chinese and English labels and TOML keys.
    expect(searchSettingsCandidates(zhCandidates, '风险')[0]!.section).toBe('permissions')
    expect(searchSettingsCandidates(enCandidates, 'delegated_risk_max').some(c => c.section === 'permissions')).toBe(true)
    expect(searchSettingsCandidates(zhCandidates, '轮转')[0]!.section).toBe('logging')
    expect(searchSettingsCandidates(zhCandidates, '终端 字号').some(c => c.section === 'terminal' && c.anchor === 'terminal-font-size')).toBe(true)
  })
})
