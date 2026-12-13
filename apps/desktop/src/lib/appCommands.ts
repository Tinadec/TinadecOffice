import type { HomeDockCardId } from './homeDockSync'
import type { ComposerPage, SpaceToggle } from './composerCommands'

/**
 * The single authoritative Command Registry for every command surface in the app:
 *   - Window-wide Command Palette (Ctrl/Cmd+K)
 *   - Composer `/slash` command menu & direct slash execution
 *
 * Every built-in action, session setting/toggle, right-dock feature card, page navigation,
 * layout control, and workspace `.tinadec/commands/*.md` template flows through this table
 * so both surfaces keep full feature parity without duplicating definitions or handlers.
 */

export type CommandGroup = 'session' | 'run' | 'agent' | 'settings' | 'panel' | 'workspace' | 'view'

/** Order the palette lists groups in. Unlisted groups sort last, in declaration order. */
export const commandGroupOrder: readonly CommandGroup[] = [
  'session',
  'run',
  'agent',
  'settings',
  'panel',
  'workspace',
  'view',
]

export interface CommandHost {
  /** A cancellable run exists right now. */
  canStop(): boolean
  /** Current composer text. The palette has no argument field, so this is its payload. */
  draft(): string
  setDraft(value: string): void
  send(text: string, dispatch: 'queued' | 'parallel'): void
  stopRun(): void
  newSession(): void
  navigate(routeName: string): void
  /** Route name the surface is on, so a navigation command can hide itself. */
  routeName(): string | null
  /** Open/close the current session's desktop partner window; no-op when no session is selected. */
  toggleSessionPartner?(): void
  /** Ask an isolated `/btw` side question against the current run in the SideChat panel. */
  askSideQuestion?(question: string): void
  /** Trigger manual `/compact` context compaction on the active session. */
  compactSession?(): void
  /** Export the current conversation transcript as Markdown. */
  exportSession?(): void
  /** Open and focus the right-dock SideChat card. */
  openSideChat?(): void
  /** Focus the unified Sub-agent workbench, optionally targeting a specific `@handle`. */
  focusAgent?(handle?: string): void
  /** Open a composer setting sub-page (`model` / `mode` / `permission` / `context-strategy` / `workflow`). */
  openComposerPage?(page: ComposerPage): void
  /** Toggle one boolean SpaceOptions switch (`plan_first` / `spec_enabled` / `multi_agent` / `bulletin_board` / `worktree`). */
  toggleSpaceOption?(option: SpaceToggle): void
  /** Open and focus any right-dock UIE feature card on Home. */
  openDockCard?(card: HomeDockCardId): void
  /** Toggle light/dark theme. */
  toggleTheme?(): void
  /** Toggle left sidebar or right feature dock collapse state. */
  toggleColumn?(slot: 'left' | 'right'): void
}

export interface AppCommand {
  id: string
  group: CommandGroup
  labelKey: string
  /** Optional direct display label for dynamic or fallback entries not backed by an i18n key. */
  label?: string
  hintKey?: string
  /** Optional direct description/hint. */
  hint?: string
  /** Slash form shown in the composer, without the leading slash. */
  slash?: string
  /** The command consumes the rest of the line as its payload. */
  needsArgument?: boolean
  /** Accepts an optional trailing argument (does not block execution when omitted). */
  acceptsOptionalArgument?: boolean
  /** Markdown template payload for `.tinadec/commands/*.md` workspace commands. */
  template?: string
  /** Whether the template declares a `$ARGUMENTS` placeholder. */
  hasArgumentsPlaceholder?: boolean
  /** Origin of this command entry. */
  source?: 'builtin' | 'workspace'
  /** Extra search terms for the palette, as i18n keys. */
  keywordKeys?: string[]
  /** Optional direct search keywords. */
  keywords?: string[]
  /** Route the command jumps to, declared as data so router-integrity tests can enumerate it. */
  route?: string
  /** Right-dock card opened by this command (if any). */
  dockCard?: HomeDockCardId
  /** Linked composer setting subpage (if any). */
  composerPage?: ComposerPage
  /** Linked SpaceOptions boolean toggle (if any). */
  spaceToggle?: SpaceToggle
  isAvailable?(host: CommandHost): boolean
  run(host: CommandHost, argument: string): void
}

function openDock(host: CommandHost, card: HomeDockCardId, extraDetail?: Record<string, unknown>): void {
  if (host.openDockCard && !extraDetail) {
    host.openDockCard(card)
    return
  }
  if (host.routeName() !== 'home') host.navigate('home')
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tinadec:focus-home-dock', { detail: { card, ...extraDetail } }))
  }
}

