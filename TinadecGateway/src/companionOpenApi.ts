/**
 * Documentation-only schemas for the companion domain (spec: add-companion-mode). These mirror
 * Core's `Companion/CompanionContracts.cs` projections and are attached via `detail.responses`
 * only — the Gateway forwards Core's bytes verbatim and installs no Elysia `response:` validator,
 * so Core remains the single authority for every status, refusal code and field.
 *
 * Shapes were checked against `TinadecCore/Companion/CompanionContracts.cs` and the endpoint
 * handlers in `AspNetCore/Endpoints/Companion*Endpoints.cs`; optional members are explicit
 * `nullable` because Core serializes them with `DefaultIgnoreCondition = Never`.
 */

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const nullableRef = (name: string) => ({ anyOf: [ref(name), { type: 'null' }] });
const nullableString = { type: 'string', nullable: true };
const nullableUuid = { type: 'string', format: 'uuid', nullable: true };
const nullableTimestamp = { type: 'string', format: 'date-time', nullable: true };
const timestamp = { type: 'string', format: 'date-time' };
const uuid = { type: 'string', format: 'uuid' };
const uuidArray = { type: 'array', items: uuid };

const companionIdentityProperties = {
  id: uuid,
  name: { type: 'string' },
  tagline: nullableString,
  avatar: nullableString,
  status: { type: 'string', enum: ['active', 'archived', 'paused'] },
  role: { type: 'string', enum: ['autonomous', 'session_partner'] },
  recruitment_mode: { type: 'string', enum: ['auto_notify', 'require_approval', 'disabled'] },
  tool_scope: { type: 'array', items: { type: 'string' }, nullable: true },
  recruited_by_companion_id: nullableUuid,
  model_purpose: { type: 'string' },
  // The pinned provider model; null means "resolve the tenant's route purpose". `model` is the
  // model name on that provider instance (itself may be null for CLI runtimes that pick their own).
  model_provider_id: nullableUuid,
  model: nullableString,
  autonomy_enabled: { type: 'boolean' },
  autonomy_paused: { type: 'boolean' },
  revision: { type: 'integer' },
  created_at: timestamp,
  updated_at: timestamp,
  memory_count: { type: 'integer' },
  skill_count: { type: 'integer' },
  connection_count: { type: 'integer' },
  last_activity_at: nullableTimestamp,
  current_activity: { type: 'string', enum: ['idle', 'thinking', 'paused'] },
};

const companionAutonomy = {
  type: 'object',
  additionalProperties: true,
  properties: {
    enabled: { type: 'boolean' },
    paused: { type: 'boolean' },
    interval_minutes: { type: 'integer' },
    daily_action_budget: { type: 'integer' },
  },
  required: ['enabled', 'paused', 'interval_minutes', 'daily_action_budget'],
};

const companionSummary = {
  type: 'object',
  additionalProperties: true,
  properties: companionIdentityProperties,
  required: Object.keys(companionIdentityProperties),
};

const companionDetail = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ...companionIdentityProperties,
    persona_document: nullableString,
    autonomy: ref('CompanionAutonomy'),
  },
  required: [...Object.keys(companionIdentityProperties), 'autonomy'],
};

const companionMemory = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    companion_id: uuid,
    content: { type: 'string' },
    source_kind: { type: 'string', description: 'user | companion_run | group_message' },
    source_conversation_id: nullableUuid,
    source_message_id: nullableUuid,
    index_status: { type: 'string', description: 'indexed | pending | deleted' },
    revision: { type: 'integer' },
    created_at: timestamp,
    updated_at: timestamp,
  },
  required: ['id', 'companion_id', 'content', 'source_kind', 'index_status', 'revision'],
};

const companionSkill = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    companion_id: uuid,
    name: { type: 'string' },
    source_kind: { type: 'string', description: 'manual | pack' },
    pack_id: nullableString,
    pack_version: nullableString,
    instructions: nullableString,
    enabled: { type: 'boolean' },
    last_loaded_run_id: nullableUuid,
    last_loaded_at: nullableTimestamp,
    revision: { type: 'integer' },
  },
  required: ['id', 'companion_id', 'name', 'source_kind', 'enabled', 'revision'],
};

