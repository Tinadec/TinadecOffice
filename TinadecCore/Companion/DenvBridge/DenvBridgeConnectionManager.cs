using System.Collections.Concurrent;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Persistence;

namespace TinadecCore.Companion.DenvBridge;

/// <summary>
/// Manages persistent outbound WebSocket bridges from TinadecOffice Core to all bound TinadecDenv
/// servers: auto-connects on startup, sends 15s heartbeats, reconnects with exponential backoff,
/// pushes live companion roster sync (honoring per-companion per-space sync toggles), handles
/// remote delegated companion creation with audit metadata, routes incoming Denv messages (with
/// idempotent history ingestion) into the real <see cref="CompanionRuntime"/> with live streaming
/// backflow (thinking, deltas, work sessions, recruitment cards), and strictly validates cross-binding
/// recruitment decisions.
/// </summary>
public sealed class DenvBridgeConnectionManager : BackgroundService
{
    private const int MaxIngestedHistoryItems = 20;

    private static readonly JsonSerializerOptions WireJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    public const string DenvPeerDevicePrefix = "denv:";

    private readonly DenvBridgeBindingStore _store;
    private readonly IDbContextFactory<CompanionDbContext> _dbFactory;
    private readonly CompanionService _companionService;
    private readonly CompanionRecruitmentService _recruitmentService;
    private readonly ICompanionChannel _channel;
    private readonly ICompanionStreamBroker _streamBroker;
    private readonly ILogger<DenvBridgeConnectionManager> _logger;
    private readonly DenvBridgeOptions _options;
    private readonly HttpClient _httpClient;
    private readonly bool _ownsHttpClient;
    private readonly Func<ClientWebSocket> _wsFactory;
    private readonly IServiceProvider? _services;
    private readonly IPeerIdentityService? _peerIdentityService;
    private readonly IPeerPolicyService? _peerPolicyService;
    private readonly IPeerInboundDelegationAuthorizer? _delegationAuthorizer;
    private IDenvWorkspaceDelegationExecutor? _delegationExecutor;
    private IDenvNodeCatalogProvider? _nodeCatalogProvider;
    private IDenvWorkSessionGateway? _workSessionGateway;
    private Func<RemoteToolInvokeRequestDto, CancellationToken, Task<RemoteToolInvokeResultDto>>? _inboundRemoteToolHandler;
    private Func<RemoteToolCancelRequestDto, CancellationToken, Task<RemoteToolCancelResultDto>>? _inboundRemoteToolCancelHandler;
    private Func<string, DenvP2pSignalDto, CancellationToken, Task<DenvP2pSignalDto?>>? _inboundP2pSignalHandler;
    private Func<CancellationToken, ValueTask<(IServiceProvider Services, IAsyncDisposable? Lease)>>? _userPeerScopeFactory;

    private readonly ConcurrentDictionary<string, BindingSession> _sessions = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<Guid, string> _activeRunDispatches = new();
    private readonly ConcurrentDictionary<string, string> _activeThreadDispatches = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, TaskCompletionSource<RemoteToolInvokeResultDto>> _pendingRemoteToolCalls = new(StringComparer.Ordinal);
    private CancellationToken _hostStopToken;
    private int _eventsSubscribed;
    private string? _activeAccountSubject;
    private string? _activeClientAppId;
    private readonly object _accountLock = new();

    public DenvBridgeConnectionManager(
        DenvBridgeBindingStore store,
        IDbContextFactory<CompanionDbContext> dbFactory,
        CompanionService companionService,
        CompanionRecruitmentService recruitmentService,
        ICompanionChannel channel,
        ICompanionStreamBroker streamBroker,
        ILogger<DenvBridgeConnectionManager> logger,
        DenvBridgeOptions? options = null,
        HttpClient? httpClient = null,
        Func<ClientWebSocket>? wsFactory = null,
        IServiceProvider? services = null,
        IPeerIdentityService? peerIdentityService = null,
        IPeerPairingService? peerPairingService = null,
        IPeerPolicyService? peerPolicyService = null,
        IPeerInboundDelegationAuthorizer? delegationAuthorizer = null,
        IDenvWorkspaceDelegationExecutor? delegationExecutor = null,
        IDenvNodeCatalogProvider? nodeCatalogProvider = null,
        IDenvWorkSessionGateway? workSessionGateway = null)
    {
        _store = store;
        _dbFactory = dbFactory;
        _companionService = companionService;
        _recruitmentService = recruitmentService;
        _channel = channel;
        _streamBroker = streamBroker;
        _logger = logger;
        _options = options ?? new DenvBridgeOptions();
        if (httpClient is not null)
        {
            _httpClient = httpClient;
            _ownsHttpClient = false;
        }
        else
        {
            _httpClient = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
            _ownsHttpClient = true;
        }
        _wsFactory = wsFactory ?? (static () => new ClientWebSocket());
        _services = services;
        _peerIdentityService = peerIdentityService;
        _ = peerPairingService; // Denv channels are never inserted into the mTLS peer_devices table.
        _peerPolicyService = peerPolicyService;
        _delegationAuthorizer = delegationAuthorizer;
        _delegationExecutor = delegationExecutor;
        _nodeCatalogProvider = nodeCatalogProvider;
        _workSessionGateway = workSessionGateway;
    }

    public string? ActiveAccountSubject
    {
        get { lock (_accountLock) return _activeAccountSubject; }
    }

    public async Task SetActiveAccountAsync(string? accountSubject, string? clientAppId = null, CancellationToken ct = default)
    {
        var normalizedSub = string.IsNullOrWhiteSpace(accountSubject) ? null : accountSubject.Trim();
        var normalizedApp = string.IsNullOrWhiteSpace(clientAppId) ? null : clientAppId.Trim();
        lock (_accountLock)
        {
            if (string.Equals(_activeAccountSubject, normalizedSub, StringComparison.Ordinal)
                && string.Equals(_activeClientAppId, normalizedApp, StringComparison.Ordinal))
            {
                return;
            }
            _activeAccountSubject = normalizedSub;
            _activeClientAppId = normalizedApp;
        }

        if (_store.IsStoreCorrupt) return;
        foreach (var binding in _store.ListAll())
        {
            if (!string.Equals(binding.AuthSource, "lincube_account", StringComparison.OrdinalIgnoreCase))
                continue;

            var matches = !string.IsNullOrWhiteSpace(normalizedSub)
                && string.Equals(binding.AccountSubject, normalizedSub, StringComparison.Ordinal);

            if (!matches)
            {
                if (_sessions.TryRemove(binding.Id, out var active))
                {
                    await active.StopAsync().ConfigureAwait(false);
                }
            }
            else if (!binding.Paused && _options.AutoConnectOnStartup)
            {
                StartOrRestartSession(binding);
            }
        }
    }

    private bool IsBindingAllowedForCurrentAccount(DenvBridgeBindingRecord binding) =>
        DenvBridgeBindingStore.IsVisibleToAccount(binding, ActiveAccountSubject);

    public static string FormatPeerDeviceId(string bindingId) => $"{DenvPeerDevicePrefix}{bindingId.Trim()}";

    public void SetWorkspaceDelegationExecutor(IDenvWorkspaceDelegationExecutor executor) =>
        _delegationExecutor = executor;

    public void SetNodeCatalogProvider(IDenvNodeCatalogProvider provider) =>
        _nodeCatalogProvider = provider;

    public void SetWorkSessionGateway(IDenvWorkSessionGateway gateway) =>
        _workSessionGateway = gateway;

    public void SetInboundRemoteToolHandlers(
        Func<RemoteToolInvokeRequestDto, CancellationToken, Task<RemoteToolInvokeResultDto>> invokeHandler,
        Func<RemoteToolCancelRequestDto, CancellationToken, Task<RemoteToolCancelResultDto>>? cancelHandler = null)
    {
        _inboundRemoteToolHandler = invokeHandler;
        _inboundRemoteToolCancelHandler = cancelHandler;
    }

    public void SetP2pSignalHandler(Func<string, DenvP2pSignalDto, CancellationToken, Task<DenvP2pSignalDto?>> handler) =>
        _inboundP2pSignalHandler = handler;

    public void SetUserPeerScopeFactory(Func<CancellationToken, ValueTask<(IServiceProvider Services, IAsyncDisposable? Lease)>> factory) =>
        _userPeerScopeFactory = factory;

