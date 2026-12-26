import type { PermissionLevel } from '@/types/mode'
import type { SpaceOptionsDto } from '@/api'
import type { Component } from 'vue'
import { Eye, Shield, ShieldAlert, ShieldCheck, UserCheck, Users } from '@lucide/vue'

export type ComposerPage =
  | 'root'
  | 'model'
  | 'model-agents'
  | 'model-agent'
  | 'mode'
  | 'mode-overrides'
  | 'permission'
  | 'context-strategy'
  | 'workflow'
  | 'advisor-model'
  | 'max-parallel-workers'
  | 'max-worker-turns'
/** Pages one level below another; every other page sits right under the command list. */
export const parentPage: Partial<Record<ComposerPage, ComposerPage>> = {
  'model-agents': 'model',
  'model-agent': 'model-agents',
  workflow: 'mode-overrides',
  'advisor-model': 'mode-overrides',
  'max-parallel-workers': 'mode-overrides',
  'max-worker-turns': 'mode-overrides',
}
export const pageDepth = (page: ComposerPage): number => page === 'root' ? 0 : 1 + (parentPage[page] ? pageDepth(parentPage[page]!) : 0)
export type SpaceToggle =
  | 'plan_first'
  | 'spec_enabled'
  | 'multi_agent'
  | 'bulletin_board'
  | 'worktree'
  | 'advisor_enabled'
  | 'swarm_board'
  | 'hierarchical_delegation'
  | 'peer_delegation'
  | 'strict_review_gate'
  | 'persistent_run'

export interface ComposerSettingEntry {
  readonly id: string
  readonly label: string
  readonly hint: string
  readonly keywords: string
  readonly page?: ComposerPage
  readonly toggle?: SpaceToggle
  readonly surface?: 'space'
  readonly group?: 'core' | 'mode-override'
}

