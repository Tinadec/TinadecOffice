namespace TinadecCore.Abstractions.Ports;

/// <summary>
/// Live commit notification emitted immediately after a run transitions to a terminal
/// status (<see cref="RunStatus.Completed"/>, <see cref="RunStatus.Failed"/>, or
/// <see cref="RunStatus.Cancelled"/>), so in-memory followers react without polling storage.
/// </summary>
public interface IRunTerminalPublicationSource
{
    IDisposable SubscribeRunTerminal(Action<Guid, RunStatus> listener);
}