function go(
  id: string,
  labelKey: string,
  route: string,
  keywordKeys?: string[],
  slash?: string,
  keywords?: string[],
): AppCommand {
  return {
    id,
    group: 'view',
    labelKey,
    keywordKeys,
    keywords,
    slash,
    route,
    isAvailable: (host) => host.routeName() !== route,
    run: (host) => host.navigate(route),
  }
}

function panelCommand(
  id: string,
  card: HomeDockCardId,
  labelKey: string,
  hintKey: string,
  slash: string,
  keywords: string[],
  extraDetail?: Record<string, unknown>,
): AppCommand {
  return {
    id,
    group: 'panel',
    labelKey,
    hintKey,
    slash,
    keywords,
    dockCard: card,
    run: (host) => {
      host.setDraft('')
      openDock(host, card, extraDetail)
    },
  }
}

function settingPageCommand(
  id: string,
  page: ComposerPage,
  labelKey: string,
  hintKey: string,
  slash: string,
  keywordKey: string,
): AppCommand {
  return {
    id,
    group: 'settings',
    labelKey,
    hintKey,
    slash,
    composerPage: page,
    keywordKeys: [keywordKey],
    run: (host) => {
      host.setDraft('')
      if (host.openComposerPage) {
        host.openComposerPage(page)
      } else {
        if (host.routeName() !== 'home') host.navigate('home')
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('tinadec:open-composer-page', { detail: { page } }))
        }
      }
    },
  }
}

function settingToggleCommand(
  id: string,
  toggle: SpaceToggle,
  labelKey: string,
  hintKey: string,
  slash: string,
  keywordKey: string,
): AppCommand {
  return {
    id,
    group: 'settings',
    labelKey,
    hintKey,
    slash,
    spaceToggle: toggle,
    keywordKeys: [keywordKey],
    run: (host) => {
      host.setDraft('')
      host.toggleSpaceOption?.(toggle)
    },
  }
}

/**
 * Canonical panel descriptor list aligned 1:1 with `featureCatalog.ts` (+ `side-chat`).
 * Every right-dock card automatically becomes a first-class command in both Ctrl+K and `/`.
 */
export const dockPanelCommands: readonly AppCommand[] = [
  panelCommand('panel.sideChat', 'side-chat', 'context.homeSideChat', 'context.homeSideChatDesc', 'side', ['side', 'companion', 'chat', '侧边对话', '副驾驶']),
  panelCommand('panel.agent', 'agent', 'context.homeAgent', 'context.homeAgentDesc', 'agents-panel', ['subagent', 'teammate', 'worker', '子代理', '智能体']),
  panelCommand('panel.liveDigest', 'live-digest', 'context.homeLiveDigest', 'context.homeLiveDigestDesc', 'digest', ['live', 'digest', 'summary', '实况', '摘要']),
  panelCommand('panel.trajectory', 'trajectory', 'context.homeTrajectory', 'context.homeTrajectoryDesc', 'trajectory', ['trace', 'timeline', 'path', '轨迹']),
  panelCommand('panel.codeEditor', 'codeEditor', 'context.homeCodeEditor', 'context.homeCodeEditorDesc', 'editor', ['code', 'monaco', 'file', '代码编辑器']),
  panelCommand('panel.terminal', 'terminal', 'context.homeTerminal', 'context.homeTerminalDesc', 'terminal', ['shell', 'console', 'cli', '终端']),
  panelCommand('panel.docReader', 'docReader', 'context.homeDocReader', 'context.homeDocReaderDesc', 'docs', ['doc', 'reader', 'markdown', '文档查看器']),
  panelCommand('panel.browser', 'browser', 'context.homePreview', 'context.homePreviewDesc', 'browser', ['preview', 'web', '浏览器', '预览']),
  panelCommand('view.goCode', 'workspace', 'palette.goCode', 'context.homeWorkspaceDesc', 'files', ['workspace', 'folder', '工作区', '文件']),
  panelCommand('view.goSnapshots', 'git', 'palette.goSnapshots', 'context.homeGitDesc', 'diff', ['git', 'diff', 'changes', 'snapshot', '变更']),
  panelCommand('panel.orchestration', 'orchestration', 'context.homeOrchestration', 'context.homeOrchestrationDesc', 'orchestration', ['graph', 'dag', '编排图']),
  panelCommand('view.goGovernance', 'approval', 'palette.goGovernance', 'context.homeApprovalDesc', 'approvals', ['approval', 'governance', 'rules', '审批'], { approvalTab: 'pending' }),
  panelCommand('panel.organization', 'organization', 'context.homeOrganization', 'context.homeOrganizationDesc', 'org', ['organization', 'team', '组织']),
  panelCommand('panel.doctor', 'doctor', 'context.homeDoctor', 'context.homeDoctorDesc', 'doctor', ['health', 'diagnose', '体检', '诊断']),
  panelCommand('panel.events', 'events', 'context.homeEvents', 'context.homeEventsDesc', 'events', ['log', 'stream', '事件']),
]

