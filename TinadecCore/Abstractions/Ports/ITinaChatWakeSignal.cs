namespace TinadecCore.Abstractions.Ports;

/// <summary>
/// Coalescing in-process wake and execution-outcome signal for TinaChat.
/// Durable rows in <c>tina_chat_wakes</c> and <c>tina_chat_executions</c> remain the
/// authoritative source of truth; this signal wakes the drain host in milliseconds instead
/// of waiting for the 5-second fallback polling interval.
/// </summary>
public interface ITinaChatWakeSignal
{
    void NotifyWake();
    ValueTask WaitWakeAsync(CancellationToken ct = default);
    void NotifyOutcome();
    ValueTask WaitOutcomeAsync(CancellationToken ct = default);
}
