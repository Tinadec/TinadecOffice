import type { TomlScalar } from '../tomlDocumentForm'

export interface RuntimePolicyField {
  /** Unique anchor (e.g. `approval.risk_max`). */
  anchor: string
  doc: 'runtime' | 'logging'
  section: string
  key: string
  type: 'boolean' | 'number' | 'select' | 'strings'
  /** Shipped baseline value in default-agent-runtime.toml (used by reset-to-default). */
  default: TomlScalar
  /** Core loader per-key fallback when the table exists but the key is omitted. Defaults to `default`. */
  loaderDefault?: TomlScalar
  /** Effective value when the whole optional table is absent (e.g. TriggersPolicy.Disabled). */
  tableAbsentValue?: TomlScalar
  min?: number
  max?: number
  step?: number
  /** Default true; false allows decimals like compaction_trigger_ratio. */
  integer?: boolean
  options?: { value: string; labelKey: string }[]
  labelKey: string
  tipKey?: string
  unitKey?: string
  advanced?: boolean
  keywords?: string[]
}

export interface RuntimePolicyGroup {
  id: string
  labelKey: string
  fields: RuntimePolicyField[]
}

/** Effective value Core uses for `field` given the baseline text (exported for tests). */
export function effectivePolicyValue(
  field: RuntimePolicyField,
  rawValue: unknown,
  tableExists: boolean,
): TomlScalar {
  if (rawValue !== undefined && rawValue !== null) {
    if (field.type === 'strings' && Array.isArray(rawValue)) return rawValue.map(String)
    return rawValue as TomlScalar
  }
  if (!tableExists && field.tableAbsentValue !== undefined) return field.tableAbsentValue
  if (field.loaderDefault !== undefined) return field.loaderDefault
  return field.default
}

/** Core `ToolApprovalPolicy.DefaultHumanOnlyTools` AND `AutoApproveOptions.HumanOnlyTools` (15 items). */
const CORE_DEFAULT_HUMAN_ONLY_TOOLS = [
  'git_push', 'command_run', 'shell', 'git_worktree_remove', 'mcp_invoke',
  'browser_navigate', 'browser_click', 'browser_type', 'browser_press', 'browser_scroll',
  'browser_history', 'browser_tab_open', 'browser_tab_select', 'browser_tab_close', 'browser_batch',
]

/** Core `ToolApprovalPolicy.DefaultDelegationBlockedTools` (12 items). */
const CORE_DEFAULT_DELEGATION_BLOCKED_TOOLS = [
  'web_fetch', 'mcp_invoke',
  'browser_navigate', 'browser_click', 'browser_type', 'browser_press', 'browser_scroll',
  'browser_history', 'browser_tab_open', 'browser_tab_select', 'browser_tab_close', 'browser_batch',
]

/** Shipped default-agent-runtime.toml [approval] literal arrays (explicit narrow list in that file). */
const SHIPPED_HUMAN_ONLY_TOOLS = ['git_push', 'command_run', 'shell', 'git_worktree_remove', 'mcp_invoke']
const SHIPPED_DELEGATION_BLOCKED_TOOLS = ['web_fetch', 'mcp_invoke']

const RISK_OPTIONS = [
  { value: 'low', labelKey: 'settingsHub.risk.low' },
  { value: 'medium', labelKey: 'settingsHub.risk.medium' },
  { value: 'high', labelKey: 'settingsHub.risk.high' },
  { value: 'critical', labelKey: 'settingsHub.risk.critical' },
]

// Note on host fallback when [approval] is absent: GovernanceService falls back to AutoApproveOptions
// (AutoApproveEnabled=false, MaxPerRun=5) — NOT ToolApprovalPolicy.Default. Writing the table later
// writes the whole effective draft so enabling auto-approve never silently flips sibling fields.
const APPROVAL_ABSENT: Record<string, TomlScalar> = {
  enabled: false,
  risk_max: 'medium',
  max_per_run: 5,
  release_read_only_in_ask_mode: true,
  delegated_risk_max: 'medium',
}

