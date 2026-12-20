using System.Text.Json;
using System.Text.Json.Serialization;

namespace TinadecCore.Contracts.Dtos;

/// <summary>Canonical adapter protocol kinds for local external agent CLIs.</summary>
public static class ExternalAgentAdapterKinds
{
    public const string Acp = "acp";
    public const string CliStdio = "cli_stdio";
}

/// <summary>Well-known external agent identifiers supported by built-in adapters.</summary>
public static class ExternalAgentKnownIds
{
    public const string Antigravity = "antigravity";
    public const string ClaudeCode = "claude_code";
    public const string Codex = "codex";
    public const string OpenCode = "opencode";
    public const string GeminiCli = "gemini_cli";
    public const string Cursor = "cursor";
    public const string Copilot = "copilot";
    public const string AcpPrefix = "acp:";
}

/// <summary>Standard capability tags advertised by external agent adapters.</summary>
public static class ExternalAgentCapabilities
{
    public const string Streaming = "streaming";
    public const string Steer = "steer";
    public const string Cancel = "cancel";
    public const string ToolApproval = "tool_approval";
    public const string SessionResume = "session_resume";
    public const string Worktree = "worktree";
    public const string Multimodal = "multimodal";
}

/// <summary>Canonical event kinds emitted by an external agent session stream.</summary>
public static class ExternalAgentStreamEventKinds
{
    public const string Delta = "delta";
    public const string ToolCall = "tool_call";
    public const string ToolResult = "tool_result";
    public const string Progress = "progress";
    public const string GateRequested = "gate_requested";
    public const string Artifact = "artifact";
    public const string Completed = "completed";
    public const string Error = "error";
    public const string Stderr = "stderr";
}

