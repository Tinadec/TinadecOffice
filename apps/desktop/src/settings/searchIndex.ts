import {
  SETTINGS_SECTIONS,
  type SettingsSectionKey,
  type SettingsSearchCandidate,
} from './navigation'
import { TOOL_BEHAVIOR_FIELDS } from './toolBehaviorFields'
import {
  APPROVAL_GROUPS,
  CONTEXT_POLICY_GROUPS,
  LOGGING_GROUPS,
  RUNTIME_ORCHESTRATION_GROUPS,
  groupsToFlatFields,
  type RuntimePolicyGroup,
} from './preferences/runtimePolicyFields'

export interface ExtraSearchRow {
  section: SettingsSectionKey
  anchor: string
  labelKey: string
  keywordKeys?: string[]
  advancedKey?: string
  tab?: string
}

const POLICY_ADVANCED = {
  permissions: 'policy-adv-permissions',
  runtimePolicy: 'policy-adv-runtime',
  contextPolicy: 'policy-adv-context',
  logging: 'policy-adv-logging',
} as const

/** Concrete settings rows that live in sections without their own field registry. */
export const EXTRA_SEARCH_ROWS: readonly ExtraSearchRow[] = [
  // General — Gateway
  { section: 'general', anchor: 'gateway-url', labelKey: 'settings.gatewayUrl', keywordKeys: ['settingsHub.keywords.gateway'] },
  { section: 'general', anchor: 'service-discovery', labelKey: 'settings.serviceDiscovery', keywordKeys: ['settingsHub.keywords.gateway'] },
  // General — Dispatch & conversation
  { section: 'general', anchor: 'enter-pref', labelKey: 'settings.enterKeyBehavior', keywordKeys: ['settingsHub.keywords.dispatch'] },
  { section: 'general', anchor: 'conversation-flow', labelKey: 'settings.conversationFlow', keywordKeys: ['settingsHub.keywords.conversationFlow'] },
  // General — Window & tray
  { section: 'general', anchor: 'close-to-tray', labelKey: 'settings.closeToTray', keywordKeys: ['settingsHub.keywords.window'] },
  { section: 'general', anchor: 'launch-at-login', labelKey: 'settings.launchAtLogin', keywordKeys: ['settingsHub.keywords.window'] },
  // General — Companion capsule
  { section: 'general', anchor: 'companion-mode', labelKey: 'settings.companionModeEnable', keywordKeys: ['settingsHub.keywords.companion'] },
  { section: 'general', anchor: 'capsule-style', labelKey: 'settingsHub.capsuleStyle' },
  { section: 'general', anchor: 'capsule-reveal', labelKey: 'settingsHub.capsuleReveal' },
  { section: 'general', anchor: 'speak-replies', labelKey: 'settings.speakReplies' },
  // General — Language
  { section: 'general', anchor: 'language', labelKey: 'settings.language', keywordKeys: ['palette.kwLanguage'] },
  // Appearance
  { section: 'appearance', anchor: 'theme', labelKey: 'settings.theme', keywordKeys: ['palette.kwAppearance'] },
  { section: 'appearance', anchor: 'accent-color', labelKey: 'settings.accentColor', keywordKeys: ['settingsHub.keywords.accent'] },
  { section: 'appearance', anchor: 'global-material', labelKey: 'settings.globalMaterial', keywordKeys: ['settingsHub.keywords.material'] },
  { section: 'appearance', anchor: 'code-font', labelKey: 'settings.codeFont', keywordKeys: ['settingsHub.keywords.font'] },
  { section: 'appearance', anchor: 'workspace-visuals', labelKey: 'uiPreferences.workspaceVisualsTitle' },
  { section: 'interaction', anchor: 'reduced-motion', labelKey: 'uiPreferences.reducedMotionTitle', keywordKeys: ['settingsHub.keywords.motion'] },
  { section: 'appearance', anchor: 'background', labelKey: 'settings.background', keywordKeys: ['settingsHub.keywords.background'] },
  // Interaction
  { section: 'interaction', anchor: 'workspace-drop-action', labelKey: 'uiPreferences.dropActionTitle', keywordKeys: ['settingsHub.keywords.drop'] },
  { section: 'interaction', anchor: 'spatial-promote-mode', labelKey: 'uiPreferences.spatialPromoteTitle' },
  { section: 'interaction', anchor: 'preferences-config-card', labelKey: 'uiPreferences.configCardTitle', keywordKeys: ['settingsHub.keywords.toml'] },
  // Editor (Monaco) & Terminal (xterm)
  { section: 'editor', anchor: 'editor-font-size', labelKey: 'settingsHub.fontSize', keywordKeys: ['settingsHub.keywords.font'] },
  { section: 'editor', anchor: 'editor-tab-size', labelKey: 'settingsHub.tabSize' },
  { section: 'editor', anchor: 'editor-word-wrap', labelKey: 'settingsHub.wordWrap' },
  { section: 'editor', anchor: 'editor-minimap', labelKey: 'settingsHub.minimap' },
  { section: 'editor', anchor: 'editor-line-numbers', labelKey: 'settingsHub.lineNumbers' },
  { section: 'editor', anchor: 'editor-whitespace', labelKey: 'settingsHub.renderWhitespace' },
  { section: 'editor', anchor: 'editor-smooth-scrolling', labelKey: 'settingsHub.smoothScrolling' },
  { section: 'terminal', anchor: 'terminal-font-family', labelKey: 'settingsHub.terminalFont', keywordKeys: ['settingsHub.keywords.font'] },
  { section: 'terminal', anchor: 'terminal-font-size', labelKey: 'settingsHub.fontSize' },
  { section: 'terminal', anchor: 'terminal-line-height', labelKey: 'settingsHub.lineHeight' },
  { section: 'terminal', anchor: 'terminal-cursor-style', labelKey: 'settingsHub.cursorStyle' },
  { section: 'terminal', anchor: 'terminal-cursor-blink', labelKey: 'settingsHub.cursorBlink' },
  { section: 'terminal', anchor: 'terminal-scrollback', labelKey: 'settingsHub.scrollbackLines' },
  // Web access
  { section: 'webAccess', anchor: 'loopback-auto-login', labelKey: 'webAccess.loopbackAutoLogin' },
  { section: 'webAccess', anchor: 'password-auth', labelKey: 'webAccess.passwordSection' },
  { section: 'webAccess', anchor: 'session-ttl', labelKey: 'settingsHub.sessionTtl' },
  { section: 'webAccess', anchor: 'oidc', labelKey: 'webAccess.oidcSection', keywordKeys: ['settingsHub.keywords.sso'] },
  { section: 'webAccess', anchor: 'cloudflare', labelKey: 'webAccess.cloudflareSection' },
  { section: 'webAccess', anchor: 'trust-proxy', labelKey: 'settingsHub.trustProxy', keywordKeys: ['settingsHub.keywords.proxy'] },
  // Updates & paths
  { section: 'updates', anchor: 'update-check', labelKey: 'settingsHub.versionAndUpdates', keywordKeys: ['palette.kwAbout'] },
  { section: 'updates', anchor: 'restart-app', labelKey: 'settingsHub.restartAppLabel' },
  { section: 'updates', anchor: 'config-file-path', labelKey: 'settingsHub.desktopTomlPath' },
  { section: 'updates', anchor: 'storage-root-folder', labelKey: 'settingsHub.storageRootFolder' },
]

