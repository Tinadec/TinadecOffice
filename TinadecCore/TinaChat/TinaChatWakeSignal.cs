using System.Threading.Channels;
using TinadecCore.Abstractions.Ports;

namespace TinadecCore.TinaChat;

/// <summary>
/// Lock-free coalescing signal backed by capacity-1 bounded channels (<see cref="BoundedChannelFullMode.DropWrite"/>).
/// Bursts of concurrent message sends or run completions coalesce into a single pending wakeup without
/// ever dropping a signal emitted while a drain pass is already running.
/// </summary>
public sealed class TinaChatWakeSignal : ITinaChatWakeSignal
{
    private readonly Channel<bool> _wakeChannel = Channel.CreateBounded<bool>(
        new BoundedChannelOptions(1)
        {
            FullMode = BoundedChannelFullMode.DropWrite,
            SingleReader = false,
            SingleWriter = false,
        });

    private readonly Channel<bool> _outcomeChannel = Channel.CreateBounded<bool>(
        new BoundedChannelOptions(1)
        {
            FullMode = BoundedChannelFullMode.DropWrite,
            SingleReader = false,
            SingleWriter = false,
        });

    public void NotifyWake() => _wakeChannel.Writer.TryWrite(true);

    public async ValueTask WaitWakeAsync(CancellationToken ct = default)
    {
        await _wakeChannel.Reader.ReadAsync(ct).ConfigureAwait(false);
    }

    public void NotifyOutcome() => _outcomeChannel.Writer.TryWrite(true);

    public async ValueTask WaitOutcomeAsync(CancellationToken ct = default)
    {
        await _outcomeChannel.Reader.ReadAsync(ct).ConfigureAwait(false);
    }
}
