import type { SettingsSearchCandidate } from './navigation'

export interface ToolBehaviorField {
  /** Dotted Core key, e.g. `shell.timeout_ms`. */
  path: string
  /** Group id within the behavior form. */
  group: 'shell' | 'files' | 'git' | 'web' | 'browser' | 'mcpSkills'
  control: 'switch' | 'number' | 'select'
  labelKey: string
  tipKey: string
  options?: { value: string; labelKey: string }[]
  min?: number
  max?: number
  unitKey?: string
  /** Render inside the collapsible Advanced block instead of the main list. */
  advanced?: boolean
  /** Extra search synonyms (Chinese/English aliases). */
  keywords?: string[]
}

const SHELL_ENUM = ['auto', 'cmd', 'powershell', 'pwsh', 'bash'].map(value => ({
  value,
  labelKey: `settingsHub.toolFieldOptions.shell.${value}`,
}))

export const TOOL_BEHAVIOR_GROUPS: readonly { id: ToolBehaviorField['group']; labelKey: string }[] = [
  { id: 'shell', labelKey: 'settingsHub.toolGroups.shell' },
  { id: 'files', labelKey: 'settingsHub.toolGroups.files' },
  { id: 'git', labelKey: 'settingsHub.toolGroups.git' },
  { id: 'web', labelKey: 'settingsHub.toolGroups.web' },
  { id: 'browser', labelKey: 'settingsHub.toolGroups.browser' },
  { id: 'mcpSkills', labelKey: 'settingsHub.toolGroups.mcpSkills' },
]

