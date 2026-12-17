using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Abstractions.Ports;

/// <summary>
/// Frozen host-level work-session gateway for the Unified Node Bus (02-unified-node-bus-contract).
/// Routes <c>session.dispatch</c>, <c>session.steer</c>, <c>session.cancel</c>, <c>session.archive</c>,
/// real-time stream projection, and unified <c>InteractionGate</c> decisions across both native
/// <c>tinadec_mode</c> runs (DmaEA) and local <c>external_cli</c> adapters.
/// </summary>
/// <remarks>
/// Implemented in <c>TinadecCore.Runtime</c> so the host-level <c>DenvBridge</c> never forces
/// <c>TinadecCore.Companion</c> to reference <c>DmaEA</c> or <c>Lifecycle</c>.
/// </remarks>
public interface IDenvWorkSessionGateway
{
    /// <summary>
    /// Creates or resumes a bound work session and starts a run for either <c>tinadec_mode</c>
    /// or <c>external_cli</c> according to <see cref="DenvWorkSessionDispatchRequestDto.ExecutorKind"/>.
    /// </summary>
    Task<DenvWorkSessionDispatchResultDto> DispatchAsync(
        DenvWorkSessionDispatchRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Subscribes to ordered session stream events (<c>session.delta</c>, <c>session.progress</c>,
    /// <c>chat.tool_event</c>, <c>session.artifact</c>, <c>interaction.gate_requested</c>,
    /// <c>session.complete</c>, <c>session.error</c>) for an active or recently completed dispatch.
    /// </summary>
    IAsyncEnumerable<DenvWorkSessionStreamEventDto> StreamEventsAsync(
        DenvWorkSessionStreamRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Injects non-destructive mid-run guidance (<c>session.steer</c>).</summary>
    Task<DenvWorkSessionSteerResultDto> SteerAsync(
        DenvWorkSessionSteerRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Cancels/interrupts the active run bound to the work thread (<c>session.cancel</c>).</summary>
    Task<DenvWorkSessionCancelResultDto> CancelAsync(
        DenvWorkSessionCancelRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Synchronizes work-thread archive/unarchive state while preserving history (<c>session.archive</c>).</summary>
    Task<DenvWorkSessionArchiveResultDto> ArchiveAsync(
        DenvWorkSessionArchiveRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Applies a human decision to a pending unified <c>InteractionGate</c> (<c>interaction.gate_decided</c>)
    /// enforcing <c>nonce</c> and <c>idempotency_key</c> anti-TOCTOU validation.
    /// </summary>
    Task<DenvInteractionGateResultDto> SubmitGateDecisionAsync(
        DenvInteractionGateDecisionDto decision,
        CancellationToken cancellationToken = default);

    /// <summary>Lists currently open interaction gates, optionally filtered by work thread or Office session.</summary>
    Task<IReadOnlyList<DenvInteractionGateRequestDto>> ListPendingGatesAsync(
        string? threadId = null,
        string? officeSessionId = null,
        CancellationToken cancellationToken = default);
}
