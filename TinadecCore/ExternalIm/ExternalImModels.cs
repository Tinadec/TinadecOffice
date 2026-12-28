using TinadecCore.Abstractions.Ports;

namespace TinadecCore.ExternalIm;

public static class ExternalImPlatforms
{
    public const string Feishu = "feishu";
    public const string WeCom = "wecom";
    public const string DingTalk = "dingtalk";
    public const string Qq = "qq";
    public const string Weixin = "weixin";
    public const string Telegram = "telegram";
    public const string Discord = "discord";
    public const string Slack = "slack";

    public static readonly IReadOnlyList<ExternalImPlatformDescriptor> All =
    [
        new(Feishu, "飞书 / Lark", "long_conn_pbbp2", ["app_id", "app_secret"], false, "出站长连接，无需公网域名。"),
        new(WeCom, "企业微信 (WeCom)", "openws", ["bot_id", "bot_secret"], false, "智能机器人 openws 出站长连接。"),
        new(DingTalk, "钉钉 (DingTalk)", "stream_ws", ["client_id", "client_secret"], false, "Stream 模式出站长连接。"),
        new(Qq, "QQ 官方机器人", "gateway_ws", ["app_id", "client_secret"], false, "QQ 开放平台 WSS Gateway。"),
        new(Weixin, "个人微信 (iLink 扫码)", "ilink_qr_poll", [], true, "仅限本机直连，绝不上传至云端。"),
        new(Telegram, "Telegram", "long_poll", ["bot_token"], false, "getUpdates 长轮询 + 审批按钮。"),
        new(Discord, "Discord", "gateway_ws", ["bot_token"], false, "Gateway WS v10 + 交互按钮。"),
        new(Slack, "Slack", "socket_mode", ["app_token", "bot_token"], false, "Socket Mode WS + Block Kit。"),
    ];

    public static bool IsSupported(string? platform) =>
        !string.IsNullOrWhiteSpace(platform) &&
        All.Any(p => string.Equals(p.Id, platform.Trim(), StringComparison.OrdinalIgnoreCase));
}

public sealed record ExternalImPlatformDescriptor(
    string Id,
    string DisplayName,
    string TransportMode,
    IReadOnlyList<string> RequiredSecretFields,
    bool SupportsQrLogin,
    string Description);

public sealed class ExternalImConnectionRecord
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public Guid TenantId { get; set; }
    public string Platform { get; set; } = string.Empty;
    public string DisplayName { get; set; } = string.Empty;
    public bool Enabled { get; set; } = true;
    public ExternalImTargetKind TargetKind { get; set; } = ExternalImTargetKind.Companion;
    public string TargetId { get; set; } = string.Empty;
    public bool RequirePairing { get; set; } = true;
    public List<string> AllowedUserIds { get; set; } = [];
    public Dictionary<string, string> Settings { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>Key names stored in ISecretStore (values NEVER touch disk in plaintext).</summary>
    public List<string> SecretKeys { get; set; } = [];
    public string? LastCursor { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class ExternalImPairingRequestRecord
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public Guid TenantId { get; set; }
    public string ConnectionId { get; set; } = string.Empty;
    public string Platform { get; set; } = string.Empty;
    public string ExternalUserId { get; set; } = string.Empty;
    public string ExternalDisplayName { get; set; } = string.Empty;
    public string ExternalChatId { get; set; } = string.Empty;
    public string PairingCode { get; set; } = string.Empty;
    public string Status { get; set; } = "pending"; // pending | approved | rejected
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? DecidedAt { get; set; }
}

public sealed class ExternalImOutboundRouteRecord
{
    public string RouteKey { get; set; } = string.Empty;
    public Guid TenantId { get; set; }
    public string ConnectionId { get; set; } = string.Empty;
    public string Platform { get; set; } = string.Empty;
    public string ExternalChatId { get; set; } = string.Empty;
    public ExternalImTargetKind TargetKind { get; set; } = ExternalImTargetKind.Companion;
    public string TargetId { get; set; } = string.Empty;
    public string? ThreadKey { get; set; }
    public string? ReplyContextToken { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class ExternalImStoreDocument
{
    public List<ExternalImConnectionRecord> Connections { get; set; } = [];
    public List<ExternalImPairingRequestRecord> PairingRequests { get; set; } = [];
    public HashSet<string> SeenInboundKeys { get; set; } = new(StringComparer.Ordinal);
    public List<ExternalImOutboundRouteRecord> OutboundRoutes { get; set; } = [];
    public HashSet<string> DeliveredOutboundKeys { get; set; } = new(StringComparer.Ordinal);
}

public sealed record ExternalImConnectionDto(
    string Id,
    string Platform,
    string DisplayName,
    bool Enabled,
    string TargetKind,
    string TargetId,
    bool RequirePairing,
    IReadOnlyList<string> AllowedUserIds,
    IReadOnlyList<string> ConfiguredSecretKeys,
    IReadOnlyDictionary<string, string> Settings,
    string RuntimeStatus,
    string? LastError,
    DateTimeOffset? LastConnectedAt,
    DateTimeOffset? LastMessageAt,
    int PendingPairingCount,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt);

public sealed record ExternalImUpsertRequest(
    string Platform,
    string? DisplayName,
    bool? Enabled,
    string? TargetKind,
    string? TargetId,
    bool? RequirePairing,
    IReadOnlyList<string>? AllowedUserIds,
    IReadOnlyDictionary<string, string>? Settings,
    IReadOnlyDictionary<string, string>? Secrets);

public sealed record ExternalImPairingDecisionRequest(string Decision);

public sealed record ExternalImQrStartResult(
    string LoginId,
    string QrContent,
    long ExpiresAtUnixMs);

public sealed record ExternalImQrStatusResult(
    string Status, // waiting | scanned | done | expired
    string? ConnectionId = null,
    string? BotId = null,
    string? OwnerUserId = null,
    string? Error = null);