export const TOOL_BEHAVIOR_FIELDS: readonly ToolBehaviorField[] = [
  // Shell
  { path: 'shell.enabled', group: 'shell', control: 'switch', labelKey: 'settingsHub.toolFields.shellEnabled', tipKey: 'settingsHub.toolFieldTips.familyEnabled', keywords: ['shell', '终端', '命令', '关闭'] },
  { path: 'shell.shell', group: 'shell', control: 'select', labelKey: 'settingsHub.toolFields.shellKind', tipKey: 'settingsHub.toolFieldTips.shellKind', options: SHELL_ENUM, keywords: ['powershell', 'pwsh', 'bash', 'cmd'] },
  { path: 'shell.timeout_ms', group: 'shell', control: 'number', labelKey: 'settingsHub.toolFields.shellTimeout', tipKey: 'settingsHub.toolFieldTips.shellTimeout', min: 1, max: 1800000, unitKey: 'settingsHub.units.ms', keywords: ['timeout', '超时'] },
  { path: 'shell.command_timeout_ms', group: 'shell', control: 'number', labelKey: 'settingsHub.toolFields.commandTimeout', tipKey: 'settingsHub.toolFieldTips.commandTimeout', min: 1, max: 1800000, unitKey: 'settingsHub.units.ms', keywords: ['timeout', 'command_run'] },
  { path: 'shell.max_timeout_ms', group: 'shell', control: 'number', labelKey: 'settingsHub.toolFields.maxTimeout', tipKey: 'settingsHub.toolFieldTips.maxTimeout', min: 1, max: 1800000, unitKey: 'settingsHub.units.ms', keywords: ['ceiling', '上限'] },
  { path: 'shell.max_output_chars', group: 'shell', control: 'number', labelKey: 'settingsHub.toolFields.shellMaxOutput', tipKey: 'settingsHub.toolFieldTips.shellMaxOutput', min: 1, max: 65536, unitKey: 'settingsHub.units.chars', keywords: ['output', '输出'] },
  { path: 'shell.allow_long_lived', group: 'shell', control: 'switch', labelKey: 'settingsHub.toolFields.allowLongLived', tipKey: 'settingsHub.toolFieldTips.allowLongLived', advanced: true, keywords: ['session', '长驻'] },

  // Files & search
  { path: 'read.enabled', group: 'files', control: 'switch', labelKey: 'settingsHub.toolFields.readEnabled', tipKey: 'settingsHub.toolFieldTips.familyEnabled', keywords: ['read_file'] },
  { path: 'read.sentinel_line_limit', group: 'files', control: 'number', labelKey: 'settingsHub.toolFields.readLineLimit', tipKey: 'settingsHub.toolFieldTips.readLineLimit', min: 0, max: 100000, unitKey: 'settingsHub.units.lines', keywords: ['read'] },
  { path: 'read.directory_page_size', group: 'files', control: 'number', labelKey: 'settingsHub.toolFields.readDirPage', tipKey: 'settingsHub.toolFieldTips.readDirPage', min: 1, max: 500, unitKey: 'settingsHub.units.items', keywords: ['ls', '目录'] },
  { path: 'write.enabled', group: 'files', control: 'switch', labelKey: 'settingsHub.toolFields.writeEnabled', tipKey: 'settingsHub.toolFieldTips.familyEnabled', keywords: ['write_file'] },
  { path: 'write.create_parent_directories', group: 'files', control: 'switch', labelKey: 'settingsHub.toolFields.createParents', tipKey: 'settingsHub.toolFieldTips.createParents', keywords: ['mkdir'] },
  { path: 'search.enabled', group: 'files', control: 'switch', labelKey: 'settingsHub.toolFields.searchEnabled', tipKey: 'settingsHub.toolFieldTips.familyEnabled', keywords: ['search', '搜索'] },
  { path: 'search.max_results', group: 'files', control: 'number', labelKey: 'settingsHub.toolFields.searchMaxResults', tipKey: 'settingsHub.toolFieldTips.searchMaxResults', min: 1, max: 10000, unitKey: 'settingsHub.units.items', keywords: ['搜索数量', 'limit'] },
  { path: 'search.context_lines', group: 'files', control: 'number', labelKey: 'settingsHub.toolFields.searchContextLines', tipKey: 'settingsHub.toolFieldTips.searchContextLines', min: 0, max: 1000, unitKey: 'settingsHub.units.lines', keywords: ['上下文', 'context'] },
  { path: 'search.case_sensitive', group: 'files', control: 'switch', labelKey: 'settingsHub.toolFields.searchCaseSensitive', tipKey: 'settingsHub.toolFieldTips.searchCaseSensitive', keywords: ['大小写', 'case'] },
  { path: 'search.fixed_strings', group: 'files', control: 'switch', labelKey: 'settingsHub.toolFields.searchFixedStrings', tipKey: 'settingsHub.toolFieldTips.searchFixedStrings', keywords: ['literal', '正则', 'regex'] },
  { path: 'search.include_hidden', group: 'files', control: 'switch', labelKey: 'settingsHub.toolFields.searchHidden', tipKey: 'settingsHub.toolFieldTips.searchHidden', keywords: ['隐藏文件', 'hidden', '.git'] },
  { path: 'search.respect_ignore_files', group: 'files', control: 'switch', labelKey: 'settingsHub.toolFields.searchRespectIgnore', tipKey: 'settingsHub.toolFieldTips.searchRespectIgnore', keywords: ['gitignore', 'ignore'] },

  // Git
  { path: 'git.enabled', group: 'git', control: 'switch', labelKey: 'settingsHub.toolFields.gitEnabled', tipKey: 'settingsHub.toolFieldTips.familyEnabled', keywords: ['git'] },
  { path: 'git.timeout_ms', group: 'git', control: 'number', labelKey: 'settingsHub.toolFields.gitTimeout', tipKey: 'settingsHub.toolFieldTips.gitTimeout', min: 1, max: 1800000, unitKey: 'settingsHub.units.ms', keywords: ['超时'] },
  { path: 'git.max_output_chars', group: 'git', control: 'number', labelKey: 'settingsHub.toolFields.gitMaxOutput', tipKey: 'settingsHub.toolFieldTips.gitMaxOutput', min: 1, max: 4194304, unitKey: 'settingsHub.units.chars', keywords: ['输出'] },
  { path: 'git.log_limit', group: 'git', control: 'number', labelKey: 'settingsHub.toolFields.gitLogLimit', tipKey: 'settingsHub.toolFieldTips.gitLogLimit', min: 1, max: 500, unitKey: 'settingsHub.units.items', keywords: ['log', '提交历史'] },
  { path: 'git.log_list_limit', group: 'git', control: 'number', labelKey: 'settingsHub.toolFields.gitLogListLimit', tipKey: 'settingsHub.toolFieldTips.gitLogListLimit', min: 1, max: 10000, unitKey: 'settingsHub.units.items', keywords: ['log_list'] },
  { path: 'git.allow_hooks', group: 'git', control: 'switch', labelKey: 'settingsHub.toolFields.gitAllowHooks', tipKey: 'settingsHub.toolFieldTips.gitAllowHooks', advanced: true, keywords: ['hook', 'pre-commit', '钩子'] },

  // Web fetch
  { path: 'web.enabled', group: 'web', control: 'switch', labelKey: 'settingsHub.toolFields.webEnabled', tipKey: 'settingsHub.toolFieldTips.familyEnabled', keywords: ['web_fetch', '网页', '抓取'] },
  { path: 'web.timeout_ms', group: 'web', control: 'number', labelKey: 'settingsHub.toolFields.webTimeout', tipKey: 'settingsHub.toolFieldTips.webTimeout', min: 1000, max: 60000, unitKey: 'settingsHub.units.ms', keywords: ['timeout'] },
  { path: 'web.max_bytes', group: 'web', control: 'number', labelKey: 'settingsHub.toolFields.webMaxBytes', tipKey: 'settingsHub.toolFieldTips.webMaxBytes', min: 1, max: 4194304, unitKey: 'settingsHub.units.bytes', keywords: ['大小', 'size'] },
  { path: 'web.max_chars', group: 'web', control: 'number', labelKey: 'settingsHub.toolFields.webMaxChars', tipKey: 'settingsHub.toolFieldTips.webMaxChars', min: 1, max: 60000, unitKey: 'settingsHub.units.chars', keywords: ['长度'] },
  { path: 'web.max_redirects', group: 'web', control: 'number', labelKey: 'settingsHub.toolFields.webMaxRedirects', tipKey: 'settingsHub.toolFieldTips.webMaxRedirects', min: 0, max: 3, unitKey: 'settingsHub.units.hops', keywords: ['redirect', '重定向'] },

  // Browser
  { path: 'browser.enabled', group: 'browser', control: 'switch', labelKey: 'settingsHub.toolFields.browserEnabled', tipKey: 'settingsHub.toolFieldTips.familyEnabled', keywords: ['browser', '浏览器'] },
  { path: 'browser.driver', group: 'browser', control: 'select', labelKey: 'settingsHub.toolFields.browserDriver', tipKey: 'settingsHub.toolFieldTips.browserDriver', options: [
    { value: 'builtin_electron', labelKey: 'settingsHub.toolFieldOptions.browserDriver.builtin_electron' },
    { value: 'ego_lite', labelKey: 'settingsHub.toolFieldOptions.browserDriver.ego_lite' },
  ], keywords: ['driver', '驱动'] },
  { path: 'browser.action_timeout_ms', group: 'browser', control: 'number', labelKey: 'settingsHub.toolFields.browserActionTimeout', tipKey: 'settingsHub.toolFieldTips.browserActionTimeout', min: 1000, max: 60000, unitKey: 'settingsHub.units.ms', keywords: ['action'] },
  { path: 'browser.wait_timeout_ms', group: 'browser', control: 'number', labelKey: 'settingsHub.toolFields.browserWaitTimeout', tipKey: 'settingsHub.toolFieldTips.browserWaitTimeout', min: 100, max: 60000, unitKey: 'settingsHub.units.ms', keywords: ['wait'] },
  { path: 'browser.max_snapshot_chars', group: 'browser', control: 'number', labelKey: 'settingsHub.toolFields.browserMaxSnapshot', tipKey: 'settingsHub.toolFieldTips.browserMaxSnapshot', min: 2048, max: 64000, unitKey: 'settingsHub.units.chars', keywords: ['snapshot'] },
  { path: 'browser.allow_private_hosts', group: 'browser', control: 'switch', labelKey: 'settingsHub.toolFields.browserPrivateHosts', tipKey: 'settingsHub.toolFieldTips.browserPrivateHosts', advanced: true, keywords: ['localhost', '127.0.0.1', '内网', '私网', '局域网'] },

  // MCP & skills
  { path: 'mcp.enabled', group: 'mcpSkills', control: 'switch', labelKey: 'settingsHub.toolFields.mcpEnabled', tipKey: 'settingsHub.toolFieldTips.familyEnabled', keywords: ['mcp'] },
  { path: 'mcp.timeout_ms', group: 'mcpSkills', control: 'number', labelKey: 'settingsHub.toolFields.mcpTimeout', tipKey: 'settingsHub.toolFieldTips.mcpTimeout', min: 1, max: 1800000, unitKey: 'settingsHub.units.ms', keywords: ['超时'] },
  { path: 'skills.enabled', group: 'mcpSkills', control: 'switch', labelKey: 'settingsHub.toolFields.skillsEnabled', tipKey: 'settingsHub.toolFieldTips.familyEnabled', keywords: ['skill', '技能'] },
  { path: 'skills.max_skills', group: 'mcpSkills', control: 'number', labelKey: 'settingsHub.toolFields.skillsMaxCount', tipKey: 'settingsHub.toolFieldTips.skillsMaxCount', min: 0, max: 1000, unitKey: 'settingsHub.units.items', keywords: ['index'] },
  { path: 'skills.max_index_chars', group: 'mcpSkills', control: 'number', labelKey: 'settingsHub.toolFields.skillsMaxIndexChars', tipKey: 'settingsHub.toolFieldTips.skillsMaxIndexChars', min: 0, max: 1048576, unitKey: 'settingsHub.units.chars', keywords: ['index'] },
]