const companionConnection = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    companion_id: uuid,
    kind: { type: 'string', description: 'mcp | server | phone | external_agent' },
    name: { type: 'string' },
    endpoint: nullableString,
    authorization: { type: 'string', enum: ['configured', 'authorized', 'revoked'] },
    // No real handshake exists in this release, so a binding must never read as "online".
    runtime_status: { type: 'string', enum: ['unsupported', 'unknown'] },
    enabled: { type: 'boolean' },
    last_checked_at: nullableTimestamp,
    revision: { type: 'integer' },
  },
  required: ['id', 'companion_id', 'kind', 'name', 'authorization', 'runtime_status', 'enabled', 'revision'],
};

const companionConnectionOverview = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ...companionConnection.properties,
    companion_name: nullableString,
  },
  required: [...companionConnection.required, 'companion_name'],
};

const companionMember = {
  type: 'object',
  additionalProperties: true,
  properties: {
    member_kind: { type: 'string', enum: ['user', 'companion'] },
    companion_id: nullableUuid,
    display_name: { type: 'string' },
    joined_at: timestamp,
    status: { type: 'string', enum: ['active', 'left'] },
  },
  required: ['member_kind', 'display_name', 'joined_at', 'status'],
};

const companionTopicParticipant = {
  type: 'object',
  additionalProperties: true,
  properties: {
    companion_id: uuid,
    name: { type: 'string' },
    avatar: nullableString,
  },
  required: ['companion_id', 'name'],
};

const companionTopicSummary = {
  type: 'object',
  additionalProperties: true,
  properties: {
    topic_id: uuid,
    parent_conversation_id: nullableUuid,
    root_message_id: nullableUuid,
    topic_title: nullableString,
    reply_count: { type: 'integer' },
    participant_companions: { type: 'array', items: ref('CompanionTopicParticipant') },
    last_reply_preview: nullableString,
    last_reply_at: nullableTimestamp,
  },
  required: ['topic_id', 'reply_count', 'participant_companions'],
};

const companionConversation = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    kind: { type: 'string', enum: ['private', 'group', 'topic'] },
    // Who opened the conversation. Membership cannot answer it: an autonomously created group
    // still carries the user as a member.
    origin: { type: 'string', enum: ['user', 'companion'] },
    can_open: { type: 'boolean' },
    title: nullableString,
    // Set when inviting into a private chat and Core builds a linked group, or when creating a
    // context-isolated topic under a parent conversation.
    parent_conversation_id: nullableUuid,
    root_message_id: nullableUuid,
    autonomy_paused: { type: 'boolean' },
    turn_budget: { type: 'integer' },
    created_at: timestamp,
    last_message_at: nullableTimestamp,
    last_message_preview: nullableString,
    message_count: { type: 'integer' },
    reply_count: { type: 'integer' },
    participant_companions: { type: 'array', items: ref('CompanionTopicParticipant') },
    last_reply_preview: nullableString,
    last_reply_at: nullableTimestamp,
    root_message: nullableRef('CompanionMessage'),
    members: { type: 'array', items: ref('CompanionMember') },
  },
  required: ['id', 'kind', 'origin', 'can_open', 'autonomy_paused', 'turn_budget', 'message_count', 'members'],
};

const companionMessage = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    conversation_id: uuid,
    seq: { type: 'integer', format: 'int64' },
    author_kind: { type: 'string', enum: ['user', 'companion', 'system'] },
    author_companion_id: nullableUuid,
    author_name: { type: 'string' },
    body: { type: 'string' },
    addressed_to: uuidArray,
    created_at: timestamp,
    topic_id: nullableUuid,
    topic_title: nullableString,
    reply_count: { type: 'integer' },
    participant_companions: { type: 'array', items: ref('CompanionTopicParticipant') },
    last_reply_preview: nullableString,
    last_reply_at: nullableTimestamp,
    topic: nullableRef('CompanionTopicSummary'),
    source_topic_id: nullableUuid,
    source_topic_title: nullableString,
    source_topic_message_id: nullableUuid,
    also_sent_to_main: { type: 'boolean' },
    mirrored_parent_message_id: nullableUuid,
    recruitment_events: { type: 'array', items: ref('CompanionRecruitmentEvent') },
  },
  required: ['id', 'conversation_id', 'seq', 'author_kind', 'author_name', 'body', 'addressed_to'],
};

