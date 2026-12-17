using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion.DenvBridge;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Memory;
using TinadecCore.Peers;

namespace TinadecCore.Runtime.DenvBridge;

/// <summary>
/// Outbound <see cref="IRemoteToolProviderClient"/> sending <c>tool.remote_invoke</c> and
/// <c>tool.remote_cancel</c> over the host's <see cref="DenvBridgeConnectionManager"/> Unified Node Bus
/// (with preferred P2P data-plane transport ranking <c>lan &gt; tailscale &gt; ice &gt; relay</c>).
/// </summary>
public sealed class DenvRemoteToolProviderClient : IRemoteToolProviderClient
{
    private readonly DenvBridgeConnectionManager _bridge;
    private readonly IDenvNodeCatalogProvider? _catalogProvider;

    public DenvRemoteToolProviderClient(
        DenvBridgeConnectionManager bridge,
        IDenvNodeCatalogProvider? catalogProvider = null)
    {
        _bridge = bridge ?? throw new ArgumentNullException(nameof(bridge));
        _catalogProvider = catalogProvider;
    }

    public async Task<RemoteToolManifestResultDto> GetRemoteManifestAsync(
        RemoteToolTargetDto target,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(target);
        if (string.IsNullOrWhiteSpace(target.LeaseToken))
        {
            return new RemoteToolManifestResultDto
            {
                Ok = false,
                TargetNodeId = target.TargetNodeId,
                TargetWorkspaceId = target.TargetWorkspaceId,
                ErrorCode = TrustSecurityDenialCodes.TokenAuthenticationRequired,
                ErrorMessage = "lease_token is required to fetch a remote tool manifest."
            };
        }

        // Request remote manifest via tool.remote_invoke sentinel "__manifest" when over WS bus.
        var invokeRes = await _bridge.SendRemoteToolInvokeAsync(new RemoteToolInvokeRequestDto
        {
            CallId = $"manifest_{Guid.NewGuid():N}",
            LeaseToken = target.LeaseToken,
            TargetNodeId = target.TargetNodeId,
            TargetDeviceId = target.TargetDeviceId,
            TargetWorkspaceId = target.TargetWorkspaceId,
            ToolId = "__manifest",
            Approved = false,
            PreferredTransport = target.PreferredTransport ?? DenvP2pTransportHints.Lan
        }, cancellationToken).ConfigureAwait(false);

        if (!invokeRes.Ok || invokeRes.Result is null)
        {
            return new RemoteToolManifestResultDto
            {
                Ok = false,
                TargetNodeId = target.TargetNodeId,
                TargetWorkspaceId = target.TargetWorkspaceId,
                ErrorCode = invokeRes.ErrorCode ?? "manifest_unavailable",
                ErrorMessage = invokeRes.ErrorMessage ?? "Remote node did not return a valid tool manifest."
            };
        }

        try
        {
            var manifest = invokeRes.Result.Value.Deserialize<ToolManifestDto>(new JsonSerializerOptions(JsonSerializerDefaults.Web)
            {
                PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
            });
            return new RemoteToolManifestResultDto
            {
                Ok = manifest is not null,
                TargetNodeId = target.TargetNodeId,
                TargetWorkspaceId = target.TargetWorkspaceId,
                Manifest = manifest,
                ErrorCode = manifest is null ? "manifest_invalid" : null,
                ErrorMessage = manifest is null ? "Remote tool manifest JSON could not be deserialized." : null
            };
        }
        catch (JsonException ex)
        {
            return new RemoteToolManifestResultDto
            {
                Ok = false,
                TargetNodeId = target.TargetNodeId,
                TargetWorkspaceId = target.TargetWorkspaceId,
                ErrorCode = "manifest_invalid",
                ErrorMessage = ex.Message
            };
        }
    }