export function getByPath(source: Record<string, unknown> | undefined, path: string): unknown {
  if (!source) return undefined
  const [section, field] = path.split('.')
  if (!section || !field) return undefined
  const record = source[section]
  if (!record || typeof record !== 'object' || Array.isArray(record)) return undefined
  return (record as Record<string, unknown>)[field]
}

/** Display value: explicit override if present, otherwise the schema default. */
export function toolFieldValue(
  settings: Record<string, unknown> | undefined,
  defaults: Record<string, unknown> | undefined,
  path: string,
): unknown {
  const override = getByPath(settings, path)
  return override !== undefined ? override : getByPath(defaults, path)
}

export function isToolFieldOverridden(settings: Record<string, unknown> | undefined, path: string): boolean {
  return getByPath(settings, path) !== undefined
}

/**
 * Return a new sparse settings object with one field updated.
 * Passing `undefined` removes the override so it inherits the default again,
 * and prunes an empty parent section.
 */
export function setToolFieldOverride(
  settings: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const [section, field] = path.split('.')
  const next: Record<string, unknown> = { ...settings }
  const currentSection = next[section] && typeof next[section] === 'object' && !Array.isArray(next[section])
    ? { ...(next[section] as Record<string, unknown>) }
    : {}

  if (value === undefined) {
    delete currentSection[field]
  } else {
    currentSection[field] = value
  }

  if (Object.keys(currentSection).length === 0) delete next[section]
  else next[section] = currentSection
  return next
}

