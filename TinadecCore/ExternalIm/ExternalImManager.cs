using System.Collections.Concurrent;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using TinadecCore.Abstractions.Ports;
using TinadecCore.ExternalIm.Adapters;

namespace TinadecCore.ExternalIm;

/// <summary>
/// Manages local standalone outbound connections across all 8 external IM platforms.
/// Communicates with Core strictly via <see cref="ICompanionIngressPort"/>,
/// <see cref="IWorkSessionIngressPort"/>, and optional <see cref="IDenvDeepLinkProvider"/>.
/// Zero account / zero Denv server required.
/// </summary>
public sealed class ExternalImManager : BackgroundService, IExternalImReplyDispatcher
{
    private const int DefaultChunkLimit = 1800;

    private readonly ExternalImStore _store;
    private readonly ICompanionIngressPort _companionIngress;
    private readonly IWorkSessionIngressPort _workSessionIngress;
    private readonly IDenvDeepLinkProvider? _deepLinkProvider;
    private readonly ILogger<ExternalImManager> _logger;
    private readonly HttpClient _httpClient;
    private readonly Dictionary<string, IExternalImAdapter> _adapters;

    private readonly ConcurrentDictionary<string, ConnectionRuntime> _runtimes = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, ConnectionStatusSnapshot> _statuses = new(StringComparer.OrdinalIgnoreCase);
    private CancellationToken _hostStop;

    private sealed class ConnectionRuntime(CancellationTokenSource cts, Task loopTask)
    {
        public CancellationTokenSource Cts { get; } = cts;
        public Task LoopTask { get; } = loopTask;
    }

    private sealed class ConnectionStatusSnapshot
    {
        public string Status { get; set; } = "disconnected";
        public string? LastError { get; set; }
        public DateTimeOffset? LastConnectedAt { get; set; }
        public DateTimeOffset? LastMessageAt { get; set; }
    }

    public ExternalImManager(
        ExternalImStore store,
        ICompanionIngressPort companionIngress,
        IWorkSessionIngressPort workSessionIngress,
        ILogger<ExternalImManager> logger,
        IDenvDeepLinkProvider? deepLinkProvider = null,
        IEnumerable<IExternalImAdapter>? adapters = null,
        HttpClient? httpClient = null)
    {
        _store = store;
        _companionIngress = companionIngress;
        _workSessionIngress = workSessionIngress;
        _deepLinkProvider = deepLinkProvider;
        _logger = logger;
        _httpClient = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(45) };