export const appCommands: readonly AppCommand[] = [
  // ── Session & Context ──────────────────────────────────────────────
  {
    id: 'session.new',
    group: 'session',
    labelKey: 'composer.cmdNew',
    hintKey: 'composer.cmdNewHint',
    keywordKeys: ['palette.keywordConversation'],
    slash: 'new',
    run: (host) => {
      host.setDraft('')
      host.newSession()
    },
  },
  {
    id: 'session.btw',
    group: 'session',
    labelKey: 'composer.cmdBtw',
    hintKey: 'composer.cmdBtwHint',
    keywords: ['btw', 'side', 'question', 'ask', '旁路', '顺便问', '侧边提问'],
    slash: 'btw',
    needsArgument: true,
    isAvailable: (host) => Boolean(host.askSideQuestion) || Boolean(host.openSideChat),
    run: (host, argument) => {
      const q = argument.trim()
      host.setDraft('')
      if (q && host.askSideQuestion) host.askSideQuestion(q)
      else host.openSideChat?.()
    },
  },
  {
    id: 'session.compact',
    group: 'session',
    labelKey: 'composer.cmdCompact',
    hintKey: 'composer.cmdCompactHint',
    keywords: ['compact', 'compress', 'summarize', 'context', '压缩', '上下文'],
    slash: 'compact',
    isAvailable: (host) => Boolean(host.compactSession),
    run: (host) => {
      host.setDraft('')
      host.compactSession?.()
    },
  },
  {
    id: 'session.export',
    group: 'session',
    labelKey: 'composer.cmdExport',
    hintKey: 'composer.cmdExportHint',
    keywords: ['export', 'markdown', 'copy', 'transcript', '导出', '复制记录'],
    slash: 'export',
    isAvailable: (host) => Boolean(host.exportSession),
    run: (host) => {
      host.setDraft('')
      host.exportSession?.()
    },
  },
  {
    id: 'session.togglePartner',
    group: 'session',
    labelKey: 'composer.cmdTogglePartner',
    hintKey: 'composer.cmdTogglePartnerHint',
    keywordKeys: ['palette.keywordPartner'],
    run: (host) => host.toggleSessionPartner?.(),
  },

  // ── Run & Dispatch ─────────────────────────────────────────────────
  {
    id: 'run.stop',
    group: 'run',
    labelKey: 'composer.cmdStop',
    hintKey: 'composer.cmdStopHint',
    keywordKeys: ['palette.keywordCancel'],
    slash: 'stop',
    isAvailable: (host) => host.canStop(),
    run: (host) => {
      host.setDraft('')
      host.stopRun()
    },
  },
  {
    id: 'run.queue',
    group: 'run',
    labelKey: 'composer.cmdQueue',
    hintKey: 'composer.cmdQueueHint',
    keywordKeys: ['palette.keywordWaitTurn'],
    slash: 'queue',
    needsArgument: true,
    isAvailable: (host) => Boolean(host.draft().trim()),
    run: (host, argument) => host.send(argument, 'queued'),
  },
  {
    id: 'run.parallel',
    group: 'run',
    labelKey: 'composer.cmdParallel',
    hintKey: 'composer.cmdParallelHint',
    keywordKeys: ['palette.keywordSteer'],
    slash: 'parallel',
    needsArgument: true,
    isAvailable: (host) => Boolean(host.draft().trim()),
    run: (host, argument) => host.send(argument, 'parallel'),
  },

  // ── Sub-agent & Direct Control ─────────────────────────────────────
  {
    id: 'agent.focus',
    group: 'agent',
    labelKey: 'composer.cmdAgent',
    hintKey: 'composer.cmdAgentHint',
    keywords: ['agent', 'subagent', 'steer', 'teammate', '子代理', '直发', '操控'],
    slash: 'agent',
    acceptsOptionalArgument: true,
    run: (host, argument) => {
      host.setDraft('')
      const clean = argument.trim().replace(/^@/, '')
      if (host.focusAgent) host.focusAgent(clean || undefined)
      else openDock(host, 'agent', clean ? { workerHandle: clean } : undefined)
    },
  },

  // ── Session Settings & Feature Switches (Parity with ComposerCommandPanel) ─
  settingPageCommand('settings.model', 'model', 'commandPanel.model', 'commandPanel.modelHint', 'model', 'commandPanel.kw.model'),
  settingPageCommand('settings.mode', 'mode', 'commandPanel.mode', 'commandPanel.modeHint', 'mode', 'commandPanel.kw.mode'),
  settingPageCommand('settings.permission', 'permission', 'commandPanel.permission', 'permission.nextRunHint', 'permission', 'commandPanel.kw.permission'),
  settingPageCommand('settings.context', 'context-strategy', 'commandPanel.contextStrategy', 'commandPanel.contextStrategyHint', 'context', 'commandPanel.kw.contextStrategy'),
  settingToggleCommand('settings.plan', 'plan_first', 'commandPanel.plan', 'commandPanel.planHint', 'plan', 'commandPanel.kw.plan'),
  settingToggleCommand('settings.spec', 'spec_enabled', 'commandPanel.spec', 'commandPanel.specHint', 'spec', 'commandPanel.kw.spec'),
  settingToggleCommand('settings.agents', 'multi_agent', 'commandPanel.agents', 'commandPanel.agentsHint', 'agents', 'commandPanel.kw.agents'),
  settingToggleCommand('settings.bulletin', 'bulletin_board', 'commandPanel.bulletin', 'commandPanel.bulletinHint', 'bulletin', 'commandPanel.kw.bulletin'),
  settingToggleCommand('settings.worktree', 'worktree', 'commandPanel.worktree', 'commandPanel.worktreeHint', 'worktree', 'commandPanel.kw.worktree'),

  // ── Right-Dock Feature Panels (1:1 with featureCatalog + side-chat) ─
  ...dockPanelCommands,

  // ── Views & Layout ─────────────────────────────────────────────────
  go('view.goChat', 'palette.goChat', 'home'),
  go('view.goBoard', 'palette.goBoard', 'board', undefined, 'board', ['board', 'tasks', 'kanban', '看板']),
  go('view.goSpace', 'space.title', 'space', undefined, 'space', ['space', 'canvas', '空间']),
  go('view.goCompanionCenter', 'space.companionCenter', 'companion-center', undefined, 'companion', ['companion', '伙伴中心']),
  go('view.goSettings', 'palette.goSettings', 'settings', ['palette.keywordPreferences'], 'settings', ['settings', 'preferences', '设置']),
  {
    id: 'layout.toggleTheme',
    group: 'view',
    labelKey: 'palette.toggleTheme',
    hintKey: 'palette.toggleThemeHint',
    keywords: ['theme', 'dark', 'light', 'appearance', '主题', '深色', '浅色'],
    slash: 'theme',
    isAvailable: (host) => Boolean(host.toggleTheme),
    run: (host) => {
      host.setDraft('')
      host.toggleTheme?.()
    },
  },
  {
    id: 'layout.toggleSidebar',
    group: 'view',
    labelKey: 'palette.toggleSidebar',
    hintKey: 'palette.toggleSidebarHint',
    keywords: ['sidebar', 'left', 'collapse', '侧边栏', '左栏'],
    isAvailable: (host) => Boolean(host.toggleColumn),
    run: (host) => host.toggleColumn?.('left'),
  },
  {
    id: 'layout.toggleRightDock',
    group: 'view',
    labelKey: 'palette.toggleRightDock',
    hintKey: 'palette.toggleRightDockHint',
    keywords: ['dock', 'right', 'panel', 'collapse', '右栏', '功能面板'],
    isAvailable: (host) => Boolean(host.toggleColumn),
    run: (host) => host.toggleColumn?.('right'),
  },
]