export interface ToolFieldIssue {
  kind: 'integer' | 'range'
  min?: number
  max?: number
}

/** Validate a numeric field draft string. Returns `{ value }` on success or `{ issue }`. */
export function parseToolNumberDraft(
  raw: string,
  field: Pick<ToolBehaviorField, 'min' | 'max'>,
): { value?: number; issue?: ToolFieldIssue } {
  const trimmed = raw.trim()
  if (!trimmed) return { issue: { kind: 'integer' } }
  const value = Number(trimmed)
  if (!Number.isInteger(value)) return { issue: { kind: 'integer' } }
  if ((field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) {
    return { issue: { kind: 'range', min: field.min, max: field.max } }
  }
  return { value }
}

export function countAdvancedOverrides(settings: Record<string, unknown>, fields: readonly ToolBehaviorField[]): number {
  return fields.filter(field => field.advanced && isToolFieldOverridden(settings, field.path)).length
}

/** Search candidates derived from the single field registry (never drifts from rendered rows). */
export function toolBehaviorSearchCandidates(
  translate: (key: string) => string,
): (Omit<SettingsSearchCandidate, 'section' | 'sectionLabel'> & { tab: string })[] {
  return TOOL_BEHAVIOR_FIELDS.map(field => ({
    id: `tools:${field.path}`,
    kind: 'setting' as const,
    anchor: field.path,
    tab: 'behavior',
    ...(field.advanced ? { advancedKey: 'tools-behavior-advanced' } : {}),
    label: translate(field.labelKey),
    keywords: [field.path, ...(field.keywords ?? [])],
  }))
}