const f = (
  section: string,
  key: string,
  type: RuntimePolicyField['type'],
  defaultValue: TomlScalar,
  labelKey: string,
  tipKey: string | undefined,
  extra: Partial<RuntimePolicyField> = {},
): RuntimePolicyField => ({
  anchor: `${section}.${key}`,
  doc: section === 'logging' ? 'logging' : 'runtime',
  section,
  key,
  type,
  default: defaultValue,
  labelKey,
  ...(tipKey ? { tipKey } : {}),
  ...extra,
})

export const APPROVAL_GROUPS: RuntimePolicyGroup[] = [
  {
    id: 'approval-main',
    labelKey: 'settingsHub.permGroups.autoApprove',
    fields: [
      f('approval', 'enabled', 'boolean', true, 'settingsHub.permFields.approvalEnabled', 'settingsHub.permTips.approvalEnabled', {
        tableAbsentValue: APPROVAL_ABSENT.enabled, keywords: ['自动审批', 'auto approve'],
      }),
      f('approval', 'risk_max', 'select', 'medium', 'settingsHub.permFields.riskMax', 'settingsHub.permTips.riskMax', {
        options: RISK_OPTIONS, tableAbsentValue: APPROVAL_ABSENT.risk_max, keywords: ['风险', 'risk'],
      }),
      f('approval', 'max_per_run', 'number', 32, 'settingsHub.permFields.maxPerRun', 'settingsHub.permTips.maxPerRun', {
        min: 0, max: 1000, loaderDefault: 32, tableAbsentValue: APPROVAL_ABSENT.max_per_run, keywords: ['配额', 'quota'],
      }),
      f('approval', 'release_read_only_in_ask_mode', 'boolean', true, 'settingsHub.permFields.releaseReadOnly', 'settingsHub.permTips.releaseReadOnly', {
        tableAbsentValue: true, keywords: ['只读', 'read only'],
      }),
    ],
  },
  {
    id: 'approval-delegate',
    labelKey: 'settingsHub.permGroups.delegation',
    fields: [
      f('approval', 'delegated_risk_max', 'select', 'medium', 'settingsHub.permFields.delegatedRiskMax', 'settingsHub.permTips.delegatedRiskMax', {
        options: RISK_OPTIONS, tableAbsentValue: APPROVAL_ABSENT.delegated_risk_max,
      }),
      f('approval', 'human_only_tools', 'strings', SHIPPED_HUMAN_ONLY_TOOLS, 'settingsHub.permFields.humanOnlyTools', 'settingsHub.permTips.humanOnlyTools', {
        loaderDefault: CORE_DEFAULT_HUMAN_ONLY_TOOLS,
        tableAbsentValue: CORE_DEFAULT_HUMAN_ONLY_TOOLS,
        advanced: true, keywords: ['shell', 'git_push', 'browser_click'],
      }),
      f('approval', 'delegation_blocked_tools', 'strings', SHIPPED_DELEGATION_BLOCKED_TOOLS, 'settingsHub.permFields.delegationBlocked', 'settingsHub.permTips.delegationBlocked', {
        loaderDefault: CORE_DEFAULT_DELEGATION_BLOCKED_TOOLS,
        tableAbsentValue: CORE_DEFAULT_DELEGATION_BLOCKED_TOOLS,
        advanced: true, keywords: ['delegate', 'web_fetch', 'browser_click'],
      }),
    ],
  },
]