    public static bool TryParseDenvPeerDeviceId(string? deviceId, out string bindingId)
    {
        bindingId = string.Empty;
        if (string.IsNullOrWhiteSpace(deviceId)) return false;
        var trimmed = deviceId.Trim();
        if (!trimmed.StartsWith(DenvPeerDevicePrefix, StringComparison.OrdinalIgnoreCase)) return false;
        var raw = trimmed[DenvPeerDevicePrefix.Length..].Trim();
        if (string.IsNullOrWhiteSpace(raw)) return false;
        bindingId = raw;
        return true;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _hostStopToken = stoppingToken;
        SubscribeCompanionEvents();

        if (!_store.IsStoreCorrupt)
        {
            // One-time automatic migration + plaintext scrub for any legacy bindings.json files.
            var migrationErrors = await _store.MigrateLegacyPlaintextTokensAsync(stoppingToken).ConfigureAwait(false);
            foreach (var (bindingId, errMsg) in migrationErrors)
            {
                _logger.LogWarning("DenvBridge credential migration failed for binding {BindingId}: {Error}", bindingId, errMsg);
            }

            // Project existing Denv bindings into unified peer_grants/peer_access_policies (never into mTLS peer_devices)
            // and backfill LocalDeviceId from IPeerIdentityService for unified identity correlation.
            var startupIdentity = await TryEnsureLocalPeerIdentityAsync(stoppingToken).ConfigureAwait(false);
            foreach (var binding in _store.ListAll())
            {
                try
                {
                    if (string.IsNullOrWhiteSpace(binding.LocalDeviceId) && !string.IsNullOrWhiteSpace(startupIdentity?.LocalDeviceId))
                    {
                        binding.LocalDeviceId = startupIdentity.LocalDeviceId;
                        _store.AddOrUpdate(binding);
                    }
                    await ProjectBindingGrantToPeersAsync(binding, startupIdentity, stoppingToken).ConfigureAwait(false);
                }
                catch (Exception ex)
                {
                    _logger.LogDebug(ex, "DenvBridge startup Peers grant projection skipped for binding {BindingId}.", binding.Id);
                }
            }

            if (_options.AutoConnectOnStartup)
            {
                foreach (var binding in _store.ListAll())
                {
                    if (!IsBindingAllowedForCurrentAccount(binding))
                        continue;
                    StartOrRestartSession(binding);
                }
            }
        }
        else
        {
            _logger.LogError("DenvBridge binding store is corrupt and preserved untouched on disk: {Error}", _store.StoreError);
        }

        try
        {
            await Task.Delay(Timeout.InfiniteTimeSpan, stoppingToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            // Normal shutdown
        }
        finally
        {
            UnsubscribeCompanionEvents();
            await StopAllSessionsAsync().ConfigureAwait(false);
        }
    }

    public override void Dispose()
    {
        UnsubscribeCompanionEvents();
        if (_ownsHttpClient) _httpClient.Dispose();
        base.Dispose();
    }

    // ── Public HTTP-backed APIs ──

    public async Task<DenvBridgeDiscoverDto> DiscoverAsync(Guid tenantId, CancellationToken ct = default)
    {
        var companions = await _companionService.ListActiveCompanionsCoreAsync(tenantId, ct).ConfigureAwait(false);
        var bindings = _store.ListForTenant(tenantId);
        var localIdentity = await TryEnsureLocalPeerIdentityAsync(ct).ConfigureAwait(false);
        return new DenvBridgeDiscoverDto(
            Service: "tinadec-office",
            Version: _options.ServiceVersion,
            HostLabel: localIdentity?.DisplayName is { Length: > 0 } idName ? idName : _options.HostLabel,
            GatewayUrl: _options.DefaultGatewayUrl,
            CompanionCount: companions.Count,
            BindingsCount: bindings.Count,
            BridgeReady: !_store.IsStoreCorrupt,
            StoreStatus: _store.StoreStatus,
            StoreError: _store.StoreError,
            LocalDeviceId: localIdentity?.LocalDeviceId,
            CertificateFingerprint: localIdentity?.LocalFingerprint);
    }

    public async Task<IReadOnlyList<DenvBridgeBindingDto>> ListBindingsAsync(Guid tenantId, CancellationToken ct = default)
    {
        var companions = await _companionService.ListActiveCompanionsCoreAsync(tenantId, ct).ConfigureAwait(false);
        if (_store.IsStoreCorrupt)
        {
            return
            [
                new DenvBridgeBindingDto(
                    Id: "binding-store-corrupt",
                    NodeId: string.Empty,
                    ServerUrl: string.Empty,
                    SpaceId: string.Empty,
                    SpaceName: "Binding Store",
                    Status: "binding_store_corrupt",
                    Paused: false,
                    LastError: _store.StoreError ?? "Denv bridge binding store is corrupt and preserved untouched on disk.",
                    LastConnectedAt: null,
                    LastHeartbeatAt: null,
                    SyncedCompanionCount: 0,
                    TotalCompanionCount: companions.Count,
                    CreatedAt: DateTimeOffset.UtcNow)
            ];
        }

        var activeSub = ActiveAccountSubject;
        var bindings = string.IsNullOrWhiteSpace(activeSub)
            ? _store.ListForTenant(tenantId)
            : _store.ListForTenantAndAccount(tenantId, activeSub);
        var list = new List<DenvBridgeBindingDto>(bindings.Count);
        foreach (var b in bindings)
        {
            var policy = await TryGetBindingPolicyAsync(b.Id, ct).ConfigureAwait(false);
            list.Add(ToBindingDto(b, companions, policy));
        }
        return list;
    }

    public async Task<DenvBridgeBindingDto> PairAsync(Guid tenantId, DenvBridgePairRequest request, CancellationToken ct = default)
    {
        if (_store.IsStoreCorrupt)
        {
            throw new CompanionException(
                "binding_store_corrupt",
                $"Cannot save new binding while binding store is corrupt: {_store.StoreError}",
                500);
        }

        var serverUrl = (request.ServerUrl ?? string.Empty).Trim().TrimEnd('/');
        var code = (request.Code ?? string.Empty).Trim();
        if (string.IsNullOrEmpty(serverUrl))
            throw new CompanionException("validation_error", "server_url is required.", 400);
        if (string.IsNullOrEmpty(code))
            throw new CompanionException("validation_error", "code is required.", 400);
        if (!Uri.TryCreate(serverUrl, UriKind.Absolute, out var uri) || (uri.Scheme != "http" && uri.Scheme != "https"))
            throw new CompanionException("validation_error", "server_url must be a valid http(s) URL.", 400);

        var localIdentity = await TryEnsureLocalPeerIdentityAsync(ct).ConfigureAwait(false);
        var defaultHost = string.IsNullOrWhiteSpace(localIdentity?.DisplayName) ? _options.HostLabel : localIdentity.DisplayName;
        var hostLabel = string.IsNullOrWhiteSpace(request.HostLabel) ? defaultHost : request.HostLabel.Trim();
        var nodeName = string.IsNullOrWhiteSpace(request.NodeName)
            ? (string.IsNullOrWhiteSpace(localIdentity?.DisplayName) ? $"TinadecOffice ({hostLabel})" : localIdentity.DisplayName)
            : request.NodeName.Trim();
        var gatewayUrl = string.IsNullOrWhiteSpace(request.GatewayUrl) ? _options.DefaultGatewayUrl : request.GatewayUrl.Trim().TrimEnd('/');

        var pairEndpoint = $"{serverUrl}/api/v1/office-bridge/pair";
        using var resp = await _httpClient.PostAsJsonAsync(pairEndpoint, new
        {
            code,
            node_name = nodeName,
            host_label = hostLabel,
            gateway_url = gatewayUrl,
            version = _options.ServiceVersion,
            local_device_id = localIdentity?.LocalDeviceId,
            certificate_fingerprint = localIdentity?.LocalFingerprint,
            protocol_version = 1,
            node_kind = "office_desktop",
            os = DetectNodeOs(),
            arch = DetectNodeArch(),
            capabilities = new[] { "chat", "companion_sync", "workspace_delegation" }
        }, WireJson, ct).ConfigureAwait(false);

        if (!resp.IsSuccessStatusCode)
        {
            var errBody = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            var errMsg = ExtractRemoteErrorMessage(errBody) ?? $"Denv server rejected pairing ({(int)resp.StatusCode}).";
            throw new CompanionException("denv_pair_failed", errMsg, (int)resp.StatusCode >= 400 && (int)resp.StatusCode < 500 ? (int)resp.StatusCode : 502);
        }

        var redeemed = await resp.Content.ReadFromJsonAsync<DenvPairRedeemResponse>(WireJson, ct).ConfigureAwait(false)
            ?? throw new CompanionException("denv_pair_invalid", "Denv server returned an empty pairing response.", 502);

        if (string.IsNullOrWhiteSpace(redeemed.NodeId) || string.IsNullOrWhiteSpace(redeemed.NodeToken))
            throw new CompanionException("denv_pair_invalid", "Denv server pairing response missing node_id or node_token.", 502);

        var wsUrl = string.IsNullOrWhiteSpace(redeemed.WsUrl)
            ? BuildWsUrlFromHttp(serverUrl)
            : redeemed.WsUrl.StartsWith("/", StringComparison.Ordinal)
                ? BuildWsOriginFromHttp(serverUrl) + redeemed.WsUrl
                : redeemed.WsUrl;

        var bindingId = Guid.NewGuid().ToString("N");
        var secretRef = await _store.SaveNodeTokenAsync(bindingId, redeemed.NodeToken, ct).ConfigureAwait(false);

        var record = new DenvBridgeBindingRecord
        {
            Id = bindingId,
            TenantId = tenantId,
            NodeId = redeemed.NodeId,
            NodeTokenSecretRef = secretRef,
            LegacyPlaintextNodeToken = null,
            ServerUrl = serverUrl,
            WsUrl = wsUrl,
            SpaceId = redeemed.SpaceId,
            SpaceName = string.IsNullOrWhiteSpace(redeemed.SpaceName) ? redeemed.SpaceId : redeemed.SpaceName,
            NodeName = nodeName,
            LocalDeviceId = localIdentity?.LocalDeviceId,
            HostLabel = hostLabel,
            GatewayUrl = gatewayUrl,
            Paused = false,
            CreatedAt = DateTimeOffset.UtcNow
        };
        var saved = _store.AddOrUpdate(record);
        await ProjectBindingGrantToPeersAsync(saved, localIdentity, ct).ConfigureAwait(false);
        SubscribeCompanionEvents();
        StartOrRestartSession(saved);

        var companions = await _companionService.ListActiveCompanionsCoreAsync(tenantId, ct).ConfigureAwait(false);
        var policy = await TryGetBindingPolicyAsync(saved.Id, ct).ConfigureAwait(false);
        return ToBindingDto(saved, companions, policy);
    }

    public async Task<DenvNetworkDirectoryDto> ListNetworksAsync(
        Guid tenantId,
        string officialHubUrl,
        string accountSubject,
        string logtoAccessToken,
        CancellationToken ct = default)
    {
        var hubBase = officialHubUrl.Trim().TrimEnd('/');
        if (string.IsNullOrWhiteSpace(hubBase))
            throw new CompanionException("validation_error", "Denv network hub URL is not configured.", 400);
        if (string.IsNullOrWhiteSpace(logtoAccessToken))
            throw new CompanionException("account_required", "Sign in with your Lincube account to browse Denv networks.", 401);

        var localIdentity = await TryEnsureLocalPeerIdentityAsync(ct).ConfigureAwait(false);
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{hubBase}/api/v1/office-bridge/networks");
        req.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", logtoAccessToken);
        req.Headers.Accept.Add(new System.Net.Http.Headers.MediaTypeWithQualityHeaderValue("application/json"));
        req.Headers.TryAddWithoutValidation("User-Agent", "TinadecOffice");
        if (!string.IsNullOrWhiteSpace(localIdentity?.LocalDeviceId))
            req.Headers.TryAddWithoutValidation("X-Office-Device-Id", localIdentity.LocalDeviceId);

        using var resp = await _httpClient.SendAsync(req, ct).ConfigureAwait(false);
        if (!resp.IsSuccessStatusCode)
        {
            var errBody = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            var errMsg = ExtractRemoteErrorMessage(errBody) ?? $"Official network directory returned {(int)resp.StatusCode}.";
            throw new CompanionException("denv_networks_failed", errMsg, (int)resp.StatusCode >= 400 && (int)resp.StatusCode < 500 ? (int)resp.StatusCode : 502);
        }

        var raw = await resp.Content.ReadFromJsonAsync<DenvNetworkDirectoryDto>(WireJson, ct).ConfigureAwait(false)
            ?? throw new CompanionException("denv_networks_invalid", "Empty response from Official network directory.", 502);

        var existing = _store.ListForTenantAndAccount(tenantId, accountSubject);
        var annotated = raw.Networks.Select(net =>
        {
            var netUrl = (net.ServerUrl ?? string.Empty).Trim().TrimEnd('/');
            var match = existing.FirstOrDefault(b =>
                string.Equals(b.ServerUrl.TrimEnd('/'), netUrl, StringComparison.OrdinalIgnoreCase)
                && string.Equals(b.SpaceId, net.SpaceId, StringComparison.Ordinal));
            return net with
            {
                Connected = match is not null,
                BindingId = match?.Id,
            };
        }).ToList();

        return raw with
        {
            DeviceId = string.IsNullOrWhiteSpace(raw.DeviceId) ? localIdentity?.LocalDeviceId : raw.DeviceId,
            Networks = annotated,
        };
    }

    public async Task<DenvBridgeBindingDto> ConnectNetworkAsync(
        Guid tenantId,
        string officialHubUrl,
        string accountSubject,
        string clientAppId,
        string logtoAccessToken,
        DenvConnectNetworkRequest request,
        CancellationToken ct = default)
    {
        if (_store.IsStoreCorrupt)
        {
            throw new CompanionException(
                "binding_store_corrupt",
                $"Cannot save new binding while binding store is corrupt: {_store.StoreError}",
                500);
        }
        var hubBase = officialHubUrl.Trim().TrimEnd('/');
        if (string.IsNullOrWhiteSpace(hubBase))
            throw new CompanionException("validation_error", "Denv network hub URL is not configured.", 400);
        if (string.IsNullOrWhiteSpace(logtoAccessToken))
            throw new CompanionException("account_required", "Sign in with your Lincube account to connect a Denv network.", 401);

        var targetUrl = string.IsNullOrWhiteSpace(request.ServerUrl) ? hubBase : request.ServerUrl.Trim().TrimEnd('/');
        if (!Uri.TryCreate(targetUrl, UriKind.Absolute, out var targetUri) || (targetUri.Scheme != "http" && targetUri.Scheme != "https"))
            throw new CompanionException("validation_error", "server_url must be a valid http(s) URL.", 400);

        await SetActiveAccountAsync(accountSubject, clientAppId, ct).ConfigureAwait(false);
        var localIdentity = await TryEnsureLocalPeerIdentityAsync(ct).ConfigureAwait(false);
        var defaultHost = string.IsNullOrWhiteSpace(localIdentity?.DisplayName) ? _options.HostLabel : localIdentity.DisplayName;
        var hostLabel = string.IsNullOrWhiteSpace(request.HostLabel) ? defaultHost : request.HostLabel.Trim();
        var nodeName = string.IsNullOrWhiteSpace(request.NodeName)
            ? (string.IsNullOrWhiteSpace(localIdentity?.DisplayName) ? $"TinadecOffice ({hostLabel})" : localIdentity.DisplayName)
            : request.NodeName.Trim();
        var gatewayUrl = string.IsNullOrWhiteSpace(request.GatewayUrl) ? _options.DefaultGatewayUrl : request.GatewayUrl.Trim().TrimEnd('/');

        // 1. Ask Official Cloud for either direct Official binding or a short-lived self-host pair_ticket.
        using var officialReq = new HttpRequestMessage(HttpMethod.Post, $"{hubBase}/api/v1/office-bridge/official-pair");
        officialReq.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", logtoAccessToken);
        officialReq.Headers.TryAddWithoutValidation("User-Agent", "TinadecOffice");
        if (!string.IsNullOrWhiteSpace(localIdentity?.LocalDeviceId))
            officialReq.Headers.TryAddWithoutValidation("X-Office-Device-Id", localIdentity.LocalDeviceId);
        officialReq.Content = JsonContent.Create(new
        {
            server_url = targetUrl,
            space_id = request.SpaceId,
            channel_id = request.ChannelId,
            node_name = nodeName,
            host_label = hostLabel,
            gateway_url = gatewayUrl,
            device_id = localIdentity?.LocalDeviceId,
            node_kind = "office_desktop",
            os = DetectNodeOs(),
            arch = DetectNodeArch(),
            version = _options.ServiceVersion,
            protocol_version = 1,
            capabilities = new[] { "chat", "companion_sync", "workspace_delegation" },
        }, options: WireJson);

        using var officialResp = await _httpClient.SendAsync(officialReq, ct).ConfigureAwait(false);
        if (!officialResp.IsSuccessStatusCode)
        {
            var errBody = await officialResp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            var errMsg = ExtractRemoteErrorMessage(errBody) ?? $"Official cloud rejected network bind ({(int)officialResp.StatusCode}).";
            throw new CompanionException("denv_pair_failed", errMsg, (int)officialResp.StatusCode >= 400 && (int)officialResp.StatusCode < 500 ? (int)officialResp.StatusCode : 502);
        }

        using var doc = await JsonDocument.ParseAsync(await officialResp.Content.ReadAsStreamAsync(ct).ConfigureAwait(false), cancellationToken: ct).ConfigureAwait(false);
        var root = doc.RootElement;
        var mode = root.TryGetProperty("mode", out var mEl) ? mEl.GetString() : "direct";

        DenvPairRedeemResponse redeemed;
        if (string.Equals(mode, "ticket", StringComparison.OrdinalIgnoreCase))
        {
            var pairTicket = root.TryGetProperty("pair_ticket", out var ptEl) ? ptEl.GetString() : null;
            if (string.IsNullOrWhiteSpace(pairTicket))
                throw new CompanionException("denv_pair_invalid", "Official cloud did not return a pair_ticket.", 502);

            using var selfReq = new HttpRequestMessage(HttpMethod.Post, $"{targetUrl}/api/v1/office-bridge/pair-with-ticket");
            selfReq.Headers.TryAddWithoutValidation("User-Agent", "TinadecOffice");
            selfReq.Content = JsonContent.Create(new
            {
                pair_ticket = pairTicket,
                space_id = request.SpaceId,
                node_name = nodeName,
                host_label = hostLabel,
                gateway_url = gatewayUrl,
                device_id = localIdentity?.LocalDeviceId,
                node_kind = "office_desktop",
                os = DetectNodeOs(),
                arch = DetectNodeArch(),
                version = _options.ServiceVersion,
                protocol_version = 1,
                capabilities = new[] { "chat", "companion_sync", "workspace_delegation" },
            }, options: WireJson);

            using var selfResp = await _httpClient.SendAsync(selfReq, ct).ConfigureAwait(false);
            if (!selfResp.IsSuccessStatusCode)
            {
                var errBody = await selfResp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
                var errMsg = ExtractRemoteErrorMessage(errBody) ?? $"Target Denv server rejected ticket pairing ({(int)selfResp.StatusCode}).";
                throw new CompanionException("denv_pair_failed", errMsg, (int)selfResp.StatusCode >= 400 && (int)selfResp.StatusCode < 500 ? (int)selfResp.StatusCode : 502);
            }
            redeemed = await selfResp.Content.ReadFromJsonAsync<DenvPairRedeemResponse>(WireJson, ct).ConfigureAwait(false)
                ?? throw new CompanionException("denv_pair_invalid", "Target Denv server returned an empty pairing response.", 502);
        }
        else
        {
            redeemed = JsonSerializer.Deserialize<DenvPairRedeemResponse>(root.GetRawText(), WireJson)
                ?? throw new CompanionException("denv_pair_invalid", "Official cloud returned an empty pairing response.", 502);
        }

        if (string.IsNullOrWhiteSpace(redeemed.NodeId) || string.IsNullOrWhiteSpace(redeemed.NodeToken))
            throw new CompanionException("denv_pair_invalid", "Pairing response missing node_id or node_token.", 502);

        var wsUrl = string.IsNullOrWhiteSpace(redeemed.WsUrl)
            ? BuildWsUrlFromHttp(targetUrl)
            : redeemed.WsUrl.StartsWith("/", StringComparison.Ordinal)
                ? BuildWsOriginFromHttp(targetUrl) + redeemed.WsUrl
                : redeemed.WsUrl;

        var bindingId = Guid.NewGuid().ToString("N");
        var secretRef = await _store.SaveNodeTokenAsync(bindingId, redeemed.NodeToken, ct).ConfigureAwait(false);
        var record = new DenvBridgeBindingRecord
        {
            Id = bindingId,
            TenantId = tenantId,
            NodeId = redeemed.NodeId,
            NodeTokenSecretRef = secretRef,
            LegacyPlaintextNodeToken = null,
            ServerUrl = targetUrl,
            WsUrl = wsUrl,
            SpaceId = redeemed.SpaceId,
            SpaceName = string.IsNullOrWhiteSpace(redeemed.SpaceName) ? redeemed.SpaceId : redeemed.SpaceName,
            NodeName = nodeName,
            LocalDeviceId = localIdentity?.LocalDeviceId,
            AccountSubject = accountSubject,
            ClientAppId = clientAppId,
            AuthSource = "lincube_account",
            HostLabel = hostLabel,
            GatewayUrl = gatewayUrl,
            Paused = false,
            CreatedAt = DateTimeOffset.UtcNow,
        };
        var saved = _store.AddOrUpdate(record);
        await ProjectBindingGrantToPeersAsync(saved, localIdentity, ct).ConfigureAwait(false);
        SubscribeCompanionEvents();
        StartOrRestartSession(saved);

        var companions = await _companionService.ListActiveCompanionsCoreAsync(tenantId, ct).ConfigureAwait(false);
        var policy = await TryGetBindingPolicyAsync(saved.Id, ct).ConfigureAwait(false);
        return ToBindingDto(saved, companions, policy);
    }

    public async Task<DenvBridgeBindingDto> ReconnectAsync(Guid tenantId, string bindingId, CancellationToken ct = default)
    {
        var binding = _store.GetForTenant(tenantId, bindingId)
            ?? throw new CompanionException("denv_binding_not_found", "Denv bridge binding not found.", 404);
        if (!IsBindingAllowedForCurrentAccount(binding))
        {
            throw new CompanionException("account_required", "Please sign in with the matching Lincube account to reconnect this network.", 401);
        }
        if (binding.Paused)
        {
            binding.Paused = false;
            _store.UpdatePaused(binding.Id, false);
        }
        await ProjectBindingGrantToPeersAsync(binding, null, ct).ConfigureAwait(false);
        StartOrRestartSession(binding);
        var companions = await _companionService.ListActiveCompanionsCoreAsync(tenantId, ct).ConfigureAwait(false);
        var policy = await TryGetBindingPolicyAsync(binding.Id, ct).ConfigureAwait(false);
        return ToBindingDto(binding, companions, policy);
    }

    public async Task<DenvBridgeBindingDto> DisconnectAsync(Guid tenantId, string bindingId, CancellationToken ct = default)
    {
        var binding = _store.GetForTenant(tenantId, bindingId)
            ?? throw new CompanionException("denv_binding_not_found", "Denv bridge binding not found.", 404);

        if (_sessions.TryRemove(binding.Id, out var session))
        {
            await session.StopAsync().ConfigureAwait(false);
        }
        var companions = await _companionService.ListActiveCompanionsCoreAsync(tenantId, ct).ConfigureAwait(false);
        var policy = await TryGetBindingPolicyAsync(binding.Id, ct).ConfigureAwait(false);
        return ToBindingDto(binding, companions, policy);
    }

    public async Task<bool> UnbindAsync(Guid tenantId, string bindingId, CancellationToken ct = default)
    {
        var binding = _store.GetForTenant(tenantId, bindingId);
        if (binding is null) return false;

        if (_sessions.TryRemove(binding.Id, out var session))
        {
            await session.StopAsync().ConfigureAwait(false);
        }
        var removed = await _store.RemoveAsync(binding.Id, ct).ConfigureAwait(false);
        await RemoveBindingGrantFromPeersAsync(binding.Id, ct).ConfigureAwait(false);
        return removed;
    }

    public async Task<IReadOnlyList<DenvBridgeCompanionSyncItemDto>> GetCompanionSyncStatesAsync(
        Guid tenantId,
        Guid companionId,
        CancellationToken ct = default)
    {
        await RequireCompanionOwnershipAsync(tenantId, companionId, ct).ConfigureAwait(false);

        var bindings = _store.ListForTenant(tenantId);
        var items = new List<DenvBridgeCompanionSyncItemDto>(bindings.Count);
        foreach (var b in bindings)
        {
            var status = _sessions.TryGetValue(b.Id, out var s) ? s.Status : (b.Paused ? "paused" : "offline");
            var policy = await TryGetBindingPolicyAsync(b.Id, ct).ConfigureAwait(false);
            items.Add(new DenvBridgeCompanionSyncItemDto(
                BindingId: b.Id,
                NodeId: b.NodeId,
                ServerUrl: b.ServerUrl,
                SpaceId: b.SpaceId,
                SpaceName: b.SpaceName,
                Status: status,
                SyncEnabled: ResolveEffectiveCompanionSync(b.Id, companionId, policy)));
        }
        return items;
    }

    public async Task<bool> SetCompanionSyncAsync(
        Guid tenantId,
        Guid companionId,
        string bindingId,
        bool syncEnabled,
        CancellationToken ct = default)
    {
        await RequireCompanionOwnershipAsync(tenantId, companionId, ct).ConfigureAwait(false);

        var binding = _store.GetForTenant(tenantId, bindingId)
            ?? throw new CompanionException("denv_binding_not_found", "Denv bridge binding not found.", 404);

        _store.SetCompanionSyncEnabled(binding.Id, companionId, syncEnabled);
        await SynchronizePolicyCompanionToggleAsync(binding.Id, companionId, syncEnabled, ct).ConfigureAwait(false);

        if (_sessions.TryGetValue(binding.Id, out var session))
        {
            await PushFullRosterAsync(session, ct).ConfigureAwait(false);
        }
        return syncEnabled;
    }

    /// <summary>
    /// Called when a unified <see cref="PeerAccessPolicyDto"/> is updated for a Denv channel grant
    /// (<c>controllerDeviceId = "denv:&lt;bindingId&gt;"</c>), immediately re-pushing companion roster sync.
    /// </summary>
    public async Task NotifyPeerPolicyUpdatedAsync(string controllerDeviceId, CancellationToken ct = default)
    {
        if (!TryParseDenvPeerDeviceId(controllerDeviceId, out var bindingId)) return;
        if (_sessions.TryGetValue(bindingId, out var session))
        {
            await PushFullRosterAsync(session, ct).ConfigureAwait(false);
        }
    }

    /// <summary>
    /// Projects all bindings for <paramref name="tenantId"/> into unified <see cref="PeerDeviceDto"/>
    /// records (enabling <c>GET /api/v1/peers/devices</c> to return live Denv channel status alongside LAN/Relay).
    /// </summary>
    public async Task<IReadOnlyList<PeerDeviceDto>> BuildUnifiedPeerDevicesAsync(Guid tenantId, CancellationToken ct = default)
    {
        var bindings = await ListBindingsAsync(tenantId, ct).ConfigureAwait(false);
        if (bindings.Count == 0) return [];
        var localIdentity = await TryEnsureLocalPeerIdentityAsync(ct).ConfigureAwait(false);
        var results = new List<PeerDeviceDto>(bindings.Count);
        foreach (var dto in bindings)
        {
            if (string.Equals(dto.Id, "binding-store-corrupt", StringComparison.Ordinal)) continue;
            var policy = await TryGetBindingPolicyAsync(dto.Id, ct).ConfigureAwait(false);
            results.Add(ToUnifiedPeerDeviceDto(dto, localIdentity, policy));
        }
        return results;
    }

    public async Task<PeerDeviceDto> ToUnifiedPeerDeviceDtoAsync(DenvBridgeBindingDto dto, CancellationToken ct = default)
    {
        var localIdentity = await TryEnsureLocalPeerIdentityAsync(ct).ConfigureAwait(false);
        var policy = await TryGetBindingPolicyAsync(dto.Id, ct).ConfigureAwait(false);
        return ToUnifiedPeerDeviceDto(dto, localIdentity, policy);
    }

    public static string MapDenvStatusToPeerState(string? denvStatus, bool paused)
    {
        if (paused) return "unauthorized";
        return (denvStatus ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            "connected" => "ready",
            "connecting" or "reconnecting" => "connecting",
            "paused" or "credential_error" => "unauthorized",
            "binding_store_corrupt" => "error",
            _ => "disconnected"
        };
    }

    private static PeerDeviceDto ToUnifiedPeerDeviceDto(
        DenvBridgeBindingDto dto,
        PeerLocalIdentitySnapshot? localIdentity,
        PeerAccessPolicyDto? policy)
    {
        var fingerprint = localIdentity?.LocalFingerprint is { Length: 64 } fp
            ? fp
            : ComputeFallbackFingerprint(dto.ServerUrl, dto.SpaceId);
        var lastState = MapDenvStatusToPeerState(dto.Status, dto.Paused);
        return new PeerDeviceDto
        {
            DeviceId = FormatPeerDeviceId(dto.Id),
            DisplayName = string.IsNullOrWhiteSpace(dto.SpaceName) ? dto.ServerUrl : dto.SpaceName,
            Transport = "denv",
            Address = dto.ServerUrl,
            RemoteDeviceId = string.IsNullOrWhiteSpace(dto.NodeId) ? dto.Id : dto.NodeId,
            CertificateFingerprint = fingerprint,
            ProtocolMajor = 1,
            ProtocolMinor = 0,
            AccountIdentity = dto.ServerUrl,
            OrganizationId = dto.SpaceId,
            PairedAt = dto.CreatedAt.ToUnixTimeMilliseconds(),
            LastConnectedAt = dto.LastConnectedAt?.ToUnixTimeMilliseconds(),
            ConnectionDesired = !dto.Paused && lastState != "disconnected",
            AdoptSessions = false,
            LastState = lastState,
            LastFailureCode = dto.LastError ?? (dto.Paused ? "paused" : null),
            AccessRevision = policy?.Revision,
            DenvBindingId = dto.Id,
            LocalDeviceId = !string.IsNullOrWhiteSpace(dto.LocalDeviceId) ? dto.LocalDeviceId : localIdentity?.LocalDeviceId,
            DenvNodeId = dto.NodeId,
            DenvSpaceName = dto.SpaceName,
            DenvStatus = dto.Status,
            DenvPaused = dto.Paused,
            SyncedCompanionCount = dto.SyncedCompanionCount,
            TotalCompanionCount = dto.TotalCompanionCount
        };
    }

    /// <summary>Triggers an immediate roster push to all connected bindings for a tenant.</summary>
    public async Task PushRosterForTenantAsync(Guid tenantId, CancellationToken ct = default)
    {
        var targets = _sessions.Values.Where(s => s.Binding.TenantId == tenantId).ToList();
        foreach (var session in targets)
        {
            try
            {
                await PushFullRosterAsync(session, ct).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "Roster sync push failed for binding {BindingId}.", session.Binding.Id);
            }
        }
    }

