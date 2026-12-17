using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Companion.DenvBridge;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Peers;
using TinadecCore.Persistence;
using TinadecCore.Runtime.DenvBridge;
using TinadecCore.Runtime.ExternalAgents;

namespace TinadecCore.Api.Tests;

/// <summary>
/// Track B integration tests for Host-level Unified Node Bus:
/// <see cref="DenvNodeCatalogProvider"/>, <see cref="DenvBridgeConnectionManager"/>
/// (<c>node.manifest_sync</c>, <c>session.dispatch/steer/cancel/archive</c>,
/// <c>interaction.gate_requested/decided/result</c>, <c>tool.remote_invoke/result</c>,
/// and <c>p2p.offer/answer/ice</c>), and <see cref="DenvP2pSignalCoordinator"/>.
/// </summary>
public sealed class UnifiedNodeBusTests
{
    private static readonly JsonSerializerOptions WireJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    [Fact]
    public async Task DenvNodeCatalogProvider_ReportsOfficeRing_Probe_Modes_ExternalAgents_AndProviderProxy()
    {
        var fakeRunner = new StaticProbeRunner(new Dictionary<string, (bool Found, string? Path, string Version)>(StringComparer.OrdinalIgnoreCase)
        {
            ["claude"] = (true, "/usr/local/bin/claude", "claude 1.2.3"),
            ["codex"] = (true, "/usr/local/bin/codex", "codex 0.9.0")
        });
        var registry = ExternalAgentAdapterRegistry.CreateBuiltIn(fakeRunner);

        var services = new ServiceCollection();
        services.AddSingleton<ICompanionWorkGateway>(new StubCompanionWorkGateway());
        var sp = services.BuildServiceProvider();

        var provider = new DenvNodeCatalogProvider(sp, registry);
        Assert.Equal(DenvNodeRing.Office, provider.Ring);

        var snapshot = await provider.GetManifestSnapshotAsync(new DenvNodeCatalogQuery(SpaceId: "spc_demo", ForceRefreshProbe: true));
        Assert.Equal(DenvNodeRings.Office, snapshot.Ring);
        Assert.False(string.IsNullOrWhiteSpace(snapshot.Probe.Os));
        Assert.False(string.IsNullOrWhiteSpace(snapshot.Probe.Arch));
        Assert.True(snapshot.Probe.CpuCores > 0);
        Assert.Contains(snapshot.Modes, m => m.Slug == "team");
        Assert.Contains(snapshot.Modes, m => m.Slug == "solo");
        Assert.Contains(snapshot.ExternalAgents, a => a.AgentId == ExternalAgentKnownIds.ClaudeCode && a.Available && a.Version == "claude 1.2.3");
        Assert.Contains(snapshot.ExternalAgents, a => a.AgentId == ExternalAgentKnownIds.Codex && a.Available);
        Assert.NotNull(snapshot.ProviderProxy);
    }