export const RUNTIME_ORCHESTRATION_GROUPS: RuntimePolicyGroup[] = [
  {
    id: 'spawn',
    labelKey: 'settingsHub.runtimeGroups.spawn',
    fields: [
      f('spawn', 'max_depth', 'number', 2, 'settingsHub.runtimeFields.maxDepth', 'settingsHub.runtimeTips.maxDepth', { min: 1, max: 8 }),
      f('spawn', 'max_agents_per_run', 'number', 16, 'settingsHub.runtimeFields.maxAgents', 'settingsHub.runtimeTips.maxAgents', { min: 1, max: 64 }),
      f('spawn', 'max_parallel_workers', 'number', 4, 'settingsHub.runtimeFields.maxParallelWorkers', 'settingsHub.runtimeTips.maxParallelWorkers', { min: 1, max: 16 }),
    ],
  },
  {
    id: 'scheduling',
    labelKey: 'settingsHub.runtimeGroups.scheduling',
    fields: [
      f('scheduling', 'max_active_runs_per_session', 'number', 2, 'settingsHub.runtimeFields.maxActiveRuns', 'settingsHub.runtimeTips.maxActiveRuns', { min: 1, max: 32 }),
      f('scheduling', 'worker_retry_limit', 'number', 2, 'settingsHub.runtimeFields.workerRetryLimit', 'settingsHub.runtimeTips.workerRetryLimit', { min: 0, max: 10 }),
      f('scheduling', 'preserve_partial_results', 'boolean', true, 'settingsHub.runtimeFields.preservePartial', undefined, { loaderDefault: false }),
      f('supervision', 'required_before_final', 'boolean', true, 'settingsHub.runtimeFields.requiredBeforeFinal', 'settingsHub.runtimeTips.requiredBeforeFinal', { loaderDefault: false }),
      f('supervision', 'max_revision_rounds', 'number', 2, 'settingsHub.runtimeFields.maxRevisionRounds', undefined, { min: 0, max: 10 }),
    ],
  },
  {
    id: 'orchestration',
    labelKey: 'settingsHub.runtimeGroups.orchestration',
    fields: [
      f('orchestration', 'lanes_enabled', 'boolean', false, 'settingsHub.runtimeFields.lanesEnabled', 'settingsHub.runtimeTips.lanesEnabled', {
        tableAbsentValue: false,
      }),
      f('orchestration', 'max_lanes_per_run', 'number', 4, 'settingsHub.runtimeFields.maxLanes', 'settingsHub.runtimeTips.maxLanes', {
        min: 1, max: 16, tableAbsentValue: 4,
      }),
      f('orchestration', 'max_tasks_per_lane', 'number', 6, 'settingsHub.runtimeFields.maxTasksPerLane', 'settingsHub.runtimeTips.maxTasksPerLane', {
        min: 1, max: 64, tableAbsentValue: 6,
      }),
    ],
  },
  {
    id: 'tools-runtime',
    labelKey: 'settingsHub.runtimeGroups.tools',
    fields: [
      f('tools', 'default_timeout_seconds', 'number', 600, 'settingsHub.runtimeFields.toolsTimeout', 'settingsHub.runtimeTips.toolsTimeout', { min: 1, max: 1800, loaderDefault: 120 }),
      f('tools', 'mutation_requires_approval', 'boolean', true, 'settingsHub.runtimeFields.mutationApproval', 'settingsHub.runtimeTips.mutationApproval', { loaderDefault: false }),
      f('tools', 'serialize_workspace_writes', 'boolean', true, 'settingsHub.runtimeFields.serializeWrites', undefined, { loaderDefault: false }),
      f('tools', 'max_tool_rounds', 'number', 0, 'settingsHub.runtimeFields.maxToolRounds', 'settingsHub.runtimeTips.maxToolRounds', { min: 0, max: 32, loaderDefault: 4, advanced: true }),
      f('tools', 'max_tool_calls', 'number', 500, 'settingsHub.runtimeFields.maxToolCalls', 'settingsHub.runtimeTips.maxToolCalls', { min: 0, max: 100000, advanced: true }),
    ],
  },
]