const companionRun = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    companion_id: uuid,
    conversation_id: uuid,
    trigger_message_id: nullableUuid,
    status: { type: 'string', enum: ['queued', 'running', 'completed', 'failed'] },
    depth: { type: 'integer' },
    hop_depth: { type: 'integer' },
    channel_kind: { type: 'string' },
    config_revision: { type: 'integer' },
    loaded_memory_ids: uuidArray,
    loaded_skill_binding_ids: uuidArray,
    rounds: { type: 'integer' },
    error_code: nullableString,
    error_message: nullableString,
    reply_message_id: nullableUuid,
    created_at: timestamp,
    started_at: nullableTimestamp,
    finished_at: nullableTimestamp,
  },
  required: ['id', 'companion_id', 'conversation_id', 'status', 'depth', 'config_revision', 'loaded_memory_ids', 'loaded_skill_binding_ids', 'rounds'],
};

const companionActivity = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    // Tenant-monotonic position in the feed; the SSE `id:` and ?after_seq both use it.
    seq: { type: 'integer' },
    kind: { type: 'string' },
    companion_id: nullableUuid,
    companion_name: nullableString,
    conversation_id: nullableUuid,
    conversation_title: nullableString,
    summary: nullableString,
    detail: nullableString,
    payload: { type: 'object', additionalProperties: true, nullable: true },
    created_at: timestamp,
  },
  required: ['id', 'kind', 'created_at'],
};

const companionMandate = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    companion_id: uuid,
    // create_group | invite | send_message
    action: { type: 'string' },
    // proposed | approved | denied — only approved lets that action run unattended.
    status: { type: 'string', enum: ['proposed', 'approved', 'denied'] },
    summary: nullableString,
    proposal: { type: 'object', additionalProperties: true, nullable: true },
    revision: { type: 'integer' },
    created_at: timestamp,
    updated_at: timestamp,
    decided_at: { type: 'string', format: 'date-time', nullable: true },
  },
  required: ['id', 'companion_id', 'action', 'status', 'revision', 'created_at', 'updated_at'],
};

const companionRecruitment = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    proposer_id: uuid,
    name: { type: 'string' },
    persona_document: { type: 'string', nullable: true },
    rationale: { type: 'string', nullable: true },
    // proposed | approved | denied — approving is what creates the companion.
    status: { type: 'string', enum: ['proposed', 'approved', 'denied'] },
    created_companion_id: nullableUuid,
    revision: { type: 'integer' },
    created_at: timestamp,
    updated_at: timestamp,
    decided_at: { type: 'string', format: 'date-time', nullable: true },
  },
  required: ['id', 'proposer_id', 'name', 'status', 'revision', 'created_at', 'updated_at'],
};

const companionRecruitmentDraftSpec = {
  type: 'object',
  additionalProperties: true,
  properties: {
    name: { type: 'string' },
    role_summary: nullableString,
    system_prompt: nullableString,
    avatar: nullableString,
    model: nullableString,
    model_purpose: nullableString,
    tool_scope: { type: 'array', items: { type: 'string' }, nullable: true },
  },
  required: ['name'],
};

const companionRecruitmentEvent = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    kind: { type: 'string', enum: ['pull', 'recruit'] },
    status: { type: 'string', enum: ['applied', 'pending_approval', 'approved', 'rejected', 'undone'] },
    actor_companion_id: uuid,
    actor_name: { type: 'string' },
    target_companion_id: nullableUuid,
    target_name: { type: 'string' },
    target_avatar: nullableString,
    role_summary: nullableString,
    rationale: nullableString,
    conversation_id: uuid,
    topic_id: nullableUuid,
    message_id: nullableUuid,
    run_id: nullableUuid,
    draft_spec: nullableRef('CompanionRecruitmentDraftSpec'),
    can_undo: { type: 'boolean' },
    revision: { type: 'integer' },
    created_at: timestamp,
    updated_at: timestamp,
    decided_at: nullableTimestamp,
  },
  required: ['id', 'kind', 'status', 'actor_companion_id', 'actor_name', 'target_name', 'conversation_id', 'can_undo', 'revision', 'created_at', 'updated_at'],
};

const companionSettings = {
  type: 'object',
  additionalProperties: true,
  properties: {
    main_companion_id: nullableUuid,
    recruit_limit: { type: 'integer' },
    max_bot_hop_depth: { type: 'integer' },
    autonomy_paused: { type: 'boolean' },
    revision: { type: 'integer' },
  },
  required: ['main_companion_id', 'recruit_limit', 'max_bot_hop_depth', 'autonomy_paused', 'revision'],
};