/** The i18n key a group's label lives under, so a row tag and a test agree on it. */
export function formatGroup(group: CommandGroup): string {
  return `palette.group${group.charAt(0).toUpperCase()}${group.slice(1)}`
}

export function isCommandAvailable(command: AppCommand, host: CommandHost): boolean {
  return command.isAvailable?.(host) ?? true
}

/** What a command runs with when the surface has no typed argument to hand it. */
export function implicitArgument(command: AppCommand, host: CommandHost): string {
  return command.needsArgument ? host.draft().trim() : ''
}

export function resolveCommandLabel(command: AppCommand, t: (key: string) => string): string {
  return command.label ?? (command.labelKey ? t(command.labelKey) : command.slash ?? command.id)
}

export function resolveCommandHint(command: AppCommand, t: (key: string) => string): string | undefined {
  if (command.hint) return command.hint
  return command.hintKey ? t(command.hintKey) : undefined
}

/** Merge workspace `.tinadec/commands/*.md` entries without colliding on built-in slash triggers. */
export function mergeWorkspaceCommands(
  baseCommands: readonly AppCommand[],
  workspaceCommands: readonly AppCommand[],
): AppCommand[] {
  if (!workspaceCommands.length) return [...baseCommands]
  const usedSlashes = new Set(baseCommands.map((cmd) => cmd.slash?.toLowerCase()).filter(Boolean))
  const usedIds = new Set(baseCommands.map((cmd) => cmd.id))
  const merged = [...baseCommands]
  for (const cmd of workspaceCommands) {
    if (usedIds.has(cmd.id)) continue
    const slash = cmd.slash?.toLowerCase()
    if (slash && usedSlashes.has(slash)) {
      const prefixed = `ws:${slash}`
      if (!usedSlashes.has(prefixed)) {
        usedSlashes.add(prefixed)
        usedIds.add(cmd.id)
        merged.push({ ...cmd, slash: prefixed })
      }
      continue
    }
    if (slash) usedSlashes.add(slash)
    usedIds.add(cmd.id)
    merged.push(cmd)
  }
  return merged
}

