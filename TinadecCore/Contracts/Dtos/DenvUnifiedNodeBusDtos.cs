using System.Text.Json;
using System.Text.Json.Serialization;

namespace TinadecCore.Contracts.Dtos;

/// <summary>
/// Canonical wire frame types for the Unified Node Bus (02-unified-node-bus-contract).
/// Shared across TinadecOffice, TinadecTerminal, and TinadecDenv.
/// </summary>
public static class DenvNodeBusFrameTypes
{
    public const string NodeManifestSync = "node.manifest_sync";
    public const string SessionDispatch = "session.dispatch";
    public const string SessionSteer = "session.steer";
    public const string SessionCancel = "session.cancel";
    public const string SessionArchive = "session.archive";
    public const string SessionDelta = "session.delta";
    public const string SessionProgress = "session.progress";
    public const string ChatToolEvent = "chat.tool_event";
    public const string SessionArtifact = "session.artifact";
    public const string SessionComplete = "session.complete";
    public const string SessionError = "session.error";
    public const string InteractionGateRequested = "interaction.gate_requested";
    public const string InteractionGateDecided = "interaction.gate_decided";
    public const string InteractionGateResult = "interaction.gate_result";
    public const string ToolRemoteInvoke = "tool.remote_invoke";
    public const string ToolRemoteResult = "tool.remote_result";
    public const string ToolRemoteCancel = "tool.remote_cancel";
    public const string P2pOffer = "p2p.offer";
    public const string P2pAnswer = "p2p.answer";
    public const string P2pIce = "p2p.ice";
}

/// <summary>Node capability ring on the Unified Node Bus.</summary>
public enum DenvNodeRing
{
    /// <summary>Ring 0: minimal headless tool/external-CLI bridge with zero LLM key.</summary>
    Hand = 0,

    /// <summary>Ring 1: headless terminal brain with TinadecCore / TUI / ProviderProxy.</summary>
    Brain = 1,

    /// <summary>Ring 2: full desktop workbench (TinadecOffice).</summary>
    Office = 2,
}

/// <summary>Canonical wire values for <see cref="DenvNodeRing"/>.</summary>
public static class DenvNodeRings
{
    public const string Hand = "hand";
    public const string Brain = "brain";
    public const string Office = "office";

    public static string ToWire(DenvNodeRing ring) => ring switch
    {
        DenvNodeRing.Hand => Hand,
        DenvNodeRing.Brain => Brain,
        DenvNodeRing.Office => Office,
        _ => Office,
    };

    public static bool TryParse(string? value, out DenvNodeRing ring)
    {
        switch (value?.Trim().ToLowerInvariant())
        {
            case Hand:
                ring = DenvNodeRing.Hand;
                return true;
            case Brain:
                ring = DenvNodeRing.Brain;
                return true;
            case Office:
                ring = DenvNodeRing.Office;
                return true;
            default:
                ring = DenvNodeRing.Office;
                return false;
        }
    }
}

/// <summary>Executor kind selected when dispatching a Denv work session.</summary>
public enum DenvWorkExecutorKind
{
    /// <summary>Native TinadecCore DmaEA formal mode execution.</summary>
    TinadecMode = 0,

    /// <summary>Local external agent CLI execution via <c>IExternalAgentAdapter</c>.</summary>
    ExternalCli = 1,
}

/// <summary>Canonical wire values for <see cref="DenvWorkExecutorKind"/>.</summary>
public static class DenvWorkExecutorKinds
{
    public const string TinadecMode = "tinadec_mode";
    public const string ExternalCli = "external_cli";

    public static string ToWire(DenvWorkExecutorKind kind) => kind switch
    {
        DenvWorkExecutorKind.ExternalCli => ExternalCli,
        _ => TinadecMode,
    };

    public static bool TryParse(string? value, out DenvWorkExecutorKind kind)
    {
        switch (value?.Trim().ToLowerInvariant())
        {
            case TinadecMode:
                kind = DenvWorkExecutorKind.TinadecMode;
                return true;
            case ExternalCli:
                kind = DenvWorkExecutorKind.ExternalCli;
                return true;
            default:
                kind = DenvWorkExecutorKind.TinadecMode;
                return false;
        }
    }
}

