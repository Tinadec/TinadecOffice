import { beforeAll, describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zhCN from './zh-CN'
import zhTW from './zh-TW'
import en from './en'
import ja from './ja'
import ru from './ru'
import i18n, { loadLocale, russianPluralRule, SUPPORTED_LOCALES, type SupportedLocale } from '../i18n'

// The app imports only zh-CN eagerly; the other four bundles are separate chunks fetched on demand.
// This suite grades the bundles on disk, and the plural case below reads them through the running
// instance, so it loads all of them once here — the same call a language switch makes.
beforeAll(async () => {
  await Promise.all(SUPPORTED_LOCALES
    .filter((locale): locale is SupportedLocale => locale !== 'zh-CN')
    .map((locale) => loadLocale(locale)))
})

// ── helpers ──────────────────────────────────────────────────────────
type Bundle = Record<string, unknown>

function flattenLeaves(bundle: Bundle, prefix = ''): Set<string> {
  const out = new Set<string>()
  for (const [key, value] of Object.entries(bundle)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object') {
      for (const leaf of flattenLeaves(value as Bundle, path)) out.add(leaf)
    } else {
      out.add(path)
    }
  }
  return out
}

function leafValues(bundle: Bundle, prefix = ''): Map<string, string> {
  const out = new Map<string, string>()
  for (const [key, value] of Object.entries(bundle)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object') {
      for (const [leaf, text] of leafValues(value as Bundle, path)) out.set(leaf, text)
    } else {
      out.set(path, String(value))
    }
  }
  return out
}

/** Every bundle the app registers, keyed the way i18n.ts registers them. */
const bundles: Record<string, Bundle> = { 'zh-CN': zhCN, 'zh-TW': zhTW, en, ja, ru }

const placeholders = (text: string) => [...new Set(text.match(/\{[A-Za-z_][A-Za-z0-9_]*\}/g) ?? [])].sort().join(' ')
const pluralForms = (text: string) => text.split('|').length

function resolveKey(bundle: Bundle, key: string): unknown {
  let node: unknown = bundle
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object') return undefined
    node = (node as Bundle)[part]
  }
  return node
}