    private async Task RequireCompanionOwnershipAsync(Guid tenantId, Guid companionId, CancellationToken ct)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
        var exists = await db.Companions.AsNoTracking()
            .AnyAsync(x => x.Id == companionId && x.TenantId == tenantId && x.Status != "archived", ct)
            .ConfigureAwait(false);
        if (!exists)
        {
            throw new CompanionException("companion_not_found", "Companion not found.", 404);
        }
    }

    // ── CompanionService Domain Event Subscriptions ──

    private void SubscribeCompanionEvents()
    {
        if (Interlocked.Exchange(ref _eventsSubscribed, 1) != 0) return;
        _companionService.CompanionChanged += OnCompanionChanged;
        _companionService.CompanionMembershipChanged += OnCompanionMembershipChanged;
        _companionService.RecruitmentEventCreated += OnRecruitmentEventCreated;
    }

    private void UnsubscribeCompanionEvents()
    {
        if (Interlocked.Exchange(ref _eventsSubscribed, 0) == 0) return;
        _companionService.CompanionChanged -= OnCompanionChanged;
        _companionService.CompanionMembershipChanged -= OnCompanionMembershipChanged;
        _companionService.RecruitmentEventCreated -= OnRecruitmentEventCreated;
    }

    private void OnCompanionChanged(object? sender, CompanionChangedEventArgs e)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                await PushRosterForTenantAsync(e.TenantId, _hostStopToken).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "Failed to push roster after CompanionChanged for {CompanionId}.", e.CompanionId);
            }
        });
    }

    private void OnCompanionMembershipChanged(object? sender, CompanionMembershipChangedEventArgs e)
    {
        if (!string.Equals(e.Action, "added", StringComparison.OrdinalIgnoreCase)) return;
        if (!TryParseDenvThreadKey(e.ExternalThreadKey, out var bindingId, out var denvConvId, out var topicId)) return;
        if (!_sessions.TryGetValue(bindingId, out var session)) return;

        var dispatchId = !string.IsNullOrWhiteSpace(e.ExternalThreadKey)
            && _activeThreadDispatches.TryGetValue(e.ExternalThreadKey, out var activeDisp)
            ? activeDisp
            : null;

        _ = Task.Run(async () =>
        {
            try
            {
                await using var db = await _dbFactory.CreateDbContextAsync(_hostStopToken).ConfigureAwait(false);
                var comp = await db.Companions.AsNoTracking()
                    .SingleOrDefaultAsync(x => x.Id == e.CompanionId && x.TenantId == e.TenantId, _hostStopToken)
                    .ConfigureAwait(false);
                if (comp is null) return;

                await session.SendFrameAsync("group.add_companion", null, new
                {
                    dispatch_id = dispatchId,
                    conversation_id = denvConvId,
                    topic_id = topicId,
                    companion_id = comp.Id.ToString("D"),
                    companion_name = comp.Name,
                    avatar = comp.AvatarKey ?? string.Empty,
                    role_summary = comp.Tagline ?? string.Empty
                }, _hostStopToken).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "Failed to push group.add_companion for binding {BindingId}.", bindingId);
            }
        });
    }

    private void OnRecruitmentEventCreated(object? sender, RecruitmentEventNotificationArgs e)
    {
        if (!TryParseDenvThreadKey(e.Event.ExternalThreadKey, out var bindingId, out var denvConvId, out var topicId)) return;
        if (!_sessions.TryGetValue(bindingId, out var session)) return;

        // Attach active dispatch_id when triggered inside an active Denv dispatch run.
        var dispatchId = string.Empty;
        if (e.Event.RunId is { } runId && _activeRunDispatches.TryGetValue(runId, out var runDisp))
        {
            dispatchId = runDisp;
        }
        else if (!string.IsNullOrWhiteSpace(e.Event.ExternalThreadKey)
            && _activeThreadDispatches.TryGetValue(e.Event.ExternalThreadKey, out var threadDisp))
        {
            dispatchId = threadDisp;
        }

        _ = Task.Run(async () =>
        {
            try
            {
                var card = MapRecruitmentCard(e.Event, denvConvId, topicId);
                await session.SendFrameAsync("chat.recruitment", null, new
                {
                    dispatch_id = dispatchId,
                    conversation_id = denvConvId,
                    topic_id = topicId,
                    companion_id = e.Event.ActorCompanionId.ToString("D"),
                    @event = card
                }, _hostStopToken).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "Failed to push chat.recruitment for binding {BindingId}.", bindingId);
            }
        });
    }

    // ── Session Management & Persistent WS Loop ──

    internal void StartOrRestartSession(DenvBridgeBindingRecord binding)
    {
        if (_sessions.TryRemove(binding.Id, out var existing))
        {
            _ = existing.StopAsync();
        }
        var session = new BindingSession(binding, _hostStopToken);
        _sessions[binding.Id] = session;
        session.LoopTask = Task.Run(() => RunSessionLoopAsync(session));
    }

    private async Task StopAllSessionsAsync()
    {
        var all = _sessions.Values.ToList();
        _sessions.Clear();
        foreach (var s in all)
        {
            await s.StopAsync().ConfigureAwait(false);
        }
    }

    private async Task RunSessionLoopAsync(BindingSession session)
    {
        var backoff = _options.MinReconnectDelay;
        var ct = session.Token;

        while (!ct.IsCancellationRequested)
        {
            string nodeToken;
            try
            {
                nodeToken = await _store.ResolveNodeTokenAsync(session.Binding, ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                break;
            }
            catch (DenvBridgeCredentialException credEx)
            {
                // Preserve binding untouched and surface clear credential_error status.
                session.Status = "credential_error";
                session.LastError = credEx.Message;
                _logger.LogError(credEx, "DenvBridge credential error for binding {BindingId}; binding preserved.", session.Binding.Id);
                return;
            }

            ClientWebSocket? ws = null;
            try
            {
                session.Status = session.LastConnectedAt is null ? "connecting" : "reconnecting";
                ws = _wsFactory();
                ws.Options.SetRequestHeader("Authorization", "Bearer " + nodeToken);
                var uri = BuildNodeWsUri(session.Binding.WsUrl, session.Binding.NodeId);

                await ws.ConnectAsync(uri, ct).ConfigureAwait(false);
                session.AttachSocket(ws);
                session.LastConnectedAt = DateTimeOffset.UtcNow;
                session.LastError = null;
                session.Status = session.Binding.Paused ? "paused" : "connected";
                backoff = _options.MinReconnectDelay;
                var localIdentity = await TryEnsureLocalPeerIdentityAsync(ct).ConfigureAwait(false);
                if (string.IsNullOrWhiteSpace(session.Binding.LocalDeviceId) && !string.IsNullOrWhiteSpace(localIdentity?.LocalDeviceId))
                {
                    session.Binding.LocalDeviceId = localIdentity.LocalDeviceId;
                    _store.AddOrUpdate(session.Binding);
                }

                await session.SendFrameAsync("node.hello", null, new
                {
                    node_id = session.Binding.NodeId,
                    node_name = session.Binding.NodeName,
                    display_name = localIdentity?.DisplayName ?? session.Binding.NodeName,
                    local_device_id = localIdentity?.LocalDeviceId,
                    certificate_fingerprint = localIdentity?.LocalFingerprint,
                    host_label = session.Binding.HostLabel,
                    gateway_url = session.Binding.GatewayUrl,
                    version = _options.ServiceVersion,
                    protocol_version = 1,
                    node_kind = "office_desktop",
                    ring = DenvNodeRings.Office,
                    os = DetectNodeOs(),
                    arch = DetectNodeArch(),
                    capabilities = new[]
                    {
                        "chat",
                        "companion_sync",
                        "workspace_delegation",
                        "unified_node_bus",
                        "work_sessions",
                        "external_agents",
                        "remote_tools",
                        "p2p_signaling"
                    }
                }, ct).ConfigureAwait(false);

                await PushNodeManifestAsync(session, ct).ConfigureAwait(false);
                await PushFullRosterAsync(session, ct).ConfigureAwait(false);

                using var linkCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                var hbTask = RunHeartbeatLoopAsync(session, linkCts.Token);
                var recvTask = RunReceiveLoopAsync(session, ws, linkCts.Token);

                await Task.WhenAny(hbTask, recvTask).ConfigureAwait(false);
                await linkCts.CancelAsync().ConfigureAwait(false);
                try { await Task.WhenAll(hbTask, recvTask).ConfigureAwait(false); } catch { /* expected on cancel */ }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                session.LastError = ex.Message;
                _logger.LogDebug(ex, "DenvBridge WS session {BindingId} disconnected.", session.Binding.Id);
            }
            finally
            {
                session.DetachSocket(ws);
                if (ws is not null)
                {
                    try
                    {
                        if (ws.State is WebSocketState.Open or WebSocketState.CloseReceived)
                            await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "closing", CancellationToken.None).ConfigureAwait(false);
                    }
                    catch { /* ignore close race */ }
                    ws.Dispose();
                }
            }

            if (ct.IsCancellationRequested || session.Unbound) break;

            session.Status = "reconnecting";
            try
            {
                await Task.Delay(backoff, ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            var nextMs = Math.Min(_options.MaxReconnectDelay.TotalMilliseconds, backoff.TotalMilliseconds * 2);
            backoff = TimeSpan.FromMilliseconds(nextMs);
        }

        if (session.Unbound)
            session.Status = "unbound";
        else if (session.Status is not "paused" and not "credential_error")
            session.Status = "offline";
    }

    private async Task RunHeartbeatLoopAsync(BindingSession session, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            var interval = session.HeartbeatInterval > TimeSpan.Zero ? session.HeartbeatInterval : _options.HeartbeatInterval;
            await Task.Delay(interval, ct).ConfigureAwait(false);
            await session.SendFrameAsync("ping", Guid.NewGuid().ToString("N"), new { }, ct).ConfigureAwait(false);
        }
    }

    private async Task RunReceiveLoopAsync(BindingSession session, ClientWebSocket ws, CancellationToken ct)
    {
        var buffer = new byte[16 * 1024];
        using var ms = new MemoryStream();

        while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open)
        {
            ms.SetLength(0);
            WebSocketReceiveResult result;
            do
            {
                result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), ct).ConfigureAwait(false);
                if (result.MessageType == WebSocketMessageType.Close) return;
                if (result.Count > 0) ms.Write(buffer, 0, result.Count);
            } while (!result.EndOfMessage);

            if (result.MessageType != WebSocketMessageType.Text || ms.Length == 0) continue;
            var text = Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);

            DenvWireEnvelope? env;
            try
            {
                env = JsonSerializer.Deserialize<DenvWireEnvelope>(text, WireJson);
            }
            catch
            {
                continue;
            }
            if (env is null || string.IsNullOrWhiteSpace(env.Type)) continue;

            await HandleIncomingFrameAsync(session, env, ct).ConfigureAwait(false);
        }
    }

    private async Task HandleIncomingFrameAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        switch (env.Type)
        {
            case "pong":
                session.LastHeartbeatAt = DateTimeOffset.UtcNow;
                break;

            case "node.welcome":
                if (env.Payload is { ValueKind: JsonValueKind.Object } welcome)
                {
                    if (welcome.TryGetProperty("paused", out var pEl) && pEl.ValueKind is JsonValueKind.True or JsonValueKind.False)
                    {
                        var paused = pEl.GetBoolean();
                        session.Binding.Paused = paused;
                        _store.UpdatePaused(session.Binding.Id, paused);
                        session.Status = paused ? "paused" : "connected";
                    }
                    if (welcome.TryGetProperty("heartbeat_interval_ms", out var hbEl) && hbEl.TryGetInt64(out var hbMs) && hbMs >= 1000)
                    {
                        session.HeartbeatInterval = TimeSpan.FromMilliseconds(hbMs);
                    }
                }
                _ = Task.Run(() => FlushChannelOutboxAsync(session.Binding.Id, session.Token));
                break;

            case "node.paused":
                if (env.Payload is { ValueKind: JsonValueKind.Object } pausedObj
                    && pausedObj.TryGetProperty("paused", out var pausedEl)
                    && pausedEl.ValueKind is JsonValueKind.True or JsonValueKind.False)
                {
                    var paused = pausedEl.GetBoolean();
                    session.Binding.Paused = paused;
                    _store.UpdatePaused(session.Binding.Id, paused);
                    session.Status = paused ? "paused" : "connected";
                    await PushFullRosterAsync(session, ct).ConfigureAwait(false);
                }
                break;

            case "node.revoked":
                session.Status = "credential_error";
                session.LastError = "Node token revoked by Denv administrator.";
                session.RequestCancel();
                break;

            case "node.unbind":
                session.Unbound = true;
                session.Status = "unbound";
                _sessions.TryRemove(session.Binding.Id, out _);
                await _store.RemoveAsync(session.Binding.Id, CancellationToken.None).ConfigureAwait(false);
                await RemoveBindingGrantFromPeersAsync(session.Binding.Id, CancellationToken.None).ConfigureAwait(false);
                session.RequestCancel();
                break;

            case "companion.create":
                _ = Task.Run(() => HandleCompanionCreateAsync(session, env, session.Token));
                break;

            case "chat.dispatch":
                _ = Task.Run(() => HandleChatDispatchAsync(session, env, session.Token));
                break;

            case "recruitment.decision":
                _ = Task.Run(() => HandleRecruitmentDecisionAsync(session, env, session.Token));
                break;

            case "workspace.delegate":
                _ = Task.Run(() => HandleWorkspaceDelegateAsync(session, env, session.Token));
                break;

            case DenvNodeBusFrameTypes.SessionDispatch:
                _ = Task.Run(() => HandleSessionDispatchAsync(session, env, session.Token));
                break;

            case DenvNodeBusFrameTypes.SessionSteer:
                _ = Task.Run(() => HandleSessionSteerAsync(session, env, session.Token));
                break;

            case DenvNodeBusFrameTypes.SessionCancel:
                _ = Task.Run(() => HandleSessionCancelAsync(session, env, session.Token));
                break;

            case DenvNodeBusFrameTypes.SessionArchive:
                _ = Task.Run(() => HandleSessionArchiveAsync(session, env, session.Token));
                break;

            case DenvNodeBusFrameTypes.InteractionGateDecided:
                _ = Task.Run(() => HandleInteractionGateDecidedAsync(session, env, session.Token));
                break;

            case DenvNodeBusFrameTypes.ToolRemoteInvoke:
                _ = Task.Run(() => HandleToolRemoteInvokeAsync(session, env, session.Token));
                break;

            case DenvNodeBusFrameTypes.ToolRemoteResult:
                HandleToolRemoteResult(env);
                break;

            case DenvNodeBusFrameTypes.ToolRemoteCancel:
                _ = Task.Run(() => HandleToolRemoteCancelAsync(session, env, session.Token));
                break;

            case DenvNodeBusFrameTypes.P2pOffer:
            case DenvNodeBusFrameTypes.P2pAnswer:
            case DenvNodeBusFrameTypes.P2pIce:
                _ = Task.Run(() => HandleP2pSignalAsync(session, env, session.Token));
                break;

            case "channel.bridge.opened":
                HandleChannelBridgeOpened(session, env);
                break;

            case "channel.bridge.message":
                _ = Task.Run(() => HandleInboundChannelBridgeMessageAsync(session, env, session.Token));
                break;

            case "channel.bridge.close":
                HandleInboundChannelBridgeClose(session, env);
                break;
        }
    }

    // ── Bidirectional Local Partner Group <-> Denv Channel Bridge & Opt-in Live2D Bundle Sync ──

    public Task<IReadOnlyList<DenvChannelBridgeDto>> ListChannelBridgesAsync(Guid tenantId, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        var items = _store.ListChannelBridgesForTenant(tenantId).Select(ToBridgeDto).ToList();
        return Task.FromResult<IReadOnlyList<DenvChannelBridgeDto>>(items);
    }

    public async Task<DenvChannelBridgeDto> CreateChannelBridgeAsync(
        Guid tenantId,
        DenvChannelBridgeCreateRequest req,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(req.LocalConversationId))
            throw new ArgumentException("local_conversation_id is required.", nameof(req));
        if (string.IsNullOrWhiteSpace(req.BindingId))
            throw new ArgumentException("binding_id is required.", nameof(req));

        var binding = _store.GetForTenant(tenantId, req.BindingId)
            ?? throw new KeyNotFoundException($"Denv binding '{req.BindingId}' not found.");

        var historyMode = string.Equals(req.HistoryMode, "recent_summary", StringComparison.OrdinalIgnoreCase)
            ? "recent_summary"
            : "from_now";
        var channelName = string.IsNullOrWhiteSpace(req.ChannelName) ? "partner-group" : req.ChannelName.Trim();
        var now = DateTimeOffset.UtcNow;
        var bridgeId = Guid.NewGuid().ToString("N");
        var denvChannelId = $"bridge-ch-{bridgeId[..12]}";

        var isLive = _sessions.TryGetValue(binding.Id, out var session) && session is not null && session.IsConnected;
        var record = new DenvChannelBridgeRecord
        {
            Id = bridgeId,
            TenantId = tenantId,
            LocalConversationId = req.LocalConversationId.Trim(),
            BindingId = binding.Id,
            SpaceId = string.IsNullOrWhiteSpace(req.SpaceId) ? binding.SpaceId : req.SpaceId.Trim(),
            SpaceName = string.IsNullOrWhiteSpace(binding.SpaceName) ? binding.SpaceId : binding.SpaceName,
            DenvChannelId = denvChannelId,
            DenvChannelName = channelName,
            HistoryMode = historyMode,
            SyncStatus = isLive ? "live" : "offline_queued",
            LastSyncedAt = isLive ? now : null,
            CreatedAt = now,
        };

        var saved = _store.UpsertChannelBridge(record);
        if (isLive && session is not null)
        {
            try
            {
                await session.SendFrameAsync(
                    "channel.bridge.open",
                    saved.Id,
                    new
                    {
                        bridge_id = saved.Id,
                        local_conversation_id = saved.LocalConversationId,
                        space_id = saved.SpaceId,
                        denv_channel_id = saved.DenvChannelId,
                        denv_channel_name = saved.DenvChannelName,
                        history_mode = saved.HistoryMode,
                        recent_summary_text = req.RecentSummaryText,
                    },
                    ct).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Denv channel.bridge.open send failed for bridge {BridgeId}; keeping offline_queued state.", saved.Id);
                saved.SyncStatus = "offline_queued";
                saved = _store.UpsertChannelBridge(saved);
            }
        }

        return ToBridgeDto(saved);
    }

    public async Task<bool> DeleteChannelBridgeAsync(Guid tenantId, string bridgeId, CancellationToken ct = default)
    {
        var existing = _store.GetChannelBridgeById(bridgeId);
        if (existing is null || existing.TenantId != tenantId)
            return false;

        if (_sessions.TryGetValue(existing.BindingId, out var session) && session is not null && session.IsConnected)
        {
            try
            {
                await session.SendFrameAsync(
                    "channel.bridge.close",
                    existing.Id,
                    new
                    {
                        bridge_id = existing.Id,
                        local_conversation_id = existing.LocalConversationId,
                        space_id = existing.SpaceId,
                        denv_channel_id = existing.DenvChannelId,
                    },
                    ct).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogDebug(ex, "Ignoring transient error sending channel.bridge.close for {BridgeId}.", existing.Id);
            }
        }

        // Local SQLite conversation copy is NEVER deleted when unbridging.
        return _store.RemoveChannelBridge(tenantId, bridgeId);
    }

    public async Task<object> SendChannelBridgeMessageAsync(
        Guid tenantId,
        DenvChannelBridgeMessageRequest req,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(req.Body))
            throw new ArgumentException("body is required.", nameof(req));

        var bridge = _store.GetChannelBridgeById(req.BridgeId);
        if (bridge is null || bridge.TenantId != tenantId)
            throw new KeyNotFoundException($"Channel bridge '{req.BridgeId}' not found.");

        var clientMsgId = string.IsNullOrWhiteSpace(req.ClientMessageId)
            ? $"cm-{Guid.NewGuid():N}"
            : req.ClientMessageId.Trim();
        var authorName = string.IsNullOrWhiteSpace(req.AuthorName) ? "Office" : req.AuthorName.Trim();

        if (_sessions.TryGetValue(bridge.BindingId, out var session) && session is not null && session.IsConnected)
        {
            try
            {
                await session.SendFrameAsync(
                    "channel.bridge.message",
                    clientMsgId,
                    new
                    {
                        bridge_id = bridge.Id,
                        space_id = bridge.SpaceId,
                        denv_channel_id = bridge.DenvChannelId,
                        local_conversation_id = bridge.LocalConversationId,
                        topic_id = req.TopicId,
                        body = req.Body.Trim(),
                        author_name = authorName,
                        client_message_id = clientMsgId,
                    },
                    ct).ConfigureAwait(false);
                bridge.SyncStatus = "live";
                bridge.LastSyncedAt = DateTimeOffset.UtcNow;
                _store.UpsertChannelBridge(bridge);
                return new { delivered = true, queued = false, client_message_id = clientMsgId };
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Falling back to offline outbox for bridged channel {BridgeId}.", bridge.Id);
            }
        }

        var queued = _store.EnqueueChannelOutbox(new DenvChannelOutboxMessageRecord
        {
            BridgeId = bridge.Id,
            BindingId = bridge.BindingId,
            LocalConversationId = bridge.LocalConversationId,
            DenvChannelId = bridge.DenvChannelId,
            TopicId = req.TopicId,
            Body = req.Body.Trim(),
            AuthorName = authorName,
            ClientMessageId = clientMsgId,
            CreatedAt = DateTimeOffset.UtcNow,
        });
        bridge.SyncStatus = "offline_queued";
        _store.UpsertChannelBridge(bridge);
        return new { delivered = false, queued = true, outbox_id = queued.Id, client_message_id = clientMsgId };
    }

    public async Task<int> FlushChannelOutboxAsync(string bindingId, CancellationToken ct = default)
    {
        if (!_sessions.TryGetValue(bindingId, out var session) || session is null || !session.IsConnected)
            return 0;

        // Re-announce any bridges that were created while offline.
        foreach (var bridge in _store.ListChannelBridgesForTenant(session.Binding.TenantId)
            .Where(b => string.Equals(b.BindingId, bindingId, StringComparison.OrdinalIgnoreCase)
                && string.Equals(b.SyncStatus, "offline_queued", StringComparison.OrdinalIgnoreCase)))
        {
            try
            {
                await session.SendFrameAsync(
                    "channel.bridge.open",
                    bridge.Id,
                    new
                    {
                        bridge_id = bridge.Id,
                        local_conversation_id = bridge.LocalConversationId,
                        space_id = bridge.SpaceId,
                        denv_channel_id = bridge.DenvChannelId,
                        denv_channel_name = bridge.DenvChannelName,
                        history_mode = bridge.HistoryMode,
                    },
                    ct).ConfigureAwait(false);
                bridge.SyncStatus = "live";
                bridge.LastSyncedAt = DateTimeOffset.UtcNow;
                _store.UpsertChannelBridge(bridge);
            }
            catch
            {
                return 0;
            }
        }

        var items = _store.ListChannelOutbox(bindingId);
        var flushed = 0;
        foreach (var item in items)
        {
            if (ct.IsCancellationRequested || !session.IsConnected) break;
            try
            {
                await session.SendFrameAsync(
                    "channel.bridge.message",
                    item.ClientMessageId,
                    new
                    {
                        bridge_id = item.BridgeId,
                        space_id = session.Binding.SpaceId,
                        denv_channel_id = item.DenvChannelId,
                        local_conversation_id = item.LocalConversationId,
                        topic_id = item.TopicId,
                        body = item.Body,
                        author_name = item.AuthorName,
                        client_message_id = item.ClientMessageId,
                    },
                    ct).ConfigureAwait(false);
                _store.RemoveChannelOutbox(item.Id);
                flushed++;
            }
            catch
            {
                break;
            }
        }
        return flushed;
    }

    public async Task<CompanionLive2dSyncResponse> SyncCompanionLive2dBundleAsync(
        Guid tenantId,
        Guid companionId,
        CompanionLive2dSyncRequest req,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(req.BindingId))
            throw new ArgumentException("binding_id is required.", nameof(req));
        if (string.IsNullOrWhiteSpace(req.ModelId))
            throw new ArgumentException("model_id is required.", nameof(req));

        var binding = _store.GetForTenant(tenantId, req.BindingId)
            ?? throw new KeyNotFoundException($"Denv binding '{req.BindingId}' not found.");

        var bundleUrl = req.SyncModelBundle
            ? $"{binding.ServerUrl.TrimEnd('/')}/api/v1/office-bridge/companions/{companionId:D}/live2d"
            : null;

        _store.UpsertCompanionLive2dSync(new CompanionLive2dSyncRecord
        {
            BindingId = binding.Id,
            CompanionId = companionId,
            ModelId = req.ModelId.Trim(),
            SyncModelBundle = req.SyncModelBundle,
            BundleUrl = bundleUrl,
            UpdatedAt = DateTimeOffset.UtcNow,
        });

        var synced = false;
        if (_sessions.TryGetValue(binding.Id, out var session) && session is not null && session.IsConnected)
        {
            try
            {
                await session.SendFrameAsync(
                    "companion.live2d_bundle.sync",
                    Guid.NewGuid().ToString("N"),
                    new
                    {
                        space_id = binding.SpaceId,
                        companion_id = companionId.ToString("D"),
                        model_id = req.ModelId.Trim(),
                        sync_model_bundle = req.SyncModelBundle,
                        gateway_asset_base = $"{binding.GatewayUrl.TrimEnd('/')}/api/v1/companion-avatars/{Uri.EscapeDataString(req.ModelId.Trim())}/assets",
                    },
                    ct).ConfigureAwait(false);
                synced = req.SyncModelBundle;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "Failed to push companion.live2d_bundle.sync for companion {CompanionId}.", companionId);
            }
        }

        return new CompanionLive2dSyncResponse(companionId, binding.Id, req.ModelId.Trim(), synced, bundleUrl);
    }

    private void HandleChannelBridgeOpened(BindingSession session, DenvWireEnvelope env)
    {
        if (env.Payload is not { ValueKind: JsonValueKind.Object } obj) return;
        var bridgeId = obj.TryGetProperty("bridge_id", out var bEl) && bEl.ValueKind == JsonValueKind.String ? bEl.GetString() : null;
        if (string.IsNullOrWhiteSpace(bridgeId)) return;
        var existing = _store.GetChannelBridgeById(bridgeId);
        if (existing is null) return;
        if (obj.TryGetProperty("denv_channel_id", out var chEl) && chEl.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(chEl.GetString()))
        {
            existing.DenvChannelId = chEl.GetString()!;
        }
        existing.SyncStatus = "live";
        existing.LastSyncedAt = DateTimeOffset.UtcNow;
        _store.UpsertChannelBridge(existing);
        _ = Task.Run(() => FlushChannelOutboxAsync(session.Binding.Id, session.Token));
    }

    private async Task HandleInboundChannelBridgeMessageAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        if (env.Payload is not { ValueKind: JsonValueKind.Object } obj) return;
        var denvChannelId = obj.TryGetProperty("denv_channel_id", out var chEl) && chEl.ValueKind == JsonValueKind.String ? chEl.GetString() : null;
        var body = obj.TryGetProperty("body", out var bodyEl) && bodyEl.ValueKind == JsonValueKind.String ? bodyEl.GetString() : null;
        var authorName = obj.TryGetProperty("author_name", out var authorEl) && authorEl.ValueKind == JsonValueKind.String ? authorEl.GetString() : "Denv";
        if (string.IsNullOrWhiteSpace(denvChannelId) || string.IsNullOrWhiteSpace(body)) return;

        var bridge = _store.FindChannelBridgeByDenvChannel(session.Binding.Id, denvChannelId);
        if (bridge is null || !Guid.TryParse(bridge.LocalConversationId, out var localConvGuid)) return;

        try
        {
            var prefixed = $"[Denv · {authorName}] {body.Trim()}";
            await _channel.OnInboundMessageAsync(
                session.Binding.TenantId,
                new CompanionEnvelope(
                    ChannelKind: "external_im",
                    ThreadKey: $"denv-bridge:{bridge.Id}",
                    ConversationId: localConvGuid,
                    AuthorKind: "user",
                    AuthorCompanionId: null,
                    Body: prefixed,
                    AddressedTo: null,
                    HopDepth: 0,
                    IdempotencyKey: string.IsNullOrWhiteSpace(env.Id) ? null : $"denv-bridge-msg:{env.Id}"),
                ct).ConfigureAwait(false);
            bridge.LastSyncedAt = DateTimeOffset.UtcNow;
            _store.UpsertChannelBridge(bridge);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogDebug(ex, "Skipping inbound bridged message ingest for local conversation {ConvId}.", localConvGuid);
        }
    }

    private void HandleInboundChannelBridgeClose(BindingSession session, DenvWireEnvelope env)
    {
        if (env.Payload is not { ValueKind: JsonValueKind.Object } obj) return;
        var bridgeId = obj.TryGetProperty("bridge_id", out var bEl) && bEl.ValueKind == JsonValueKind.String ? bEl.GetString() : null;
        if (string.IsNullOrWhiteSpace(bridgeId)) return;
        _store.RemoveChannelBridge(session.Binding.TenantId, bridgeId);
    }

    private static DenvChannelBridgeDto ToBridgeDto(DenvChannelBridgeRecord r) => new(
        r.Id,
        r.LocalConversationId,
        r.BindingId,
        r.SpaceId,
        r.SpaceName,
        r.DenvChannelId,
        r.DenvChannelName,
        r.HistoryMode,
        r.SyncStatus,
        r.LastSyncedAt,
        r.CreatedAt);

    // ── Unified Node Bus Manifest Sync, Session Dispatch, Gates, Remote Tools & P2P Signaling ──

    internal async Task PushNodeManifestAsync(BindingSession session, CancellationToken ct)
    {
        var catalog = _nodeCatalogProvider ?? _services?.GetService<IDenvNodeCatalogProvider>();
        DenvNodeManifestSnapshotDto snapshot;
        if (catalog is not null)
        {
            snapshot = await catalog.GetManifestSnapshotAsync(
                new DenvNodeCatalogQuery(BindingId: session.Binding.Id, SpaceId: session.Binding.SpaceId),
                ct).ConfigureAwait(false);
            if (string.IsNullOrWhiteSpace(snapshot.NodeId))
            {
                snapshot = new DenvNodeManifestSnapshotDto
                {
                    NodeId = session.Binding.NodeId,
                    Ring = snapshot.Ring,
                    Probe = snapshot.Probe,
                    ToolsHand = snapshot.ToolsHand,
                    Workspaces = snapshot.Workspaces,
                    Modes = snapshot.Modes,
                    ExternalAgents = snapshot.ExternalAgents,
                    Companions = snapshot.Companions,
                    ProviderProxy = snapshot.ProviderProxy,
                    UpdatedAt = snapshot.UpdatedAt
                };
            }
        }
        else
        {
            var active = await _companionService.ListActiveCompanionsCoreAsync(session.Binding.TenantId, ct).ConfigureAwait(false);
            var policy = await TryGetBindingPolicyAsync(session.Binding.Id, ct).ConfigureAwait(false);
            var companions = active.Select(comp =>
            {
                var syncEnabled = ResolveEffectiveCompanionSync(session.Binding.Id, comp.Id, policy);
                return new DenvNodeCompanionDto
                {
                    CompanionId = comp.Id.ToString("D"),
                    Name = comp.Name,
                    Avatar = comp.AvatarKey ?? string.Empty,
                    RoleSummary = comp.Tagline ?? string.Empty,
                    Capabilities = ParseCapabilities(comp.ToolScopeJson),
                    Online = !session.Binding.Paused && syncEnabled && comp.Status == "active",
                    Paused = comp.Status == "paused",
                    RecruitmentMode = CompanionContracts.NormalizeRecruitmentMode(comp.RecruitmentMode),
                    SyncEnabled = syncEnabled
                };
            }).ToList();

            snapshot = new DenvNodeManifestSnapshotDto
            {
                NodeId = session.Binding.NodeId,
                Ring = DenvNodeRings.Office,
                Probe = new DenvNodeProbeDto
                {
                    Os = DetectNodeOs(),
                    Arch = DetectNodeArch(),
                    Hostname = Environment.MachineName,
                    CpuCores = Environment.ProcessorCount,
                    MemoryMb = Math.Max(0, GC.GetGCMemoryInfo().TotalAvailableMemoryBytes / (1024L * 1024L)),
                    ProbedAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                },
                Companions = companions,
                UpdatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            };
        }

        await session.SendFrameAsync(DenvNodeBusFrameTypes.NodeManifestSync, null, snapshot, ct).ConfigureAwait(false);
    }

    public async Task<RemoteToolInvokeResultDto> SendRemoteToolInvokeAsync(
        RemoteToolInvokeRequestDto request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var callId = string.IsNullOrWhiteSpace(request.CallId) ? $"rt_{Guid.NewGuid():N}" : request.CallId.Trim();
        var targetSession = ResolveConnectedSession(request.TargetNodeId);
        if (targetSession is null)
        {
            return new RemoteToolInvokeResultDto
            {
                CallId = callId,
                Ok = false,
                ErrorCode = "denv_bridge_offline",
                ErrorMessage = "No connected Denv Unified Node Bus session is available for remote tool invocation."
            };
        }

        var tcs = new TaskCompletionSource<RemoteToolInvokeResultDto>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pendingRemoteToolCalls[callId] = tcs;
        try
        {
            await targetSession.SendFrameAsync(DenvNodeBusFrameTypes.ToolRemoteInvoke, callId, request, ct).ConfigureAwait(false);
            var timeout = request.TimeoutMs is > 0 ? TimeSpan.FromMilliseconds(request.TimeoutMs.Value) : TimeSpan.FromSeconds(60);
            using var waitCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            waitCts.CancelAfter(timeout);
            return await tcs.Task.WaitAsync(waitCts.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return new RemoteToolInvokeResultDto
            {
                CallId = callId,
                Ok = false,
                ErrorCode = "remote_tool_timeout",
                ErrorMessage = $"Timed out waiting for tool.remote_result for call '{callId}'."
            };
        }
        finally
        {
            _pendingRemoteToolCalls.TryRemove(callId, out _);
        }
    }

    public async Task<RemoteToolCancelResultDto> SendRemoteToolCancelAsync(
        RemoteToolCancelRequestDto request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var targetSession = ResolveConnectedSession(request.TargetNodeId);
        if (targetSession is null)
        {
            return new RemoteToolCancelResultDto
            {
                CallId = request.CallId,
                Cancelled = false,
                Status = "offline",
                ErrorCode = "denv_bridge_offline",
                ErrorMessage = "No connected Denv Unified Node Bus session is available."
            };
        }

        await targetSession.SendFrameAsync(DenvNodeBusFrameTypes.ToolRemoteCancel, request.CallId, request, ct).ConfigureAwait(false);
        return new RemoteToolCancelResultDto
        {
            CallId = request.CallId,
            Cancelled = true,
            Status = "cancelled"
        };
    }

    public async Task<bool> SendP2pSignalAsync(string frameType, DenvP2pSignalDto signal, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(signal);
        var targetSession = ResolveConnectedSession(signal.TargetNodeId);
        if (targetSession is null) return false;
        await targetSession.SendFrameAsync(frameType, signal.SessionId, signal, ct).ConfigureAwait(false);
        return true;
    }

    public async Task<(bool BindingFound, bool SentOverBridge, string? SpaceId, string? NodeId)> TryPublishSpatialBoardAsync(
        Guid tenantId,
        string bindingId,
        string boardId,
        string? channelId,
        string? title,
        SpatialBoardSnapshotDto snapshot,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        if (string.IsNullOrWhiteSpace(bindingId))
            return (false, false, null, null);

        var normalizedBindingId = bindingId.Trim();
        var binding = _store.GetById(normalizedBindingId);
        if (binding is null || (tenantId != Guid.Empty && binding.TenantId != tenantId))
            return (false, false, null, null);

        var sent = false;
        if (_sessions.TryGetValue(binding.Id, out var session)
            && string.Equals(session.Status, "connected", StringComparison.OrdinalIgnoreCase))
        {
            await session.SendFrameAsync("spatial_board.publish", Guid.NewGuid().ToString("N"), new
            {
                board_id = boardId,
                binding_id = binding.Id,
                node_id = binding.NodeId,
                space_id = binding.SpaceId,
                channel_id = string.IsNullOrWhiteSpace(channelId) ? null : channelId.Trim(),
                title = string.IsNullOrWhiteSpace(title) ? null : title.Trim(),
                seq = snapshot.Seq,
                objects = snapshot.Objects,
                comments = snapshot.Comments,
                updated_at_unix_ms = snapshot.UpdatedAtUnixMs
            }, ct).ConfigureAwait(false);
            sent = true;
        }

        return (true, sent, binding.SpaceId, binding.NodeId);
    }

    private BindingSession? ResolveConnectedSession(string? targetNodeId)
    {
        if (!string.IsNullOrWhiteSpace(targetNodeId))
        {
            var byNode = _sessions.Values.FirstOrDefault(s =>
                string.Equals(s.Binding.NodeId, targetNodeId.Trim(), StringComparison.OrdinalIgnoreCase)
                || string.Equals(s.Binding.Id, targetNodeId.Trim(), StringComparison.OrdinalIgnoreCase));
            if (byNode is not null) return byNode;
        }
        return _sessions.Values.FirstOrDefault(s => string.Equals(s.Status, "connected", StringComparison.OrdinalIgnoreCase))
            ?? _sessions.Values.FirstOrDefault();
    }

    private async Task HandleSessionDispatchAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        var fallbackDispatchId = env.Id ?? string.Empty;
        if (session.Binding.Paused)
        {
            await session.SendFrameAsync(DenvNodeBusFrameTypes.SessionError, env.Id, new
            {
                dispatch_id = fallbackDispatchId,
                thread_id = string.Empty,
                office_session_id = string.Empty,
                code = "office_node_paused",
                message = "TinadecOffice node is currently paused."
            }, ct).ConfigureAwait(false);
            return;
        }

        var gateway = _workSessionGateway ?? _services?.GetService<IDenvWorkSessionGateway>();
        if (gateway is null)
        {
            await session.SendFrameAsync(DenvNodeBusFrameTypes.SessionError, env.Id, new
            {
                dispatch_id = fallbackDispatchId,
                thread_id = string.Empty,
                office_session_id = string.Empty,
                code = "work_session_gateway_unavailable",
                message = "IDenvWorkSessionGateway is not registered on this Office node."
            }, ct).ConfigureAwait(false);
            return;
        }

        DenvWorkSessionDispatchRequestDto? req;
        try
        {
            req = env.Payload?.Deserialize<DenvWorkSessionDispatchRequestDto>(WireJson);
        }
        catch (JsonException ex)
        {
            await session.SendFrameAsync(DenvNodeBusFrameTypes.SessionError, env.Id, new
            {
                dispatch_id = fallbackDispatchId,
                thread_id = string.Empty,
                office_session_id = string.Empty,
                code = "invalid_dispatch_payload",
                message = ex.Message
            }, ct).ConfigureAwait(false);
            return;
        }

        if (req is null)
        {
            await session.SendFrameAsync(DenvNodeBusFrameTypes.SessionError, env.Id, new
            {
                dispatch_id = fallbackDispatchId,
                thread_id = string.Empty,
                office_session_id = string.Empty,
                code = "invalid_dispatch_payload",
                message = "Missing session.dispatch payload."
            }, ct).ConfigureAwait(false);
            return;
        }

        var dispatchResult = await gateway.DispatchAsync(req, ct).ConfigureAwait(false);
        if (!dispatchResult.Accepted)
        {
            await session.SendFrameAsync(DenvNodeBusFrameTypes.SessionError, env.Id, new
            {
                dispatch_id = dispatchResult.DispatchId,
                thread_id = dispatchResult.ThreadId,
                office_session_id = dispatchResult.OfficeSessionId,
                code = dispatchResult.ErrorCode ?? "dispatch_rejected",
                message = dispatchResult.ErrorMessage ?? "Work session dispatch was rejected."
            }, ct).ConfigureAwait(false);
            return;
        }

        try
        {
            await foreach (var evt in gateway.StreamEventsAsync(new DenvWorkSessionStreamRequestDto
            {
                DispatchId = dispatchResult.DispatchId,
                ThreadId = dispatchResult.ThreadId,
                OfficeSessionId = dispatchResult.OfficeSessionId,
                AfterSeq = 0
            }, ct).ConfigureAwait(false))
            {
                var frameType = string.IsNullOrWhiteSpace(evt.EventType)
                    ? DenvNodeBusFrameTypes.SessionDelta
                    : evt.EventType;
                object payload = frameType switch
                {
                    DenvNodeBusFrameTypes.InteractionGateRequested when evt.GateRequest is not null => evt.GateRequest,
                    DenvNodeBusFrameTypes.InteractionGateResult when evt.GateResult is not null => evt.GateResult,
                    DenvNodeBusFrameTypes.SessionArtifact when evt.Artifact is not null => new
                    {
                        dispatch_id = evt.DispatchId,
                        thread_id = evt.ThreadId,
                        office_session_id = evt.OfficeSessionId,
                        artifact_id = evt.Artifact.ArtifactId,
                        kind = evt.Artifact.Kind,
                        title = evt.Artifact.Title,
                        uri_or_blob_id = evt.Artifact.UriOrBlobId,
                        meta = evt.Artifact.Meta
                    },
                    DenvNodeBusFrameTypes.SessionComplete => new
                    {
                        dispatch_id = evt.DispatchId,
                        thread_id = evt.ThreadId,
                        office_session_id = evt.OfficeSessionId,
                        summary = evt.Summary ?? string.Empty,
                        session_ref = evt.SessionRef,
                        artifacts = (evt.Artifacts ?? []).Select(a => new
                        {
                            dispatch_id = evt.DispatchId,
                            thread_id = evt.ThreadId,
                            artifact_id = a.ArtifactId,
                            kind = a.Kind,
                            title = a.Title,
                            uri_or_blob_id = a.UriOrBlobId,
                            meta = a.Meta
                        }).ToList()
                    },
                    _ => evt
                };
                await session.SendFrameAsync(frameType, null, payload, ct).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Session shutting down.
        }
        catch (Exception ex)
        {
            await session.SendFrameAsync(DenvNodeBusFrameTypes.SessionError, env.Id, new
            {
                dispatch_id = dispatchResult.DispatchId,
                thread_id = dispatchResult.ThreadId,
                office_session_id = dispatchResult.OfficeSessionId,
                code = "session_stream_error",
                message = ex.Message
            }, CancellationToken.None).ConfigureAwait(false);
        }
    }

    private async Task HandleSessionSteerAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        var gateway = _workSessionGateway ?? _services?.GetService<IDenvWorkSessionGateway>();
        var req = env.Payload?.Deserialize<DenvWorkSessionSteerRequestDto>(WireJson);
        if (gateway is null || req is null)
        {
            await session.SendFrameAsync("session.steer_result", env.Id, new DenvWorkSessionSteerResultDto
            {
                Accepted = false,
                ErrorCode = gateway is null ? "work_session_gateway_unavailable" : "invalid_request",
                ErrorMessage = gateway is null ? "IDenvWorkSessionGateway is not registered." : "Missing session.steer payload."
            }, ct).ConfigureAwait(false);
            return;
        }
        var res = await gateway.SteerAsync(req, ct).ConfigureAwait(false);
        await session.SendFrameAsync("session.steer_result", env.Id, res, ct).ConfigureAwait(false);
    }

    private async Task HandleSessionCancelAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        var gateway = _workSessionGateway ?? _services?.GetService<IDenvWorkSessionGateway>();
        var req = env.Payload?.Deserialize<DenvWorkSessionCancelRequestDto>(WireJson);
        if (gateway is null || req is null)
        {
            await session.SendFrameAsync("session.cancel_result", env.Id, new DenvWorkSessionCancelResultDto
            {
                Cancelled = false,
                ErrorCode = gateway is null ? "work_session_gateway_unavailable" : "invalid_request",
                ErrorMessage = gateway is null ? "IDenvWorkSessionGateway is not registered." : "Missing session.cancel payload."
            }, ct).ConfigureAwait(false);
            return;
        }
        var res = await gateway.CancelAsync(req, ct).ConfigureAwait(false);
        await session.SendFrameAsync("session.cancel_result", env.Id, res, ct).ConfigureAwait(false);
    }

    private async Task HandleSessionArchiveAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        var gateway = _workSessionGateway ?? _services?.GetService<IDenvWorkSessionGateway>();
        var req = env.Payload?.Deserialize<DenvWorkSessionArchiveRequestDto>(WireJson);
        if (gateway is null || req is null)
        {
            await session.SendFrameAsync("session.archive_result", env.Id, new DenvWorkSessionArchiveResultDto
            {
                Updated = false,
                ErrorCode = gateway is null ? "work_session_gateway_unavailable" : "invalid_request",
                ErrorMessage = gateway is null ? "IDenvWorkSessionGateway is not registered." : "Missing session.archive payload."
            }, ct).ConfigureAwait(false);
            return;
        }
        var res = await gateway.ArchiveAsync(req, ct).ConfigureAwait(false);
        await session.SendFrameAsync("session.archive_result", env.Id, res, ct).ConfigureAwait(false);
    }

    private async Task HandleInteractionGateDecidedAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        var gateway = _workSessionGateway ?? _services?.GetService<IDenvWorkSessionGateway>();
        var decision = env.Payload?.Deserialize<DenvInteractionGateDecisionDto>(WireJson);
        if (gateway is null || decision is null)
        {
            await session.SendFrameAsync(DenvNodeBusFrameTypes.InteractionGateResult, env.Id, new DenvInteractionGateResultDto
            {
                Accepted = false,
                Code = gateway is null ? "work_session_gateway_unavailable" : "invalid_request",
                Message = gateway is null ? "IDenvWorkSessionGateway is not registered." : "Missing interaction.gate_decided payload."
            }, ct).ConfigureAwait(false);
            return;
        }
        var res = await gateway.SubmitGateDecisionAsync(decision, ct).ConfigureAwait(false);
        await session.SendFrameAsync(DenvNodeBusFrameTypes.InteractionGateResult, env.Id, res, ct).ConfigureAwait(false);
    }

    private async Task HandleToolRemoteInvokeAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        var req = env.Payload?.Deserialize<RemoteToolInvokeRequestDto>(WireJson);
        var callId = req?.CallId ?? env.Id ?? string.Empty;
        if (req is null || _inboundRemoteToolHandler is null)
        {
            await session.SendFrameAsync(DenvNodeBusFrameTypes.ToolRemoteResult, env.Id, new RemoteToolInvokeResultDto
            {
                CallId = callId,
                Ok = false,
                ErrorCode = _inboundRemoteToolHandler is null ? "remote_tool_executor_unavailable" : "invalid_request",
                ErrorMessage = _inboundRemoteToolHandler is null ? "Remote tool executor is not registered on this node." : "Missing tool.remote_invoke payload."
            }, ct).ConfigureAwait(false);
            return;
        }

        var res = await _inboundRemoteToolHandler(req, ct).ConfigureAwait(false);
        await session.SendFrameAsync(DenvNodeBusFrameTypes.ToolRemoteResult, env.Id, res, ct).ConfigureAwait(false);
    }

    private void HandleToolRemoteResult(DenvWireEnvelope env)
    {
        try
        {
            var res = env.Payload?.Deserialize<RemoteToolInvokeResultDto>(WireJson);
            if (res is null) return;
            var key = !string.IsNullOrWhiteSpace(res.CallId) ? res.CallId.Trim() : env.Id?.Trim();
            if (!string.IsNullOrWhiteSpace(key) && _pendingRemoteToolCalls.TryRemove(key!, out var tcs))
            {
                tcs.TrySetResult(res);
            }
        }
        catch
        {
            // Ignore malformed result frame.
        }
    }

    private async Task HandleToolRemoteCancelAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        var req = env.Payload?.Deserialize<RemoteToolCancelRequestDto>(WireJson);
        if (req is null || _inboundRemoteToolCancelHandler is null) return;
        _ = await _inboundRemoteToolCancelHandler(req, ct).ConfigureAwait(false);
    }

    private async Task HandleP2pSignalAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        var signal = env.Payload?.Deserialize<DenvP2pSignalDto>(WireJson);
        if (signal is null || _inboundP2pSignalHandler is null) return;
        var reply = await _inboundP2pSignalHandler(env.Type, signal, ct).ConfigureAwait(false);
        if (reply is not null && string.Equals(env.Type, DenvNodeBusFrameTypes.P2pOffer, StringComparison.OrdinalIgnoreCase))
        {
            await session.SendFrameAsync(DenvNodeBusFrameTypes.P2pAnswer, env.Id, reply, ct).ConfigureAwait(false);
        }
    }

    // ── Roster Sync ──

    internal async Task PushFullRosterAsync(BindingSession session, CancellationToken ct)
    {
        var active = await _companionService.ListActiveCompanionsCoreAsync(session.Binding.TenantId, ct).ConfigureAwait(false);
        var policy = await TryGetBindingPolicyAsync(session.Binding.Id, ct).ConfigureAwait(false);
        var items = new List<DenvRosterCompanionWire>(active.Count);
        foreach (var comp in active)
        {
            var syncEnabled = ResolveEffectiveCompanionSync(session.Binding.Id, comp.Id, policy);
            items.Add(BuildRosterItem(comp, syncEnabled, online: !session.Binding.Paused && syncEnabled));
        }

        await session.SendFrameAsync("roster.sync", null, new
        {
            space_id = session.Binding.SpaceId,
            full = true,
            companions = items
        }, ct).ConfigureAwait(false);
    }

    private static DenvRosterCompanionWire BuildRosterItem(CompanionAgentRecord comp, bool syncEnabled, bool online)
    {
        var caps = ParseCapabilities(comp.ToolScopeJson);
        return new DenvRosterCompanionWire(
            CompanionId: comp.Id.ToString("D"),
            Name: comp.Name,
            Avatar: comp.AvatarKey ?? string.Empty,
            RoleSummary: comp.Tagline ?? string.Empty,
            Capabilities: caps,
            Online: online && comp.Status == "active",
            Paused: comp.Status == "paused",
            RecruitmentMode: CompanionContracts.NormalizeRecruitmentMode(comp.RecruitmentMode),
            SyncEnabled: syncEnabled);
    }

    // ── Remote Delegated Companion Creation (with audit trail & actor/correlation metadata) ──

    private async Task HandleCompanionCreateAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        string? requestedByUserId = null;
        try
        {
            if (session.Binding.Paused)
            {
                await session.SendFrameAsync("companion.created", env.Id, new
                {
                    ok = false,
                    code = "office_node_paused",
                    message = "TinadecOffice node is currently paused.",
                    correlation_id = env.Id,
                    space_id = session.Binding.SpaceId,
                    node_id = session.Binding.NodeId
                }, ct).ConfigureAwait(false);
                return;
            }
            if (env.Payload is not { ValueKind: JsonValueKind.Object } payload)
            {
                await session.SendFrameAsync("companion.created", env.Id, new
                {
                    ok = false,
                    code = "validation_error",
                    message = "Missing companion.create payload.",
                    correlation_id = env.Id,
                    space_id = session.Binding.SpaceId,
                    node_id = session.Binding.NodeId
                }, ct).ConfigureAwait(false);
                return;
            }

            requestedByUserId = GetStr(payload, "requested_by_user_id");
            var requestedSpaceId = GetStr(payload, "space_id") ?? session.Binding.SpaceId;
            var name = GetStr(payload, "name");
            var roleSummary = GetStr(payload, "role_summary");
            var persona = GetStr(payload, "persona");
            var requestedAvatar = GetStr(payload, "avatar");
            var model = GetStr(payload, "model");
            var recruitmentMode = GetStr(payload, "recruitment_mode");

            var existing = await _companionService.ListActiveCompanionsCoreAsync(session.Binding.TenantId, ct).ConfigureAwait(false);
            var resolvedAvatar = CompanionVectorAvatarCatalog.ResolveOrPickVectorAvatar(
                requestedAvatar,
                name ?? "companion",
                existing.Select(x => x.AvatarKey));

            var created = await _companionService.CreateCoreAsync(
                session.Binding.TenantId,
                new CompanionCreateRequest(
                    Name: name,
                    Tagline: roleSummary,
                    Avatar: resolvedAvatar,
                    PersonaDocument: persona,
                    Model: model,
                    RecruitmentMode: string.IsNullOrWhiteSpace(recruitmentMode) ? "auto_notify" : recruitmentMode),
                recruitedByCompanionId: null,
                cancellationToken: ct).ConfigureAwait(false);

            // Persist durable audit metadata attributing remote creation to the authenticated binding & space,
            // labeling the remote-declared requester explicitly so it is never conflated with a local Core principal.
            await using (var auditDb = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false))
            {
                auditDb.Activities.Add(new CompanionActivityRecord
                {
                    Id = Guid.NewGuid(),
                    TenantId = session.Binding.TenantId,
                    Kind = "denv_companion_created",
                    CompanionId = created.Id,
                    Summary = $"Created companion '{created.Name}' via Denv bridge ({session.Binding.SpaceName})",
                    Detail = string.IsNullOrWhiteSpace(requestedByUserId)
                        ? $"binding_id={session.Binding.Id};space_id={session.Binding.SpaceId}"
                        : $"binding_id={session.Binding.Id};space_id={session.Binding.SpaceId};remote_requested_by_user_id={requestedByUserId}",
                    PayloadJson = JsonSerializer.Serialize(new
                    {
                        source = "denv_bridge",
                        actor_source = "denv_bridge_claimed",
                        binding_id = session.Binding.Id,
                        node_id = session.Binding.NodeId,
                        space_id = session.Binding.SpaceId,
                        remote_requested_by_user_id = requestedByUserId,
                        correlation_id = env.Id,
                        companion_id = created.Id
                    }, WireJson),
                    CreatedAt = DateTimeOffset.UtcNow
                });
                await CompanionActivities.SaveAsync(auditDb, session.Binding.TenantId, ct).ConfigureAwait(false);
            }

            // Ensure sync is enabled by default for the requesting Denv space and push immediately.
            _store.SetCompanionSyncEnabled(session.Binding.Id, created.Id, true);
            await PushFullRosterAsync(session, ct).ConfigureAwait(false);

            await session.SendFrameAsync("companion.created", env.Id, new
            {
                ok = true,
                correlation_id = env.Id,
                actor_source = "denv_bridge_claimed",
                remote_requested_by_user_id = requestedByUserId,
                requested_by_user_id = requestedByUserId,
                binding_id = session.Binding.Id,
                space_id = session.Binding.SpaceId,
                node_id = session.Binding.NodeId,
                companion = BuildRosterItem(created, syncEnabled: true, online: !session.Binding.Paused)
            }, ct).ConfigureAwait(false);
        }
        catch (CompanionException cex)
        {
            await session.SendFrameAsync("companion.created", env.Id, new
            {
                ok = false,
                code = cex.Code,
                message = cex.Message,
                correlation_id = env.Id,
                requested_by_user_id = requestedByUserId,
                space_id = session.Binding.SpaceId,
                node_id = session.Binding.NodeId
            }, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            await session.SendFrameAsync("companion.created", env.Id, new
            {
                ok = false,
                code = "companion_create_failed",
                message = ex.Message,
                correlation_id = env.Id,
                requested_by_user_id = requestedByUserId,
                space_id = session.Binding.SpaceId,
                node_id = session.Binding.NodeId
            }, ct).ConfigureAwait(false);
        }
    }

    // ── Real CompanionRuntime Message Dispatch & Live Streaming Backflow ──

    private async Task HandleChatDispatchAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        var dispatchId = env.Id ?? string.Empty;
        var denvConvId = string.Empty;
        string? topicId = null;
        var companionIdStr = string.Empty;
        Guid? trackedRunId = null;
        string? trackedThreadKey = null;

        try
        {
            if (env.Payload is not { ValueKind: JsonValueKind.Object } payload)
            {
                await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "invalid_dispatch_payload", "Missing or malformed chat.dispatch payload.", ct).ConfigureAwait(false);
                return;
            }

            dispatchId = GetStr(payload, "dispatch_id") ?? dispatchId;
            denvConvId = (GetStr(payload, "conversation_id") ?? string.Empty).Trim();
            topicId = GetStr(payload, "topic_id");
            companionIdStr = (GetStr(payload, "companion_id") ?? string.Empty).Trim();
            var convKind = GetStr(payload, "conversation_kind") ?? "dm";
            var senderName = GetStr(payload, "sender_name") ?? "Denv User";
            var text = (GetStr(payload, "text") ?? string.Empty).Trim();

            if (string.IsNullOrEmpty(denvConvId))
            {
                await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "invalid_dispatch_payload", "chat.dispatch requires a non-empty conversation_id.", ct).ConfigureAwait(false);
                return;
            }
            if (string.IsNullOrEmpty(companionIdStr))
            {
                await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "invalid_dispatch_payload", "chat.dispatch requires a non-empty companion_id.", ct).ConfigureAwait(false);
                return;
            }
            if (string.IsNullOrEmpty(text))
            {
                await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "invalid_dispatch_payload", "chat.dispatch requires non-empty text.", ct).ConfigureAwait(false);
                return;
            }

            if (session.Binding.Paused)
            {
                await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "office_node_paused", "AI routing on this TinadecOffice node is paused.", ct).ConfigureAwait(false);
                return;
            }
            if (!Guid.TryParse(companionIdStr, out var companionId))
            {
                await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "invalid_dispatch_payload", "Invalid companion_id UUID format.", ct).ConfigureAwait(false);
                return;
            }
            if (!_store.IsCompanionSyncEnabled(session.Binding.Id, companionId))
            {
                await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "companion_not_synced", "This companion is disabled for sync to this Denv space.", ct).ConfigureAwait(false);
                return;
            }

            // Ensure the companion exists and is active.
            await using (var checkDb = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false))
            {
                var comp = await checkDb.Companions.AsNoTracking()
                    .SingleOrDefaultAsync(x => x.Id == companionId && x.TenantId == session.Binding.TenantId && x.Status == "active", ct)
                    .ConfigureAwait(false);
                if (comp is null)
                {
                    await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "companion_not_found", "Companion not found or archived in TinadecOffice.", ct).ConfigureAwait(false);
                    return;
                }
            }

            // Ensure real Office conversation mapped to this Denv conversation/topic.
            var convMapKey = string.IsNullOrWhiteSpace(topicId) ? denvConvId : $"{denvConvId}::topic::{topicId}";
            var officeConvId = await EnsureMappedOfficeConversationAsync(session, convMapKey, convKind, companionId, ct).ConfigureAwait(false);

            // Idempotently ingest bounded prior Denv history so the LLM sees full prior conversation context.
            if (payload.TryGetProperty("history", out var historyEl) && historyEl.ValueKind == JsonValueKind.Array)
            {
                await IngestDispatchHistoryAsync(session, officeConvId, convMapKey, convKind, companionId, historyEl, ct).ConfigureAwait(false);
            }

            await session.SendFrameAsync("chat.thinking", null, new
            {
                dispatch_id = dispatchId,
                conversation_id = denvConvId,
                topic_id = topicId,
                companion_id = companionIdStr,
                status = "thinking",
                summary = "Thinking..."
            }, ct).ConfigureAwait(false);

            // Subscribe to live stream BEFORE posting inbound message so ZERO deltas/tool calls/work sessions are lost.
            using var sub = _streamBroker.Subscribe(session.Binding.TenantId);

            var threadKey = BuildDenvThreadKey(session.Binding.Id, denvConvId, topicId);
            trackedThreadKey = threadKey;
            if (!string.IsNullOrWhiteSpace(dispatchId))
                _activeThreadDispatches[threadKey] = dispatchId;

            var formattedBody = string.Equals(convKind, "dm", StringComparison.OrdinalIgnoreCase)
                ? text
                : $"[Denv · {senderName}] {text}";

            var postResult = await _channel.OnInboundMessageAsync(
                session.Binding.TenantId,
                new CompanionEnvelope(
                    ChannelKind: "external_im",
                    ThreadKey: threadKey,
                    ConversationId: officeConvId,
                    AuthorKind: "user",
                    AuthorCompanionId: null,
                    Body: formattedBody,
                    AddressedTo: [companionId],
                    HopDepth: 0,
                    IdempotencyKey: string.IsNullOrWhiteSpace(dispatchId) ? null : $"denv-dispatch:{dispatchId}"),
                ct).ConfigureAwait(false);

            if (postResult.RunIds.Count == 0)
            {
                await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "companion_run_skipped", "Companion did not start a run (conversation paused or budget exhausted).", ct).ConfigureAwait(false);
                return;
            }

            var runId = postResult.RunIds[0];
            trackedRunId = runId;
            if (!string.IsNullOrWhiteSpace(dispatchId))
                _activeRunDispatches[runId] = dispatchId;

            var accumulated = new StringBuilder();
            var workSessions = new List<DenvWorkSessionCardWire>();
            var deadline = DateTimeOffset.UtcNow + _options.DispatchTimeout;

            while (!ct.IsCancellationRequested && DateTimeOffset.UtcNow < deadline)
            {
                var signal = await sub.ReadOrTimeoutAsync(TimeSpan.FromMilliseconds(200), ct).ConfigureAwait(false);
                if (signal is not null && !signal.IsActivityWake && !string.IsNullOrEmpty(signal.DataJson))
                {
                    await ForwardStreamSignalAsync(session, dispatchId, denvConvId, topicId, companionIdStr, runId, officeConvId, signal, accumulated, workSessions, ct).ConfigureAwait(false);
                }

                // Check durable run state in CompanionDbContext on activity wake or poll tick.
                await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
                var run = await db.Runs.AsNoTracking()
                    .SingleOrDefaultAsync(x => x.Id == runId && x.TenantId == session.Binding.TenantId, ct)
                    .ConfigureAwait(false);
                if (run is null)
                {
                    await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "companion_run_missing", "Companion run vanished before completion.", ct).ConfigureAwait(false);
                    return;
                }

                if (string.Equals(run.Status, "completed", StringComparison.OrdinalIgnoreCase))
                {
                    // Drain any immediately buffered stream signals (e.g. last work_session or delta) before completing.
                    while (true)
                    {
                        var trailing = await sub.ReadOrTimeoutAsync(TimeSpan.FromMilliseconds(10), ct).ConfigureAwait(false);
                        if (trailing is null) break;
                        if (!trailing.IsActivityWake && !string.IsNullOrEmpty(trailing.DataJson))
                        {
                            await ForwardStreamSignalAsync(session, dispatchId, denvConvId, topicId, companionIdStr, runId, officeConvId, trailing, accumulated, workSessions, ct).ConfigureAwait(false);
                        }
                    }

                    string replyText = accumulated.ToString();
                    if (run.ReplyMessageId is { } replyId)
                    {
                        var replyRow = await db.Messages.AsNoTracking()
                            .SingleOrDefaultAsync(x => x.Id == replyId && x.TenantId == session.Binding.TenantId, ct)
                            .ConfigureAwait(false);
                        if (replyRow is not null && !string.IsNullOrWhiteSpace(replyRow.Body))
                            replyText = replyRow.Body;
                    }

                    var recEvents = (await db.RecruitmentEvents.AsNoTracking()
                        .Where(x => x.TenantId == session.Binding.TenantId && x.RunId == runId)
                        .ToListAsync(ct)
                        .ConfigureAwait(false))
                        .OrderBy(x => x.CreatedAt)
                        .ToList();

                    var recCards = recEvents.Select(ev => MapRecruitmentCard(ev, denvConvId, topicId)).ToList();

                    await session.SendFrameAsync("chat.complete", null, new
                    {
                        dispatch_id = dispatchId,
                        conversation_id = denvConvId,
                        topic_id = topicId,
                        companion_id = companionIdStr,
                        text = replyText,
                        work_sessions = workSessions,
                        recruitment_events = recCards
                    }, ct).ConfigureAwait(false);
                    return;
                }

                if (string.Equals(run.Status, "failed", StringComparison.OrdinalIgnoreCase))
                {
                    var code = string.IsNullOrWhiteSpace(run.ErrorCode) ? "companion_run_failed" : run.ErrorCode;
                    var msg = run.ErrorMessage ?? run.LastError ?? "Companion execution failed on TinadecOffice node.";
                    await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, code, msg, ct).ConfigureAwait(false);
                    return;
                }
            }

            await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "companion_run_timeout", "Companion run timed out on TinadecOffice node.", ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Session shutting down
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "DenvBridge chat.dispatch failed for dispatch {DispatchId}.", dispatchId);
            await SendChatErrorAsync(session, env.Id, dispatchId, denvConvId, topicId, companionIdStr, "companion_dispatch_error", ex.Message, CancellationToken.None).ConfigureAwait(false);
        }
        finally
        {
            if (trackedRunId is { } rid)
                _activeRunDispatches.TryRemove(rid, out _);
            if (!string.IsNullOrEmpty(trackedThreadKey)
                && _activeThreadDispatches.TryGetValue(trackedThreadKey, out var cur)
                && string.Equals(cur, dispatchId, StringComparison.Ordinal))
            {
                _activeThreadDispatches.TryRemove(trackedThreadKey, out _);
            }
        }
    }

    private async Task IngestDispatchHistoryAsync(
        BindingSession session,
        Guid officeConvId,
        string convMapKey,
        string convKind,
        Guid companionId,
        JsonElement historyArray,
        CancellationToken ct)
    {
        var items = new List<(string IdemKey, string AuthorKind, Guid? AuthorCompanionId, string Body, DateTimeOffset CreatedAt)>();
        foreach (var el in historyArray.EnumerateArray())
        {
            if (el.ValueKind != JsonValueKind.Object) continue;
            var bodyText = (GetStr(el, "text") ?? string.Empty).Trim();
            if (string.IsNullOrEmpty(bodyText)) continue;

            var senderKind = (GetStr(el, "sender_kind") ?? "user").Trim().ToLowerInvariant();
            var senderName = (GetStr(el, "sender_name") ?? string.Empty).Trim();
            var externalMsgId = (GetStr(el, "message_id") ?? GetStr(el, "id") ?? string.Empty).Trim();
            long createdAtMs = el.TryGetProperty("created_at", out var tsEl) && tsEl.TryGetInt64(out var ms) ? ms : 0;

            var isCompanion = senderKind is "agent" or "assistant" or "companion";
            var authorKind = isCompanion ? "companion" : "user";
            Guid? authorCompId = isCompanion ? companionId : null;

            var formatted = isCompanion || string.Equals(convKind, "dm", StringComparison.OrdinalIgnoreCase) || string.IsNullOrEmpty(senderName)
                ? bodyText
                : $"[Denv · {senderName}] {bodyText}";

            var dedupToken = !string.IsNullOrEmpty(externalMsgId)
                ? externalMsgId
                : ComputeShortHash($"{senderKind}|{senderName}|{createdAtMs}|{bodyText}");
            var idemKey = $"denv-hist:{session.Binding.Id}:{convMapKey}:{dedupToken}";
            if (idemKey.Length > 256) idemKey = idemKey[..256];

            var createdAt = createdAtMs > 0
                ? DateTimeOffset.FromUnixTimeMilliseconds(createdAtMs)
                : DateTimeOffset.UtcNow;

            items.Add((idemKey, authorKind, authorCompId, formatted, createdAt));
        }

        if (items.Count == 0) return;
        if (items.Count > MaxIngestedHistoryItems)
            items = items.Skip(items.Count - MaxIngestedHistoryItems).ToList();

        await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
        var keys = items.Select(x => x.IdemKey).Distinct(StringComparer.Ordinal).ToList();
        var existingKeys = new HashSet<string>(
            await db.Messages.AsNoTracking()
                .Where(x => x.TenantId == session.Binding.TenantId
                    && x.ConversationId == officeConvId
                    && x.IdempotencyKey != null
                    && keys.Contains(x.IdempotencyKey))
                .Select(x => x.IdempotencyKey!)
                .ToListAsync(ct)
                .ConfigureAwait(false),
            StringComparer.Ordinal);

        var toInsert = items.Where(x => !existingKeys.Contains(x.IdemKey)).ToList();
        if (toInsert.Count == 0) return;

        var maxSeq = await db.Messages.AsNoTracking()
            .Where(x => x.TenantId == session.Binding.TenantId && x.ConversationId == officeConvId)
            .Select(x => (long?)x.Seq)
            .MaxAsync(ct)
            .ConfigureAwait(false) ?? 0;

        var seenInBatch = new HashSet<string>(StringComparer.Ordinal);
        DateTimeOffset? lastTs = null;
        foreach (var item in toInsert)
        {
            if (!seenInBatch.Add(item.IdemKey)) continue;
            maxSeq++;
            db.Messages.Add(new CompanionMessageRecord
            {
                Id = Guid.NewGuid(),
                TenantId = session.Binding.TenantId,
                ConversationId = officeConvId,
                Seq = maxSeq,
                AuthorKind = item.AuthorKind,
                AuthorCompanionId = item.AuthorCompanionId,
                Body = item.Body,
                AddressedToJson = "[]",
                IdempotencyKey = item.IdemKey,
                CreatedAt = item.CreatedAt
            });
            lastTs = item.CreatedAt;
        }

        if (lastTs is not null)
        {
            var conv = await db.Conversations
                .SingleOrDefaultAsync(x => x.Id == officeConvId && x.TenantId == session.Binding.TenantId, ct)
                .ConfigureAwait(false);
            if (conv is not null && (conv.LastMessageAt is null || conv.LastMessageAt < lastTs))
                conv.LastMessageAt = lastTs;
        }

        await db.SaveChangesAsync(ct).ConfigureAwait(false);
    }

    private async Task ForwardStreamSignalAsync(
        BindingSession session,
        string dispatchId,
        string denvConvId,
        string? topicId,
        string companionIdStr,
        Guid runId,
        Guid officeConvId,
        CompanionStreamSignal signal,
        StringBuilder accumulated,
        List<DenvWorkSessionCardWire> workSessions,
        CancellationToken ct)
    {
        try
        {
            using var doc = JsonDocument.Parse(signal.DataJson!);
            var root = doc.RootElement;

            switch (signal.EventName)
            {
                case CompanionStreamBroker.DeltaEvent:
                    if (!MatchesGuid(root, "run_id", runId)) return;
                    var delta = GetStr(root, "delta");
                    var seq = root.TryGetProperty("seq", out var seqEl) && seqEl.TryGetInt32(out var s) ? s : 0;
                    if (!string.IsNullOrEmpty(delta))
                    {
                        accumulated.Append(delta);
                        await session.SendFrameAsync("chat.delta", null, new
                        {
                            dispatch_id = dispatchId,
                            conversation_id = denvConvId,
                            topic_id = topicId,
                            companion_id = companionIdStr,
                            delta,
                            seq
                        }, ct).ConfigureAwait(false);
                    }
                    break;

                case CompanionStreamBroker.ToolCallEvent:
                    if (!MatchesGuid(root, "run_id", runId)) return;
                    var toolName = GetStr(root, "tool_name") ?? "tool";
                    var callId = GetStr(root, "call_id");
                    var status = GetStr(root, "status") ?? "running";
                    await session.SendFrameAsync("chat.thinking", null, new
                    {
                        dispatch_id = dispatchId,
                        conversation_id = denvConvId,
                        topic_id = topicId,
                        companion_id = companionIdStr,
                        status = "tool_call",
                        tool_name = toolName,
                        call_id = callId,
                        summary = $"{toolName} ({status})"
                    }, ct).ConfigureAwait(false);
                    break;

                case CompanionStreamBroker.WorkSessionEvent:
                    if (!MatchesGuid(root, "conversation_id", officeConvId)) return;
                    var sessionId = GetStr(root, "session_id") ?? GetStr(root, "work_session_id") ?? Guid.NewGuid().ToString("N");
                    var card = new DenvWorkSessionCardWire(
                        SessionId: sessionId,
                        Title: GetStr(root, "title"),
                        Status: GetStr(root, "status") ?? "running",
                        Summary: GetStr(root, "summary"),
                        Payload: root.Clone());
                    UpsertWorkSessionCard(workSessions, card);
                    await session.SendFrameAsync("chat.work_session", null, new
                    {
                        dispatch_id = dispatchId,
                        conversation_id = denvConvId,
                        topic_id = topicId,
                        companion_id = companionIdStr,
                        session_id = card.SessionId,
                        title = card.Title,
                        status = card.Status,
                        summary = card.Summary,
                        payload = card.Payload
                    }, ct).ConfigureAwait(false);
                    break;
            }
        }
        catch
        {
            // Ignore malformed ephemeral stream frame
        }
    }

    private static void UpsertWorkSessionCard(List<DenvWorkSessionCardWire> list, DenvWorkSessionCardWire item)
    {
        var idx = list.FindIndex(x => string.Equals(x.SessionId, item.SessionId, StringComparison.Ordinal));
        if (idx >= 0) list[idx] = item;
        else list.Add(item);
    }

    private async Task<Guid> EnsureMappedOfficeConversationAsync(
        BindingSession session,
        string convMapKey,
        string convKind,
        Guid companionId,
        CancellationToken ct)
    {
        var existingId = _store.TryGetMappedConversationId(session.Binding.Id, convMapKey);
        await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);

        if (existingId is { } mappedId)
        {
            var exists = await db.Conversations.AsNoTracking()
                .AnyAsync(x => x.Id == mappedId && x.TenantId == session.Binding.TenantId, ct)
                .ConfigureAwait(false);
            if (exists)
            {
                await EnsureCompanionActiveMemberAsync(db, session.Binding.TenantId, mappedId, companionId, ct).ConfigureAwait(false);
                return mappedId;
            }
        }

        var now = DateTimeOffset.UtcNow;
        var kind = string.Equals(convKind, "dm", StringComparison.OrdinalIgnoreCase) ? "private" : "group";
        var conv = new CompanionConversationRecord
        {
            Id = Guid.NewGuid(),
            TenantId = session.Binding.TenantId,
            Kind = kind,
            Origin = "external_im",
            Title = $"Denv · {session.Binding.SpaceName}",
            AutonomyPaused = false,
            TurnBudget = 6,
            Revision = 1,
            CreatedAt = now
        };
        db.Conversations.Add(conv);
        db.ConversationMembers.Add(new CompanionConversationMemberRecord
        {
            Id = Guid.NewGuid(),
            TenantId = session.Binding.TenantId,
            ConversationId = conv.Id,
            MemberKind = "user",
            CompanionId = null,
            JoinedAt = now,
            Status = "active"
        });
        db.ConversationMembers.Add(new CompanionConversationMemberRecord
        {
            Id = Guid.NewGuid(),
            TenantId = session.Binding.TenantId,
            ConversationId = conv.Id,
            MemberKind = "companion",
            CompanionId = companionId,
            JoinedAt = now,
            Status = "active"
        });
        await db.SaveChangesAsync(ct).ConfigureAwait(false);
        _store.SetMappedConversationId(session.Binding.Id, convMapKey, conv.Id);
        return conv.Id;
    }

    private static async Task EnsureCompanionActiveMemberAsync(
        CompanionDbContext db,
        Guid tenantId,
        Guid conversationId,
        Guid companionId,
        CancellationToken ct)
    {
        var member = await db.ConversationMembers
            .SingleOrDefaultAsync(x => x.TenantId == tenantId && x.ConversationId == conversationId
                && x.MemberKind == "companion" && x.CompanionId == companionId, ct)
            .ConfigureAwait(false);
        if (member is null)
        {
            db.ConversationMembers.Add(new CompanionConversationMemberRecord
            {
                Id = Guid.NewGuid(),
                TenantId = tenantId,
                ConversationId = conversationId,
                MemberKind = "companion",
                CompanionId = companionId,
                JoinedAt = DateTimeOffset.UtcNow,
                Status = "active"
            });
            await db.SaveChangesAsync(ct).ConfigureAwait(false);
        }
        else if (!string.Equals(member.Status, "active", StringComparison.OrdinalIgnoreCase))
        {
            member.Status = "active";
            await db.SaveChangesAsync(ct).ConfigureAwait(false);
        }
    }

    // ── Recruitment Decision RPC (strict cross-binding & conversation validation) ──

    private async Task HandleRecruitmentDecisionAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        try
        {
            if (env.Payload is not { ValueKind: JsonValueKind.Object } payload)
            {
                await session.SendFrameAsync("recruitment.decision_result", env.Id, new
                {
                    ok = false,
                    code = "validation_error",
                    message = "Missing recruitment.decision payload."
                }, ct).ConfigureAwait(false);
                return;
            }

            var eventIdStr = GetStr(payload, "event_id");
            var action = (GetStr(payload, "action") ?? string.Empty).Trim().ToLowerInvariant();
            var requestedConvId = GetStr(payload, "conversation_id");
            var requestedTopicId = GetStr(payload, "topic_id");

            if (!Guid.TryParse(eventIdStr, out var eventId))
            {
                await session.SendFrameAsync("recruitment.decision_result", env.Id, new
                {
                    ok = false,
                    code = "validation_error",
                    message = "Invalid recruitment event_id."
                }, ct).ConfigureAwait(false);
                return;
            }

            // Strictly verify the target recruitment event belongs to THIS binding and conversation/topic.
            await using (var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false))
            {
                var existingEvent = await db.RecruitmentEvents.AsNoTracking()
                    .SingleOrDefaultAsync(x => x.Id == eventId && x.TenantId == session.Binding.TenantId, ct)
                    .ConfigureAwait(false);
                if (existingEvent is null)
                {
                    await session.SendFrameAsync("recruitment.decision_result", env.Id, new
                    {
                        ok = false,
                        code = "recruitment_event_not_found",
                        message = "Recruitment event not found."
                    }, ct).ConfigureAwait(false);
                    return;
                }

                if (!TryParseDenvThreadKey(existingEvent.ExternalThreadKey, out var evBindingId, out var evConvId, out var evTopicId)
                    || !string.Equals(evBindingId, session.Binding.Id, StringComparison.OrdinalIgnoreCase))
                {
                    await session.SendFrameAsync("recruitment.decision_result", env.Id, new
                    {
                        ok = false,
                        code = "recruitment_event_not_in_binding",
                        message = "Recruitment event does not belong to this Denv bridge binding."
                    }, ct).ConfigureAwait(false);
                    return;
                }

                if (!string.IsNullOrWhiteSpace(requestedConvId)
                    && !string.Equals(requestedConvId.Trim(), evConvId, StringComparison.Ordinal))
                {
                    await session.SendFrameAsync("recruitment.decision_result", env.Id, new
                    {
                        ok = false,
                        code = "forbidden",
                        message = "Recruitment event does not belong to the requested conversation."
                    }, ct).ConfigureAwait(false);
                    return;
                }

                if (!string.IsNullOrWhiteSpace(requestedTopicId)
                    && !string.Equals(requestedTopicId.Trim(), evTopicId ?? string.Empty, StringComparison.Ordinal))
                {
                    await session.SendFrameAsync("recruitment.decision_result", env.Id, new
                    {
                        ok = false,
                        code = "forbidden",
                        message = "Recruitment event does not belong to the requested topic."
                    }, ct).ConfigureAwait(false);
                    return;
                }
            }

            CompanionRecruitmentEventRecord? updated = action switch
            {
                "approve" => await _recruitmentService.ApproveCoreAsync(session.Binding.TenantId, eventId, ct).ConfigureAwait(false),
                "reject" => await _recruitmentService.RejectCoreAsync(session.Binding.TenantId, eventId, ct).ConfigureAwait(false),
                "undo" => await _recruitmentService.UndoCoreAsync(session.Binding.TenantId, eventId, archiveCompanion: false, ct).ConfigureAwait(false),
                _ => throw new CompanionException("validation_error", "action must be approve, reject, or undo.", 400)
            };

            if (updated is null)
            {
                await session.SendFrameAsync("recruitment.decision_result", env.Id, new
                {
                    ok = false,
                    code = "recruitment_event_not_found",
                    message = "Recruitment event not found."
                }, ct).ConfigureAwait(false);
                return;
            }

            await PushFullRosterAsync(session, ct).ConfigureAwait(false);
            TryParseDenvThreadKey(updated.ExternalThreadKey, out _, out var parsedConv, out var parsedTopic);

            await session.SendFrameAsync("recruitment.decision_result", env.Id, new
            {
                ok = true,
                @event = MapRecruitmentCard(updated, requestedConvId ?? parsedConv, parsedTopic)
            }, ct).ConfigureAwait(false);
        }
        catch (CompanionException cex)
        {
            await session.SendFrameAsync("recruitment.decision_result", env.Id, new
            {
                ok = false,
                code = cex.Code,
                message = cex.Message
            }, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            await session.SendFrameAsync("recruitment.decision_result", env.Id, new
            {
                ok = false,
                code = "recruitment_decision_failed",
                message = ex.Message
            }, ct).ConfigureAwait(false);
        }
    }

    // ── Cross-Mode Workspace/Project Delegation (Unified Peers Policy + Delegation Service) ──

    private async Task HandleWorkspaceDelegateAsync(BindingSession session, DenvWireEnvelope env, CancellationToken ct)
    {
        var correlationId = env.Id ?? string.Empty;
        if (env.Payload is not { ValueKind: JsonValueKind.Object } payload)
        {
            await SendWorkspaceDelegateErrorAsync(session, correlationId, string.Empty, 400, "invalid_request", "workspace.delegate payload is required.", ct).ConfigureAwait(false);
            return;
        }

        var delegationId = (GetStr(payload, "delegation_id") ?? correlationId)?.Trim();
        if (string.IsNullOrWhiteSpace(delegationId))
            delegationId = $"denv_del_{Guid.NewGuid():N}";
        var remoteProjectId = (GetStr(payload, "remote_project_id") ?? GetStr(payload, "project_id"))?.Trim() ?? string.Empty;
        var goal = GetStr(payload, "goal")?.Trim() ?? string.Empty;
        if (string.IsNullOrWhiteSpace(remoteProjectId) || string.IsNullOrWhiteSpace(goal))
        {
            await SendWorkspaceDelegateErrorAsync(session, correlationId, delegationId, 400, "invalid_request", "remote_project_id and goal are required for workspace.delegate.", ct).ConfigureAwait(false);
            return;
        }

        var hopDepth = payload.TryGetProperty("hop_depth", out var hdEl) && hdEl.TryGetInt32(out var hdVal) ? hdVal : 1;
        var useProviderProxy = payload.TryGetProperty("use_provider_proxy", out var ppEl) && ppEl.ValueKind == JsonValueKind.True;
        var branchOrCommit = GetStr(payload, "branch_or_commit")?.Trim();
        var permissionMode = GetStr(payload, "permission_mode")?.Trim();
        var teammateHandle = GetStr(payload, "teammate_handle")?.Trim();
        var parentRunId = GetStr(payload, "parent_run_id")?.Trim();
        var parentSessionId = GetStr(payload, "parent_session_id")?.Trim();
        var writeScope = ParseStringArray(payload, "write_scope");
        var hopChain = ParseStringArray(payload, "hop_chain");

        var controllerDeviceId = FormatPeerDeviceId(session.Binding.Id);
        var controllerDisplayName = string.IsNullOrWhiteSpace(session.Binding.SpaceName)
            ? session.Binding.ServerUrl
            : session.Binding.SpaceName;

        try
        {
            await using var peerScope = await AcquireUserPeerScopeAsync(ct).ConfigureAwait(false);
            var authorizer = _delegationAuthorizer ?? peerScope.Services?.GetService<IPeerInboundDelegationAuthorizer>();
            if (authorizer is null)
            {
                await SendWorkspaceDelegateErrorAsync(session, correlationId, delegationId, 503, "delegation_unavailable", "Peer delegation authorization service is not registered.", ct).ConfigureAwait(false);
                return;
            }

            var (localIdentity, _) = await authorizer.AuthorizeInboundDelegationAsync(
                controllerDeviceId: controllerDeviceId,
                targetProjectId: remoteProjectId,
                hopDepth: hopDepth,
                hopChain: hopChain,
                requireProviderProxy: useProviderProxy,
                cancellationToken: ct).ConfigureAwait(false);

            var executor = _delegationExecutor
                ?? _services?.GetService<IDenvWorkspaceDelegationExecutor>()
                ?? peerScope.Services?.GetService<IDenvWorkspaceDelegationExecutor>();
            if (executor is null)
            {
                await SendWorkspaceDelegateErrorAsync(session, correlationId, delegationId, 503, "delegation_unavailable", "Workspace delegation executor is not registered on this Office host.", ct).ConfigureAwait(false);
                return;
            }

            var result = await executor.ExecuteDelegationAsync(
                controllerDeviceId,
                controllerDisplayName,
                new PeerInboundDelegateRequestDto
                {
                    DelegationId = delegationId,
                    ParentRunId = parentRunId,
                    ParentSessionId = parentSessionId,
                    ProjectId = remoteProjectId,
                    RemoteProjectId = remoteProjectId,
                    TeammateHandle = teammateHandle,
                    Goal = goal,
                    BranchOrCommit = branchOrCommit,
                    WriteScope = writeScope,
                    HopDepth = hopDepth,
                    HopChain = hopChain,
                    UseProviderProxy = useProviderProxy,
                    PermissionMode = string.IsNullOrWhiteSpace(permissionMode) ? "default" : permissionMode
                },
                ct).ConfigureAwait(false);

            await session.SendFrameAsync("workspace.delegate_result", env.Id, new
            {
                ok = true,
                delegation_id = result.DelegationId,
                remote_device_id = string.IsNullOrWhiteSpace(result.RemoteDeviceId) ? localIdentity.LocalDeviceId : result.RemoteDeviceId,
                remote_device_name = string.IsNullOrWhiteSpace(result.RemoteDeviceName) ? localIdentity.DisplayName : result.RemoteDeviceName,
                remote_session_id = result.RemoteSessionId,
                remote_run_id = result.RemoteRunId,
                status = result.Status,
                awaiting_approval = string.Equals(result.Status, "awaiting_approval", StringComparison.OrdinalIgnoreCase),
                hop_depth = result.HopDepth,
                runtime_badge = result.RuntimeBadge
            }, ct).ConfigureAwait(false);
        }
        catch (PeerException pex)
        {
            await SendWorkspaceDelegateErrorAsync(session, correlationId, delegationId, pex.StatusCode, pex.Code, pex.Message, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "DenvBridge workspace.delegate failed for binding {BindingId}.", session.Binding.Id);
            await SendWorkspaceDelegateErrorAsync(session, correlationId, delegationId, 500, "delegation_failed", ex.Message, ct).ConfigureAwait(false);
        }
    }

    private static Task SendWorkspaceDelegateErrorAsync(
        BindingSession session,
        string? envelopeId,
        string delegationId,
        int statusCode,
        string code,
        string message,
        CancellationToken ct) =>
        session.SendFrameAsync("workspace.delegate_result", envelopeId, new
        {
            ok = false,
            delegation_id = delegationId,
            status_code = statusCode,
            code,
            message
        }, ct);

    private static IReadOnlyList<string> ParseStringArray(JsonElement obj, string prop)
    {
        if (!obj.TryGetProperty(prop, out var el) || el.ValueKind != JsonValueKind.Array)
            return [];
        var list = new List<string>();
        foreach (var item in el.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(item.GetString()))
                list.Add(item.GetString()!.Trim());
        }
        return list;
    }

    // ── Unified Peers Projection & Policy Helpers ──

    private readonly record struct ResolvedPeerServicesScope(IServiceProvider? Services, IAsyncDisposable? Lease) : IAsyncDisposable
    {
        public ValueTask DisposeAsync() => Lease?.DisposeAsync() ?? ValueTask.CompletedTask;
    }

    private async ValueTask<ResolvedPeerServicesScope> AcquireUserPeerScopeAsync(CancellationToken ct)
    {
        if (_userPeerScopeFactory is { } factory)
        {
            try
            {
                var (services, lease) = await factory(ct).ConfigureAwait(false);
                return new ResolvedPeerServicesScope(services, lease);
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "DenvBridge could not acquire user storage scope; falling back to root services.");
            }
        }
        return new ResolvedPeerServicesScope(_services, null);
    }

    private async Task<PeerLocalIdentitySnapshot?> TryEnsureLocalPeerIdentityAsync(CancellationToken ct)
    {
        try
        {
            if (_peerIdentityService is not null)
                return await _peerIdentityService.EnsureLocalIdentityAsync(ct).ConfigureAwait(false);
            await using var scope = await AcquireUserPeerScopeAsync(ct).ConfigureAwait(false);
            if (scope.Services?.GetService<IPeerIdentityService>() is { } svc)
                return await svc.EnsureLocalIdentityAsync(ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "DenvBridge local peer identity lookup failed; continuing with fallback metadata.");
        }
        return null;
    }

    private async Task<PeerAccessPolicyDto?> TryGetBindingPolicyAsync(string bindingId, CancellationToken ct)
    {
        try
        {
            var controllerId = FormatPeerDeviceId(bindingId);
            if (_peerPolicyService is not null)
                return await _peerPolicyService.GetPolicyAsync(controllerId, ct).ConfigureAwait(false);
            await using var scope = await AcquireUserPeerScopeAsync(ct).ConfigureAwait(false);
            if (scope.Services?.GetService<IPeerPolicyService>() is { } svc)
                return await svc.GetPolicyAsync(controllerId, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "DenvBridge policy lookup skipped for binding {BindingId}.", bindingId);
        }
        return null;
    }

    public bool ResolveEffectiveCompanionSync(string bindingId, Guid companionId, PeerAccessPolicyDto? policy)
    {
        if (policy is not null)
        {
            var mode = (policy.CompanionMode ?? "all").Trim().ToLowerInvariant();
            if (mode == "none") return false;
            if (mode == "selected")
            {
                var idStr = companionId.ToString("D");
                return policy.CompanionIds.Any(id => string.Equals(id, idStr, StringComparison.OrdinalIgnoreCase));
            }
        }
        return _store.IsCompanionSyncEnabled(bindingId, companionId);
    }

    private async Task SynchronizePolicyCompanionToggleAsync(string bindingId, Guid companionId, bool syncEnabled, CancellationToken ct)
    {
        try
        {
            var controllerId = FormatPeerDeviceId(bindingId);
            await using var scope = await AcquireUserPeerScopeAsync(ct).ConfigureAwait(false);
            var policySvc = _peerPolicyService ?? scope.Services?.GetService<IPeerPolicyService>();
            if (policySvc is null) return;

            var existing = await policySvc.GetPolicyAsync(controllerId, ct).ConfigureAwait(false);
            if (existing is null) return;

            var mode = (existing.CompanionMode ?? "all").Trim().ToLowerInvariant();
            var idStr = companionId.ToString("D");
            if (mode == "selected")
            {
                var nextIds = new HashSet<string>(existing.CompanionIds, StringComparer.OrdinalIgnoreCase);
                if (syncEnabled) nextIds.Add(idStr);
                else nextIds.Remove(idStr);
                await policySvc.UpdateGrantPolicyAsync(controllerId, new PeerUpdateAccessPolicyRequestDto
                {
                    CompanionMode = "selected",
                    CompanionIds = nextIds.ToArray()
                }, ct).ConfigureAwait(false);
            }
            else if (mode == "none" && syncEnabled)
            {
                await policySvc.UpdateGrantPolicyAsync(controllerId, new PeerUpdateAccessPolicyRequestDto
                {
                    CompanionMode = "selected",
                    CompanionIds = [idStr]
                }, ct).ConfigureAwait(false);
            }
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "DenvBridge failed to sync companion toggle into peer_access_policies for binding {BindingId}.", bindingId);
        }
    }

    /// <summary>
    /// Projects ONLY governance records (<c>peer_grants</c> + <c>peer_access_policies</c>) for a bound
    /// Denv channel so <c>PUT /api/v1/peers/grants/denv:{bindingId}/policy</c> governs it seamlessly.
    /// NEVER inserts Denv rows into the mTLS <c>peer_devices</c> table; <c>GET /api/v1/peers/devices</c>
    /// surfaces Denv channels as read-only live projections.
    /// </summary>
    private async Task ProjectBindingGrantToPeersAsync(DenvBridgeBindingRecord binding, PeerLocalIdentitySnapshot? knownIdentity, CancellationToken ct)
    {
        try
        {
            await using var scope = await AcquireUserPeerScopeAsync(ct).ConfigureAwait(false);
            var policySvc = _peerPolicyService ?? scope.Services?.GetService<IPeerPolicyService>();
            if (policySvc is null) return;

            var identity = knownIdentity ?? await TryEnsureLocalPeerIdentityAsync(ct).ConfigureAwait(false);
            var fingerprint = identity?.LocalFingerprint is { Length: 64 } fp
                ? fp
                : ComputeFallbackFingerprint(binding.ServerUrl, binding.SpaceId);
            var peerDeviceId = FormatPeerDeviceId(binding.Id);
            var displayName = string.IsNullOrWhiteSpace(binding.SpaceName) ? binding.ServerUrl : binding.SpaceName;

            await policySvc.UpsertGrantAsync(new PeerUpsertGrantRequestDto
            {
                ControllerDeviceId = peerDeviceId,
                DisplayName = displayName,
                Transport = "denv",
                CertificateFingerprint = fingerprint,
                AccountIdentity = binding.ServerUrl,
                OrganizationId = binding.SpaceId,
                DefaultRole = "operator",
                DefaultCompanionMode = "all"
            }, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "DenvBridge peer grant projection skipped for binding {BindingId}.", binding.Id);
        }
    }

    private async Task RemoveBindingGrantFromPeersAsync(string bindingId, CancellationToken ct)
    {
        try
        {
            await using var scope = await AcquireUserPeerScopeAsync(ct).ConfigureAwait(false);
            var peerDeviceId = FormatPeerDeviceId(bindingId);
            var policySvc = _peerPolicyService ?? scope.Services?.GetService<IPeerPolicyService>();
            if (policySvc is not null)
                await policySvc.RevokeGrantAsync(peerDeviceId, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "DenvBridge peer grant cleanup skipped for binding {BindingId}.", bindingId);
        }
    }

    private static string ComputeFallbackFingerprint(string serverUrl, string spaceId)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes($"denv:{serverUrl}:{spaceId}"));
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }

    // ── Helpers ──

    private static Task SendChatErrorAsync(
        BindingSession session,
        string? envelopeId,
        string dispatchId,
        string denvConvId,
        string? topicId,
        string companionIdStr,
        string code,
        string message,
        CancellationToken ct)
    {
        var effectiveDispatchId = !string.IsNullOrWhiteSpace(dispatchId) ? dispatchId : (envelopeId ?? string.Empty);
        return session.SendFrameAsync("chat.error", envelopeId, new
        {
            dispatch_id = effectiveDispatchId,
            conversation_id = denvConvId,
            topic_id = topicId,
            companion_id = companionIdStr,
            code,
            message
        }, ct);
    }

    private DenvBridgeBindingDto ToBindingDto(
        DenvBridgeBindingRecord b,
        IReadOnlyList<CompanionAgentRecord> activeCompanions,
        PeerAccessPolicyDto? policy = null)
    {
        var syncedCount = activeCompanions.Count(c => ResolveEffectiveCompanionSync(b.Id, c.Id, policy));
        _sessions.TryGetValue(b.Id, out var s);
        var accountMismatch = string.Equals(b.AuthSource, "lincube_account", StringComparison.OrdinalIgnoreCase)
            && !IsBindingAllowedForCurrentAccount(b);
        var status = accountMismatch ? "account_required" : (s?.Status ?? (b.Paused ? "paused" : "offline"));
        var lastError = accountMismatch ? "Sign in with Lincube account to resume this network." : s?.LastError;
        return new DenvBridgeBindingDto(
            Id: b.Id,
            NodeId: b.NodeId,
            ServerUrl: b.ServerUrl,
            SpaceId: b.SpaceId,
            SpaceName: b.SpaceName,
            Status: status,
            Paused: b.Paused,
            LastError: lastError,
            LastConnectedAt: s?.LastConnectedAt,
            LastHeartbeatAt: s?.LastHeartbeatAt,
            SyncedCompanionCount: syncedCount,
            TotalCompanionCount: activeCompanions.Count,
            CreatedAt: b.CreatedAt,
            LocalDeviceId: b.LocalDeviceId,
            AccountSubject: b.AccountSubject,
            ClientAppId: b.ClientAppId,
            AuthSource: string.IsNullOrWhiteSpace(b.AuthSource) ? "pairing_code" : b.AuthSource);
    }

    private static DenvRecruitmentCardWire MapRecruitmentCard(CompanionRecruitmentEventRecord ev, string? denvConvId, string? topicId) =>
        new(
            EventId: ev.Id.ToString("D"),
            Kind: ev.Kind,
            Status: ev.Status,
            ActorCompanionId: ev.ActorCompanionId.ToString("D"),
            TargetCompanionId: ev.TargetCompanionId?.ToString("D"),
            TargetName: ev.TargetName,
            TargetAvatar: ev.TargetAvatar,
            RoleSummary: ev.RoleSummary,
            ConversationId: denvConvId,
            TopicId: topicId,
            CanUndo: ev.Status is "applied" or "approved",
            CreatedAt: ev.CreatedAt.ToString("O"));

    internal static string BuildDenvThreadKey(string bindingId, string denvConvId, string? topicId) =>
        string.IsNullOrWhiteSpace(topicId)
            ? $"denv:{bindingId}:{denvConvId}"
            : $"denv:{bindingId}:{denvConvId}:{topicId}";

    internal static bool TryParseDenvThreadKey(string? threadKey, out string bindingId, out string denvConvId, out string? topicId)
    {
        bindingId = string.Empty;
        denvConvId = string.Empty;
        topicId = null;
        if (string.IsNullOrWhiteSpace(threadKey) || !threadKey.StartsWith("denv:", StringComparison.Ordinal))
            return false;
        var parts = threadKey.Split(':', 4);
        if (parts.Length < 3 || string.IsNullOrWhiteSpace(parts[1]) || string.IsNullOrWhiteSpace(parts[2]))
            return false;
        bindingId = parts[1];
        denvConvId = parts[2];
        topicId = parts.Length == 4 && !string.IsNullOrWhiteSpace(parts[3]) ? parts[3] : null;
        return true;
    }

    private static string ComputeShortHash(string input)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(input));
        return Convert.ToHexString(bytes, 0, 12).ToLowerInvariant();
    }

    private static Uri BuildNodeWsUri(string wsUrl, string nodeId)
    {
        var sep = wsUrl.Contains('?', StringComparison.Ordinal) ? "&" : "?";
        return new Uri($"{wsUrl}{sep}node_id={Uri.EscapeDataString(nodeId)}");
    }

    private static string BuildWsOriginFromHttp(string httpUrl)
    {
        if (httpUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            return "wss://" + httpUrl[8..];
        if (httpUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
            return "ws://" + httpUrl[7..];
        return httpUrl;
    }

    private static string BuildWsUrlFromHttp(string httpUrl) =>
        BuildWsOriginFromHttp(httpUrl.TrimEnd('/')) + "/ws/v1/office-bridge";

    private static string DetectNodeOs()
    {
        if (OperatingSystem.IsWindows()) return "windows";
        if (OperatingSystem.IsMacOS()) return "macos";
        if (OperatingSystem.IsLinux()) return "linux";
        return "unknown";
    }

    private static string DetectNodeArch() => RuntimeInformation.OSArchitecture switch
    {
        Architecture.X64 => "amd64",
        Architecture.Arm64 => "arm64",
        Architecture.X86 => "386",
        Architecture.Arm => "arm",
        var other => other.ToString().ToLowerInvariant()
    };

    private static string? GetStr(JsonElement obj, string prop)
    {
        if (obj.TryGetProperty(prop, out var el) && el.ValueKind == JsonValueKind.String)
            return el.GetString();
        return null;
    }

    private static bool MatchesGuid(JsonElement obj, string prop, Guid expected) =>
        obj.TryGetProperty(prop, out var el)
        && el.ValueKind == JsonValueKind.String
        && Guid.TryParse(el.GetString(), out var actual)
        && actual == expected;

    private static IReadOnlyList<string> ParseCapabilities(string? toolScopeJson)
    {
        if (string.IsNullOrWhiteSpace(toolScopeJson)) return [];
        try
        {
            return JsonSerializer.Deserialize<List<string>>(toolScopeJson) ?? [];
        }
        catch
        {
            return [];
        }
    }

    private static string? ExtractRemoteErrorMessage(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        try
        {
            using var doc = JsonDocument.Parse(raw);
            if (doc.RootElement.ValueKind == JsonValueKind.Object)
            {
                if (doc.RootElement.TryGetProperty("message", out var m) && m.ValueKind == JsonValueKind.String)
                    return m.GetString();
                if (doc.RootElement.TryGetProperty("detail", out var d) && d.ValueKind == JsonValueKind.String)
                    return d.GetString();
            }
        }
        catch { /* non-JSON */ }
        return null;
    }

    internal sealed class BindingSession
    {
        private readonly CancellationTokenSource _cts;
        private readonly SemaphoreSlim _sendLock = new(1, 1);
        private ClientWebSocket? _socket;

        public BindingSession(DenvBridgeBindingRecord binding, CancellationToken parentToken)
        {
            Binding = binding;
            _cts = CancellationTokenSource.CreateLinkedTokenSource(parentToken);
        }

        public DenvBridgeBindingRecord Binding { get; }
        public CancellationToken Token => _cts.Token;
        public Task? LoopTask { get; set; }
        public string Status { get; set; } = "connecting";
        public string? LastError { get; set; }
        public DateTimeOffset? LastConnectedAt { get; set; }
        public DateTimeOffset? LastHeartbeatAt { get; set; }
        public TimeSpan HeartbeatInterval { get; set; } = TimeSpan.FromSeconds(15);
        public bool Unbound { get; set; }
        public bool IsConnected =>
            string.Equals(Status, "connected", StringComparison.OrdinalIgnoreCase)
            && Volatile.Read(ref _socket)?.State == WebSocketState.Open;

        public void AttachSocket(ClientWebSocket ws) => Volatile.Write(ref _socket, ws);

        public void DetachSocket(ClientWebSocket? ws)
        {
            if (ws is null) Volatile.Write(ref _socket, null);
            else Interlocked.CompareExchange(ref _socket, null, ws);
        }

        public void RequestCancel()
        {
            try { _cts.Cancel(); } catch { /* already cancelled */ }
        }

        public async Task SendFrameAsync(string type, string? id, object? payload, CancellationToken ct)
        {
            var ws = Volatile.Read(ref _socket);
            if (ws is null || ws.State != WebSocketState.Open) return;

            var envelope = new
            {
                type,
                id,
                ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                payload
            };
            var bytes = JsonSerializer.SerializeToUtf8Bytes(envelope, WireJson);

            await _sendLock.WaitAsync(ct).ConfigureAwait(false);
            try
            {
                var current = Volatile.Read(ref _socket);
                if (current is null || current.State != WebSocketState.Open) return;
                await current.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, endOfMessage: true, ct).ConfigureAwait(false);
            }
            finally
            {
                _sendLock.Release();
            }
        }

        public async Task StopAsync()
        {
            RequestCancel();
            if (LoopTask is not null)
            {
                try { await LoopTask.WaitAsync(TimeSpan.FromSeconds(3)).ConfigureAwait(false); } catch { /* ignore */ }
            }
            _cts.Dispose();
            _sendLock.Dispose();
        }
    }
}