/// <summary>Canonical status values for a Denv collapsible work thread.</summary>
public static class DenvWorkThreadStatuses
{
    public const string Active = "active";
    public const string Running = "running";
    public const string AwaitingGate = "awaiting_gate";
    public const string Completed = "completed";
    public const string Failed = "failed";
}

/// <summary>Canonical progress payload kinds for <c>session.progress</c>.</summary>
public static class DenvSessionProgressKinds
{
    public const string TaskGraph = "task_graph";
    public const string WorkerAssigned = "worker_assigned";
    public const string PlanUpdated = "plan_updated";
}

/// <summary>Canonical artifact kinds for <c>session.artifact</c>.</summary>
public static class DenvSessionArtifactKinds
{
    public const string Diff = "diff";
    public const string File = "file";
    public const string Image = "image";
    public const string PullRequest = "pr";
    public const string CanvasRef = "canvas_ref";
}

/// <summary>Unified interaction gate kinds across tool approval, diffs, plans, specs, supervision, browser handoff, and agent questions.</summary>
public enum DenvInteractionGateKind
{
    ToolApproval = 0,
    DiffApproval = 1,
    PlanConfirm = 2,
    SpecConfirm = 3,
    SupervisionReview = 4,
    BrowserHandoff = 5,
    AgentQuestion = 6,
}

/// <summary>Canonical wire values for <see cref="DenvInteractionGateKind"/>.</summary>
public static class DenvInteractionGateKinds
{
    public const string ToolApproval = "tool_approval";
    public const string DiffApproval = "diff_approval";
    public const string PlanConfirm = "plan_confirm";
    public const string SpecConfirm = "spec_confirm";
    public const string SupervisionReview = "supervision_review";
    public const string BrowserHandoff = "browser_handoff";
    public const string AgentQuestion = "agent_question";

    public static string ToWire(DenvInteractionGateKind kind) => kind switch
    {
        DenvInteractionGateKind.ToolApproval => ToolApproval,
        DenvInteractionGateKind.DiffApproval => DiffApproval,
        DenvInteractionGateKind.PlanConfirm => PlanConfirm,
        DenvInteractionGateKind.SpecConfirm => SpecConfirm,
        DenvInteractionGateKind.SupervisionReview => SupervisionReview,
        DenvInteractionGateKind.BrowserHandoff => BrowserHandoff,
        DenvInteractionGateKind.AgentQuestion => AgentQuestion,
        _ => ToolApproval,
    };

    public static bool TryParse(string? value, out DenvInteractionGateKind kind)
    {
        switch (value?.Trim().ToLowerInvariant())
        {
            case ToolApproval:
                kind = DenvInteractionGateKind.ToolApproval;
                return true;
            case DiffApproval:
                kind = DenvInteractionGateKind.DiffApproval;
                return true;
            case PlanConfirm:
                kind = DenvInteractionGateKind.PlanConfirm;
                return true;
            case SpecConfirm:
                kind = DenvInteractionGateKind.SpecConfirm;
                return true;
            case SupervisionReview:
                kind = DenvInteractionGateKind.SupervisionReview;
                return true;
            case BrowserHandoff:
                kind = DenvInteractionGateKind.BrowserHandoff;
                return true;
            case AgentQuestion:
                kind = DenvInteractionGateKind.AgentQuestion;
                return true;
            default:
                kind = DenvInteractionGateKind.ToolApproval;
                return false;
        }
    }
}

/// <summary>Canonical decision states for a unified interaction gate.</summary>
public enum DenvInteractionGateDecisionKind
{
    Pending = 0,
    Approved = 1,
    Rejected = 2,
    Answered = 3,
    Expired = 4,
}

/// <summary>Canonical wire values for <see cref="DenvInteractionGateDecisionKind"/>.</summary>
public static class DenvInteractionGateDecisions
{
    public const string Pending = "pending";
    public const string Approved = "approved";
    public const string Rejected = "rejected";
    public const string Answered = "answered";
    public const string Expired = "expired";

