import type { Component } from 'vue'
import {
  Archive,
  Bot,
  Brain,
  Code2,
  Database,
  FileText,
  Globe,
  Info,
  Keyboard,
  KeyRound,
  Layers,
  MessagesSquare,
  MonitorSmartphone,
  Palette,
  PawPrint,
  RefreshCw,
  ScrollText,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  SquareTerminal,
  UserRound,
  Workflow,
  Wrench,
} from '@lucide/vue'

/** Persisted settings section keys. Legacy keys stay stable for pageRequests deep links. */
export type SettingsSectionKey =
  | 'personal'
  | 'general'
  | 'storage'
  | 'model'
  | 'agentCenter'
  | 'memoryContext'
  | 'companions'
  | 'tools'
  | 'tinachat'
  | 'archive'
  | 'appearance'
  | 'interaction'
  | 'companionAvatar'
  | 'webAccess'
  | 'peers'
  | 'apiDocs'
  | 'about'
  | 'editor'
  | 'terminal'
  | 'shortcuts'
  | 'permissions'
  | 'runtimePolicy'
  | 'contextPolicy'
  | 'toolBehavior'
  | 'logging'
  | 'updates'

export type SettingsNavGroupId = 'preferences' | 'intelligence' | 'automation' | 'companions' | 'system' | 'account'

export interface SettingsNavGroup {
  id: SettingsNavGroupId
  labelKey: string
}

export interface SettingsSectionMeta {
  key: SettingsSectionKey
  group: SettingsNavGroupId
  icon: Component
  labelKey: string
  /** Extra i18n keys searched in the sidebar palette (e.g. language terms on General). */
  keywordKeys: string[]
  /** Form sections use a readable centered column; workbenches stay fluid. */
  layout: 'form' | 'workbench'
  /** Sections that already render their own root `<h2>` title (skip the shell page heading). */
  ownsTitle?: boolean
  /** Sub-tabs within a section that can be deep-linked via search. */
  tabs?: { id: string; labelKey: string; keywords?: string[] }[]
}

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  { id: 'preferences', labelKey: 'settingsHub.groups.preferences' },
  { id: 'intelligence', labelKey: 'settingsHub.groups.intelligence' },
  { id: 'automation', labelKey: 'settingsHub.groups.automation' },
  { id: 'companions', labelKey: 'settingsHub.groups.companions' },
  { id: 'system', labelKey: 'settingsHub.groups.system' },
  { id: 'account', labelKey: 'settingsHub.groups.account' },
]

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  // Preferences & coding surfaces
  { key: 'general', group: 'preferences', icon: Settings2, labelKey: 'settings.general', keywordKeys: ['palette.kwGeneral', 'palette.kwLanguage'], layout: 'form' },
  { key: 'appearance', group: 'preferences', icon: Palette, labelKey: 'settings.appearance', keywordKeys: ['palette.kwAppearance'], layout: 'form', ownsTitle: true },
  { key: 'interaction', group: 'preferences', icon: SlidersHorizontal, labelKey: 'settings.interaction', keywordKeys: ['palette.kwInteraction'], layout: 'form', ownsTitle: true },
  { key: 'editor', group: 'preferences', icon: Code2, labelKey: 'settingsHub.sectionTitles.editor', keywordKeys: ['settingsHub.keywords.editor'], layout: 'form' },
  { key: 'terminal', group: 'preferences', icon: SquareTerminal, labelKey: 'settingsHub.sectionTitles.terminal', keywordKeys: ['settingsHub.keywords.terminal'], layout: 'form' },
  { key: 'shortcuts', group: 'preferences', icon: Keyboard, labelKey: 'settingsHub.sectionTitles.shortcuts', keywordKeys: ['settingsHub.keywords.shortcuts'], layout: 'form' },
  // Models & agents
  { key: 'model', group: 'intelligence', icon: KeyRound, labelKey: 'settings.model', keywordKeys: ['palette.kwModel'], layout: 'workbench', ownsTitle: true },
  { key: 'agentCenter', group: 'intelligence', icon: Workflow, labelKey: 'settings.agentCenter', keywordKeys: ['palette.kwAgentCenter'], layout: 'workbench', ownsTitle: true },
  { key: 'memoryContext', group: 'intelligence', icon: Brain, labelKey: 'settings.memoryContext', keywordKeys: ['settingsHub.keywords.memory'], layout: 'workbench', ownsTitle: true },
  // Tools, permissions & runtime policies
  { key: 'tools', group: 'automation', icon: Wrench, labelKey: 'settings.toolLayer', keywordKeys: ['palette.kwTools'], layout: 'workbench', ownsTitle: true },
  { key: 'toolBehavior', group: 'automation', icon: SlidersHorizontal, labelKey: 'settingsHub.sectionTitles.toolBehavior', keywordKeys: ['settingsHub.keywords.toolBehavior'], layout: 'form' },
  { key: 'permissions', group: 'automation', icon: ShieldCheck, labelKey: 'settingsHub.sectionTitles.permissions', keywordKeys: ['settingsHub.keywords.permissions'], layout: 'form' },
  { key: 'runtimePolicy', group: 'automation', icon: Workflow, labelKey: 'settingsHub.sectionTitles.runtimePolicy', keywordKeys: ['settingsHub.keywords.runtimePolicy'], layout: 'form' },
  { key: 'contextPolicy', group: 'automation', icon: Layers, labelKey: 'settingsHub.sectionTitles.contextPolicy', keywordKeys: ['settingsHub.keywords.contextPolicy'], layout: 'form' },
  // Companions & collaboration
  { key: 'companions', group: 'companions', icon: Bot, labelKey: 'settings.companions.title', keywordKeys: ['settingsHub.keywords.companion'], layout: 'workbench', ownsTitle: true },
  { key: 'companionAvatar', group: 'companions', icon: PawPrint, labelKey: 'settings.pets', keywordKeys: ['palette.kwPets'], layout: 'form' },
  { key: 'tinachat', group: 'companions', icon: MessagesSquare, labelKey: 'tinaChat.manage', keywordKeys: ['palette.kwTinaChat'], layout: 'workbench', ownsTitle: true },
  { key: 'peers', group: 'companions', icon: MonitorSmartphone, labelKey: 'settings.peers', keywordKeys: ['settingsHub.keywords.peers'], layout: 'workbench', ownsTitle: true },
  // System & data
  { key: 'storage', group: 'system', icon: Database, labelKey: 'settings.storage', keywordKeys: ['settingsHub.keywords.storage'], layout: 'form' },
  { key: 'webAccess', group: 'system', icon: Globe, labelKey: 'settings.webAccess', keywordKeys: ['settingsHub.keywords.webAccess'], layout: 'form' },
  { key: 'logging', group: 'system', icon: ScrollText, labelKey: 'settingsHub.sectionTitles.logging', keywordKeys: ['settingsHub.keywords.logging'], layout: 'form' },
  { key: 'updates', group: 'system', icon: RefreshCw, labelKey: 'settingsHub.sectionTitles.updates', keywordKeys: ['settingsHub.keywords.updates'], layout: 'form' },
  { key: 'archive', group: 'system', icon: Archive, labelKey: 'settings.archiveTrash', keywordKeys: ['palette.kwArchive'], layout: 'form', ownsTitle: true },
  // Account & support
  { key: 'personal', group: 'account', icon: UserRound, labelKey: 'settings.personal', keywordKeys: ['palette.kwPersonal'], layout: 'form', ownsTitle: true },
  { key: 'apiDocs', group: 'account', icon: FileText, labelKey: 'settings.apiDocs', keywordKeys: ['palette.kwApiDocs'], layout: 'workbench', ownsTitle: true },
  { key: 'about', group: 'account', icon: Info, labelKey: 'settings.about', keywordKeys: ['palette.kwAbout'], layout: 'form', ownsTitle: true },
]

