import manifestJson from './manifest.json'

export type AgentPackLayer = 'operation' | 'execution'
export type AgentPackReference<Kind extends 'agent' | 'mode' | 'prompt'> = `${Kind}:${string}`

/** One locale overlay; missing members fall back to the resource's base value. */
export interface AgentPackI18n {
  display_name?: string
  description?: string
  label?: string
  system_prompt?: string
  templates?: Record<string, string>
}

export type AgentPackI18nMap = Record<string, AgentPackI18n>

/** Five-field per-node duty contract compiled into the role system prompt. */
export interface AgentPackNodeRelationship {
  duty: string
  inputs_outputs: Record<string, unknown>
  allowed_dispatch_targets: string[]
  success_criteria: string[]
  /** Spawn whitelist: the only agent slugs a node may create at runtime. */
  agent_types: string[]
  /** Governance topics a standing member is woken by (e.g. `lease_conflict`); absent on dispatch nodes. */
  subscriptions?: string[]
}

export interface AgentPackAgentResource {
  resource_key: string
  slug: string
  display_name: string
  description: string | null
  i18n?: AgentPackI18nMap | null
  layer: AgentPackLayer
  role: string
  capabilities: string[]
  model_strategy: Record<string, unknown>
  tool_scope: string[]
  system_prompt: string | null
  enabled: boolean
  base_prompt_pipeline_ref: AgentPackReference<'prompt'> | null
}

export interface AgentPackPromptPipelineResource {
  resource_key: string
  slug: string
  display_name: string
  description: string | null
  i18n?: AgentPackI18nMap | null
  graph: {
    nodes: Record<string, unknown>[]
    edges: Record<string, unknown>[]
  }
}

export interface AgentPackModeNodeResource {
  node_key: string
  agent_ref: AgentPackReference<'agent'>
  layer: AgentPackLayer
  label: string
  i18n?: AgentPackI18nMap | null
  config: Record<string, unknown>
  relationship?: AgentPackNodeRelationship | null
  position: Record<string, unknown> | null
}

export interface AgentPackModeEdgeResource {
  edge_key: string
  source_node_key: string
  target_node_key: string
  condition: Record<string, unknown>
}

export interface AgentPackModeBindingResource {
  /** Absent for a binding that attaches an envelope to a spawnable template. */
  node_key?: string | null
  agent_ref: AgentPackReference<'agent'>
  duty_description_ref?: string | null
  tool_switches?: Record<string, boolean>
  envelope?: {
    spawn?: { max_depth: number; max_agents_per_run: number; max_parallel_workers: number }
    capabilities?: string[]
    tools?: string[]
    resources?: { read?: string[]; write?: string[] }
  }
  includes_core_reserved: boolean
}

export type AgentPackOrchestrationTier = 'solo_dispatch' | 'free_form' | 'self_dispatch' | 'deterministic'

export interface AgentPackDefaultOptions {
  plan_first: boolean
  spec_enabled: boolean
  multi_agent: boolean
  bulletin_board: boolean
  worktree: boolean
  context_strategy?: 'direct' | 'managed' | 'deep_curator' | null
  context_advanced?: {
    recall_fidelity?: 'summary_only' | 'balanced' | 'verbatim_first' | null
    compaction_trigger_ratio?: number | null
    recent_message_limit?: number | null
    allow_cross_session_recall?: boolean | null
    evolution_mode?: 'auto_evolve' | 'candidate_only' | null
    core_markdown_max_tokens?: number | null
  } | null
  advisor_enabled?: boolean
  advisor_model?: {
    provider_instance_id?: string | null
    model?: string | null
  } | null
  swarm_board?: boolean
  hierarchical_delegation?: boolean
  peer_delegation?: boolean
  strict_review_gate?: boolean
  persistent_run?: boolean
  max_parallel_workers?: number | null
  max_worker_turns?: number | null
}

export interface AgentPackModeResource {
  resource_key: string
  slug: string
  display_name: string
  description: string | null
  i18n?: AgentPackI18nMap | null
  /**
   * Mode-level prompt pipeline (source priority: mode > agent > workspace default).
   * A prompt pipeline is otherwise bound per AGENT, so without this every mode shares
   * one set of instructions. When declared it wins for the WHOLE mode — the pipeline
   * describes how that mode collaborates, so it reaches the conversation identity and
   * the execution-layer workers alike. Per-agent role wording inside one mode stays on
   * each agent's `system_prompt`.
   */
  prompt_pipeline_ref?: AgentPackReference<'prompt'> | null
  orchestration_tier?: AgentPackOrchestrationTier | null
  default_options?: AgentPackDefaultOptions | null
  /** Host-owned workflow selected by this mode; absent means ordinary behavior. */
  runtime_policy?: {
    kind: 'structured_investigation' | 'autonomous_exploration'
    version: 1
    features: string[]
    settings?: Record<string, number>
  } | null
  nodes: AgentPackModeNodeResource[]
  edges: AgentPackModeEdgeResource[]
  bindings?: AgentPackModeBindingResource[]
  canvas_layout: Record<string, unknown>
}

export interface AgentPackManifest {
  api_version: 'tinadec.io/agent-pack/v1alpha1'
  kind: 'AgentPack'
  metadata: {
    pack_id: string
    owner: string
    product_id: string
    name: string
    version: string
    description?: string
  }
  compatibility: {
    minimum_core_version: string
    required_core_capabilities: string[]
  }
  resources: {
    agents: AgentPackAgentResource[]
    prompt_pipelines: AgentPackPromptPipelineResource[]
    modes: AgentPackModeResource[]
    tools?: Record<string, unknown>[]
  }
  activation: {
    workspace_defaults: {
      agent_ref: AgentPackReference<'agent'>
      mode_ref: AgentPackReference<'mode'>
      prompt_pipeline_ref: AgentPackReference<'prompt'>
    }
  }
}

export interface AgentPackEnvelope {
  manifest: AgentPackManifest
  integrity: {
    algorithm: 'sha256'
    digest: string
  }
}

export const GRAPH_SEED_PACK_ID = 'tinadec.graph.seed-pack'
export const GRAPH_SEED_PACK_VERSION = '4.1.0'

export const graphSeedPackManifest = manifestJson as unknown as AgentPackManifest

// Filled from the RFC 8785 canonical manifest bytes. A test recalculates this
// value so any manifest edit must intentionally publish a new digest.
// The manifest's own metadata.version must move with every digest change: Core
// keys installs by version and rejects a re-publish of an already installed
// version whose digest differs (agent_pack_version_hash_conflict).
//
// The digest must be computed over the DTO-closed manifest, i.e. the raw file as
// written — Core canonicalizes its DTO round-trip of this same body. See
// packIntegrity.ts for the invariant and the gates that enforce it.
export const GRAPH_SEED_PACK_DIGEST = '47feb1f6a5d2d6f5dc11d974d23597aa1ea6edbfc060b84e9ef7a659f329430d'

export const graphSeedPackEnvelope: AgentPackEnvelope = {
  manifest: graphSeedPackManifest,
  integrity: {
    algorithm: 'sha256',
    digest: GRAPH_SEED_PACK_DIGEST,
  },
}