    public static string ToWire(DenvInteractionGateDecisionKind decision) => decision switch
    {
        DenvInteractionGateDecisionKind.Pending => Pending,
        DenvInteractionGateDecisionKind.Approved => Approved,
        DenvInteractionGateDecisionKind.Rejected => Rejected,
        DenvInteractionGateDecisionKind.Answered => Answered,
        DenvInteractionGateDecisionKind.Expired => Expired,
        _ => Pending,
    };

    public static bool TryParse(string? value, out DenvInteractionGateDecisionKind decision)
    {
        switch (value?.Trim().ToLowerInvariant())
        {
            case Pending:
                decision = DenvInteractionGateDecisionKind.Pending;
                return true;
            case Approved:
                decision = DenvInteractionGateDecisionKind.Approved;
                return true;
            case Rejected:
                decision = DenvInteractionGateDecisionKind.Rejected;
                return true;
            case Answered:
                decision = DenvInteractionGateDecisionKind.Answered;
                return true;
            case Expired:
                decision = DenvInteractionGateDecisionKind.Expired;
                return true;
            default:
                decision = DenvInteractionGateDecisionKind.Pending;
                return false;
        }
    }
}

/// <summary>Preferred data-plane transport hints ranked <c>lan &gt; tailscale &gt; ice &gt; relay</c>.</summary>
public static class DenvP2pTransportHints
{
    public const string Lan = "lan";
    public const string Tailscale = "tailscale";
    public const string Ice = "ice";
    public const string Relay = "relay";
}

// --- Node Hardware / Environment Probe & Catalog DTOs ---

public sealed class DenvNodeGpuProbeDto
{
    [JsonPropertyName("name")]
    public string Name { get; init; } = string.Empty;

    [JsonPropertyName("vendor")]
    public string Vendor { get; init; } = string.Empty;

    [JsonPropertyName("vram_mb")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? VramMb { get; init; }
}

public sealed class DenvNodeToolchainProbeDto
{
    [JsonPropertyName("name")]
    public string Name { get; init; } = string.Empty;

    [JsonPropertyName("version")]
    public string Version { get; init; } = string.Empty;

    [JsonPropertyName("available")]
    public bool Available { get; init; } = true;
}

public sealed class DenvNodeProbeDto
{
    [JsonPropertyName("os")]
    public string Os { get; init; } = string.Empty;

    [JsonPropertyName("arch")]
    public string Arch { get; init; } = string.Empty;

    [JsonPropertyName("hostname")]
    public string Hostname { get; init; } = string.Empty;

