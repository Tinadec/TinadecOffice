using System.Text.Json;
using System.Text.Json.Serialization;

namespace TinadecCore.Companion.DenvBridge;

public sealed class DenvBridgeOptions
{
    public TimeSpan HeartbeatInterval { get; set; } = TimeSpan.FromSeconds(15);
    public TimeSpan MinReconnectDelay { get; set; } = TimeSpan.FromSeconds(1);
    public TimeSpan MaxReconnectDelay { get; set; } = TimeSpan.FromSeconds(30);
    public TimeSpan DispatchTimeout { get; set; } = TimeSpan.FromMinutes(5);
    public string DefaultGatewayUrl { get; set; } = "http://127.0.0.1:48730";
    public string HostLabel { get; set; } = Environment.MachineName;
    public string ServiceVersion { get; set; } = "0.5.0";
    public bool AutoConnectOnStartup { get; set; } = true;
}

public sealed class DenvBridgeBindingRecord
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public Guid TenantId { get; set; }
    public string NodeId { get; set; } = string.Empty;

    /// <summary>
    /// Reference key inside Core's <see cref="TinadecCore.Persistence.ISecretStore"/>.
    /// The actual bearer token is NEVER stored in plaintext in <c>bindings.json</c>.
    /// </summary>
    public string NodeTokenSecretRef { get; set; } = string.Empty;

    /// <summary>
    /// Legacy plaintext token field accepted ONLY while loading pre-migration <c>bindings.json</c>
    /// files; automatically migrated into <see cref="TinadecCore.Persistence.ISecretStore"/> and
    /// scrubbed to <c>null</c> before persisting.
    /// </summary>
    [JsonPropertyName("node_token")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? LegacyPlaintextNodeToken { get; set; }

    public string ServerUrl { get; set; } = string.Empty;
    public string WsUrl { get; set; } = string.Empty;
    public string SpaceId { get; set; } = string.Empty;
    public string SpaceName { get; set; } = string.Empty;
    public string NodeName { get; set; } = string.Empty;
    public string? LocalDeviceId { get; set; }
    public string? AccountSubject { get; set; }
    public string? ClientAppId { get; set; }
    /// <summary>"lincube_account" when bound via unified Lincube identity, or "pairing_code" for manual/enterprise pairing.</summary>
    public string AuthSource { get; set; } = "pairing_code";
    public string HostLabel { get; set; } = string.Empty;
    public string GatewayUrl { get; set; } = string.Empty;
    public bool Paused { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class DenvBridgeStoreDocument
{
    public List<DenvBridgeBindingRecord> Bindings { get; set; } = [];
    /// <summary>Key = "{bindingId}:{companionId:D}" -> syncEnabled (absent defaults to true).</summary>
    public Dictionary<string, bool> CompanionSyncOverrides { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>Key = "{bindingId}:{denvConversationId}" -> Office CompanionConversationRecord.Id.</summary>
    public Dictionary<string, Guid> ConversationMappings { get; set; } = new(StringComparer.Ordinal);
    /// <summary>Bridged local Partner Group <-> Denv Channel mappings.</summary>
    public List<DenvChannelBridgeRecord> ChannelBridges { get; set; } = [];
    /// <summary>Durable offline outbox queue flushed automatically when the Office-Denv WS reconnects.</summary>
    public List<DenvChannelOutboxMessageRecord> ChannelOutbox { get; set; } = [];
    /// <summary>Key = "{bindingId}:{companionId:D}" -> opt-in Live2D bundle sync metadata.</summary>
    public Dictionary<string, CompanionLive2dSyncRecord> CompanionLive2dSyncs { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}

public sealed class DenvChannelBridgeRecord
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public Guid TenantId { get; set; }
    public string LocalConversationId { get; set; } = string.Empty;
    public string BindingId { get; set; } = string.Empty;
    public string SpaceId { get; set; } = string.Empty;
    public string SpaceName { get; set; } = string.Empty;
    public string DenvChannelId { get; set; } = string.Empty;
    public string DenvChannelName { get; set; } = string.Empty;
    public string HistoryMode { get; set; } = "from_now";
    public string SyncStatus { get; set; } = "live";
    public DateTimeOffset? LastSyncedAt { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class DenvChannelOutboxMessageRecord
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string BridgeId { get; set; } = string.Empty;
    public string BindingId { get; set; } = string.Empty;
    public string LocalConversationId { get; set; } = string.Empty;
    public string DenvChannelId { get; set; } = string.Empty;
    public string? TopicId { get; set; }
    public string Body { get; set; } = string.Empty;
    public string AuthorName { get; set; } = string.Empty;
    public string ClientMessageId { get; set; } = string.Empty;
    public int Attempts { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class CompanionLive2dSyncRecord
{
    public string BindingId { get; set; } = string.Empty;
    public Guid CompanionId { get; set; }
    public string ModelId { get; set; } = string.Empty;
    public bool SyncModelBundle { get; set; }
    public string? BundleUrl { get; set; }
    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class DenvBridgeCredentialException(string message, Exception? inner = null)
    : Exception(message, inner);

// --- REST Request / Response DTOs ---

public sealed record DenvBridgePairRequest(
    string? ServerUrl = null,
    string? Code = null,
    string? NodeName = null,
    string? HostLabel = null,
    string? GatewayUrl = null);

public sealed record DenvBridgeCompanionSyncUpdateRequest(bool SyncEnabled);

public sealed record DenvBridgeDiscoverDto(
    string Service,
    string Version,
    string HostLabel,
    string GatewayUrl,
    int CompanionCount,
    int BindingsCount,
    bool BridgeReady,
    string StoreStatus = "ok",
    string? StoreError = null,
    string? LocalDeviceId = null,
    string? CertificateFingerprint = null);

public sealed record DenvBridgeBindingDto(
    string Id,
    string NodeId,
    string ServerUrl,
    string SpaceId,
    string SpaceName,
    string Status,
    bool Paused,
    string? LastError,
    DateTimeOffset? LastConnectedAt,
    DateTimeOffset? LastHeartbeatAt,
    int SyncedCompanionCount,
    int TotalCompanionCount,
    DateTimeOffset CreatedAt,
    string? LocalDeviceId = null,
    string? AccountSubject = null,
    string? ClientAppId = null,
    string AuthSource = "pairing_code");

public sealed record DenvNetworkDirectoryItemDto(
    string ChannelId,
    string SpaceId,
    string Name,
    string HostMode,
    string ServerUrl,
    bool Online,
    bool IsOwner,
    long CreatedAt,
    bool Connected = false,
    string? BindingId = null);

public sealed record DenvNetworkDirectoryAccountDto(
    string UserId,
    string LogtoSub,
    string ClientId,
    string Handle,
    string DisplayName,
    string Email,
    string? AvatarUrl);

public sealed record DenvNetworkDirectoryDto(
    DenvNetworkDirectoryAccountDto Account,
    string? DeviceId,
    IReadOnlyList<DenvNetworkDirectoryItemDto> Networks);

public sealed record DenvConnectNetworkRequest(
    string? ServerUrl = null,
    string? SpaceId = null,
    string? ChannelId = null,
    string? NodeName = null,
    string? HostLabel = null,
    string? GatewayUrl = null);

public sealed record DenvBridgeCompanionSyncItemDto(
    string BindingId,
    string NodeId,
    string ServerUrl,
    string SpaceId,
    string SpaceName,
    string Status,
    bool SyncEnabled);

public sealed record DenvChannelBridgeCreateRequest(
    string LocalConversationId,
    string BindingId,
    string? SpaceId = null,
    string? ChannelName = null,
    string? HistoryMode = null,
    string? RecentSummaryText = null);

public sealed record DenvChannelBridgeMessageRequest(
    string BridgeId,
    string LocalConversationId,
    string? DenvChannelId = null,
    string? TopicId = null,
    string Body = "",
    string? AuthorName = null,
    string? ClientMessageId = null);

public sealed record DenvChannelBridgeDto(
    string Id,
    string LocalConversationId,
    string BindingId,
    string SpaceId,
    string SpaceName,
    string DenvChannelId,
    string DenvChannelName,
    string HistoryMode,
    string SyncStatus,
    DateTimeOffset? LastSyncedAt,
    DateTimeOffset CreatedAt);

public sealed record CompanionLive2dSyncRequest(
    string BindingId,
    string ModelId,
    bool SyncModelBundle);

public sealed record CompanionLive2dSyncResponse(
    Guid CompanionId,
    string BindingId,
    string ModelId,
    bool Synced,
    string? BundleUrl);

// --- Wire Protocol Envelopes & Payloads ---

internal sealed class DenvWireEnvelope
{
    [JsonPropertyName("type")]
    public string Type { get; set; } = string.Empty;

    [JsonPropertyName("id")]
    public string? Id { get; set; }

    [JsonPropertyName("ts")]
    public long Ts { get; set; }

    [JsonPropertyName("payload")]
    public JsonElement? Payload { get; set; }
}

internal sealed record DenvPairRedeemResponse(
    [property: JsonPropertyName("node_id")] string NodeId,
    [property: JsonPropertyName("node_token")] string NodeToken,
    [property: JsonPropertyName("space_id")] string SpaceId,
    [property: JsonPropertyName("space_name")] string SpaceName,
    [property: JsonPropertyName("ws_url")] string WsUrl,
    [property: JsonPropertyName("heartbeat_interval_ms")] long HeartbeatIntervalMs);

internal sealed record DenvRosterCompanionWire(
    [property: JsonPropertyName("companion_id")] string CompanionId,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("avatar")] string Avatar,
    [property: JsonPropertyName("role_summary")] string RoleSummary,
    [property: JsonPropertyName("capabilities")] IReadOnlyList<string> Capabilities,
    [property: JsonPropertyName("online")] bool Online,
    [property: JsonPropertyName("paused")] bool Paused,
    [property: JsonPropertyName("recruitment_mode")] string RecruitmentMode,
    [property: JsonPropertyName("sync_enabled")] bool SyncEnabled);

internal sealed record DenvWorkSessionCardWire(
    [property: JsonPropertyName("session_id")] string SessionId,
    [property: JsonPropertyName("title")] string? Title,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("summary")] string? Summary,
    [property: JsonPropertyName("payload")] JsonElement? Payload);

internal sealed record DenvRecruitmentCardWire(
    [property: JsonPropertyName("event_id")] string EventId,
    [property: JsonPropertyName("kind")] string Kind,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("actor_companion_id")] string ActorCompanionId,
    [property: JsonPropertyName("target_companion_id")] string? TargetCompanionId,
    [property: JsonPropertyName("target_name")] string TargetName,
    [property: JsonPropertyName("target_avatar")] string? TargetAvatar,
    [property: JsonPropertyName("role_summary")] string? RoleSummary,
    [property: JsonPropertyName("conversation_id")] string? ConversationId,
    [property: JsonPropertyName("topic_id")] string? TopicId,
    [property: JsonPropertyName("can_undo")] bool CanUndo,
    [property: JsonPropertyName("created_at")] string CreatedAt);