// Metadata only: session ownership and all mutations remain in HomeController.
// The model row is the model of the agent that answers the user, the same per-agent setting as
// the agent center; the other agents' models sit one page further down.
// Feature switches live flat inside the features submenu without artificial section grouping.
// label, hint and keywords are translation keys.
export const composerSettings = [
  { id: 'model', label: 'commandPanel.model', hint: 'commandPanel.modelHint', keywords: 'commandPanel.kw.model', page: 'model', group: 'core' },
  { id: 'mode', label: 'commandPanel.mode', hint: 'commandPanel.modeHint', keywords: 'commandPanel.kw.mode', page: 'mode', group: 'core' },
  { id: 'permission', label: 'commandPanel.permission', hint: 'permission.nextRunHint', keywords: 'commandPanel.kw.permission', page: 'permission', group: 'core' },
  { id: 'context-strategy', label: 'commandPanel.contextStrategy', hint: 'commandPanel.contextStrategyHint', keywords: 'commandPanel.kw.contextStrategy', page: 'context-strategy', group: 'core' },
  { id: 'mode-overrides', label: 'commandPanel.modeOverrides', hint: 'commandPanel.modeOverridesHint', keywords: 'commandPanel.kw.modeOverrides', page: 'mode-overrides', group: 'core' },
  { id: 'plan', label: 'commandPanel.plan', hint: 'commandPanel.planHint', keywords: 'commandPanel.kw.plan', toggle: 'plan_first', group: 'mode-override' },
  { id: 'spec', label: 'commandPanel.spec', hint: 'commandPanel.specHint', keywords: 'commandPanel.kw.spec', toggle: 'spec_enabled', group: 'mode-override' },
  { id: 'agents', label: 'commandPanel.agents', hint: 'commandPanel.agentsHint', keywords: 'commandPanel.kw.agents', toggle: 'multi_agent', group: 'mode-override' },
  { id: 'workflow', label: 'commandPanel.workflow', hint: 'commandPanel.workflowHint', keywords: 'commandPanel.kw.workflow', page: 'workflow', surface: 'space', group: 'mode-override' },
  { id: 'bulletin', label: 'commandPanel.bulletin', hint: 'commandPanel.bulletinHint', keywords: 'commandPanel.kw.bulletin', toggle: 'bulletin_board', group: 'mode-override' },
  { id: 'worktree', label: 'commandPanel.worktree', hint: 'commandPanel.worktreeHint', keywords: 'commandPanel.kw.worktree', toggle: 'worktree', group: 'mode-override' },
  { id: 'advisor', label: 'commandPanel.advisor', hint: 'commandPanel.advisorHint', keywords: 'commandPanel.kw.advisor', toggle: 'advisor_enabled', group: 'mode-override' },
  { id: 'advisor-model', label: 'commandPanel.advisorModel', hint: 'commandPanel.advisorModelHint', keywords: 'commandPanel.kw.advisorModel', page: 'advisor-model', group: 'mode-override' },
  { id: 'swarm-board', label: 'commandPanel.swarmBoard', hint: 'commandPanel.swarmBoardHint', keywords: 'commandPanel.kw.swarmBoard', toggle: 'swarm_board', group: 'mode-override' },
  { id: 'hierarchical-delegation', label: 'commandPanel.hierarchicalDelegation', hint: 'commandPanel.hierarchicalDelegationHint', keywords: 'commandPanel.kw.hierarchicalDelegation', toggle: 'hierarchical_delegation', group: 'mode-override' },
  { id: 'peer-delegation', label: 'commandPanel.peerDelegation', hint: 'commandPanel.peerDelegationHint', keywords: 'commandPanel.kw.peerDelegation', toggle: 'peer_delegation', group: 'mode-override' },
  { id: 'strict-review-gate', label: 'commandPanel.strictReviewGate', hint: 'commandPanel.strictReviewGateHint', keywords: 'commandPanel.kw.strictReviewGate', toggle: 'strict_review_gate', group: 'mode-override' },
  { id: 'persistent-run', label: 'commandPanel.persistentRun', hint: 'commandPanel.persistentRunHint', keywords: 'commandPanel.kw.persistentRun', toggle: 'persistent_run', group: 'mode-override' },
  { id: 'max-parallel-workers', label: 'commandPanel.maxParallelWorkers', hint: 'commandPanel.maxParallelWorkersHint', keywords: 'commandPanel.kw.maxParallelWorkers', page: 'max-parallel-workers', group: 'mode-override' },
  { id: 'max-worker-turns', label: 'commandPanel.maxWorkerTurns', hint: 'commandPanel.maxWorkerTurnsHint', keywords: 'commandPanel.kw.maxWorkerTurns', page: 'max-worker-turns', group: 'mode-override' },
] as const satisfies readonly ComposerSettingEntry[]

export type PermissionRisk = 'neutral' | 'low' | 'medium' | 'high'
export type PermissionGroup = 'standard' | 'delegated'

export interface PermissionChoice {
  readonly value: PermissionLevel
  readonly label: string
  readonly hint: string
  readonly icon: Component
  readonly risk: PermissionRisk
  readonly group: PermissionGroup
}

export const permissionChoices: ReadonlyArray<PermissionChoice> = [
  { value: 'default', label: 'permission.default', hint: 'permission.defaultHint', icon: Shield, risk: 'neutral', group: 'standard' },
  { value: 'auto-approve', label: 'permission.autoApprove', hint: 'permission.autoApproveHint', icon: ShieldCheck, risk: 'medium', group: 'standard' },
  { value: 'full-access', label: 'permission.fullAccess', hint: 'permission.fullAccessHint', icon: ShieldAlert, risk: 'high', group: 'standard' },
  { value: 'delegate-conversation', label: 'permission.delegateConversation', hint: 'permission.delegateConversationHint', icon: UserCheck, risk: 'medium', group: 'delegated' },
  { value: 'delegate-reviewer', label: 'permission.delegateReviewer', hint: 'permission.delegateReviewerHint', icon: Eye, risk: 'low', group: 'delegated' },
  { value: 'delegate-both', label: 'permission.delegateBoth', hint: 'permission.delegateBothHint', icon: Users, risk: 'low', group: 'delegated' },
]

// Only the first token is a command. Absolute paths and prose containing slashes
// remain ordinary text; a command-like unknown token requires explicit send-as-text.
export function composerSlashQuery(text: string): string | null {
  if (!/^\/[^/\\\r\n\s]*(?:\s|$)/u.test(text)) return null
  return text.slice(1).split(/[\s]/u)[0] ?? ''
}