    [JsonPropertyName("cpu_model")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? CpuModel { get; init; }

    [JsonPropertyName("cpu_cores")]
    public int CpuCores { get; init; }

    [JsonPropertyName("memory_mb")]
    public long MemoryMb { get; init; }

    [JsonPropertyName("gpus")]
    public IReadOnlyList<DenvNodeGpuProbeDto> Gpus { get; init; } = [];

    [JsonPropertyName("toolchains")]
    public IReadOnlyList<DenvNodeToolchainProbeDto> Toolchains { get; init; } = [];

    [JsonPropertyName("probed_at_unix_ms")]
    public long ProbedAtUnixMs { get; init; }

    [JsonPropertyName("extra")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, JsonElement>? Extra { get; init; }
}

public sealed class DenvNodeWorkspaceDto
{
    [JsonPropertyName("node_id")]
    public string NodeId { get; init; } = string.Empty;

    [JsonPropertyName("project_id")]
    public string ProjectId { get; init; } = string.Empty;

    [JsonPropertyName("space_id")]
    public string SpaceId { get; init; } = string.Empty;

    [JsonPropertyName("name")]
    public string Name { get; init; } = string.Empty;

    [JsonPropertyName("root_summary")]
    public string RootSummary { get; init; } = string.Empty;

    [JsonPropertyName("sync_enabled")]
    public bool SyncEnabled { get; init; } = true;

    [JsonPropertyName("updated_at")]
    public long UpdatedAt { get; init; }
}

public sealed class DenvNodeModeDto
{
    [JsonPropertyName("node_id")]
    public string NodeId { get; init; } = string.Empty;

    [JsonPropertyName("mode_version_id")]
    public string ModeVersionId { get; init; } = string.Empty;

    [JsonPropertyName("space_id")]
    public string SpaceId { get; init; } = string.Empty;

    [JsonPropertyName("slug")]
    public string Slug { get; init; } = string.Empty;

    [JsonPropertyName("display_name")]
    public string DisplayName { get; init; } = string.Empty;

    [JsonPropertyName("runtime_policy")]
    public string RuntimePolicy { get; init; } = string.Empty;

    [JsonPropertyName("capabilities")]
    public IReadOnlyList<string> Capabilities { get; init; } = [];

    [JsonPropertyName("updated_at")]
    public long UpdatedAt { get; init; }
}

public sealed class DenvNodeExternalAgentDto
{
    [JsonPropertyName("node_id")]
    public string NodeId { get; init; } = string.Empty;

    /// <summary>Canonical agent id such as <c>claude_code</c>, <c>codex</c>, <c>opencode</c>, or <c>acp:&lt;name&gt;</c>.</summary>
    [JsonPropertyName("agent_id")]
    public string AgentId { get; init; } = string.Empty;

    [JsonPropertyName("space_id")]
    public string SpaceId { get; init; } = string.Empty;

    /// <summary>Adapter kind: <c>acp</c> or <c>cli_stdio</c>.</summary>
    [JsonPropertyName("adapter_kind")]
    public string AdapterKind { get; init; } = "cli_stdio";

    [JsonPropertyName("display_name")]
    public string DisplayName { get; init; } = string.Empty;

    [JsonPropertyName("version")]
    public string Version { get; init; } = string.Empty;

    [JsonPropertyName("capabilities")]
    public IReadOnlyList<string> Capabilities { get; init; } = [];

    [JsonPropertyName("available")]
    public bool Available { get; init; } = true;

    [JsonPropertyName("updated_at")]
    public long UpdatedAt { get; init; }
}

public sealed class DenvNodeCompanionDto
{
    [JsonPropertyName("companion_id")]
    public string CompanionId { get; init; } = string.Empty;

    [JsonPropertyName("name")]
    public string Name { get; init; } = string.Empty;

    [JsonPropertyName("avatar")]
    public string Avatar { get; init; } = string.Empty;

    [JsonPropertyName("role_summary")]
    public string RoleSummary { get; init; } = string.Empty;

    [JsonPropertyName("capabilities")]
    public IReadOnlyList<string> Capabilities { get; init; } = [];

    [JsonPropertyName("online")]
    public bool Online { get; init; } = true;

    [JsonPropertyName("paused")]
    public bool Paused { get; init; }

    [JsonPropertyName("recruitment_mode")]
    public string RecruitmentMode { get; init; } = string.Empty;

    [JsonPropertyName("sync_enabled")]
    public bool SyncEnabled { get; init; } = true;
}

public sealed class DenvNodeHandToolDto
{
    [JsonPropertyName("tool_id")]
    public string ToolId { get; init; } = string.Empty;

    [JsonPropertyName("description")]
    public string Description { get; init; } = string.Empty;

    [JsonPropertyName("risk")]
    public string Risk { get; init; } = "low";

    [JsonPropertyName("mutates_workspace")]
    public bool MutatesWorkspace { get; init; }

    [JsonPropertyName("requires_approval")]
    public bool RequiresApproval { get; init; }
}

public sealed class DenvProviderProxyStatusDto
{
    [JsonPropertyName("enabled")]
    public bool Enabled { get; init; }

    [JsonPropertyName("primary_node_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? PrimaryNodeId { get; init; }

    [JsonPropertyName("available_profiles")]
    public IReadOnlyList<string> AvailableProfiles { get; init; } = [];

    [JsonPropertyName("requires_local_key")]
    public bool RequiresLocalKey { get; init; }

    [JsonPropertyName("endpoint_hint")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? EndpointHint { get; init; }
}

/// <summary>
/// Full capability snapshot published over <c>node.manifest_sync</c>.
/// </summary>
public sealed class DenvNodeManifestSnapshotDto
{
    [JsonPropertyName("node_id")]
    public string NodeId { get; init; } = string.Empty;

    /// <summary>Wire value from <see cref="DenvNodeRings"/> (<c>hand</c> | <c>brain</c> | <c>office</c>).</summary>
    [JsonPropertyName("ring")]
    public string Ring { get; init; } = DenvNodeRings.Office;

    [JsonPropertyName("probe")]
    public DenvNodeProbeDto Probe { get; init; } = new();

    [JsonPropertyName("tools_hand")]
    public IReadOnlyList<DenvNodeHandToolDto> ToolsHand { get; init; } = [];

    [JsonPropertyName("workspaces")]
    public IReadOnlyList<DenvNodeWorkspaceDto> Workspaces { get; init; } = [];

    [JsonPropertyName("modes")]
    public IReadOnlyList<DenvNodeModeDto> Modes { get; init; } = [];

    [JsonPropertyName("external_agents")]
    public IReadOnlyList<DenvNodeExternalAgentDto> ExternalAgents { get; init; } = [];

    [JsonPropertyName("companions")]
    public IReadOnlyList<DenvNodeCompanionDto> Companions { get; init; } = [];

    [JsonPropertyName("provider_proxy")]
    public DenvProviderProxyStatusDto ProviderProxy { get; init; } = new();

    [JsonPropertyName("updated_at")]
    public long UpdatedAt { get; init; }
}

public sealed class DenvNodeCatalogChangeEventDto
{
    [JsonPropertyName("change_kind")]
    public string ChangeKind { get; init; } = "manifest_updated";

    [JsonPropertyName("manifest")]
    public DenvNodeManifestSnapshotDto Manifest { get; init; } = new();

    [JsonPropertyName("changed_at_unix_ms")]
    public long ChangedAtUnixMs { get; init; }
}

// --- Work Thread & Session Dispatch / Steer / Cancel / Archive DTOs ---

public sealed class DenvWorkThreadSummaryDto
{
    [JsonPropertyName("thread_id")]
    public string ThreadId { get; init; } = string.Empty;

    [JsonPropertyName("space_id")]
    public string SpaceId { get; init; } = string.Empty;

    [JsonPropertyName("parent_conversation_id")]
    public string ParentConversationId { get; init; } = string.Empty;

    [JsonPropertyName("root_message_id")]
    public string RootMessageId { get; init; } = string.Empty;

    [JsonPropertyName("title")]
    public string Title { get; init; } = string.Empty;

    [JsonPropertyName("node_id")]
    public string NodeId { get; init; } = string.Empty;

    [JsonPropertyName("project_id")]
    public string ProjectId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    [JsonPropertyName("executor_kind")]
    public string ExecutorKind { get; init; } = DenvWorkExecutorKinds.TinadecMode;

    [JsonPropertyName("mode_version_id")]
    public string ModeVersionId { get; init; } = string.Empty;

    [JsonPropertyName("mode_slug")]
    public string ModeSlug { get; init; } = string.Empty;

    [JsonPropertyName("external_agent_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExternalAgentId { get; init; }

    [JsonPropertyName("actor_companion_id")]
    public string ActorCompanionId { get; init; } = string.Empty;

    [JsonPropertyName("status")]
    public string Status { get; init; } = DenvWorkThreadStatuses.Active;

    [JsonPropertyName("archived")]
    public bool Archived { get; init; }

    [JsonPropertyName("archived_at")]
    public long ArchivedAt { get; init; }

    [JsonPropertyName("created_by_user_id")]
    public string CreatedByUserId { get; init; } = string.Empty;

    [JsonPropertyName("created_at")]
    public long CreatedAt { get; init; }

    [JsonPropertyName("updated_at")]
    public long UpdatedAt { get; init; }
}

public sealed class DenvSessionAttachmentRefDto
{
    [JsonPropertyName("attachment_id")]
    public string AttachmentId { get; init; } = string.Empty;

    [JsonPropertyName("name")]
    public string Name { get; init; } = string.Empty;

    [JsonPropertyName("mime_type")]
    public string MimeType { get; init; } = "application/octet-stream";

    [JsonPropertyName("uri_or_blob_id")]
    public string UriOrBlobId { get; init; } = string.Empty;

    [JsonPropertyName("size_bytes")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? SizeBytes { get; init; }

    [JsonPropertyName("sha256_hex")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Sha256Hex { get; init; }
}

public sealed class DenvWorkSessionDispatchRequestDto
{
    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("thread_id")]
    public string ThreadId { get; init; } = string.Empty;

    [JsonPropertyName("conversation_id")]
    public string ConversationId { get; init; } = string.Empty;

    [JsonPropertyName("space_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SpaceId { get; init; }

    [JsonPropertyName("project_id")]
    public string ProjectId { get; init; } = string.Empty;

    /// <summary>Wire value from <see cref="DenvWorkExecutorKinds"/> (<c>tinadec_mode</c> | <c>external_cli</c>).</summary>
    [JsonPropertyName("executor_kind")]
    public string ExecutorKind { get; init; } = DenvWorkExecutorKinds.TinadecMode;

    [JsonPropertyName("mode_version_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ModeVersionId { get; init; }

    [JsonPropertyName("mode_slug")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ModeSlug { get; init; }

    [JsonPropertyName("external_agent_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExternalAgentId { get; init; }

    [JsonPropertyName("office_session_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? OfficeSessionId { get; init; }

    [JsonPropertyName("actor_companion_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ActorCompanionId { get; init; }

    [JsonPropertyName("permission_mode")]
    public string PermissionMode { get; init; } = "auto-approve";

    [JsonPropertyName("trust_policy")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public TrustPermissionPolicyDto? TrustPolicy { get; init; }

    [JsonPropertyName("worktree")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? Worktree { get; init; }

    [JsonPropertyName("text")]
    public string Text { get; init; } = string.Empty;

    [JsonPropertyName("attachments")]
    public IReadOnlyList<DenvSessionAttachmentRefDto> Attachments { get; init; } = [];

    [JsonPropertyName("sender_user_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SenderUserId { get; init; }

    [JsonPropertyName("sender_principal_kind")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SenderPrincipalKind { get; init; }

    [JsonPropertyName("idempotency_key")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? IdempotencyKey { get; init; }
}

public sealed class DenvWorkSessionDispatchResultDto
{
    [JsonPropertyName("accepted")]
    public bool Accepted { get; init; }

    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("thread_id")]
    public string ThreadId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    [JsonPropertyName("run_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? RunId { get; init; }

    [JsonPropertyName("executor_kind")]
    public string ExecutorKind { get; init; } = DenvWorkExecutorKinds.TinadecMode;

    [JsonPropertyName("status")]
    public string Status { get; init; } = DenvWorkThreadStatuses.Running;

    [JsonPropertyName("error_code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorCode { get; init; }

    [JsonPropertyName("error_message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorMessage { get; init; }
}

public sealed class DenvWorkSessionSteerRequestDto
{
    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("thread_id")]
    public string ThreadId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    [JsonPropertyName("guidance")]
    public string Guidance { get; init; } = string.Empty;

    [JsonPropertyName("sender_user_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SenderUserId { get; init; }

    [JsonPropertyName("idempotency_key")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? IdempotencyKey { get; init; }
}

public sealed class DenvWorkSessionSteerResultDto
{
    [JsonPropertyName("accepted")]
    public bool Accepted { get; init; }

    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    [JsonPropertyName("status")]
    public string Status { get; init; } = DenvWorkThreadStatuses.Running;

    [JsonPropertyName("error_code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorCode { get; init; }

    [JsonPropertyName("error_message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorMessage { get; init; }
}

public sealed class DenvWorkSessionCancelRequestDto
{
    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("thread_id")]
    public string ThreadId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    [JsonPropertyName("reason")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Reason { get; init; }

    [JsonPropertyName("sender_user_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SenderUserId { get; init; }
}

public sealed class DenvWorkSessionCancelResultDto
{
    [JsonPropertyName("cancelled")]
    public bool Cancelled { get; init; }

    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    [JsonPropertyName("status")]
    public string Status { get; init; } = "cancelled";

    [JsonPropertyName("error_code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorCode { get; init; }

    [JsonPropertyName("error_message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorMessage { get; init; }
}

public sealed class DenvWorkSessionArchiveRequestDto
{
    [JsonPropertyName("thread_id")]
    public string ThreadId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    [JsonPropertyName("archived")]
    public bool Archived { get; init; } = true;

    [JsonPropertyName("archived_at")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? ArchivedAt { get; init; }
}

public sealed class DenvWorkSessionArchiveResultDto
{
    [JsonPropertyName("updated")]
    public bool Updated { get; init; }

    [JsonPropertyName("thread_id")]
    public string ThreadId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    [JsonPropertyName("archived")]
    public bool Archived { get; init; }

    [JsonPropertyName("archived_at")]
    public long ArchivedAt { get; init; }

    [JsonPropertyName("error_code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorCode { get; init; }

    [JsonPropertyName("error_message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorMessage { get; init; }
}

public sealed class DenvWorkSessionStreamRequestDto
{
    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("thread_id")]
    public string ThreadId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    [JsonPropertyName("after_seq")]
    public long AfterSeq { get; init; }
}

// --- Session Stream Events & Artifacts ---

public sealed class DenvSessionArtifactDto
{
    [JsonPropertyName("artifact_id")]
    public string ArtifactId { get; init; } = string.Empty;

    /// <summary>Wire value from <see cref="DenvSessionArtifactKinds"/> (<c>diff</c> | <c>file</c> | <c>image</c> | <c>pr</c> | <c>canvas_ref</c>).</summary>
    [JsonPropertyName("kind")]
    public string Kind { get; init; } = DenvSessionArtifactKinds.File;

    [JsonPropertyName("title")]
    public string Title { get; init; } = string.Empty;

    [JsonPropertyName("uri_or_blob_id")]
    public string UriOrBlobId { get; init; } = string.Empty;

    [JsonPropertyName("meta")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? Meta { get; init; }
}

/// <summary>
/// Unified session stream event projected across <c>session.delta</c>, <c>session.progress</c>,
/// <c>chat.tool_event</c>, <c>session.artifact</c>, <c>session.complete</c>, <c>session.error</c>,
/// and <c>interaction.gate_requested</c>/<c>interaction.gate_result</c>.
/// </summary>
public sealed class DenvWorkSessionStreamEventDto
{
    /// <summary>Wire frame type from <see cref="DenvNodeBusFrameTypes"/>.</summary>
    [JsonPropertyName("type")]
    public string EventType { get; init; } = DenvNodeBusFrameTypes.SessionDelta;

    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("thread_id")]
    public string ThreadId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    [JsonPropertyName("run_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? RunId { get; init; }

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    [JsonPropertyName("delta")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Delta { get; init; }

    /// <summary>Populated on <c>session.progress</c> (<c>task_graph</c> | <c>worker_assigned</c> | <c>plan_updated</c>).</summary>
    [JsonPropertyName("kind")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Kind { get; init; }

    [JsonPropertyName("payload")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? Payload { get; init; }

    [JsonPropertyName("artifact")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public DenvSessionArtifactDto? Artifact { get; init; }

    [JsonPropertyName("artifacts")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<DenvSessionArtifactDto>? Artifacts { get; init; }

    [JsonPropertyName("summary")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Summary { get; init; }

    [JsonPropertyName("session_ref")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SessionRef { get; init; }

    [JsonPropertyName("gate_request")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public DenvInteractionGateRequestDto? GateRequest { get; init; }

    [JsonPropertyName("gate_result")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public DenvInteractionGateResultDto? GateResult { get; init; }

    [JsonPropertyName("code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Code { get; init; }

    [JsonPropertyName("message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Message { get; init; }

    [JsonPropertyName("timestamp_unix_ms")]
    public long TimestampUnixMs { get; init; }
}

// --- Unified InteractionGate DTOs (TOCTOU-resistant nonce + idempotency_key) ---

public sealed class DenvInteractionGateRequestDto
{
    [JsonPropertyName("gate_id")]
    public string GateId { get; init; } = string.Empty;

    [JsonPropertyName("space_id")]
    public string SpaceId { get; init; } = string.Empty;

    [JsonPropertyName("conversation_id")]
    public string ConversationId { get; init; } = string.Empty;

    [JsonPropertyName("thread_id")]
    public string ThreadId { get; init; } = string.Empty;

    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("node_id")]
    public string NodeId { get; init; } = string.Empty;

    [JsonPropertyName("office_session_id")]
    public string OfficeSessionId { get; init; } = string.Empty;

    /// <summary>Wire value from <see cref="DenvInteractionGateKinds"/>.</summary>
    [JsonPropertyName("gate_kind")]
    public string GateKind { get; init; } = DenvInteractionGateKinds.ToolApproval;

    [JsonPropertyName("title")]
    public string Title { get; init; } = string.Empty;

    [JsonPropertyName("summary")]
    public string Summary { get; init; } = string.Empty;

    [JsonPropertyName("payload")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? Payload { get; init; }

    /// <summary>Single-use anti-TOCTOU challenge nonce bound to this gate request.</summary>
    [JsonPropertyName("nonce")]
    public string Nonce { get; init; } = string.Empty;

    [JsonPropertyName("expires_at")]
    public long ExpiresAt { get; init; }

    [JsonPropertyName("created_at")]
    public long CreatedAt { get; init; }
}

public sealed class DenvInteractionGateDecisionDto
{
    [JsonPropertyName("gate_id")]
    public string GateId { get; init; } = string.Empty;

    [JsonPropertyName("nonce")]
    public string Nonce { get; init; } = string.Empty;

    /// <summary>Wire value from <see cref="DenvInteractionGateDecisions"/>.</summary>
    [JsonPropertyName("decision")]
    public string Decision { get; init; } = DenvInteractionGateDecisions.Approved;

    [JsonPropertyName("decision_payload")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? DecisionPayload { get; init; }

    [JsonPropertyName("decided_by_user_id")]
    public string DecidedByUserId { get; init; } = string.Empty;

    [JsonPropertyName("idempotency_key")]
    public string IdempotencyKey { get; init; } = string.Empty;

    [JsonPropertyName("decided_at")]
    public long DecidedAt { get; init; }
}

public sealed class DenvInteractionGateResultDto
{
    [JsonPropertyName("gate_id")]
    public string GateId { get; init; } = string.Empty;

    [JsonPropertyName("accepted")]
    public bool Accepted { get; init; }

    [JsonPropertyName("decision")]
    public string Decision { get; init; } = DenvInteractionGateDecisions.Pending;

    [JsonPropertyName("resumed_run_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ResumedRunId { get; init; }

    [JsonPropertyName("code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Code { get; init; }

    [JsonPropertyName("message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Message { get; init; }
}

// --- P2P Data-Plane Signaling DTO ---

public sealed class DenvP2pSignalDto
{
    [JsonPropertyName("session_id")]
    public string SessionId { get; init; } = string.Empty;

    [JsonPropertyName("target_node_id")]
    public string TargetNodeId { get; init; } = string.Empty;

    /// <summary>Wire value from <see cref="DenvP2pTransportHints"/> (<c>lan</c> | <c>tailscale</c> | <c>ice</c> | <c>relay</c>).</summary>
    [JsonPropertyName("transport_hint")]
    public string TransportHint { get; init; } = DenvP2pTransportHints.Lan;

    [JsonPropertyName("ticket")]
    public string Ticket { get; init; } = string.Empty;

    [JsonPropertyName("sdp_or_endpoint")]
    public string SdpOrEndpoint { get; init; } = string.Empty;
}