    [Fact]
    public async Task DenvBridge_UnifiedNodeBus_HandlesManifestSync_SessionLifecycle_Gates_RemoteTools_AndP2p()
    {
        await using var server = await MockUnifiedBusServer.StartAsync();
        await using var harness = await UnifiedBusHarness.CreateAsync();

        var binding = await harness.Bridge.PairAsync(harness.TenantId, new DenvBridgePairRequest(
            ServerUrl: server.BaseUrl,
            Code: "PAIR-UNIFIED",
            NodeName: "Office Bus Node",
            HostLabel: "dev-box"));

        // 1. Verify node.hello carries ring=office + unified_node_bus capability AND pushes node.manifest_sync + roster.sync
        var hello = await server.WaitForFrameAsync("node.hello", TimeSpan.FromSeconds(5));
        Assert.Equal(DenvNodeRings.Office, hello.GetProperty("payload").GetProperty("ring").GetString());
        var caps = hello.GetProperty("payload").GetProperty("capabilities").EnumerateArray().Select(c => c.GetString()).ToList();
        Assert.Contains("unified_node_bus", caps);
        Assert.Contains("work_sessions", caps);

        var manifestFrame = await server.WaitForFrameAsync(DenvNodeBusFrameTypes.NodeManifestSync, TimeSpan.FromSeconds(5));
        var manifestPayload = manifestFrame.GetProperty("payload");
        Assert.Equal(DenvNodeRings.Office, manifestPayload.GetProperty("ring").GetString());
        Assert.True(manifestPayload.TryGetProperty("probe", out _));
        Assert.True(manifestPayload.TryGetProperty("modes", out _));
        Assert.True(manifestPayload.TryGetProperty("external_agents", out _));

        // Backward-compatible roster.sync still emitted!
        var rosterFrame = await server.WaitForFrameAsync("roster.sync", TimeSpan.FromSeconds(5));
        Assert.True(rosterFrame.GetProperty("payload").GetProperty("full").GetBoolean());

        // 2. session.dispatch -> streams session.delta, interaction.gate_requested, then session.complete after gate decision!
        await server.SendFrameAsync(DenvNodeBusFrameTypes.SessionDispatch, "dsp_u_1", new DenvWorkSessionDispatchRequestDto
        {
            DispatchId = "dsp_u_1",
            ThreadId = "thr_1",
            ConversationId = "conv_1",
            ProjectId = Guid.NewGuid().ToString("D"),
            ExecutorKind = DenvWorkExecutorKinds.TinadecMode,
            ModeSlug = "team",
            PermissionMode = "auto-approve",
            Text = "Implement unified bus test"
        });

        var deltaFrame = await server.WaitForFrameAsync(DenvNodeBusFrameTypes.SessionDelta, TimeSpan.FromSeconds(5));
        Assert.Equal("dsp_u_1", deltaFrame.GetProperty("payload").GetProperty("dispatch_id").GetString());
        Assert.Equal("Working on task...", deltaFrame.GetProperty("payload").GetProperty("delta").GetString());

        var gateReqFrame = await server.WaitForFrameAsync(DenvNodeBusFrameTypes.InteractionGateRequested, TimeSpan.FromSeconds(5));
        var gatePayload = gateReqFrame.GetProperty("payload");
        var gateId = gatePayload.GetProperty("gate_id").GetString()!;
        var nonce = gatePayload.GetProperty("nonce").GetString()!;

        // 2a. Anti-TOCTOU: wrong nonce is rejected!
        await server.SendFrameAsync(DenvNodeBusFrameTypes.InteractionGateDecided, "dec_bad", new DenvInteractionGateDecisionDto
        {
            GateId = gateId,
            Nonce = "wrong-nonce",
            Decision = DenvInteractionGateDecisions.Approved,
            DecidedByUserId = "usr_owner",
            IdempotencyKey = "idem_bad"
        });
        var badGateRes = await server.WaitForFrameAsync(DenvNodeBusFrameTypes.InteractionGateResult, TimeSpan.FromSeconds(5));
        Assert.False(badGateRes.GetProperty("payload").GetProperty("accepted").GetBoolean());
        Assert.Equal("gate_nonce_mismatch", badGateRes.GetProperty("payload").GetProperty("code").GetString());

        // 2b. Valid nonce approves gate and completes session!
        await server.SendFrameAsync(DenvNodeBusFrameTypes.InteractionGateDecided, "dec_ok", new DenvInteractionGateDecisionDto
        {
            GateId = gateId,
            Nonce = nonce,
            Decision = DenvInteractionGateDecisions.Approved,
            DecidedByUserId = "usr_owner",
            IdempotencyKey = "idem_ok_1"
        });
        var okGateRes = await server.WaitForFrameAsync(DenvNodeBusFrameTypes.InteractionGateResult, TimeSpan.FromSeconds(5));
        Assert.True(okGateRes.GetProperty("payload").GetProperty("accepted").GetBoolean());
        Assert.Equal(DenvInteractionGateDecisions.Approved, okGateRes.GetProperty("payload").GetProperty("decision").GetString());

        var completeFrame = await server.WaitForFrameAsync(DenvNodeBusFrameTypes.SessionComplete, TimeSpan.FromSeconds(5));
        Assert.Equal("dsp_u_1", completeFrame.GetProperty("payload").GetProperty("dispatch_id").GetString());

        // 3. session.steer / session.cancel / session.archive
        await server.SendFrameAsync(DenvNodeBusFrameTypes.SessionSteer, "st_1", new DenvWorkSessionSteerRequestDto
        {
            DispatchId = "dsp_u_1",
            ThreadId = "thr_1",
            OfficeSessionId = "sess_1",
            Guidance = "Focus on unit tests"
        });
        var steerRes = await server.WaitForFrameAsync("session.steer_result", TimeSpan.FromSeconds(5));
        Assert.True(steerRes.GetProperty("payload").GetProperty("accepted").GetBoolean());

        await server.SendFrameAsync(DenvNodeBusFrameTypes.SessionCancel, "cn_1", new DenvWorkSessionCancelRequestDto
        {
            DispatchId = "dsp_u_1",
            ThreadId = "thr_1",
            OfficeSessionId = "sess_1",
            Reason = "user_requested"
        });
        var cancelRes = await server.WaitForFrameAsync("session.cancel_result", TimeSpan.FromSeconds(5));
        Assert.True(cancelRes.GetProperty("payload").GetProperty("cancelled").GetBoolean());

        await server.SendFrameAsync(DenvNodeBusFrameTypes.SessionArchive, "ar_1", new DenvWorkSessionArchiveRequestDto
        {
            ThreadId = "thr_1",
            OfficeSessionId = "sess_1",
            Archived = true
        });
        var archiveRes = await server.WaitForFrameAsync("session.archive_result", TimeSpan.FromSeconds(5));
        Assert.True(archiveRes.GetProperty("payload").GetProperty("updated").GetBoolean());
        Assert.True(archiveRes.GetProperty("payload").GetProperty("archived").GetBoolean());

        // 4. Inbound tool.remote_invoke -> tool.remote_result
        await server.SendFrameAsync(DenvNodeBusFrameTypes.ToolRemoteInvoke, "rt_in_1", new RemoteToolInvokeRequestDto
        {
            CallId = "rt_in_1",
            LeaseToken = "lease_abc",
            TargetNodeId = binding.NodeId,
            TargetWorkspaceId = "ws_1",
            ToolId = "file_read",
            Approved = true
        });
        var rtRes = await server.WaitForFrameAsync(DenvNodeBusFrameTypes.ToolRemoteResult, TimeSpan.FromSeconds(5));
        Assert.True(rtRes.GetProperty("payload").GetProperty("ok").GetBoolean());
        Assert.Equal("rt_in_1", rtRes.GetProperty("payload").GetProperty("call_id").GetString());

        // 5. Outbound DenvRemoteToolProviderClient -> tool.remote_invoke -> mock replies tool.remote_result
        var remoteClient = new DenvRemoteToolProviderClient(harness.Bridge);
        var outboundTask = remoteClient.InvokeAsync(new RemoteToolInvokeRequestDto
        {
            CallId = "rt_out_42",
            LeaseToken = "lease_xyz",
            TargetNodeId = binding.NodeId,
            TargetWorkspaceId = "ws_hand_1",
            ToolId = "shell",
            Approved = true,
            PreferredTransport = DenvP2pTransportHints.Lan
        });
        var outboundFrame = await server.WaitForFrameAsync(DenvNodeBusFrameTypes.ToolRemoteInvoke, TimeSpan.FromSeconds(5));
        Assert.Equal("rt_out_42", outboundFrame.GetProperty("payload").GetProperty("call_id").GetString());
        await server.SendFrameAsync(DenvNodeBusFrameTypes.ToolRemoteResult, "rt_out_42", new RemoteToolInvokeResultDto
        {
            CallId = "rt_out_42",
            Ok = true,
            Preview = "exit 0",
            TransportUsed = DenvP2pTransportHints.Lan
        });
        var outboundResult = await outboundTask;
        Assert.True(outboundResult.Ok);
        Assert.Equal("exit 0", outboundResult.Preview);

        // 6. P2P offer -> answer signaling
        await server.SendFrameAsync(DenvNodeBusFrameTypes.P2pOffer, "p2p_1", new DenvP2pSignalDto
        {
            SessionId = "p2p_sess_1",
            TargetNodeId = "node_remote_hand",
            TransportHint = DenvP2pTransportHints.Tailscale,
            Ticket = "signed_ticket_123",
            SdpOrEndpoint = "100.64.1.10:48731"
        });
        var p2pAnswer = await server.WaitForFrameAsync(DenvNodeBusFrameTypes.P2pAnswer, TimeSpan.FromSeconds(5));
        Assert.Equal("p2p_sess_1", p2pAnswer.GetProperty("payload").GetProperty("session_id").GetString());
        Assert.Equal("signed_ticket_123", p2pAnswer.GetProperty("payload").GetProperty("ticket").GetString());
    }