// ── sources whose t() references must exist in BOTH bundles ─────────
// Panel sources this contract guards. A referenced key missing from both bundles
// renders nothing at all, so every user-facing panel belongs here.
const panelSources = import.meta.glob(
  [
    './../pages/SettingsPage.vue',
    './../settings/agentCenter/AgentCenterSection.vue',
    './../settings/agentCenter/AgentsDirectoryPanel.vue',
    './../settings/agentCenter/directory/*.vue',
    './../settings/agentCenter/TeamsModesMerged.vue',
    './../settings/agentCenter/TomlDocumentPanel.vue',
    './../settings/agentCenter/WorkspaceDefaultsPanel.vue',
    './../settings/agentCenter/LifecycleHooksPanel.vue',
    './../settings/modelCenter/*.vue',
    './../settings/memoryContext/*.vue',
    './../components/modeEditor/*.vue',
    './../components/chat/ImageLightbox.vue',
    './../settings/sections/GeneralSection.vue',
    './../settings/sections/MemoryContextSection.vue',
    './../settings/sections/AppearanceSection.vue',
    './../settings/sections/InteractionSection.vue',
    './../settings/sections/ArchiveTrashSection.vue',
    './../settings/sections/PetsSection.vue',
    './../settings/sections/AboutSection.vue',
    './../settings/sections/ApiDocsSection.vue',
    './../settings/sections/TinaChatSection.vue',
    './../settings/sections/ModelScopeNotice.vue',
    './../settings/sections/PersonalSection.vue',
    './../settings/sections/PersonalShareCard.vue',
    './../settings/sections/PromptEngineeringMerged.vue',
    './../settings/sections/RuntimeInstancesPanel.vue',
    './../settings/sections/AgentPacksPanel.vue',
    './../settings/sections/ModelCenterSection.vue',
    './../settings/sections/ModelCenterModelRows.vue',
    './../settings/sections/ModelParametersEditor.vue',
    './../settings/sections/ToolCenterSection.vue',
    './../settings/sections/ToolDraftDialog.vue',
    './../settings/sections/WebAccessSection.vue',
    './../settings/sections/PeerDevicesSection.vue',
    './../settings/toolCenter/*.vue',
    './../components/PermissionSelector.vue',
    './../components/agentCenter/GovernanceRolesPanel.vue',
    './../components/AgentEvolutionPanel.vue',
    './../components/AgentActivityPanel.vue',
    './../components/TaskGraphPanel.vue',
    './../components/organization/**/*.vue',
    './../components/TerminalPanel.vue',
    // The chat surface ships through TinadecUI's ChatCard, not a page, so nothing else proves
    // its keys exist: the flat conversation feed (APP-HOME-108). ChatPanel itself labels nothing.
    './../components/conversation/**/*.vue',
    './../components/ComposerBar.vue',
    './../components/ComposerCommandPanel.vue',
    './../components/ApprovalTab.vue',
    './../components/approval/*.vue',
    // The palette's rows are all labels from the command table, and its chrome is
    // translated too, so an unlisted key here would show a raw dotted string in a dialog.
    './../components/CommandPalette.vue',
    // The collapsed thinking row is translated by nothing but itself: its title was a hardcoded
    // Chinese sentence, which is invisible to a reader of the English app.
    './../components/chat/ThinkingProcess.vue',
    // The supervision decision row labels Core's continue/correct/cancel vocabulary;
    // those three buttons were hardcoded Chinese and read as Chinese in the English app.
    './../components/chat/TurnTimeline.vue',
    // Pages whose wording moved out of the template into the locales; a dead key would show its
    // dotted path where the heading or button was.
    './../pages/DesktopPetPage.vue',
    // The companion window's chat: its empty states, failure reasons and invite dialog all speak.
    './../pages/CompanionPage.vue',
    // Companion center focus studio, business card floating island, recruitment cards, and Denv bridge panel.
    './../pages/CompanionCenterPage.vue',
    './../components/companion/CompanionBusinessCardPopover.vue',
    './../components/companion/CompanionProfileStudio.vue',
    './../components/companion/CompanionDenvBridgePanel.vue',
    './../components/companion/CompanionRecruitmentCard.vue',
    './../components/companion/CompanionFastDrawer.vue',
    './../components/companion/CompanionMinimalWorkspace.vue',
    './../components/ChatHeader.vue',
    './../components/spatial/SpatialFloatingConversationCard.vue',
    './../components/peers/DenvUnifiedNodeStatusCard.vue',
    // Companion settings: the user-wide switchboard, the editor and its five panels.
    './../settings/sections/CompanionSection.vue',
    './../settings/sections/companion/*.vue',
    './../components/governance/*.vue',
    '!./../components/governance/*Badge.vue',
    './../components/code/*.vue',
    // The sidebar document reader: its empty, oversized and unsupported states all speak.
    './../components/document/*.vue',
    './../components/git/*.vue',
    './../controllers/CodeController.ts',
    './../composables/useGitOperation.ts',
    './../composables/useAiChangeAnalysis.ts',
    './../userToolAction.ts',
    // Settings sections that used to carry their own wording: storage spoke through an inline
    // label(zh, en) pair, and tool settings built its validation sentences in script.
    './../settings/sections/StorageSection.vue',
    './../settings/sections/AboutHero.vue',
    './../settings/toolSettings.ts',
    // Home and chat: the controller's notices and send errors, the activity timeline, the host
    // banner (its words used to live in a component-local message table) and the workspace dialog.
    './../controllers/HomeController.ts',
    './../composables/useAgentActivity.ts',
    './../composables/useConnection.ts',
    './../components/WorkspaceEditorDialog.vue',
    './../components/workspace/LivingWorkspaceFolder.vue',
    './../components/WorkspaceRootsPanel.vue',
    './../components/AppSidebar.vue',
    './../components/ui/UpdateReminderIsland.vue',
    './../components/chat/TerminalCallBlock.vue',
    './../components/chat/AgentActivityBanner.vue',
    './../components/chat/AgentStatusIndicator.vue',
    './../components/chat/FloatingChatPip.vue',
    './../lib/hostAccess.ts',
    './../lib/hostConnection.ts',
    // The pipeline canvas, whose chrome was hardcoded Chinese.
    // (AgentModeCanvas is now a thin wrapper around ModeGraphCanvas in ./../components/modeEditor/*.vue.)
    './../components/canvas/PromptPipelineCanvas.vue',
    './../components/liveDigest/*.vue',
    './../components/board/*.vue',
    '!./../components/board/BoardShellLayout.vue',
    './../components/board/ProjectNotesPanel.vue',
    './../components/board/CoordinatorPlanModal.vue',
    './../components/board/BoardAutopilotBar.vue',
    './../components/board/BoardTaskInspectorPanel.vue',
    './../components/spatial/SpatialProjectBoardNode.vue',
    './../components/spatial/SpatialTaskStatusCapsule.vue',
    './../components/spatial/SpatialSelectionBar.vue',
    './../components/spatial/SpatialStickyNode.vue',
    './../components/spatial/SpatialSectionNode.vue',
    './../components/spatial/SpatialTextNode.vue',
    './../pages/GlobalBoardPage.vue',
    './../pages/ProjectHubPage.vue',
  ],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>

// Surfaces that guard t()/te() through inline label(key, fallback) / tr(key, fallback) helpers
// or table-driven key properties (OOBE welcome, global material preset control). Every referenced
// dotted key must still exist in the locale bundles, while their templates intentionally carry
// fallback literals inside helper calls.
const fallbackGuardedSources = import.meta.glob(
  [
    './../components/oobe/OobeStepWelcome.vue',
    './../components/ui/panel-style-control.vue',
  ],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>

/**
 * The TinadecUI cards, read straight off disk.
 *
 * `import.meta.glob` above is rooted in this app and does not resolve aliases, and `@tinadec/ui`
 * is an alias to `../TinadecUI/src/index.ts` — so the shipping market face (three of these five
 * cards) was unreachable to this gate no matter what was listed. Precedent for `node:fs` in this
 * suite: RowContextMenu.test.ts, toolPresentation.test.ts.
 */
function cardSources(): Record<string, string> {
  const root = path.resolve(fileURLToPath(import.meta.url), '../../../../TinadecUI/src/components/cards')
  const out: Record<string, string> = {}
  for (const group of readdirSync(root, { withFileTypes: true })) {
    if (!group.isDirectory()) continue
    for (const file of readdirSync(path.join(root, group.name))) {
      // A card's script helper speaks too: the companion center's shared poll file builds its
      // failure text with t(), and nothing else would notice a dead key there.
      if (!file.endsWith('.vue') && !file.endsWith('.ts')) continue
      const rel = `TinadecUI/cards/${group.name}/${file}`
      out[rel] = readFileSync(path.join(root, group.name, file), 'utf8')
    }
  }
  // The engine's own chrome (tab bars, card host, title bar) sits beside the cards; its keys were
  // missing from both bundles once, which showed `uie.move` as a tooltip.
  const components = path.resolve(root, '..')
  for (const file of readdirSync(components)) {
    if (file.endsWith('.vue')) out[`TinadecUI/components/${file}`] = readFileSync(path.join(components, file), 'utf8')
  }
  return out
}

function referencedKeys(source: string): Set<string> {
  const keys = new Set<string>()
  for (const match of source.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) {
    keys.add(match[1])
  }
  // Guarded `label('namespace.key', fallback)` helpers (e.g. FloatingChatPip) reference dotted keys too.
  for (const match of source.matchAll(/\blabel\(\s*'([a-zA-Z0-9_]+\.[a-zA-Z0-9_.]+)'/g)) {
    keys.add(match[1])
  }
  // <i18n-t keypath="…"> renders a sentence with markup inside it; its key is just as dead if missing.
  for (const match of source.matchAll(/\bkeypath="([a-zA-Z0-9_.]+)"/g)) {
    keys.add(match[1])
  }
  return keys
}

function assertKeysExist(file: string, keys: Set<string>): void {
  for (const key of keys) {
    expect(resolveKey(zhCN as Bundle, key), `${file} → ${key} missing from zh-CN.ts`).toBeDefined()
    expect(resolveKey(en as Bundle, key), `${file} → ${key} missing from en.ts`).toBeDefined()
  }
}

/** Template text only: comments and the script block are allowed to say anything. */
function templateText(source: string): string | null {
  const withoutComments = source.replace(/<!--[\s\S]*?-->/g, '')
  // `<template>` and `<template vapor>` — the cards all carry the vapor compiler flag, and matching
  // only the bare tag made this rule skip every file that used it.
  const open = /<template[^>]*>/.exec(withoutComments)
  if (!open) return null
  const close = withoutComments.lastIndexOf('</template>')
  if (close === -1) return null
  // Cutting at the root close tag also drops the `<style>` block below it, which is where a
  // Chinese code comment is most likely to live in a card.
  return withoutComments.slice(open.index + open[0].length, close)
}

const CJK = /[\u4e00-\u9fff]/

describe('i18n locale parity and reference integrity', () => {
  it('translates every governance report verb accepted by Core, including dynamic label() references', () => {
    const source = readFileSync(new URL('../../../../TinadecCore/TinaChat/TinaChatService.OrganizationTools.cs', import.meta.url), 'utf8')
    const declaration = source.match(/ProposedVerbs\s*=\s*\[([^\]]+)\]/)
    expect(declaration, 'Core report verb declaration must be found').not.toBeNull()
    const verbs = [...declaration![1].matchAll(/"([a-z_]+)"/g)].map((match) => match[1])
    expect(verbs.length).toBeGreaterThan(0)
    assertKeysExist('Core ProposedVerbs', new Set(verbs.map((verb) => `organization.verb.${verb}`)))
  })
  it('registers exactly the bundles in this folder, so a new locale file cannot ship unregistered', () => {
    const files = readdirSync(path.dirname(fileURLToPath(import.meta.url)))
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .map((file) => file.slice(0, -3))
      .sort()
    expect(files).toEqual([...SUPPORTED_LOCALES].sort())
    expect([...i18n.global.availableLocales].sort()).toEqual([...SUPPORTED_LOCALES].sort())
  })

  it('every locale exposes the same leaf keys as en.ts', () => {
    const enLeaves = flattenLeaves(en as Bundle)
    for (const [locale, bundle] of Object.entries(bundles)) {
      const leaves = flattenLeaves(bundle)
      const missing = [...enLeaves].filter((k) => !leaves.has(k))
      const extra = [...leaves].filter((k) => !enLeaves.has(k))
      expect(missing, `keys missing from ${locale}.ts: ${missing.join(', ')}`).toEqual([])
      expect(extra, `keys only in ${locale}.ts: ${extra.join(', ')}`).toEqual([])
    }
  })

  it('every translation keeps the placeholders of en.ts, and plural messages carry their language\'s forms', () => {
    const enValues = leafValues(en as Bundle)
    for (const [locale, bundle] of Object.entries(bundles)) {
      for (const [key, text] of leafValues(bundle)) {
        const source = enValues.get(key) ?? ''
        // A dropped {name} silently loses the value; an invented one renders as a raw brace.
        expect(placeholders(text), `${locale}.ts → ${key} placeholders`).toBe(placeholders(source))
        if (pluralForms(source) === 1) {
          expect(pluralForms(text), `${locale}.ts → ${key} has plural forms en.ts does not`).toBe(1)
        } else if (locale === 'ru') {
          expect(pluralForms(text), `ru.ts → ${key} needs one | few | many`).toBe(3)
        } else if (locale !== 'en') {
          expect(pluralForms(text), `${locale}.ts → ${key} has one form for every count`).toBe(1)
        }
      }
    }
  })

  it('picks the Russian plural form by the last digits, and single-form languages ignore the count', () => {
    expect([1, 21, 101, 2, 4, 22, 104, 0, 5, 11, 12, 14, 25, 111].map((n) => russianPluralRule(n, 3)))
      .toEqual([0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2])
    expect(russianPluralRule(5, 1)).toBe(0)
    const t = i18n.global.t
    expect([1, 3, 5, 21].map((n) => t('orchestrationPanel.nodes', n, { locale: 'ru' })))
      .toEqual(['1 узел', '3 узла', '5 узлов', '21 узел'])
    expect(t('orchestrationPanel.nodes', 5, { locale: 'ja' })).toBe('5 個のノード')
    expect(t('orchestrationPanel.nodes', 1, { locale: 'zh-TW' })).toBe('1 個節點')
  })

  it('compiles literal double-brace template variable hints and unified governance terminology', () => {
    const t = i18n.global.t
    for (const locale of SUPPORTED_LOCALES) {
      const compiled = t('settings.promptStudio.templateVarsHint', {}, { locale })
      expect(compiled, `${locale} templateVarsHint should compile literal double braces`).toContain('{{agent_name}}')
    }
    expect(t('workbench.operationLane', {}, { locale: 'zh-CN' })).toBe('治理层')
    expect(t('workbench.operationLane', {}, { locale: 'zh-TW' })).toBe('治理層')
  })

  it('compiles every leaf message across all 5 locales without vue-i18n syntax errors', () => {
    for (const [locale, bundle] of Object.entries(bundles)) {
      const instance = createI18n({
        legacy: false,
        locale,
        messages: { [locale]: bundle as never },
        missingWarn: false,
        fallbackWarn: false,
        warnHtmlMessage: false,
      })
      const errors: string[] = []
      for (const [key, raw] of leafValues(bundle)) {
        const params: Record<string, string | number> = { count: 1, n: 1 }
        for (const match of raw.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
          if (!(match[1]! in params)) params[match[1]!] = 'x'
        }
        try {
          instance.global.t(key, params)
        } catch (error) {
          errors.push(`${key}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      expect(errors, `${locale}.ts has vue-i18n compilation errors`).toEqual([])
    }
  })

  it('every t() key referenced by agent-center panels exists in both locales', () => {
    for (const [file, source] of Object.entries(panelSources)) {
      const keys = referencedKeys(source)
      expect(keys.size, `${file} should reference at least one translation`).toBeGreaterThan(0)
      assertKeysExist(file, keys)
    }
  })

  it('every t() key referenced by a TinadecUI card exists in both locales', () => {
    const cards = cardSources()
    // A mis-anchored walk would hand the loop nothing to check and report green.
    expect(Object.keys(cards).length).toBeGreaterThan(0)
    for (const [file, source] of Object.entries(cards)) {
      // A card that labels nothing is not a failure — several are thin wrappers around a panel that
      // does its own translating, and those panels are listed above.
      assertKeysExist(file, referencedKeys(source))
    }
  })

  it('every guarded key in OOBE welcome, material controls, floating chat PiP, and BrowserTabBar exists in both locales', () => {
    const cards = cardSources()
    const floatingPipEntry = Object.entries(panelSources).find(([file]) => file.endsWith('/FloatingChatPip.vue'))
    expect(floatingPipEntry, 'FloatingChatPip.vue must be registered in panelSources').toBeDefined()
    expect(Object.keys(fallbackGuardedSources).length).toBe(2)
    expect(cards['TinadecUI/components/BrowserTabBar.vue']).toBeDefined()
    const targets: Record<string, string> = {
      ...fallbackGuardedSources,
      [floatingPipEntry![0]]: floatingPipEntry![1],
      'TinadecUI/components/BrowserTabBar.vue': cards['TinadecUI/components/BrowserTabBar.vue']!,
    }
    for (const [file, source] of Object.entries(targets)) {
      expect(source, `${file} must be loaded`).toBeTruthy()
      const keys = referencedKeys(source)
      for (const match of source.matchAll(/(?:\b(?:te|tr)\(\s*|(?:titleKey|descKey|labelKey|key)\s*:\s*)'([a-zA-Z0-9_]+\.[a-zA-Z0-9_.]+)'/g)) {
        keys.add(match[1]!)
      }
      expect(keys.size, `${file} should reference at least one translation`).toBeGreaterThan(0)
      assertKeysExist(file, keys)
    }
    for (const [file, source] of Object.entries(fallbackGuardedSources)) {
      const template = templateText(source)
      if (template === null) continue
      const stripped = template.replace(/\b(?:label|tr)\(\s*'[^']+'\s*,\s*'[^']*'\s*\)/g, '')
      const rawCjk = stripped.match(new RegExp(`[^'"\\\`>]*${CJK.source}`))
      expect(rawCjk, `${file} has unguarded CJK text in template: ${rawCjk?.[0]?.trim()}`).toBeNull()
    }
  })

  it('panel templates carry no raw CJK strings outside comments', () => {
    for (const [file, source] of Object.entries({ ...panelSources, ...cardSources() })) {
      if (!file.endsWith('.vue')) continue
      const template = templateText(source)
      if (template === null) continue
      const rawCjk = template.match(new RegExp(`[^'"\\\`>]*${CJK.source}`))
      expect(rawCjk, `${file} has untranslated CJK text in template: ${rawCjk?.[0]?.trim()}`).toBeNull()
    }
  })
})