public sealed class ExternalAgentProbeRequestDto
{
    [JsonPropertyName("workspace_root")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? WorkspaceRoot { get; init; }

    [JsonPropertyName("force_refresh")]
    public bool ForceRefresh { get; init; }

    [JsonPropertyName("adapter_ids")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<string>? AdapterIds { get; init; }
}

/// <summary>
/// Discovery probe result for one locally installed external agent CLI or ACP endpoint.
/// </summary>
public sealed class ExternalAgentProbeResultDto
{
    [JsonPropertyName("agent_id")]
    public string AgentId { get; init; } = string.Empty;

    [JsonPropertyName("adapter_kind")]
    public string AdapterKind { get; init; } = ExternalAgentAdapterKinds.CliStdio;

    [JsonPropertyName("display_name")]
    public string DisplayName { get; init; } = string.Empty;

    [JsonPropertyName("version")]
    public string Version { get; init; } = string.Empty;

    [JsonPropertyName("executable_path")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExecutablePath { get; init; }

    [JsonPropertyName("available")]
    public bool Available { get; init; }

    [JsonPropertyName("capabilities")]
    public IReadOnlyList<string> Capabilities { get; init; } = [];

    [JsonPropertyName("status_reason")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? StatusReason { get; init; }

    [JsonPropertyName("probed_at_unix_ms")]
    public long ProbedAtUnixMs { get; init; }

    [JsonPropertyName("metadata")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, JsonElement>? Metadata { get; init; }
}

public sealed class ExternalAgentSessionStartRequestDto
{
    [JsonPropertyName("local_session_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? LocalSessionId { get; init; }

    [JsonPropertyName("external_session_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExternalSessionId { get; init; }

    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("thread_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ThreadId { get; init; }

    [JsonPropertyName("agent_id")]
    public string AgentId { get; init; } = string.Empty;

    [JsonPropertyName("workspace_root")]
    public string WorkspaceRoot { get; init; } = string.Empty;

    [JsonPropertyName("prompt")]
    public string Prompt { get; init; } = string.Empty;

    [JsonPropertyName("permission_mode")]
    public string PermissionMode { get; init; } = "auto-approve";

    [JsonPropertyName("trust_policy")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public TrustPermissionPolicyDto? TrustPolicy { get; init; }

    [JsonPropertyName("attachments")]
    public IReadOnlyList<DenvSessionAttachmentRefDto> Attachments { get; init; } = [];

    [JsonPropertyName("environment_overrides")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Dictionary<string, string>? EnvironmentOverrides { get; init; }

    [JsonPropertyName("timeout_ms")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? TimeoutMs { get; init; }
}

public sealed class ExternalAgentSessionHandleDto
{
    [JsonPropertyName("agent_id")]
    public string AgentId { get; init; } = string.Empty;

    [JsonPropertyName("adapter_kind")]
    public string AdapterKind { get; init; } = ExternalAgentAdapterKinds.CliStdio;

    [JsonPropertyName("local_session_id")]
    public string LocalSessionId { get; init; } = string.Empty;

    [JsonPropertyName("external_session_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExternalSessionId { get; init; }

    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("status")]
    public string Status { get; init; } = DenvWorkThreadStatuses.Running;

    [JsonPropertyName("started_at_unix_ms")]
    public long StartedAtUnixMs { get; init; }
}

public sealed class ExternalAgentStreamEventDto
{
    [JsonPropertyName("local_session_id")]
    public string LocalSessionId { get; init; } = string.Empty;

    [JsonPropertyName("external_session_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ExternalSessionId { get; init; }

    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("seq")]
    public long Seq { get; init; }

    /// <summary>Wire value from <see cref="ExternalAgentStreamEventKinds"/>.</summary>
    [JsonPropertyName("kind")]
    public string Kind { get; init; } = ExternalAgentStreamEventKinds.Delta;

    [JsonPropertyName("text")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Text { get; init; }

    [JsonPropertyName("payload")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? Payload { get; init; }

    [JsonPropertyName("gate_request")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public DenvInteractionGateRequestDto? GateRequest { get; init; }

    [JsonPropertyName("artifact")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public DenvSessionArtifactDto? Artifact { get; init; }

    [JsonPropertyName("error_code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorCode { get; init; }

    [JsonPropertyName("error_message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorMessage { get; init; }

    [JsonPropertyName("timestamp_unix_ms")]
    public long TimestampUnixMs { get; init; }
}

public sealed class ExternalAgentSteerRequestDto
{
    [JsonPropertyName("local_session_id")]
    public string LocalSessionId { get; init; } = string.Empty;

    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("guidance")]
    public string Guidance { get; init; } = string.Empty;

    [JsonPropertyName("idempotency_key")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? IdempotencyKey { get; init; }
}

public sealed class ExternalAgentSteerResultDto
{
    [JsonPropertyName("accepted")]
    public bool Accepted { get; init; }

    [JsonPropertyName("status")]
    public string Status { get; init; } = DenvWorkThreadStatuses.Running;

    [JsonPropertyName("error_code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorCode { get; init; }

    [JsonPropertyName("error_message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorMessage { get; init; }
}

public sealed class ExternalAgentCancelRequestDto
{
    [JsonPropertyName("local_session_id")]
    public string LocalSessionId { get; init; } = string.Empty;

    [JsonPropertyName("dispatch_id")]
    public string DispatchId { get; init; } = string.Empty;

    [JsonPropertyName("reason")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Reason { get; init; }
}

public sealed class ExternalAgentCancelResultDto
{
    [JsonPropertyName("cancelled")]
    public bool Cancelled { get; init; }

    [JsonPropertyName("status")]
    public string Status { get; init; } = "cancelled";

    [JsonPropertyName("error_code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorCode { get; init; }

    [JsonPropertyName("error_message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorMessage { get; init; }
}

public sealed class ExternalAgentGateDecisionRequestDto
{
    [JsonPropertyName("local_session_id")]
    public string LocalSessionId { get; init; } = string.Empty;

    [JsonPropertyName("gate_id")]
    public string GateId { get; init; } = string.Empty;

    [JsonPropertyName("nonce")]
    public string Nonce { get; init; } = string.Empty;

    [JsonPropertyName("decision")]
    public string Decision { get; init; } = DenvInteractionGateDecisions.Approved;

    [JsonPropertyName("decision_payload")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? DecisionPayload { get; init; }
}