    // ── Test Doubles & Harness ──

    private sealed class StaticProbeRunner(Dictionary<string, (bool Found, string? Path, string Version)> map) : IExternalAgentProcessRunner
    {
        public Task<(bool Found, string? ExecutablePath, string Version, string? StatusReason)> ProbeExecutableAsync(
            IReadOnlyList<string> executableNames,
            IReadOnlyList<string> versionArguments,
            CancellationToken cancellationToken = default)
        {
            foreach (var name in executableNames)
            {
                if (map.TryGetValue(name, out var entry) && entry.Found)
                    return Task.FromResult((true, entry.Path, entry.Version, (string?)null));
            }
            return Task.FromResult((false, (string?)null, string.Empty, (string?)"not found"));
        }

        public Task<IExternalAgentRunningProcess> StartProcessAsync(
            string executablePath,
            IReadOnlyList<string> arguments,
            string workingDirectory,
            IReadOnlyDictionary<string, string>? environmentOverrides,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private sealed class StubCompanionWorkGateway : ICompanionWorkGateway
    {
        public Task<CompanionWorkResult<IReadOnlyList<CompanionWorkMode>>> ListModesAsync(Guid? companionId = null, CancellationToken cancellationToken = default) =>
            Task.FromResult(CompanionWorkResult<IReadOnlyList<CompanionWorkMode>>.Ok([
                new CompanionWorkMode(Guid.NewGuid(), "solo", "Solo", "Single agent", "solo"),
                new CompanionWorkMode(Guid.NewGuid(), "team", "Team", "Multi-agent team", "team")
            ]));

        public Task<CompanionWorkResult<IReadOnlyList<CompanionWorkSession>>> ListSessionsAsync(CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<CompanionWorkResult<CompanionWorkRun>> ReadRunAsync(Guid runId, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<CompanionWorkResult<CompanionWorkDispatch>> DispatchAsync(Guid sessionId, string task, string idempotencyKey, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<CompanionWorkResult<IReadOnlyList<CompanionWorkWorkspaceSummary>>> ListWorkspacesAsync(CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<CompanionWorkResult<CompanionWorkSessionDetail>> ReadSessionAsync(Guid sessionId, int limit, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<CompanionWorkResult<CompanionWorkWorkspace>> CreateWorkspaceAsync(string name, string path, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<CompanionWorkResult<CompanionWorkRelay>> RelayToCompanionAsync(Guid fromCompanionId, Guid toCompanionId, string content, string idempotencyKey, CancellationToken cancellationToken = default) => throw new NotImplementedException();
    }

    private sealed class FakeWorkSessionGateway : IDenvWorkSessionGateway
    {
        private readonly ConcurrentDictionary<string, TaskCompletionSource<string>> _gateWaiters = new(StringComparer.Ordinal);
        private const string ActiveNonce = "nonce_live_42";
        private const string ActiveGateId = "gate_live_1";

        public Task<DenvWorkSessionDispatchResultDto> DispatchAsync(DenvWorkSessionDispatchRequestDto request, CancellationToken cancellationToken = default)
        {
            _gateWaiters[ActiveGateId] = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            return Task.FromResult(new DenvWorkSessionDispatchResultDto
            {
                Accepted = true,
                DispatchId = request.DispatchId,
                ThreadId = request.ThreadId,
                OfficeSessionId = "sess_1",
                RunId = "run_1",
                ExecutorKind = request.ExecutorKind,
                Status = DenvWorkThreadStatuses.Running
            });
        }

        public async IAsyncEnumerable<DenvWorkSessionStreamEventDto> StreamEventsAsync(
            DenvWorkSessionStreamRequestDto request,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            yield return new DenvWorkSessionStreamEventDto
            {
                EventType = DenvNodeBusFrameTypes.SessionDelta,
                DispatchId = request.DispatchId,
                ThreadId = request.ThreadId,
                OfficeSessionId = request.OfficeSessionId,
                Seq = 1,
                Delta = "Working on task...",
                TimestampUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            };

            yield return new DenvWorkSessionStreamEventDto
            {
                EventType = DenvNodeBusFrameTypes.InteractionGateRequested,
                DispatchId = request.DispatchId,
                ThreadId = request.ThreadId,
                OfficeSessionId = request.OfficeSessionId,
                Seq = 2,
                GateRequest = new DenvInteractionGateRequestDto
                {
                    GateId = ActiveGateId,
                    DispatchId = request.DispatchId,
                    ThreadId = request.ThreadId,
                    OfficeSessionId = request.OfficeSessionId,
                    GateKind = DenvInteractionGateKinds.ToolApproval,
                    Title = "Approve shell",
                    Summary = "Run dotnet test",
                    Nonce = ActiveNonce,
                    ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(5).ToUnixTimeMilliseconds(),
                    CreatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                },
                TimestampUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            };

            if (_gateWaiters.TryGetValue(ActiveGateId, out var waiter))
                await waiter.Task.WaitAsync(cancellationToken).ConfigureAwait(false);

            yield return new DenvWorkSessionStreamEventDto
            {
                EventType = DenvNodeBusFrameTypes.SessionComplete,
                DispatchId = request.DispatchId,
                ThreadId = request.ThreadId,
                OfficeSessionId = request.OfficeSessionId,
                Seq = 3,
                Summary = "All tests green.",
                SessionRef = request.OfficeSessionId,
                TimestampUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            };
        }

        public Task<DenvWorkSessionSteerResultDto> SteerAsync(DenvWorkSessionSteerRequestDto request, CancellationToken cancellationToken = default) =>
            Task.FromResult(new DenvWorkSessionSteerResultDto { Accepted = true, DispatchId = request.DispatchId, OfficeSessionId = request.OfficeSessionId, Status = DenvWorkThreadStatuses.Running });

        public Task<DenvWorkSessionCancelResultDto> CancelAsync(DenvWorkSessionCancelRequestDto request, CancellationToken cancellationToken = default) =>
            Task.FromResult(new DenvWorkSessionCancelResultDto { Cancelled = true, DispatchId = request.DispatchId, OfficeSessionId = request.OfficeSessionId, Status = "cancelled" });

        public Task<DenvWorkSessionArchiveResultDto> ArchiveAsync(DenvWorkSessionArchiveRequestDto request, CancellationToken cancellationToken = default) =>
            Task.FromResult(new DenvWorkSessionArchiveResultDto { Updated = true, ThreadId = request.ThreadId, OfficeSessionId = request.OfficeSessionId, Archived = request.Archived, ArchivedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() });

        public Task<DenvInteractionGateResultDto> SubmitGateDecisionAsync(DenvInteractionGateDecisionDto decision, CancellationToken cancellationToken = default)
        {
            if (!string.Equals(decision.Nonce, ActiveNonce, StringComparison.Ordinal))
            {
                return Task.FromResult(new DenvInteractionGateResultDto
                {
                    GateId = decision.GateId,
                    Accepted = false,
                    Decision = DenvInteractionGateDecisions.Pending,
                    Code = "gate_nonce_mismatch",
                    Message = "Nonce mismatch"
                });
            }

            if (_gateWaiters.TryGetValue(decision.GateId, out var waiter))
                waiter.TrySetResult(decision.Decision);

            return Task.FromResult(new DenvInteractionGateResultDto
            {
                GateId = decision.GateId,
                Accepted = true,
                Decision = decision.Decision,
                ResumedRunId = "run_1"
            });
        }

        public Task<IReadOnlyList<DenvInteractionGateRequestDto>> ListPendingGatesAsync(string? threadId = null, string? officeSessionId = null, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<DenvInteractionGateRequestDto>>([]);
    }

    private sealed class InMemorySecretStore : ISecretStore
    {
        private readonly ConcurrentDictionary<string, string> _map = new(StringComparer.Ordinal);
        public Task<string> PutAsync(string key, string value, CancellationToken cancellationToken = default) { _map[key] = value; return Task.FromResult(key); }
        public Task<string?> GetAsync(string key, CancellationToken cancellationToken = default) => Task.FromResult(_map.TryGetValue(key, out var v) ? v : null);
        public Task DeleteAsync(string key, CancellationToken cancellationToken = default) { _map.TryRemove(key, out _); return Task.CompletedTask; }
        public Task<bool> ExistsAsync(string key, CancellationToken cancellationToken = default) => Task.FromResult(_map.ContainsKey(key));
    }

    private sealed class SimpleDbFactory(DbContextOptions<CompanionDbContext> opts) : IDbContextFactory<CompanionDbContext>
    {
        public CompanionDbContext CreateDbContext() => new(opts);
        public Task<CompanionDbContext> CreateDbContextAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult(new CompanionDbContext(opts));
    }

    private sealed class StubTenantAccessor(Guid tenantId) : ITenantContextAccessor
    {
        public TenantContext Current => new(tenantId, Guid.Empty, Guid.Empty, "owner", IsDevelopment: true);
    }

    private sealed class NoopChannel : ICompanionChannel
    {
        public Task<CompanionChannelPostResult> OnInboundMessageAsync(Guid tenantId, CompanionEnvelope envelope, CancellationToken cancellationToken = default) =>
            Task.FromResult(new CompanionChannelPostResult(new { }, Guid.NewGuid(), [], false));

        public Task<CompanionChannelRelayResult> OnMentionAsync(Guid tenantId, CompanionRunRecord sourceRun, CompanionMessageRecord replyMessage, IReadOnlyList<Guid> mentionedCompanionIds, CancellationToken cancellationToken = default) =>
            Task.FromResult(new CompanionChannelRelayResult([], []));

        public Task<CompanionScheduleTriggerResult> OnScheduleTickAsync(Guid tenantId, Guid companionId, Guid scheduleId, bool manualTrigger = false, CancellationToken cancellationToken = default) =>
            Task.FromResult(new CompanionScheduleTriggerResult(new { }, Guid.NewGuid(), []));
    }

    private sealed class UnifiedBusHarness : IAsyncDisposable
    {
        private readonly string _root;
        private readonly SqliteConnection _conn;
        public Guid TenantId { get; } = Guid.NewGuid();
        public DenvBridgeConnectionManager Bridge { get; }

        private UnifiedBusHarness(string root, SqliteConnection conn, DenvBridgeConnectionManager bridge)
        {
            _root = root;
            _conn = conn;
            Bridge = bridge;
        }

        public static async Task<UnifiedBusHarness> CreateAsync()
        {
            var root = ApiTestStorage.CreateRoot("unified-bus-test");
            Directory.CreateDirectory(root);
            var conn = new SqliteConnection("Data Source=:memory:");
            await conn.OpenAsync();
            var opts = new DbContextOptionsBuilder<CompanionDbContext>().UseSqlite(conn).Options;
            var dbFactory = new SimpleDbFactory(opts);
            await using (var db = await dbFactory.CreateDbContextAsync())
                await db.Database.EnsureCreatedAsync();

            var tenantId = Guid.NewGuid();
            var secretStore = new InMemorySecretStore();
            var bindingStore = new DenvBridgeBindingStore(Path.Combine(root, "bindings.json"), secretStore);
            var tenantAccessor = new StubTenantAccessor(tenantId);
            var streamBroker = new CompanionStreamBroker();
            var compSvc = new CompanionService(dbFactory, tenantAccessor, streamBroker);
            var recSvc = new CompanionRecruitmentService(dbFactory, tenantAccessor, compSvc, streamBroker);

            var fakeRunner = new StaticProbeRunner(new Dictionary<string, (bool, string?, string)>(StringComparer.OrdinalIgnoreCase)
            {
                ["claude"] = (true, "/bin/claude", "1.0.0")
            });
            var extRegistry = ExternalAgentAdapterRegistry.CreateBuiltIn(fakeRunner);
            var services = new ServiceCollection();
            services.AddSingleton<ICompanionWorkGateway>(new StubCompanionWorkGateway());
            var sp = services.BuildServiceProvider();

            var catalogProvider = new DenvNodeCatalogProvider(sp, extRegistry);
            var workGateway = new FakeWorkSessionGateway();
            var p2pCoordinator = new DenvP2pSignalCoordinator(new PeerP2pDataPlaneHelper());

            var bridge = new DenvBridgeConnectionManager(
                bindingStore,
                dbFactory,
                compSvc,
                recSvc,
                new NoopChannel(),
                streamBroker,
                NullLogger<DenvBridgeConnectionManager>.Instance,
                new DenvBridgeOptions { AutoConnectOnStartup = false },
                nodeCatalogProvider: catalogProvider,
                workSessionGateway: workGateway);

            bridge.SetInboundRemoteToolHandlers(
                (req, _) => Task.FromResult(new RemoteToolInvokeResultDto
                {
                    CallId = req.CallId,
                    Ok = true,
                    Preview = $"executed:{req.ToolId}",
                    TransportUsed = DenvP2pTransportHints.Lan
                }));
            bridge.SetP2pSignalHandler(p2pCoordinator.HandleIncomingSignalAsync);

            var h = new UnifiedBusHarness(root, conn, bridge);
            return h;
        }

        public async ValueTask DisposeAsync()
        {
            await Bridge.StopAsync(CancellationToken.None);
            Bridge.Dispose();
            await _conn.DisposeAsync();
            try { if (Directory.Exists(_root)) Directory.Delete(_root, true); } catch { }
        }
    }

    private sealed class MockUnifiedBusServer : IAsyncDisposable
    {
        private readonly WebApplication _app;
        private readonly ConcurrentQueue<JsonElement> _received = new();
        private readonly SemaphoreSlim _signal = new(0);
        private WebSocket? _clientSocket;

        public string BaseUrl { get; }

        private MockUnifiedBusServer(WebApplication app, string baseUrl)
        {
            _app = app;
            BaseUrl = baseUrl;
        }

        public static async Task<MockUnifiedBusServer> StartAsync()
        {
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            var app = builder.Build();
            app.UseWebSockets();

            MockUnifiedBusServer? holder = null;
            app.MapPost("/api/v1/office-bridge/pair", () => Results.Ok(new
            {
                node_id = "ofn_unified_1",
                node_token = "oft_secret_unified",
                space_id = "spc_unified",
                space_name = "Unified Space",
                ws_url = "/ws/v1/office-bridge",
                heartbeat_interval_ms = 60000
            }));

            app.Map("/ws/v1/office-bridge", async (HttpContext ctx) =>
            {
                using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
                holder!._clientSocket = ws;
                var buf = new byte[64 * 1024];
                using var ms = new MemoryStream();
                while (ws.State == WebSocketState.Open)
                {
                    ms.SetLength(0);
                    WebSocketReceiveResult res;
                    do
                    {
                        res = await ws.ReceiveAsync(buf, ctx.RequestAborted);
                        if (res.MessageType == WebSocketMessageType.Close) return;
                        ms.Write(buf, 0, res.Count);
                    } while (!res.EndOfMessage);

                    var json = Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);
                    using var doc = JsonDocument.Parse(json);
                    holder._received.Enqueue(doc.RootElement.Clone());
                    holder._signal.Release();
                }
            });

            await app.StartAsync();
            var url = app.Urls.First();
            holder = new MockUnifiedBusServer(app, url);
            return holder;
        }

        public async Task SendFrameAsync(string type, string? id, object payload)
        {
            var ws = _clientSocket ?? throw new InvalidOperationException("No connected WS client.");
            var bytes = JsonSerializer.SerializeToUtf8Bytes(new
            {
                type,
                id,
                ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                payload
            }, WireJson);
            await ws.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None);
        }

        public async Task<JsonElement> WaitForFrameAsync(string type, TimeSpan timeout)
        {
            var deadline = DateTimeOffset.UtcNow + timeout;
            var stash = new List<JsonElement>();
            try
            {
                while (DateTimeOffset.UtcNow < deadline)
                {
                    while (_received.TryDequeue(out var item))
                    {
                        if (string.Equals(item.GetProperty("type").GetString(), type, StringComparison.Ordinal))
                            return item;
                        stash.Add(item);
                    }
                    var remaining = deadline - DateTimeOffset.UtcNow;
                    if (remaining <= TimeSpan.Zero) break;
                    await _signal.WaitAsync(remaining);
                }
                throw new TimeoutException($"Timed out waiting for WS frame '{type}'.");
            }
            finally
            {
                foreach (var s in stash)
                    _received.Enqueue(s);
            }
        }

        public async ValueTask DisposeAsync()
        {
            await _app.StopAsync();
            await _app.DisposeAsync();
            _signal.Dispose();
        }
    }
}
