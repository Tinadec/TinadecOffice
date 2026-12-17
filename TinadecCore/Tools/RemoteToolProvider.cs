using System.Globalization;
using System.Text.Json;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Tools;

/// <summary>
/// Remote <see cref="IToolProvider"/> adapter bridging <see cref="ToolDispatcher"/> to a remote
/// Ring 0/1 <c>tools_hand</c> node via <see cref="IRemoteToolProviderClient"/>.
/// Because it implements <see cref="IToolProvider"/> (and <see cref="IToolProcessManager"/> for streaming),
/// every remote tool invocation flows through Core's exact same durable approval, snapshot, redaction,
/// resource-lease, and safety pipeline as local <c>TinadecTools</c>.
/// </summary>
public sealed class RemoteToolProvider : IToolProcessManager
{
    private readonly IRemoteToolProviderClient _client;
    private readonly Func<string, RemoteToolTargetDto> _targetResolver;
    private readonly TimeProvider _timeProvider;

    public event Action<ToolWireEventDto>? WireEventBroadcast;

    public RemoteToolProvider(
        IRemoteToolProviderClient client,
        RemoteToolTargetDto target,
        TimeProvider? timeProvider = null)
        : this(client, _ => target ?? throw new ArgumentNullException(nameof(target)), timeProvider)
    {
    }

    public RemoteToolProvider(
        IRemoteToolProviderClient client,
        Func<string, RemoteToolTargetDto> targetResolver,
        TimeProvider? timeProvider = null)
    {
        _client = client ?? throw new ArgumentNullException(nameof(client));
        _targetResolver = targetResolver ?? throw new ArgumentNullException(nameof(targetResolver));
        _timeProvider = timeProvider ?? TimeProvider.System;
    }

    public Task<ToolManifestDto> EnsureStartedAsync(string workspaceRoot, CancellationToken cancellationToken = default) =>
        GetManifestAsync(workspaceRoot, cancellationToken);

    public async Task<ToolManifestDto> GetManifestAsync(string workspaceRoot, CancellationToken cancellationToken = default)
    {
        var target = ResolveAndValidateTarget(workspaceRoot);
        var response = await _client.GetRemoteManifestAsync(target, cancellationToken).ConfigureAwait(false);
        if (!response.Ok || response.Manifest is null)
        {
            throw new InvalidOperationException(
                $"Remote tool provider '{target.TargetNodeId}' failed to return manifest " +
                $"({response.ErrorCode ?? "manifest_unavailable"}): {response.ErrorMessage ?? "No manifest returned."}");
        }
        return response.Manifest;
    }

    public Task<ToolWireResponseDto> CallAsync(
        string workspaceRoot,
        ToolWireRequestDto request,
        TimeSpan? timeout = null,
        CancellationToken cancellationToken = default) =>
        CallStreamingAsync(workspaceRoot, request, timeout, onEvent: null, cancellationToken);

    public async Task<ToolWireResponseDto> CallStreamingAsync(
        string workspaceRoot,
        ToolWireRequestDto request,
        TimeSpan? timeout,
        Action<ToolWireEventDto>? onEvent,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var target = ResolveAndValidateTarget(workspaceRoot);
        var wireCallId = request.ToolCallId;
        var callId = wireCallId > 0
            ? wireCallId.ToString(CultureInfo.InvariantCulture)
            : Guid.NewGuid().ToString("N");

        var invokeRequest = new RemoteToolInvokeRequestDto
        {
            CallId = callId,
            LeaseToken = target.LeaseToken,
            TargetNodeId = target.TargetNodeId,
            TargetDeviceId = target.TargetDeviceId,
            TargetWorkspaceId = string.IsNullOrWhiteSpace(target.TargetWorkspaceId) ? workspaceRoot : target.TargetWorkspaceId,
            ToolId = request.ToolId,
            Args = request.Params,
            Approved = request.Approved,
            TimeoutMs = timeout is { } ts && ts > TimeSpan.Zero ? (int)Math.Min(int.MaxValue, ts.TotalMilliseconds) : null,
            PreferredTransport = target.PreferredTransport ?? DenvP2pTransportHints.Lan,
            ExecutionContext = request.ExecutionContext
        };

        using var timeoutCts = timeout is { } t && t > TimeSpan.Zero
            ? CancellationTokenSource.CreateLinkedTokenSource(cancellationToken)
            : null;
        if (timeoutCts is not null && timeout is { } bounded)
            timeoutCts.CancelAfter(bounded);
        var effectiveCt = timeoutCts?.Token ?? cancellationToken;

        try
        {
            var remoteResult = await _client.InvokeStreamingAsync(
                invokeRequest,
                (streamEvt, _) =>
                {
                    var wireEvent = new ToolWireEventDto
                    {
                        Event = streamEvt.Event,
                        CallId = wireCallId,
                        Payload = streamEvt.Payload
                    };
                    try { onEvent?.Invoke(wireEvent); } catch { /* observer isolation */ }
                    try { WireEventBroadcast?.Invoke(wireEvent); } catch { /* broadcast isolation */ }
                    return ValueTask.CompletedTask;
                },
                effectiveCt).ConfigureAwait(false);

            return MapToWireResponse(wireCallId, remoteResult);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            _ = TryCancelRemoteAsync(target, callId, "timeout");
            return new ToolWireResponseDto
            {
                CallId = wireCallId,
                IsSuccess = false,
                Error = $"Remote tool '{request.ToolId}' on node '{target.TargetNodeId}' timed out."
            };
        }
        catch (OperationCanceledException)
        {
            _ = TryCancelRemoteAsync(target, callId, "cancelled");
            throw;
        }
    }