        var list = adapters ??
        [
            new TelegramAdapter(),
            new DiscordAdapter(),
            new SlackAdapter(),
            new FeishuAdapter(),
            new WeComAdapter(),
            new DingTalkAdapter(),
            new QqBotAdapter(),
            new WeixinIlinkAdapter(),
        ];
        _adapters = list.ToDictionary(a => a.Platform, StringComparer.OrdinalIgnoreCase);
    }

    public WeixinIlinkAdapter WeixinQrAdapter =>
        _adapters.TryGetValue(ExternalImPlatforms.Weixin, out var a) && a is WeixinIlinkAdapter wx
            ? wx
            : throw new InvalidOperationException("Weixin iLink adapter is not registered.");

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _hostStop = stoppingToken;
        foreach (var conn in _store.ListAllConnections())
        {
            if (conn.Enabled)
                StartOrRestartLoop(conn);
        }
        try { await Task.Delay(Timeout.Infinite, stoppingToken).ConfigureAwait(false); }
        catch (OperationCanceledException) { }
        await StopAllAsync().ConfigureAwait(false);
    }

    public IReadOnlyList<ExternalImConnectionDto> ListConnections(Guid tenantId) =>
        _store.ListConnections(tenantId).Select(ToDto).ToList();

    public async Task<ExternalImConnectionDto> UpsertConnectionAsync(
        Guid tenantId,
        string? existingId,
        ExternalImUpsertRequest req,
        CancellationToken ct = default)
    {
        var platform = (req.Platform ?? string.Empty).Trim().ToLowerInvariant();
        if (!ExternalImPlatforms.IsSupported(platform))
            throw new ArgumentException($"Unsupported external IM platform '{platform}'.");

        var rec = !string.IsNullOrWhiteSpace(existingId)
            ? _store.GetConnection(tenantId, existingId!) ?? throw new KeyNotFoundException($"Connection '{existingId}' not found.")
            : new ExternalImConnectionRecord { TenantId = tenantId, Platform = platform };

        rec.Platform = platform;
        if (!string.IsNullOrWhiteSpace(req.DisplayName))
            rec.DisplayName = req.DisplayName.Trim();
        else if (string.IsNullOrWhiteSpace(rec.DisplayName))
            rec.DisplayName = platform;

        if (req.Enabled.HasValue)
            rec.Enabled = req.Enabled.Value;
        if (!string.IsNullOrWhiteSpace(req.TargetKind) && Enum.TryParse<ExternalImTargetKind>(req.TargetKind.Replace("_", "", StringComparison.Ordinal), true, out var tk))
            rec.TargetKind = tk;
        if (req.TargetId is not null)
            rec.TargetId = req.TargetId.Trim();
        if (req.RequirePairing.HasValue)
            rec.RequirePairing = req.RequirePairing.Value;
        if (req.AllowedUserIds is not null)
            rec.AllowedUserIds = req.AllowedUserIds.Where(u => !string.IsNullOrWhiteSpace(u)).Select(u => u.Trim()).Distinct(StringComparer.Ordinal).ToList();
        if (req.Settings is not null)
        {
            foreach (var (k, v) in req.Settings)
            {
                if (!string.IsNullOrWhiteSpace(k))
                    rec.Settings[k.Trim()] = v ?? string.Empty;
            }
        }
        if (req.Secrets is not null && req.Secrets.Count > 0)
        {
            await _store.SaveSecretsAsync(rec.Id, req.Secrets, ct).ConfigureAwait(false);
            foreach (var k in req.Secrets.Keys.Where(k => !string.IsNullOrWhiteSpace(k)))
            {
                var norm = k.Trim().ToLowerInvariant();
                if (!rec.SecretKeys.Contains(norm, StringComparer.OrdinalIgnoreCase))
                    rec.SecretKeys.Add(norm);
            }
        }

        var saved = _store.UpsertConnection(rec);
        await StopLoopAsync(saved.Id).ConfigureAwait(false);
        if (saved.Enabled)
            StartOrRestartLoop(saved);
        return ToDto(saved);
    }

    public async Task<bool> DeleteConnectionAsync(Guid tenantId, string connectionId, CancellationToken ct = default)
    {
        await StopLoopAsync(connectionId).ConfigureAwait(false);
        var removed = _store.RemoveConnection(tenantId, connectionId);
        if (removed is null) return false;
        await _store.DeleteSecretsAsync(removed, ct).ConfigureAwait(false);
        _statuses.TryRemove(connectionId, out _);
        return true;
    }

    public async Task<ExternalImConnectionDto> ReconnectAsync(Guid tenantId, string connectionId)
    {
        var rec = _store.GetConnection(tenantId, connectionId) ?? throw new KeyNotFoundException($"Connection '{connectionId}' not found.");
        await StopLoopAsync(connectionId).ConfigureAwait(false);
        if (rec.Enabled)
            StartOrRestartLoop(rec);
        return ToDto(rec);
    }

    public IReadOnlyList<ExternalImPairingRequestRecord> ListPairingRequests(Guid tenantId, string? status = null) =>
        _store.ListPairingRequests(tenantId, status);

    public ExternalImPairingRequestRecord? DecidePairing(Guid tenantId, string requestId, bool approve) =>
        _store.DecidePairing(tenantId, requestId, approve);

    public async Task<bool> SendTestMessageAsync(Guid tenantId, string connectionId, string externalChatId, string text, CancellationToken ct = default)
    {
        var rec = _store.GetConnection(tenantId, connectionId) ?? throw new KeyNotFoundException($"Connection '{connectionId}' not found.");
        if (!_adapters.TryGetValue(rec.Platform, out var adapter))
            return false;
        var secrets = await _store.LoadSecretsAsync(rec, ct).ConfigureAwait(false);
        var sentId = await adapter.SendMessageAsync(rec, secrets, _httpClient, new ExternalImSendRequest(externalChatId, text), ct).ConfigureAwait(false);
        return !string.IsNullOrWhiteSpace(sentId);
    }

    public async Task HandleInboundAsync(ExternalImInboundEvent evt, CancellationToken ct = default)
    {
        var rec = _store.ListAllConnections().FirstOrDefault(c => string.Equals(c.Id, evt.ConnectionId, StringComparison.OrdinalIgnoreCase));
        if (rec is null || !rec.Enabled) return;
        if (!_store.TryMarkInboundSeen(rec.Id, evt.ExternalMessageId)) return;

        var snap = _statuses.GetOrAdd(rec.Id, _ => new ConnectionStatusSnapshot());
        snap.LastMessageAt = DateTimeOffset.UtcNow;

        if (!_adapters.TryGetValue(rec.Platform, out var adapter)) return;
        var secrets = await _store.LoadSecretsAsync(rec, ct).ConfigureAwait(false);

        // Pairing gate: strangers cannot burn local LLM quota until approved in Desktop UI.
        if (rec.RequirePairing && !rec.AllowedUserIds.Contains(evt.ExternalUserId, StringComparer.Ordinal))
        {
            var req = _store.CreateOrGetPendingPairing(
                rec.TenantId, rec.Id, rec.Platform, evt.ExternalUserId, evt.ExternalDisplayName, evt.ExternalChatId);
            await adapter.SendMessageAsync(rec, secrets, _httpClient, new ExternalImSendRequest(
                evt.ExternalChatId,
                $"请在 TinadecOffice 的「渠道与网络」面板确认配对码：{req.PairingCode}",
                ReplyContextToken: evt.ReplyContextToken,
                ThreadKey: evt.ThreadKey), ct).ConfigureAwait(false);
            return;
        }

        var text = (evt.Text ?? string.Empty).Trim();
        if (text.Length == 0) return;

        ExternalImIngressReply reply;
        if (rec.TargetKind == ExternalImTargetKind.WorkSession && !string.IsNullOrWhiteSpace(rec.TargetId))
        {
            if (string.Equals(text, "/stop", StringComparison.OrdinalIgnoreCase))
            {
                reply = await _workSessionIngress.StopAsync(rec.TenantId, rec.TargetId, ct).ConfigureAwait(false);
            }
            else if (text.StartsWith("/steer ", StringComparison.OrdinalIgnoreCase))
            {
                reply = await _workSessionIngress.SteerAsync(rec.TenantId, rec.TargetId, text[7..].Trim(), ct).ConfigureAwait(false);
            }
            else
            {
                reply = await _workSessionIngress.HandleMessageAsync(BuildIngressMessage(rec, evt, text), ct).ConfigureAwait(false);
            }
        }
        else
        {
            reply = await _companionIngress.HandleMessageAsync(BuildIngressMessage(rec, evt, text), ct).ConfigureAwait(false);
        }

        if (reply.Accepted && !text.Equals("/stop", StringComparison.OrdinalIgnoreCase) && !text.StartsWith("/steer ", StringComparison.OrdinalIgnoreCase))
        {
            var routeTargets = reply.RunOrSessionIds is { Count: > 0 }
                ? reply.RunOrSessionIds.Where(id => !string.IsNullOrWhiteSpace(id)).Distinct(StringComparer.Ordinal).ToList()
                : (!string.IsNullOrWhiteSpace(reply.RunOrSessionId) ? [reply.RunOrSessionId] : []);
            var prefix = rec.TargetKind == ExternalImTargetKind.WorkSession ? "work_session" : "companion_run";
            foreach (var targetRunId in routeTargets)
            {
                BindRoute(new ExternalImOutboundRoute(
                    RouteKey: $"{prefix}:{targetRunId}",
                    TenantId: rec.TenantId,
                    ConnectionId: rec.Id,
                    Platform: rec.Platform,
                    ExternalChatId: evt.ExternalChatId,
                    TargetKind: rec.TargetKind,
                    TargetId: rec.TargetId,
                    ThreadKey: evt.ThreadKey,
                    ReplyContextToken: evt.ReplyContextToken,
                    CreatedAt: DateTimeOffset.UtcNow));
            }
        }

        var body = reply.ReplyText ?? (reply.Accepted ? "已收到并提交执行。" : $"处理失败：{reply.Error}");
        var deepLink = reply.DeepLink ?? _deepLinkProvider?.TryBuildDeepLink(
            rec.TenantId,
            rec.TargetKind.ToString(),
            rec.TargetId,
            reply.RunOrSessionId);

        if (!string.IsNullOrWhiteSpace(deepLink) && !body.Contains(deepLink, StringComparison.Ordinal))
        {
            body = $"{body}\n\n在 Denv 中查看：{deepLink}";
        }

        foreach (var chunk in IExternalImTextChunker.Split(body, DefaultChunkLimit))
        {
            await adapter.SendMessageAsync(rec, secrets, _httpClient, new ExternalImSendRequest(
                evt.ExternalChatId,
                chunk,
                deepLink,
                evt.ReplyContextToken,
                evt.ThreadKey), ct).ConfigureAwait(false);
        }
    }

    public void BindRoute(ExternalImOutboundRoute route)
    {
        if (string.IsNullOrWhiteSpace(route.RouteKey) || string.IsNullOrWhiteSpace(route.ConnectionId))
            return;
        _store.SaveOutboundRoute(new ExternalImOutboundRouteRecord
        {
            RouteKey = route.RouteKey,
            TenantId = route.TenantId,
            ConnectionId = route.ConnectionId,
            Platform = route.Platform,
            ExternalChatId = route.ExternalChatId,
            TargetKind = route.TargetKind,
            TargetId = route.TargetId,
            ThreadKey = route.ThreadKey,
            ReplyContextToken = route.ReplyContextToken,
            CreatedAt = route.CreatedAt ?? DateTimeOffset.UtcNow
        });
    }

    public IReadOnlyList<ExternalImOutboundRoute> ListOutboundRoutes(string? prefix = null) =>
        _store.ListOutboundRoutes(prefix)
            .Select(r => new ExternalImOutboundRoute(
                r.RouteKey, r.TenantId, r.ConnectionId, r.Platform, r.ExternalChatId,
                r.TargetKind, r.TargetId, r.ThreadKey, r.ReplyContextToken, r.CreatedAt))
            .ToList();

    public void RemoveRoute(string routeKey) => _store.RemoveOutboundRoute(routeKey);

    public async Task<bool> DeliverReplyAsync(
        ExternalImOutboundReplyEvent reply,
        CancellationToken cancellationToken = default)
    {
        if (reply is null || string.IsNullOrWhiteSpace(reply.RouteKey) || string.IsNullOrWhiteSpace(reply.Text))
            return false;
        if (!string.IsNullOrWhiteSpace(reply.DeliveryId) && _store.HasOutboundDelivered(reply.DeliveryId))
            return false;

        var route = _store.GetOutboundRoute(reply.RouteKey);
        if (route is null || route.TenantId != reply.TenantId)
            return false;

        var rec = _store.ListAllConnections().FirstOrDefault(c =>
            string.Equals(c.Id, route.ConnectionId, StringComparison.OrdinalIgnoreCase));
        if (rec is null || !rec.Enabled)
            return false;
        if (!_adapters.TryGetValue(rec.Platform, out var adapter))
            return false;

        var body = reply.Text.Trim();
        if (body.Length == 0)
            return false;

        var deepLink = reply.DeepLink ?? _deepLinkProvider?.TryBuildDeepLink(
            rec.TenantId,
            route.TargetKind.ToString(),
            route.TargetId,
            reply.RouteKey.Contains(':') ? reply.RouteKey[(reply.RouteKey.IndexOf(':') + 1)..] : null);
        if (!string.IsNullOrWhiteSpace(deepLink) && !body.Contains(deepLink, StringComparison.Ordinal))
            body = $"{body}\n\n在 Denv 中查看：{deepLink}";

        var secrets = await _store.LoadSecretsAsync(rec, cancellationToken).ConfigureAwait(false);
        var chunks = IExternalImTextChunker.Split(body, DefaultChunkLimit);
        var anySent = false;

        foreach (var chunk in chunks)
        {
            var sent = false;
            Exception? lastEx = null;
            for (var attempt = 0; attempt < 3; attempt++)
            {
                try
                {
                    var sentId = await adapter.SendMessageAsync(rec, secrets, _httpClient, new ExternalImSendRequest(
                        route.ExternalChatId,
                        chunk,
                        deepLink,
                        route.ReplyContextToken,
                        route.ThreadKey), cancellationToken).ConfigureAwait(false);
                    if (!string.IsNullOrWhiteSpace(sentId))
                    {
                        sent = true;
                        anySent = true;
                        break;
                    }
                    lastEx = new InvalidOperationException($"Adapter '{rec.Platform}' returned empty message id.");
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    lastEx = ex;
                }

                if (attempt < 2)
                {
                    var delayMs = attempt == 0 ? 150 : 450;
                    await Task.Delay(delayMs, cancellationToken).ConfigureAwait(false);
                }
            }

            if (!sent)
            {
                _logger.LogWarning(lastEx, "Failed to push outbound reply for route {RouteKey} on {Platform} ({ConnectionId}).",
                    reply.RouteKey, rec.Platform, rec.Id);
                return false;
            }
        }

        if (!anySent)
            return false;

        if (!string.IsNullOrWhiteSpace(reply.DeliveryId))
            _store.TryMarkOutboundDelivered(reply.DeliveryId);
        if (reply.Terminal)
            _store.RemoveOutboundRoute(reply.RouteKey);

        var snap = _statuses.GetOrAdd(rec.Id, _ => new ConnectionStatusSnapshot());
        snap.LastMessageAt = DateTimeOffset.UtcNow;
        return true;
    }

    private static ExternalImIngressMessage BuildIngressMessage(ExternalImConnectionRecord rec, ExternalImInboundEvent evt, string text) =>
        new(rec.TenantId, rec.Id, rec.Platform, evt.ExternalChatId, evt.ExternalUserId, evt.ExternalDisplayName,
            evt.ExternalMessageId, rec.TargetKind, rec.TargetId, text, evt.ThreadKey, evt.ReplyContextToken);

    private void StartOrRestartLoop(ExternalImConnectionRecord rec)
    {
        if (!_adapters.TryGetValue(rec.Platform, out var adapter)) return;
        var cts = CancellationTokenSource.CreateLinkedTokenSource(_hostStop);
        var snap = _statuses.GetOrAdd(rec.Id, _ => new ConnectionStatusSnapshot());
        snap.Status = "connecting";
        var task = Task.Run(() => RunWithBackoffAsync(rec, adapter, snap, cts.Token), cts.Token);
        _runtimes[rec.Id] = new ConnectionRuntime(cts, task);
    }

    private async Task RunWithBackoffAsync(
        ExternalImConnectionRecord rec,
        IExternalImAdapter adapter,
        ConnectionStatusSnapshot snap,
        CancellationToken ct)
    {
        var delay = TimeSpan.FromSeconds(1);
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var secrets = await _store.LoadSecretsAsync(rec, ct).ConfigureAwait(false);
                var ctx = new ExternalImAdapterContext
                {
                    Connection = rec,
                    Secrets = secrets,
                    HttpClient = _httpClient,
                    OnInboundAsync = HandleInboundAsync,
                    OnStatusChanged = status =>
                    {
                        snap.Status = status;
                        if (status == "connected")
                        {
                            snap.LastConnectedAt = DateTimeOffset.UtcNow;
                            snap.LastError = null;
                        }
                    },
                    OnCursorUpdated = cursor => _store.UpdateCursor(rec.Id, cursor),
                };
                await adapter.RunAsync(ctx, ct).ConfigureAwait(false);
                delay = TimeSpan.FromSeconds(1);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                snap.Status = "error";
                snap.LastError = ex.Message;
                _logger.LogWarning(ex, "ExternalIm adapter {Platform} ({ConnectionId}) disconnected; retrying in {Delay}s.", rec.Platform, rec.Id, delay.TotalSeconds);
            }

            try { await Task.Delay(delay, ct).ConfigureAwait(false); }
            catch (OperationCanceledException) { break; }
            delay = TimeSpan.FromSeconds(Math.Min(delay.TotalSeconds * 2, 30));
        }
        snap.Status = "disconnected";
    }

    private async Task StopLoopAsync(string connectionId)
    {
        if (_runtimes.TryRemove(connectionId, out var rt))
        {
            rt.Cts.Cancel();
            try { await rt.LoopTask.ConfigureAwait(false); } catch { }
            rt.Cts.Dispose();
        }
    }

    private async Task StopAllAsync()
    {
        foreach (var id in _runtimes.Keys.ToList())
            await StopLoopAsync(id).ConfigureAwait(false);
    }

    private ExternalImConnectionDto ToDto(ExternalImConnectionRecord r)
    {
        _statuses.TryGetValue(r.Id, out var snap);
        return new ExternalImConnectionDto(
            r.Id,
            r.Platform,
            r.DisplayName,
            r.Enabled,
            r.TargetKind.ToString(),
            r.TargetId,
            r.RequirePairing,
            r.AllowedUserIds,
            r.SecretKeys,
            r.Settings,
            snap?.Status ?? (r.Enabled ? "connecting" : "disconnected"),
            snap?.LastError,
            snap?.LastConnectedAt,
            snap?.LastMessageAt,
            _store.CountPendingPairings(r.Id),
            r.CreatedAt,
            r.UpdatedAt);
    }
}