    public Task<RemoteToolInvokeResultDto> InvokeAsync(
        RemoteToolInvokeRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (string.IsNullOrWhiteSpace(request.LeaseToken))
        {
            return Task.FromResult(new RemoteToolInvokeResultDto
            {
                CallId = request.CallId,
                Ok = false,
                ErrorCode = TrustSecurityDenialCodes.TokenAuthenticationRequired,
                ErrorMessage = "lease_token is required for remote tool invocation."
            });
        }

        return _bridge.SendRemoteToolInvokeAsync(request, cancellationToken);
    }

    public Task<RemoteToolCancelResultDto> CancelAsync(
        RemoteToolCancelRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        return _bridge.SendRemoteToolCancelAsync(request, cancellationToken);
    }
}

/// <summary>
/// Inbound handler for <c>tool.remote_invoke</c> and <c>tool.remote_cancel</c> arriving on this Office
/// node over the Unified Node Bus. Enforces <see cref="NonOverridableSecurityInvariants"/> (mandatory
/// lease token + authorized workspace path containment) before executing via <see cref="IToolProvider"/>.
/// </summary>
public sealed class DenvInboundRemoteToolExecutor
{
    private readonly IServiceProvider _services;
    private readonly ILogger<DenvInboundRemoteToolExecutor>? _logger;
    private readonly ConcurrentDictionary<string, CancellationTokenSource> _inFlight = new(StringComparer.Ordinal);