export function buildSettingsSearchCandidates(t: (key: string) => string): SettingsSearchCandidate[] {
  const candidates: SettingsSearchCandidate[] = []
  for (const section of SETTINGS_SECTIONS) {
    const sectionLabel = t(section.labelKey)
    candidates.push({
      id: `section:${section.key}`,
      kind: 'section',
      section: section.key,
      label: sectionLabel,
      sectionLabel,
      keywords: section.keywordKeys.map(key => t(key)),
    })
  }
  for (const row of EXTRA_SEARCH_ROWS) {
    const section = SETTINGS_SECTIONS.find(item => item.key === row.section)!
    candidates.push({
      id: `setting:${row.section}:${row.anchor}`,
      kind: 'setting',
      section: row.section,
      label: t(row.labelKey),
      sectionLabel: t(section.labelKey),
      anchor: row.anchor,
      keywords: row.keywordKeys?.map(key => t(key)),
      ...(row.advancedKey ? { advancedKey: row.advancedKey } : {}),
      ...(row.tab ? { tab: row.tab } : {}),
    })
  }
  // Tool behavior fields point to the standalone top-level toolBehavior section,
  // so every result resolves to a mounted anchor on that page (no duplicate candidates).
  const toolSectionLabel = t('settingsHub.sectionTitles.toolBehavior')
  for (const field of TOOL_BEHAVIOR_FIELDS) {
    candidates.push({
      id: `toolBehavior:${field.path}`,
      kind: 'setting',
      section: 'toolBehavior',
      label: t(field.labelKey),
      sectionLabel: toolSectionLabel,
      anchor: field.path,
      keywords: [field.path, ...(field.keywords ?? [])],
      ...(field.advanced ? { advancedKey: 'tools-behavior-advanced' } : {}),
    })
  }
  const policyPages: { section: SettingsSectionKey; groups: readonly RuntimePolicyGroup[]; adv: string }[] = [
    { section: 'permissions', groups: APPROVAL_GROUPS, adv: POLICY_ADVANCED.permissions },
    { section: 'runtimePolicy', groups: RUNTIME_ORCHESTRATION_GROUPS, adv: POLICY_ADVANCED.runtimePolicy },
    { section: 'contextPolicy', groups: CONTEXT_POLICY_GROUPS, adv: POLICY_ADVANCED.contextPolicy },
    { section: 'logging', groups: LOGGING_GROUPS, adv: POLICY_ADVANCED.logging },
  ]
  for (const page of policyPages) {
    const sectionLabel = t(SETTINGS_SECTIONS.find(s => s.key === page.section)!.labelKey)
    for (const field of groupsToFlatFields(page.groups)) {
      candidates.push({
        id: `${page.section}:${field.anchor}`,
        kind: 'setting',
        section: page.section,
        label: t(field.labelKey),
        sectionLabel,
        anchor: field.anchor,
        keywords: [field.anchor, ...(field.keywords ?? [])],
        ...(field.advanced ? { advancedKey: page.adv } : {}),
      })
    }
  }
  return candidates
}