const SECTION_BY_KEY = new Map(SETTINGS_SECTIONS.map(item => [item.key, item]))

export function isSettingsSectionKey(value: unknown): value is SettingsSectionKey {
  return typeof value === 'string' && SECTION_BY_KEY.has(value as SettingsSectionKey)
}

export function settingsSectionMeta(key: SettingsSectionKey): SettingsSectionMeta {
  return SECTION_BY_KEY.get(key)!
}

export function settingsSectionsByGroup(): { group: SettingsNavGroup; items: SettingsSectionMeta[] }[] {
  return SETTINGS_NAV_GROUPS.map(group => ({
    group,
    items: SETTINGS_SECTIONS.filter(item => item.group === group.id),
  }))
}

/**
 * Pure search matching shared by the sidebar search and tests.
 * Multi-token AND over label + section title + keywords + id, with ranked prefixes.
 */
export interface SettingsSearchCandidate {
  id: string
  kind: 'section' | 'setting'
  section: SettingsSectionKey
  label: string
  sectionLabel: string
  keywords?: string[]
  anchor?: string
  tab?: string
  advancedKey?: string
}

export function normalizeSearchText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim()
}

export function matchSettingsCandidate(candidate: SettingsSearchCandidate, query: string): number | null {
  const q = normalizeSearchText(query)
  if (!q) return null
  const label = normalizeSearchText(candidate.label)
  const sectionLabel = normalizeSearchText(candidate.sectionLabel)
  const haystack = normalizeSearchText([label, sectionLabel, candidate.section, candidate.anchor ?? '', ...(candidate.keywords ?? [])].join(' '))
  const terms = q.split(' ')
  if (!terms.every(term => haystack.includes(term))) return null
  const isSection = candidate.kind === 'section'
  if (label === q) return isSection ? 0 : 1
  if (label.startsWith(q)) return isSection ? 2 : 3
  if (label.includes(q)) return isSection ? 4 : 5
  if (sectionLabel === q && isSection) return 6
  return isSection ? 7 : 8
}

export function searchSettingsCandidates(candidates: readonly SettingsSearchCandidate[], query: string): SettingsSearchCandidate[] {
  if (!normalizeSearchText(query)) return []
  const scored: { item: SettingsSearchCandidate; rank: number; index: number }[] = []
  candidates.forEach((item, index) => {
    const rank = matchSettingsCandidate(item, query)
    if (rank !== null) scored.push({ item, rank, index })
  })
  scored.sort((a, b) => a.rank - b.rank || (a.item.kind === b.item.kind ? a.index - b.index : a.item.kind === 'section' ? -1 : 1))
  return scored.map(entry => entry.item)
}