export const CONTEXT_POLICY_GROUPS: RuntimePolicyGroup[] = [
  {
    id: 'context-main',
    labelKey: 'settingsHub.contextGroups.context',
    fields: [
      f('context', 'strategy', 'select', 'managed', 'settingsHub.contextFields.strategy', 'settingsHub.contextTips.strategy', {
        options: [
          { value: 'direct', labelKey: 'settingsHub.strategy.direct' },
          { value: 'managed', labelKey: 'settingsHub.strategy.managed' },
          { value: 'deep_curator', labelKey: 'settingsHub.strategy.deep_curator' },
        ],
        keywords: ['上下文策略', 'direct'],
      }),
      f('context', 'default_token_budget', 'number', 131072, 'settingsHub.contextFields.tokenBudget', 'settingsHub.contextTips.tokenBudget', { min: 1, max: 2000000, loaderDefault: 8192 }),
      f('context', 'recent_message_limit', 'number', 128, 'settingsHub.contextFields.recentMessages', 'settingsHub.contextTips.recentMessages', { min: 4, max: 200, loaderDefault: 24 }),
      f('context', 'compaction_trigger_ratio', 'number', 0.75, 'settingsHub.contextFields.compactionRatio', 'settingsHub.contextTips.compactionRatio', {
        min: 0.4, max: 0.95, step: 0.05, integer: false,
      }),
      f('context', 'recall_fidelity', 'select', 'balanced', 'settingsHub.contextFields.recallFidelity', 'settingsHub.contextTips.recallFidelity', {
        options: [
          { value: 'summary_only', labelKey: 'settingsHub.recall.summary_only' },
          { value: 'balanced', labelKey: 'settingsHub.recall.balanced' },
          { value: 'verbatim_first', labelKey: 'settingsHub.recall.verbatim_first' },
        ],
      }),
      f('context', 'allow_cross_session_recall', 'boolean', true, 'settingsHub.contextFields.crossSessionRecall', undefined),
      f('context', 'task_token_budget', 'number', 0, 'settingsHub.contextFields.taskBudget', 'settingsHub.contextTips.taskBudget', { min: 0, max: 2000000, advanced: true }),
      f('context', 'run_token_budget', 'number', 0, 'settingsHub.contextFields.runBudget', 'settingsHub.contextTips.runBudget', { min: 0, max: 10000000, loaderDefault: 1048576, advanced: true }),
      f('context', 'micro_compact_stale_tool_outputs', 'boolean', true, 'settingsHub.contextFields.microCompact', 'settingsHub.contextTips.microCompact', { advanced: true }),
      f('context', 'offload_large_tool_payload_bytes', 'number', 16384, 'settingsHub.contextFields.offloadBytes', 'settingsHub.contextTips.offloadBytes', { min: 1024, max: 10485760, advanced: true }),
    ],
  },
  {
    id: 'memory-policy',
    labelKey: 'settingsHub.contextGroups.memory',
    fields: [
      f('memory', 'evolution_mode', 'select', 'auto_evolve', 'settingsHub.contextFields.evolutionMode', 'settingsHub.contextTips.evolutionMode', {
        options: [
          { value: 'auto_evolve', labelKey: 'settingsHub.evolution.auto_evolve' },
          { value: 'candidate_only', labelKey: 'settingsHub.evolution.candidate_only' },
        ],
      }),
      f('memory', 'retrieval_limit', 'number', 8, 'settingsHub.contextFields.retrievalLimit', undefined, { min: 0, max: 100 }),
      f('memory', 'core_markdown_max_tokens', 'number', 1500, 'settingsHub.contextFields.coreMarkdownTokens', undefined, { min: 256, max: 8000 }),
      f('memory', 'project_markdown_projection', 'boolean', true, 'settingsHub.contextFields.projectProjection', undefined),
      f('memory', 'companion_can_write_project_memory', 'boolean', false, 'settingsHub.contextFields.companionWriteProject', 'settingsHub.contextTips.companionWriteProject'),
    ],
  },
  {
    id: 'triggers-policy',
    labelKey: 'settingsHub.contextGroups.triggers',
    fields: [
      f('triggers', 'enabled', 'boolean', true, 'settingsHub.contextFields.triggersEnabled', 'settingsHub.contextTips.triggersEnabled', { tableAbsentValue: false }),
      f('triggers', 'context_token_threshold', 'number', 48000, 'settingsHub.contextFields.triggerThreshold', 'settingsHub.contextTips.triggerThreshold', {
        min: 0, max: 2000000, loaderDefault: 6000, tableAbsentValue: 0,
      }),
      f('triggers', 'compress_on_task_closed', 'boolean', true, 'settingsHub.contextFields.compressOnClose', undefined, { loaderDefault: false, tableAbsentValue: false }),
      f('triggers', 'recommend_on_task_created', 'boolean', true, 'settingsHub.contextFields.recommendOnCreate', undefined, { loaderDefault: false, tableAbsentValue: false }),
      f('triggers', 'curate_on_run_closed', 'boolean', true, 'settingsHub.contextFields.curateOnRunClose', undefined, { loaderDefault: false, tableAbsentValue: false }),
      f('triggers', 'git_steward_on_run_closed', 'boolean', true, 'settingsHub.contextFields.gitSteward', undefined, { loaderDefault: false, tableAbsentValue: false, advanced: true }),
    ],
  },
]

