namespace TinadecCore.Abstractions.Ports;

/// <summary>
/// Target execution domain for an external IM connection binding.
/// </summary>
public enum ExternalImTargetKind
{
    Companion = 0,
    CompanionGroup = 1,
    WorkSession = 2
}

/// <summary>
/// Transport-agnostic inbound message handed from <c>TinadecCore.ExternalIm</c> to Core brains.
/// </summary>
public sealed record ExternalImIngressMessage(
    Guid TenantId,
    string ConnectionId,
    string Platform,
    string ExternalChatId,
    string ExternalUserId,
    string ExternalDisplayName,
    string ExternalMessageId,
    ExternalImTargetKind TargetKind,
    string TargetId,
    string Text,
    string? ThreadKey = null,
    string? ReplyContextToken = null);

/// <summary>
/// Persisted correlation route binding a Companion run or WorkSession back to its originating
/// external IM chat so final replies push back asynchronously without loops.
/// </summary>
public sealed record ExternalImOutboundRoute(
    string RouteKey,
    Guid TenantId,
    string ConnectionId,
    string Platform,
    string ExternalChatId,
    ExternalImTargetKind TargetKind,
    string TargetId,
    string? ThreadKey = null,
    string? ReplyContextToken = null,
    DateTimeOffset? CreatedAt = null);

/// <summary>
/// Outbound final reply pushed from Companion or WorkSession back into an external IM chat.
/// </summary>
public sealed record ExternalImOutboundReplyEvent(
    string RouteKey,
    string DeliveryId,
    Guid TenantId,
    string Text,
    string? DeepLink = null,
    bool IsError = false,
    bool Terminal = true);

/// <summary>
/// Decoupled outbound reply dispatcher implemented by <c>TinadecCore.ExternalIm</c> and invoked
/// by <c>TinadecCore.Runtime</c> when a Companion run or WorkSession completes.
/// </summary>
public interface IExternalImReplyDispatcher
{
    void BindRoute(ExternalImOutboundRoute route);
    IReadOnlyList<ExternalImOutboundRoute> ListOutboundRoutes(string? prefix = null);
    void RemoveRoute(string routeKey);
    Task<bool> DeliverReplyAsync(
        ExternalImOutboundReplyEvent reply,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// Reply payload returned to the external IM adapter after Companion or WorkSession processing.
/// </summary>
public sealed record ExternalImIngressReply(
    bool Accepted,
    string? ReplyText = null,
    string? DeepLink = null,
    string? RunOrSessionId = null,
    string? Error = null,
    IReadOnlyList<string>? RunOrSessionIds = null);

/// <summary>
/// Decoupled ingress port implemented in <c>TinadecCore.Runtime</c> over the Companion brain,
/// keeping <c>TinadecCore.ExternalIm</c> strictly isolated from <c>TinadecCore.Companion</c>.
/// </summary>
public interface ICompanionIngressPort
{
    Task<ExternalImIngressReply> HandleMessageAsync(
        ExternalImIngressMessage message,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// Decoupled ingress port implemented in <c>TinadecCore.Runtime</c> over project work sessions (DmaEA),
/// allowing external IM chats to bind directly to a workspace session with /steer and /stop support.
/// </summary>
public interface IWorkSessionIngressPort
{
    Task<ExternalImIngressReply> HandleMessageAsync(
        ExternalImIngressMessage message,
        CancellationToken cancellationToken = default);

    Task<ExternalImIngressReply> SteerAsync(
        Guid tenantId,
        string sessionId,
        string text,
        CancellationToken cancellationToken = default);

    Task<ExternalImIngressReply> StopAsync(
        Guid tenantId,
        string sessionId,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// Optional deep-link provider implemented when a user is signed into Lincube/Denv.
/// Returns <c>null</c> silently in zero-account offline mode so local IM stays 100% standalone.
/// </summary>
public interface IDenvDeepLinkProvider
{
    string? TryBuildDeepLink(Guid tenantId, string? targetKind, string? targetId, string? focusId = null);
}