    public DenvInboundRemoteToolExecutor(IServiceProvider services, ILogger<DenvInboundRemoteToolExecutor>? logger = null)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        _logger = logger;
    }

    public async Task<RemoteToolInvokeResultDto> HandleInvokeAsync(
        RemoteToolInvokeRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var sw = Stopwatch.StartNew();
        var callId = string.IsNullOrWhiteSpace(request.CallId) ? Guid.NewGuid().ToString("N") : request.CallId.Trim();

        // 1. Resolve authorized workspace root.
        var workspaceRoot = await ResolveAuthorizedWorkspaceRootAsync(request.TargetWorkspaceId, cancellationToken).ConfigureAwait(false);
        var pathWithinRoot = !string.IsNullOrWhiteSpace(workspaceRoot)
            && !HasPathTraversalArgument(workspaceRoot!, request.Args);

        var boundary = NonOverridableSecurityInvariants.EvaluateHardBoundary(
            hasValidToken: !string.IsNullOrWhiteSpace(request.LeaseToken),
            pathWithinAuthorizedRoot: pathWithinRoot,
            principal: TrustPrincipalKind.OwnerSelfDevice);
        if (!boundary.Allowed)
        {
            return new RemoteToolInvokeResultDto
            {
                CallId = callId,
                Ok = false,
                ErrorCode = boundary.DenialCode,
                ErrorMessage = boundary.Message,
                DurationMs = sw.ElapsedMilliseconds
            };
        }

        var toolProvider = _services.GetService<IToolProvider>();
        if (toolProvider is null)
        {
            return new RemoteToolInvokeResultDto
            {
                CallId = callId,
                Ok = false,
                ErrorCode = "tool_provider_unavailable",
                ErrorMessage = "No IToolProvider is registered on this Office node.",
                DurationMs = sw.ElapsedMilliseconds
            };
        }

        using var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        if (request.TimeoutMs is > 0)
            linkedCts.CancelAfter(TimeSpan.FromMilliseconds(request.TimeoutMs.Value));
        _inFlight[callId] = linkedCts;

        try
        {
            if (string.Equals(request.ToolId, "__manifest", StringComparison.Ordinal))
            {
                var manifest = await toolProvider.GetManifestAsync(workspaceRoot!, linkedCts.Token).ConfigureAwait(false);
                return new RemoteToolInvokeResultDto
                {
                    CallId = callId,
                    Ok = true,
                    Result = JsonSerializer.SerializeToElement(manifest),
                    Preview = $"manifest({manifest.Tools.Count} tools)",
                    DurationMs = sw.ElapsedMilliseconds,
                    TransportUsed = request.PreferredTransport ?? DenvP2pTransportHints.Relay
                };
            }

            var wireCallId = long.TryParse(callId, out var parsedId)
                ? parsedId
                : (long)(uint)callId.GetHashCode(StringComparison.Ordinal);
            var wireResp = await toolProvider.CallAsync(
                workspaceRoot!,
                new ToolWireRequestDto
                {
                    ToolId = request.ToolId,
                    ToolCallId = wireCallId,
                    Params = request.Args,
                    Approved = request.Approved,
                    ExecutionContext = request.ExecutionContext
                },
                request.TimeoutMs is > 0 ? TimeSpan.FromMilliseconds(request.TimeoutMs.Value) : null,
                linkedCts.Token).ConfigureAwait(false);

            var preview = wireResp.Result?.ToString();
            if (preview is { Length: > 400 }) preview = preview[..400] + "…";
            return new RemoteToolInvokeResultDto
            {
                CallId = callId,
                Ok = wireResp.IsSuccess,
                Result = wireResp.Result,
                Preview = preview,
                ErrorCode = wireResp.IsSuccess ? null : "remote_tool_error",
                ErrorMessage = wireResp.Error,
                DurationMs = sw.ElapsedMilliseconds,
                TransportUsed = request.PreferredTransport ?? DenvP2pTransportHints.Relay
            };
        }
        catch (OperationCanceledException)
        {
            return new RemoteToolInvokeResultDto
            {
                CallId = callId,
                Ok = false,
                ErrorCode = "tool_cancelled",
                ErrorMessage = "Remote tool invocation was cancelled or timed out.",
                DurationMs = sw.ElapsedMilliseconds
            };
        }
        catch (Exception ex)
        {
            _logger?.LogDebug(ex, "Inbound tool.remote_invoke failed for call {CallId}.", callId);
            return new RemoteToolInvokeResultDto
            {
                CallId = callId,
                Ok = false,
                ErrorCode = "remote_tool_failed",
                ErrorMessage = ex.Message,
                DurationMs = sw.ElapsedMilliseconds
            };
        }
        finally
        {
            _inFlight.TryRemove(callId, out _);
        }
    }

    public Task<RemoteToolCancelResultDto> HandleCancelAsync(
        RemoteToolCancelRequestDto request,
        CancellationToken cancellationToken = default)
    {
        var callId = request.CallId?.Trim() ?? string.Empty;
        if (_inFlight.TryRemove(callId, out var cts))
        {
            try { cts.Cancel(); } catch { }
            return Task.FromResult(new RemoteToolCancelResultDto
            {
                CallId = callId,
                Cancelled = true,
                Status = "cancelled"
            });
        }

        return Task.FromResult(new RemoteToolCancelResultDto
        {
            CallId = callId,
            Cancelled = false,
            Status = "not_found",
            ErrorCode = "call_not_found",
            ErrorMessage = $"In-flight remote tool call '{callId}' was not found."
        });
    }

    private async Task<string?> ResolveAuthorizedWorkspaceRootAsync(string? targetWorkspaceId, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(targetWorkspaceId)) return null;
        if (Guid.TryParse(targetWorkspaceId.Trim(), out var pid))
        {
            if (_services.GetService<IStorageScopeRegistry>() is { } registry)
            {
                var scope = registry.List().FirstOrDefault(s => s.ProjectId == pid);
                if (scope is not null)
                {
                    await using var lease = await registry.AcquireAsync(scope.StorageId, ct).ConfigureAwait(false);
                    var proj = await lease.Services.GetRequiredService<ProjectSessionStore>().GetProjectAnyStatusAsync(pid, ct).ConfigureAwait(false);
                    if (proj is not null && proj.LifecycleStatus == LifecycleStatuses.Active)
                        return proj.RootPath;
                }
            }
            if (_services.GetService<ProjectSessionStore>() is { } store)
            {
                var proj = await store.GetProjectAnyStatusAsync(pid, ct).ConfigureAwait(false);
                if (proj is not null && proj.LifecycleStatus == LifecycleStatuses.Active)
                    return proj.RootPath;
            }
        }
        return null;
    }

    private static bool HasPathTraversalArgument(string workspaceRoot, JsonElement? args)
    {
        if (args is not { ValueKind: JsonValueKind.Object } obj) return false;
        string[] pathKeys = ["path", "file_path", "filepath", "target_path", "directory", "cwd", "dir"];
        foreach (var key in pathKeys)
        {
            if (obj.TryGetProperty(key, out var val) && val.ValueKind == JsonValueKind.String)
            {
                var candidate = val.GetString();
                if (!string.IsNullOrWhiteSpace(candidate)
                    && !PeerTrustPolicyEvaluator.IsPathWithinAuthorizedRoot(workspaceRoot, candidate!))
                {
                    return true;
                }
            }
        }
        return false;
    }
}