const companionSendMessageResult = {
  type: 'object',
  additionalProperties: true,
  properties: {
    message: ref('CompanionMessage'),
    runs: { type: 'array', items: ref('CompanionRun') },
    // A wake that was refused (paused, over budget, too deep) still leaves the message stored;
    // the skip is reported here instead of failing the send.
    skipped_runs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        properties: { companion_id: uuid, reason: { type: 'string' } },
        required: ['companion_id', 'reason'],
      },
    },
    duplicate: { type: 'boolean' },
    mirrored_message: nullableRef('CompanionMessage'),
    topic_summary: nullableRef('CompanionTopicSummary'),
  },
  required: ['message', 'runs', 'skipped_runs', 'duplicate'],
};

const companionEnsureTopicResult = {
  type: 'object',
  additionalProperties: true,
  properties: {
    topic: ref('CompanionConversation'),
    root_message: ref('CompanionMessage'),
    created: { type: 'boolean' },
  },
  required: ['topic', 'root_message', 'created'],
};

const companionStartTopicResult = {
  type: 'object',
  additionalProperties: true,
  properties: {
    topic: ref('CompanionConversation'),
    root_message: ref('CompanionMessage'),
    runs: { type: 'array', items: ref('CompanionRun') },
    skipped_runs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        properties: { companion_id: uuid, reason: { type: 'string' } },
        required: ['companion_id', 'reason'],
      },
    },
    duplicate: { type: 'boolean' },
  },
  required: ['topic', 'root_message', 'runs', 'skipped_runs', 'duplicate'],
};

const companionAutonomyTickResult = {
  type: 'object',
  additionalProperties: true,
  properties: {
    acted: { type: 'boolean' },
    action: { type: 'string', enum: ['none', 'create_group', 'invite', 'send_message'] },
    reason: nullableString,
    activity: nullableRef('CompanionActivity'),
    conversation: nullableRef('CompanionConversation'),
    message: nullableRef('CompanionMessage'),
  },
  required: ['acted', 'action', 'reason', 'activity', 'conversation', 'message'],
};

// What model3.json declared at import time. Core leaves a section empty when the model does not
// declare it; the schema mirrors that (no invented defaults).
const companionCapabilities = {
  type: 'object',
  additionalProperties: true,
  properties: {
    motions: {
      type: 'object',
      additionalProperties: { type: 'array', items: { type: 'string' } },
    },
    expressions: { type: 'array', items: { type: 'string' } },
    parameters: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        properties: {
          min: { type: 'number' },
          max: { type: 'number' },
          default: { type: 'number' },
        },
        required: ['min', 'max', 'default'],
      },
    },
    hit_areas: { type: 'array', items: { type: 'string' } },
    groups: {
      type: 'object',
      additionalProperties: { type: 'array', items: { type: 'string' } },
    },
  },
  required: ['motions', 'expressions', 'parameters', 'hit_areas', 'groups'],
};

// A user-imported Live2D model. `source_path` is relative to Core's storage root: the Gateway and
// clients never see (or need) an absolute path on the Core host.
const companionAvatar = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    name: { type: 'string' },
    kind: { type: 'string', enum: ['live2d'] },
    source_path: { type: 'string' },
    entry_model_json: nullableString,
    capabilities: ref('CompanionCapabilities'),
    created_at: timestamp,
  },
  required: ['id', 'name', 'kind', 'source_path', 'capabilities', 'created_at'],
};

const companionAvatarImage = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    file_name: { type: 'string' },
    content_type: { type: 'string' },
    size_bytes: { type: 'integer' },
    url: { type: 'string' },
    avatar_value: { type: 'string' },
    created_at: timestamp,
  },
  required: ['id', 'file_name', 'content_type', 'size_bytes', 'url', 'avatar_value', 'created_at'],
};

const companionLive2dSdkStatus = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ready: { type: 'boolean' },
    installed: { type: 'boolean' },
    file_name: nullableString,
    sha256: nullableString,
    size_bytes: { type: 'integer' },
    has_wasm: { type: 'boolean' },
    script_url: nullableString,
    wasm_url: nullableString,
    updated_at: nullableTimestamp,
  },
  required: ['ready', 'installed', 'has_wasm'],
};

const companionSchedule = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    companion_id: uuid,
    title: { type: 'string' },
    prompt: { type: 'string' },
    cron_expression: nullableString,
    run_at: nullableTimestamp,
    next_run_at: nullableTimestamp,
    last_run_at: nullableTimestamp,
    target_conversation_id: nullableUuid,
    one_shot: { type: 'boolean' },
    enabled: { type: 'boolean' },
    status: { type: 'string' },
    revision: { type: 'integer' },
    created_at: timestamp,
    updated_at: timestamp,
  },
  required: ['id', 'companion_id', 'title', 'prompt', 'one_shot', 'enabled', 'status', 'revision'],
};