    public Task ShutdownAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;

    private RemoteToolTargetDto ResolveAndValidateTarget(string workspaceRoot)
    {
        var target = _targetResolver(workspaceRoot)
            ?? throw new InvalidOperationException("Remote tool target could not be resolved.");
        if (string.IsNullOrWhiteSpace(target.TargetNodeId))
            throw new InvalidOperationException("Remote tool target_node_id is required.");

        // Non-overridable security invariant: lease_token auth is mandatory for every remote tool call.
        var boundary = NonOverridableSecurityInvariants.EvaluateHardBoundary(
            hasValidToken: !string.IsNullOrWhiteSpace(target.LeaseToken),
            pathWithinAuthorizedRoot: !string.IsNullOrWhiteSpace(target.TargetWorkspaceId)
                && !target.TargetWorkspaceId.Contains("..", StringComparison.Ordinal),
            principal: TrustPrincipalKind.OwnerSelfDevice);
        if (!boundary.Allowed)
        {
            throw new UnauthorizedAccessException(boundary.Message ?? "Remote tool call rejected by security boundary.");
        }

        if (target.LeaseExpiresAtUnixMs is { } exp && exp > 0
            && _timeProvider.GetUtcNow().ToUnixTimeMilliseconds() > exp)
        {
            throw new UnauthorizedAccessException("Remote tool lease_token has expired.");
        }

        return target;
    }

    private static ToolWireResponseDto MapToWireResponse(long wireCallId, RemoteToolInvokeResultDto remote)
    {
        var resolvedCallId = long.TryParse(remote.CallId, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed)
            ? parsed
            : wireCallId;
        if (remote.Ok)
        {
            var resultElement = remote.Result ?? (remote.Preview is not null
                ? JsonSerializer.SerializeToElement(new { preview = remote.Preview })
                : JsonSerializer.SerializeToElement(new { ok = true }));
            return new ToolWireResponseDto
            {
                CallId = resolvedCallId,
                IsSuccess = true,
                Result = resultElement
            };
        }

        var errorText = string.IsNullOrWhiteSpace(remote.ErrorMessage)
            ? (remote.ErrorCode ?? "remote_tool_failed")
            : string.IsNullOrWhiteSpace(remote.ErrorCode)
                ? remote.ErrorMessage
                : $"{remote.ErrorCode}: {remote.ErrorMessage}";

        return new ToolWireResponseDto
        {
            CallId = resolvedCallId,
            IsSuccess = false,
            Error = errorText,
            Result = remote.Result
        };
    }

    private async Task TryCancelRemoteAsync(RemoteToolTargetDto target, string callId, string reason)
    {
        try
        {
            await _client.CancelAsync(new RemoteToolCancelRequestDto
            {
                CallId = callId,
                LeaseToken = target.LeaseToken,
                TargetNodeId = target.TargetNodeId,
                TargetDeviceId = target.TargetDeviceId,
                Reason = reason
            }, CancellationToken.None).ConfigureAwait(false);
        }
        catch
        {
            // Best-effort remote cancellation.
        }
    }
}