export function availableCommands(host: CommandHost, extra: readonly AppCommand[] = []): AppCommand[] {
  return mergeWorkspaceCommands(appCommands, extra).filter((command) => isCommandAvailable(command, host))
}

/**
 * `label` is resolved by the caller because only the caller knows which language the
 * user is reading; this module never imports i18n.
 */
export function haystackOf(command: AppCommand, label: string, keywords: string[]): string {
  return [command.slash ?? '', command.id, label, ...keywords, command.group]
    .filter((part) => part.length > 0)
    .join(' ')
    .toLowerCase()
}

/**
 * 0 = the query is a prefix, 1 = a substring, 2 = its characters appear in order.
 */
export function scoreMatch(query: string, haystack: string): number {
  if (!query) return 1
  if (haystack.startsWith(query)) return 0
  if (haystack.includes(query)) return 1
  let at = 0
  for (const char of query) {
    const found = haystack.indexOf(char, at)
    if (found === -1) return -1
    at = found + 1
  }
  return 2
}

export interface RankedCommand {
  command: AppCommand
  haystack: string
}

export function filterCommands(
  query: string,
  entries: readonly RankedCommand[],
): AppCommand[] {
  const normalized = query.trim().toLowerCase()
  return entries
    .map((entry) => ({ command: entry.command, score: scoreMatch(normalized, entry.haystack) }))
    .filter((entry) => entry.score >= 0)
    .sort((left, right) => {
      if (left.score !== right.score) return left.score - right.score
      return (
        commandGroupOrder.indexOf(left.command.group) - commandGroupOrder.indexOf(right.command.group)
      )
    })
    .map((entry) => entry.command)
}

// ── composer slash surface ───────────────────────────────────────────

export type SlashParse =
  | { kind: 'run'; command: AppCommand; argument: string }
  /** The line is a known command with its argument still missing: never send it as text. */
  | { kind: 'incomplete'; command: AppCommand }
  | { kind: 'not-a-command' }

export function slashCommands(extra: readonly AppCommand[] = []): AppCommand[] {
  return mergeWorkspaceCommands(appCommands, extra).filter((command) => command.slash)
}

export function filterSlashCommands(
  text: string,
  host: CommandHost,
  extra: readonly AppCommand[] = [],
): AppCommand[] {
  if (!text.startsWith('/')) return []
  const query = text.slice(1).trimStart().split(/\s+/)[0]?.toLowerCase() ?? ''
  return slashCommands(extra).filter(
    (command) => command.slash!.startsWith(query) && isCommandAvailable(command, host),
  )
}

export function parseSlashCommand(text: string, extra: readonly AppCommand[] = []): SlashParse {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return { kind: 'not-a-command' }
  const [token, ...rest] = trimmed.slice(1).split(/\s+/)
  const command = slashCommands(extra).find((item) => item.slash === token?.toLowerCase())
  if (!command) return { kind: 'not-a-command' }
  const argument = rest.join(' ').trim()
  if (command.needsArgument && !argument) return { kind: 'incomplete', command }
  return { kind: 'run', command, argument }
}
