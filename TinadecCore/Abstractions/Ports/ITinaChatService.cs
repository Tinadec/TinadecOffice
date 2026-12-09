using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Abstractions.Ports;

/// <summary>Communication authority. Actors are checked against the verified request principal on every operation.</summary>
public interface ITinaChatService
{
    Task<TinaChatParticipantDto> RegisterAsync(TinaChatRegisterParticipantRequest request, CancellationToken ct = default);
    Task<TinaChatParticipantDto> UpdateParticipantAsync(Guid id, TinaChatUpdateParticipantRequest request, CancellationToken ct = default);
    Task<TinaChatParticipantDto[]> DiscoverAsync(string? query = null, CancellationToken ct = default);
    Task<TinaChatParticipantDto> GetParticipantAsync(Guid id, CancellationToken ct = default);
    Task<TinaChatConversationDto> CreateConversationAsync(TinaChatCreateConversationRequest request, CancellationToken ct = default);
    Task<TinaChatConversationDto[]> ListConversationsAsync(Guid actorId, CancellationToken ct = default);
    Task<TinaChatConversationDto> GetConversationAsync(Guid id, Guid actorId, CancellationToken ct = default);
    Task<TinaChatMemberDto[]> ListMembersAsync(Guid conversationId, Guid actorId, CancellationToken ct = default);
    Task<TinaChatConversationDto> ChangeMemberAsync(Guid conversationId, TinaChatMemberRequest request, CancellationToken ct = default);
    Task<TinaChatMessageDto> SendAsync(Guid conversationId, TinaChatSendMessageRequest request, CancellationToken ct = default);
    Task<TinaChatMessagePage> ReadMessagesAsync(Guid conversationId, Guid actorId, long afterSequence = 0, int limit = 50, CancellationToken ct = default);
    Task<TinaChatInboxPage> ReadInboxAsync(Guid actorId, long afterSequence = 0, int limit = 50, CancellationToken ct = default);
    Task AcknowledgeAsync(Guid actorId, Guid messageId, CancellationToken ct = default);
    Task<TinaChatWorkspacePolicyDto> GetPolicyAsync(CancellationToken ct = default);
    Task<TinaChatWorkspacePolicyDto> SetPolicyAsync(TinaChatWorkspacePolicyRequest request, CancellationToken ct = default);
    Task<TinaChatIntentDto> ProposeIntentAsync(Guid conversationId, TinaChatProposeIntentRequest request, CancellationToken ct = default);
    Task<TinaChatIntentDto> GenerateIntentAsync(Guid conversationId, TinaChatGenerateIntentRequest request, CancellationToken ct = default);
    Task<TinaChatIntentDto[]> ListIntentsAsync(Guid conversationId, Guid actorId, CancellationToken ct = default);
    Task<TinaChatIntentDto> DecideIntentAsync(Guid conversationId, Guid intentId, TinaChatIntentDecisionRequest request, CancellationToken ct = default);
    Task<TinaChatExecutionReservation> ReserveExecutionAsync(Guid conversationId, Guid intentId, TinaChatExecuteIntentRequest request, CancellationToken ct = default);
    Task<TinaChatExecutionDto> RecordExecutionAsync(Guid executionId, Guid runId, CancellationToken ct = default);
}

/// <summary>Implemented by composition adapters. No module reads another module's DbContext.</summary>
public interface ITinaChatIdentityBoundary
{
    Task<bool> IsWorkspaceMemberAsync(Guid tenantId, Guid workspaceId, Guid principalId, CancellationToken ct);
    Task<bool> IsWorkspaceAdministratorAsync(Guid tenantId, Guid workspaceId, Guid principalId, CancellationToken ct);
    Task<bool> IsAgentDefinitionAvailableAsync(Guid tenantId, Guid workspaceId, Guid definitionId, CancellationToken ct);
    Task<bool> IsCompanionAvailableAsync(Guid tenantId, Guid workspaceId, Guid companionId, CancellationToken ct);
}

public interface ITinaChatIntentInterpreter
{
    Task<TinaChatIntentContent> InterpretAsync(TinaChatInterpretationInput input, CancellationToken ct);
}

public sealed record TinaChatInterpretationInput(string AuthorName, string? JobTitle, string? Description, TinaChatMessageDto[] Sources);

public interface ITinaChatRunService
{
    Task<TinaChatExecutionDto> ExecuteAsync(Guid conversationId, Guid intentId, TinaChatExecuteIntentRequest request, CancellationToken ct = default);
}

/// <summary>
/// Drains the durable wake queue a committed message leaves behind. The queue lives with the
/// communication module; only the host decides when turns are due, so a restart replays owed
/// turns instead of losing them.
/// </summary>
public interface ITinaChatWakeProcessor
{
    Task<int> ProcessPendingWakesAsync(int maxWakes, CancellationToken ct = default);

    /// <summary>
    /// Earliest <c>due_at_unix_ms</c> among currently pending wakes, or <see langword="null"/>
    /// when no wakes are pending. Used to cap the fallback delay for short debounced wakes
    /// (such as active-run teammate debounce) without introducing busy polling.
    /// </summary>
    Task<long?> GetNextPendingWakeDueUnixMsAsync(CancellationToken ct = default) => Task.FromResult<long?>(null);
}

/// <summary>
/// Closes the loop a handoff opened: the host reads the run outcome through Core lifecycle state
/// and reports it here, so an execution never ends in silence. The communication module owns who
/// may hear the outcome; the host never decides that locally.
/// </summary>
public interface ITinaChatExecutionResults
{
    Task<TinaChatOpenExecution[]> ListOpenExecutionsAsync(int max, CancellationToken ct = default);
    Task<TinaChatExecutionResultOutcome> RecordResultAsync(Guid executionId, TinaChatRunOutcome outcome, CancellationToken ct = default);
}

public sealed record TinaChatOpenExecution(Guid Id, Guid ConversationId, Guid ParticipantId, Guid RunId);

public sealed record TinaChatRunOutcome(string Status, string? Summary, string? ErrorCategory);

public enum TinaChatExecutionResultOutcome
{
    Posted,
    AlreadyPosted,
    /// <summary>The receiving participant can no longer speak in the conversation; the outcome stays unposted and is not retried.</summary>
    Undeliverable
}

/// <summary>Trusted runtime reader. A bound session never falls back to raw chat when authorization is lost.</summary>
public interface ITinaChatRunInput
{
    Task<TinaChatExecutionReservation?> GetForSessionAsync(Guid sessionId, CancellationToken ct = default);
}

public sealed record TinaChatExecutionReservation(
    TinaChatExecutionDto Execution, Guid ModeVersionId, Guid? ProjectId,
    string ClientMessageId, string Content);

public sealed record TinaChatInputBinding(Guid ExecutionId, Guid ParticipantId, Guid IntentId);

public sealed class TinaChatException(int statusCode, string code, string message) : InvalidOperationException(message)
{
    public int StatusCode { get; } = statusCode;
    public string Code { get; } = code;
}