export const LOGGING_GROUPS: RuntimePolicyGroup[] = [
  {
    id: 'logging-retention',
    labelKey: 'settingsHub.logGroups.retention',
    fields: [
      f('logging', 'rotation_bytes', 'number', 10485760, 'settingsHub.logFields.rotationBytes', 'settingsHub.logTips.rotationBytes', { min: 4096, max: 1073741824 }),
      f('logging', 'total_bytes', 'number', 209715200, 'settingsHub.logFields.totalBytes', 'settingsHub.logTips.totalBytes', { min: 4096, max: 10737418240 }),
    ],
  },
]

export function groupsToFlatFields(groups: readonly RuntimePolicyGroup[]): RuntimePolicyField[] {
  return groups.flatMap(group => group.fields)
}

/** Compute the initial draft for a field given a TOML value reader and table existence. */
export function initialPolicyValue(
  field: RuntimePolicyField,
  read: (section: string, key: string) => unknown,
  tableExists: boolean,
): TomlScalar {
  const raw = read(field.section, field.key)
  // Core's MemoryPolicy.EffectiveCandidateOnly is `CandidateOnly || EvolutionMode == "candidate_only"`,
  // so candidate_only=true always forces effective mode to candidate_only.
  if (field.section === 'memory' && field.key === 'evolution_mode' && read('memory', 'candidate_only') === true) {
    return 'candidate_only'
  }
  return effectivePolicyValue(field, raw, tableExists)
}

/** Cross-field invariants matching Core's runtime/logging validators. */
export function validateRuntimeCrossFields(
  values: { defaultTokenBudget: number; triggerThreshold: number; rotationBytes?: number; totalBytes?: number },
): { key: string; messageKey: string } | null {
  if (values.rotationBytes !== undefined && values.totalBytes !== undefined) {
    if (!Number.isFinite(values.rotationBytes) || !Number.isFinite(values.totalBytes)
      || values.rotationBytes < 4096 || values.totalBytes < values.rotationBytes) {
      return { key: 'logging.total_bytes', messageKey: 'settingsHub.crossFieldErrors.loggingBytes' }
    }
  }
  if (Number.isFinite(values.defaultTokenBudget) && Number.isFinite(values.triggerThreshold)
    && values.triggerThreshold >= values.defaultTokenBudget) {
    return { key: 'triggers.context_token_threshold', messageKey: 'settingsHub.crossFieldErrors.thresholdVsBudget' }
  }
  return null
}
