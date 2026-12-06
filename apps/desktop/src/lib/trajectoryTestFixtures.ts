import { createI18n } from 'vue-i18n'
import en from '@/locales/en'
import type { ContextPackDto, ModelInvocationDto, OrchestrationSnapshotDto, ToolExecutionTimelineItemDto } from '@/api'

export function makeI18n() {
  return createI18n({ legacy: false, locale: 'en', messages: { en }, missingWarn: false, fallbackWarn: false })
}

export function makeToolExec(overrides: Partial<ToolExecutionTimelineItemDto> = {}): ToolExecutionTimelineItemDto {
  return {
    id: overrides.id ?? 'exec-1',
    run_id: overrides.run_id ?? 'run-1',
    session_id: overrides.session_id ?? 'sess-1',
    tool_id: overrides.tool_id ?? 'edit_file',
    tool_display_name: overrides.tool_display_name ?? 'Edit File',
    source: overrides.source ?? 'builtin',
    provider_layer: overrides.provider_layer ?? 'core',
    risk: overrides.risk ?? 'medium',
    requires_approval: overrides.requires_approval ?? false,
    status: overrides.status ?? 'completed',
    approval_id: overrides.approval_id ?? null,
    step_result_id: overrides.step_result_id ?? null,
    summary: overrides.summary ?? 'Edited src/app.ts (+14/-3)',
    evidence: overrides.evidence ?? [],
    requested_at: overrides.requested_at ?? '2026-11-22T01:00:00.000Z',
    updated_at: overrides.updated_at ?? '2026-11-22T01:00:01.200Z',
    duration_ms: overrides.duration_ms ?? 1200,
    requested_seq: overrides.requested_seq ?? 1,
    updated_seq: overrides.updated_seq ?? 2,
    event_types: overrides.event_types ?? ['tool.requested', 'tool.completed'],
    checkpoint_summary: overrides.checkpoint_summary ?? '',
    tool_success: overrides.tool_success ?? true,
    task_id: overrides.task_id ?? 'task-1',
    agent_instance_id: overrides.agent_instance_id ?? 'agent-1',
    error_category: overrides.error_category ?? null,
    arguments_summary: overrides.arguments_summary ?? null,
    resource_path: overrides.resource_path ?? 'src/app.ts',
    command: overrides.command ?? null,
    cwd: overrides.cwd ?? null,
    query: overrides.query ?? null,
  }
}

export function makeInvocation(overrides: Partial<ModelInvocationDto> = {}): ModelInvocationDto {
  return {
    id: overrides.id ?? 'inv-1',
    call_id: overrides.call_id ?? 'call-1',
    attempt: overrides.attempt ?? 1,
    session_id: overrides.session_id ?? 'sess-1',
    run_id: overrides.run_id ?? 'run-1',
    turn_id: overrides.turn_id ?? 'turn-1',
    agent_instance_id: overrides.agent_instance_id ?? 'agent-1',
    agent_definition_id: overrides.agent_definition_id ?? 'def-1',
    agent_version_id: overrides.agent_version_id ?? 'ver-1',
    mode_version_id: overrides.mode_version_id ?? 'mode-1',
    strategy_source: overrides.strategy_source ?? 'route',
    route_id: overrides.route_id ?? 'route-1',
    route_version_id: overrides.route_version_id ?? 'rv-1',
    provider_instance_id: overrides.provider_instance_id ?? 'prov-1',
    provider_version_id: overrides.provider_version_id ?? 'pv-1',
    model: overrides.model ?? 'gpt-5',
    protocol: overrides.protocol ?? 'openai',
    fallback_position: overrides.fallback_position ?? 0,
    status: overrides.status ?? 'completed',
    error_category: overrides.error_category ?? null,
    safe_error_message: overrides.safe_error_message ?? null,
    input_tokens: overrides.input_tokens ?? 10000,
    output_tokens: overrides.output_tokens ?? 1200,
    total_tokens: overrides.total_tokens ?? 11200,
    started_at: overrides.started_at ?? '2026-11-22T01:00:00.000Z',
    completed_at: overrides.completed_at ?? '2026-11-22T01:00:01.000Z',
  }
}

export function makeContextPacks(): ContextPackDto[] {
  return [
    {
      id: 'pack-1',
      run_id: 'run-1',
      lane_key: null,
      evidence_count: 6,
      estimated_tokens: 7200,
      token_budget: 10000,
      sources: [
        'system_prompt',
        'workspace_instructions',
        'workspace_skills',
        'reviewed_memory',
        'reviewed_memory',
        'session_history',
      ],
      source_tokens: [
        { source: 'system_prompt', tokens: 1200 },
        { source: 'workspace_instructions', tokens: 1600 },
        { source: 'workspace_skills', tokens: 900 },
        { source: 'reviewed_memory', tokens: 700 },
        { source: 'reviewed_memory', tokens: 500 },
        { source: 'session_history', tokens: 2300 },
      ],
      dropped_sources: [
        { source: 'session_history', tokens: 1400 },
        { source: 'reviewed_memory', tokens: 300 },
      ],
      created_at: '2026-11-22T01:00:00.000Z',
    },
    {
      id: 'pack-2',
      run_id: 'run-1',
      lane_key: 'engineer',
      evidence_count: 4,
      estimated_tokens: 5400,
      token_budget: 10000,
      sources: ['system_prompt', 'session_compaction', 'workspace_instructions', 'tool'],
      source_tokens: [
        { source: 'system_prompt', tokens: 1200 },
        { source: 'session_compaction', tokens: 1100 },
        { source: 'workspace_instructions', tokens: 1600 },
        { source: 'tool', tokens: 1500 },
      ],
      dropped_sources: [],
      created_at: '2026-11-22T01:02:00.000Z',
    },
  ]
}

export function makeSnapshot(): OrchestrationSnapshotDto {
  return {
    run: {
      id: 'run-1',
      session_id: 'sess-1',
      status: 'failed',
      summary: 'Refactor auth middleware and verify tests',
      created_at: '2026-11-22T01:00:00.000Z',
      updated_at: '2026-11-22T01:03:00.000Z',
    },
    nodes: [
      {
        id: 'task-1',
        graph_id: 'g-1',
        run_id: 'run-1',
        session_id: 'sess-1',
        title: 'Patch auth guard',
        description: 'Update token validation',
        status: 'failed',
        lane_key: 'engineer',
        priority: 1,
        risk: 'medium',
        success_criteria: ['Tests pass'],
        dependencies: [],
        required_capabilities: ['code'],
        created_at: '2026-11-22T01:00:01.000Z',
        updated_at: '2026-11-22T01:02:30.000Z',
      },
    ],
    lanes: [],
    assignments: [
      {
        id: 'assign-1',
        run_id: 'run-1',
        task_node_id: 'task-1',
        agent_id: 'agent-1',
        agent_name: 'Engineer',
        agent_layer: 'execution',
        agent_type: 'worker',
        model_route_purpose: 'coding',
        permission_mode: 'default',
        allowed_tools: ['read_file', 'edit_file', 'shell'],
        status: 'failed',
        created_at: '2026-11-22T01:00:01.000Z',
      },
    ],
    step_results: [
      {
        id: 'step-1',
        run_id: 'run-1',
        task_node_id: 'task-1',
        agent_id: 'agent-1',
        status: 'completed',
        summary: 'Located auth middleware in src/auth.ts',
        evidence: ['src/auth.ts:12'],
        created_at: '2026-11-22T01:00:05.000Z',
      },
    ],
    context_packs: makeContextPacks(),
    supervision_findings: [],
  }
}
