using System.Text.Json;
using System.Text.Json.Serialization;

namespace TinadecCore.Contracts.Dtos;

/// <summary>
/// Device, workspace, and short-lived lease binding used to address a remote <c>IToolProvider</c>
/// (typically a Ring 0/1 <c>TinadecTerminal</c> or peer desktop node).
/// </summary>
public sealed class RemoteToolTargetDto
{
    [JsonPropertyName("target_node_id")]
    public string TargetNodeId { get; init; } = string.Empty;

    [JsonPropertyName("target_device_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TargetDeviceId { get; init; }

    [JsonPropertyName("target_workspace_id")]
    public string TargetWorkspaceId { get; init; } = string.Empty;

    [JsonPropertyName("lease_token")]
    public string LeaseToken { get; init; } = string.Empty;

    [JsonPropertyName("lease_expires_at_unix_ms")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? LeaseExpiresAtUnixMs { get; init; }

    /// <summary>Preferred data-plane hint from <see cref="DenvP2pTransportHints"/>.</summary>
    [JsonPropertyName("preferred_transport")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? PreferredTransport { get; init; }
}

/// <summary>
/// Wire payload for <c>tool.remote_invoke</c>: executes a single governed tool call on a remote node.
/// </summary>
public sealed class RemoteToolInvokeRequestDto
{
    [JsonPropertyName("call_id")]
    public string CallId { get; init; } = string.Empty;

    [JsonPropertyName("lease_token")]
    public string LeaseToken { get; init; } = string.Empty;

    [JsonPropertyName("target_node_id")]
    public string TargetNodeId { get; init; } = string.Empty;

    [JsonPropertyName("target_device_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TargetDeviceId { get; init; }

    [JsonPropertyName("target_workspace_id")]
    public string TargetWorkspaceId { get; init; } = string.Empty;

    [JsonPropertyName("tool_id")]
    public string ToolId { get; init; } = string.Empty;

    [JsonPropertyName("args")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? Args { get; init; }

    [JsonPropertyName("approved")]
    public bool Approved { get; init; }

    [JsonPropertyName("timeout_ms")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? TimeoutMs { get; init; }

    [JsonPropertyName("preferred_transport")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? PreferredTransport { get; init; }

    [JsonPropertyName("execution_context")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ToolExecutionContextDto? ExecutionContext { get; init; }
}

/// <summary>
/// Wire payload for <c>tool.remote_result</c>.
/// </summary>
public sealed class RemoteToolInvokeResultDto
{
    [JsonPropertyName("call_id")]
    public string CallId { get; init; } = string.Empty;

    [JsonPropertyName("ok")]
    public bool Ok { get; init; }

    [JsonPropertyName("result")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? Result { get; init; }

    [JsonPropertyName("preview")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Preview { get; init; }

    [JsonPropertyName("error_code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorCode { get; init; }

    [JsonPropertyName("error_message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorMessage { get; init; }

    [JsonPropertyName("duration_ms")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? DurationMs { get; init; }

    [JsonPropertyName("transport_used")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TransportUsed { get; init; }
}

/// <summary>
/// Unsolicited streaming chunk emitted while a remote tool invocation is in flight.
/// </summary>
public sealed class RemoteToolStreamEventDto
{
    [JsonPropertyName("call_id")]
    public string CallId { get; init; } = string.Empty;

    [JsonPropertyName("event")]
    public string Event { get; init; } = string.Empty;

    [JsonPropertyName("payload")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public JsonElement? Payload { get; init; }

    [JsonPropertyName("timestamp_unix_ms")]
    public long TimestampUnixMs { get; init; }
}

/// <summary>
/// Wire payload for cancelling an in-flight remote tool call.
/// </summary>
public sealed class RemoteToolCancelRequestDto
{
    [JsonPropertyName("call_id")]
    public string CallId { get; init; } = string.Empty;

    [JsonPropertyName("lease_token")]
    public string LeaseToken { get; init; } = string.Empty;

    [JsonPropertyName("target_node_id")]
    public string TargetNodeId { get; init; } = string.Empty;

    [JsonPropertyName("target_device_id")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? TargetDeviceId { get; init; }

    [JsonPropertyName("reason")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Reason { get; init; }
}

public sealed class RemoteToolCancelResultDto
{
    [JsonPropertyName("call_id")]
    public string CallId { get; init; } = string.Empty;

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

public sealed class RemoteToolManifestResultDto
{
    [JsonPropertyName("ok")]
    public bool Ok { get; init; }

    [JsonPropertyName("target_node_id")]
    public string TargetNodeId { get; init; } = string.Empty;

    [JsonPropertyName("target_workspace_id")]
    public string TargetWorkspaceId { get; init; } = string.Empty;

    [JsonPropertyName("manifest")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ToolManifestDto? Manifest { get; init; }

    [JsonPropertyName("error_code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorCode { get; init; }

    [JsonPropertyName("error_message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? ErrorMessage { get; init; }
}