/// <summary>
/// Handles Denv-brokered <c>p2p.offer</c> / <c>p2p.answer</c> / <c>p2p.ice</c> signaling frames
/// using preserved <see cref="PeerP2pDataPlaneHelper"/> (mTLS fingerprint pinning + strict
/// <c>lan &gt; tailscale &gt; ice &gt; relay</c> candidate selection) for direct encrypted data-plane transfers.
/// </summary>
public sealed class DenvP2pSignalCoordinator
{
    private readonly PeerP2pDataPlaneHelper _p2pHelper;
    private readonly IPeerIdentityService? _identityService;
    private readonly ConcurrentDictionary<string, DenvP2pSignalDto> _activeSessions = new(StringComparer.Ordinal);

    public DenvP2pSignalCoordinator(
        PeerP2pDataPlaneHelper p2pHelper,
        IPeerIdentityService? identityService = null)
    {
        _p2pHelper = p2pHelper ?? throw new ArgumentNullException(nameof(p2pHelper));
        _identityService = identityService;
    }

    public IReadOnlyDictionary<string, DenvP2pSignalDto> ActiveSessions => _activeSessions;

    public async Task<DenvP2pSignalDto?> HandleIncomingSignalAsync(
        string frameType,
        DenvP2pSignalDto signal,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(signal);
        if (string.IsNullOrWhiteSpace(signal.SessionId))
            return null;

        if (string.Equals(frameType, DenvNodeBusFrameTypes.P2pOffer, StringComparison.OrdinalIgnoreCase))
        {
            var identity = _identityService is not null
                ? await _identityService.EnsureLocalIdentityAsync(cancellationToken).ConfigureAwait(false)
                : null;
            var listenPort = identity?.ListenPort is > 0 ? identity.ListenPort : 48731;
            var localCandidates = PeerP2pDataPlaneHelper.DiscoverLocalCandidates(listenPort);
            var best = PeerP2pDataPlaneHelper.SelectBestCandidate(localCandidates);

            var chosenHint = best is not null
                ? (PeerP2pDataPlaneHelper.RankTransportHint(best.TransportHint) <= PeerP2pDataPlaneHelper.RankTransportHint(signal.TransportHint)
                    ? best.TransportHint
                    : signal.TransportHint)
                : DenvP2pTransportHints.Relay;

            var answer = new DenvP2pSignalDto
            {
                SessionId = signal.SessionId,
                TargetNodeId = signal.TargetNodeId,
                TransportHint = string.IsNullOrWhiteSpace(chosenHint) ? DenvP2pTransportHints.Relay : chosenHint,
                Ticket = signal.Ticket,
                SdpOrEndpoint = best?.Endpoint ?? (identity?.LocalFingerprint is { Length: > 0 } fp ? $"mtls://{fp}" : string.Empty)
            };
            _activeSessions[signal.SessionId] = answer;
            return answer;
        }

        if (string.Equals(frameType, DenvNodeBusFrameTypes.P2pAnswer, StringComparison.OrdinalIgnoreCase)
            || string.Equals(frameType, DenvNodeBusFrameTypes.P2pIce, StringComparison.OrdinalIgnoreCase))
        {
            _activeSessions[signal.SessionId] = signal;
        }

        return null;
    }
}