const companionScheduleTriggerResult = {
  type: 'object',
  additionalProperties: true,
  properties: {
    schedule: ref('CompanionSchedule'),
    run_ids: uuidArray,
    conversation_id: uuid,
  },
  required: ['schedule', 'run_ids', 'conversation_id'],
};

const companionPlan = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    companion_id: uuid,
    title: { type: 'string' },
    summary: nullableString,
    status: { type: 'string', enum: ['active', 'completed', 'paused', 'archived'] },
    steps: { type: 'array', items: { type: 'object', additionalProperties: true } },
    revision: { type: 'integer' },
    created_at: timestamp,
    updated_at: timestamp,
  },
  required: ['id', 'companion_id', 'title', 'status', 'steps', 'revision'],
};

const companionTodo = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: uuid,
    companion_id: uuid,
    title: { type: 'string' },
    note: nullableString,
    priority: { type: 'string', enum: ['low', 'medium', 'high'] },
    status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'cancelled'] },
    due_at: nullableTimestamp,
    plan_id: nullableUuid,
    revision: { type: 'integer' },
    created_at: timestamp,
    updated_at: timestamp,
  },
  required: ['id', 'companion_id', 'title', 'priority', 'status', 'revision'],
};

export const companionOpenApiSchemas = {
  CompanionCapabilities: companionCapabilities,
  CompanionAvatar: companionAvatar,
  CompanionAvatarImage: companionAvatarImage,
  CompanionAvatarList: { type: 'array', items: ref('CompanionAvatar') },
  CompanionLive2dSdkStatus: companionLive2dSdkStatus,
  CompanionSchedule: companionSchedule,
  CompanionScheduleList: { type: 'array', items: ref('CompanionSchedule') },
  CompanionScheduleTriggerResult: companionScheduleTriggerResult,
  CompanionPlan: companionPlan,
  CompanionPlanList: { type: 'array', items: ref('CompanionPlan') },
  CompanionTodo: companionTodo,
  CompanionTodoList: { type: 'array', items: ref('CompanionTodo') },
  CompanionSummary: companionSummary,
  CompanionDetail: companionDetail,
  CompanionAutonomy: companionAutonomy,
  CompanionMemory: companionMemory,
  CompanionSkill: companionSkill,
  CompanionConnection: companionConnection,
  CompanionConnectionOverview: companionConnectionOverview,
  CompanionMember: companionMember,
  CompanionTopicParticipant: companionTopicParticipant,
  CompanionTopicSummary: companionTopicSummary,
  CompanionConversation: companionConversation,
  CompanionMessage: companionMessage,
  CompanionRun: companionRun,
  CompanionActivity: companionActivity,
  CompanionSettings: companionSettings,
  CompanionSendMessageResult: companionSendMessageResult,
  CompanionEnsureTopicResult: companionEnsureTopicResult,
  CompanionStartTopicResult: companionStartTopicResult,
  CompanionAutonomyTickResult: companionAutonomyTickResult,
  CompanionMandate: companionMandate,
  CompanionMandateList: { type: 'array', items: ref('CompanionMandate') },
  CompanionRecruitment: companionRecruitment,
  CompanionRecruitmentList: { type: 'array', items: ref('CompanionRecruitment') },
  CompanionRecruitmentDraftSpec: companionRecruitmentDraftSpec,
  CompanionRecruitmentEvent: companionRecruitmentEvent,
  CompanionRecruitmentEventList: { type: 'array', items: ref('CompanionRecruitmentEvent') },
  CompanionList: { type: 'array', items: ref('CompanionSummary') },
  CompanionMemoryList: { type: 'array', items: ref('CompanionMemory') },
  CompanionSkillList: { type: 'array', items: ref('CompanionSkill') },
  CompanionConnectionList: { type: 'array', items: ref('CompanionConnection') },
  CompanionConnectionOverviewList: { type: 'array', items: ref('CompanionConnectionOverview') },
  CompanionConversationList: { type: 'array', items: ref('CompanionConversation') },
  CompanionMessageList: { type: 'array', items: ref('CompanionMessage') },
  CompanionActivityList: { type: 'array', items: ref('CompanionActivity') },
};
