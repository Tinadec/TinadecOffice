using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Abstractions.Ports;

/// <summary>
/// Frozen client port for Remote <see cref="IToolProvider"/> execution over the Unified Node Bus
/// (and preferred P2P data-plane transports: <c>lan &gt; tailscale &gt; ice &gt; relay</c>).
/// Allows a local Brain/Office node to treat a remote Ring 0/1 node as an authorized remote hand
/// with lease-token fencing and device/workspace targeting.
/// </summary>
public interface IRemoteToolProviderClient
{
    /// <summary>Fetches the remote tool manifest for the targeted node, workspace, and lease token.</summary>
    Task<RemoteToolManifestResultDto> GetRemoteManifestAsync(
        RemoteToolTargetDto target,
        CancellationToken cancellationToken = default);

    /// <summary>Invokes a single governed remote tool call (<c>tool.remote_invoke</c> → <c>tool.remote_result</c>).</summary>
    Task<RemoteToolInvokeResultDto> InvokeAsync(
        RemoteToolInvokeRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Invokes a remote tool call while forwarding unsolicited streaming events (e.g., terminal output)
    /// emitted before the terminal <c>tool.remote_result</c>.
    /// </summary>
    Task<RemoteToolInvokeResultDto> InvokeStreamingAsync(
        RemoteToolInvokeRequestDto request,
        Func<RemoteToolStreamEventDto, CancellationToken, ValueTask>? onEvent,
        CancellationToken cancellationToken = default) =>
        InvokeAsync(request, cancellationToken);

    /// <summary>Cancels an in-flight remote tool invocation on the targeted device (<c>tool.remote_cancel</c>).</summary>
    Task<RemoteToolCancelResultDto> CancelAsync(
        RemoteToolCancelRequestDto request,
        CancellationToken cancellationToken = default);
}
