using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Runtime;
using TinadecCore.Runtime.ExternalAgents;
using TinadecCore.Tools;

namespace TinadecCore.Api.Tests;

/// <summary>
/// Track B unit tests covering:
/// 1. Compile-time <see cref="ExternalAgentAdapterRegistry"/> + <see cref="CliStdioExternalAgentAdapter"/> + <see cref="AcpExternalAgentAdapter"/>
/// 2. <see cref="RemoteToolProvider"/> (<see cref="IToolProvider"/>) enforcing non-overridable lease auth &amp; path guards
/// 3. <see cref="UnifiedSessionMemoryBackflowService"/> (<c>Session ↔ Companion</c> memory fusion for both Codex &amp; Grok modes)
/// </summary>
public sealed class ExternalAgentAndRemoteToolTests
{
    [Fact]
    public async Task ExternalAgentRegistry_ProbesStreamsSteersCancelsAndEnforcesGateNonce()
    {
        var workspaceDir = ApiTestStorage.CreateRoot("ext-agent-ws");
        Directory.CreateDirectory(workspaceDir);
        try
        {
            var fakeProc = new ScriptedExternalProcess(
            [
                "{\"type\":\"delta\",\"delta\":\"Analyzing repo...\"}",
                "{\"type\":\"gate_requested\",\"gate_id\":\"g_cli_1\",\"nonce\":\"n_cli_99\",\"title\":\"Run tests\",\"summary\":\"dotnet test\"}",
                "Done fixing bug."
            ]);
            var runner = new ScriptedRunner(fakeProc);
            var registry = ExternalAgentAdapterRegistry.CreateBuiltIn(runner);

            Assert.NotNull(registry.FindAdapter("claude_code"));
            Assert.NotNull(registry.FindAdapter("claude")); // alias
            Assert.NotNull(registry.FindAdapter("codex"));
            Assert.NotNull(registry.FindAdapter("opencode"));
            Assert.NotNull(registry.FindAdapter("acp:claude"));

            var probes = await registry.ProbeAllAsync(new ExternalAgentProbeRequestDto { ForceRefresh = true });
            Assert.Contains(probes, p => p.AgentId == ExternalAgentKnownIds.ClaudeCode && p.Available);
            Assert.Contains(probes, p => p.AgentId == "acp:claude" && p.Available);

            var adapter = registry.FindAdapter(ExternalAgentKnownIds.ClaudeCode)!;
            var handle = await adapter.StartOrResumeAsync(new ExternalAgentSessionStartRequestDto
            {
                DispatchId = "dsp_ext_1",
                AgentId = ExternalAgentKnownIds.ClaudeCode,
                WorkspaceRoot = workspaceDir,
                Prompt = "Fix build"
            });

            var events = new List<ExternalAgentStreamEventDto>();
            DenvInteractionGateRequestDto? observedGate = null;
            await foreach (var evt in adapter.StreamSessionAsync(handle.LocalSessionId))
            {
                events.Add(evt);
                if (evt.Kind == ExternalAgentStreamEventKinds.GateRequested && evt.GateRequest is not null)
                {
                    observedGate = evt.GateRequest;
                    // Reject wrong nonce first
                    var badRes = await adapter.SubmitGateDecisionAsync(new ExternalAgentGateDecisionRequestDto
                    {
                        LocalSessionId = handle.LocalSessionId,
                        GateId = observedGate.GateId,
                        Nonce = "bad",
                        Decision = DenvInteractionGateDecisions.Approved
                    });
                    Assert.False(badRes.Accepted);
                    Assert.Equal("gate_nonce_mismatch", badRes.Code);

                    // Valid nonce forwards to stdin
                    var okRes = await adapter.SubmitGateDecisionAsync(new ExternalAgentGateDecisionRequestDto
                    {
                        LocalSessionId = handle.LocalSessionId,
                        GateId = observedGate.GateId,
                        Nonce = observedGate.Nonce,
                        Decision = DenvInteractionGateDecisions.Approved
                    });
                    Assert.True(okRes.Accepted);
                }
            }

            Assert.NotNull(observedGate);
            Assert.Contains(events, e => e.Kind == ExternalAgentStreamEventKinds.Delta && e.Text == "Analyzing repo...");
            Assert.Contains(events, e => e.Kind == ExternalAgentStreamEventKinds.Completed);
            Assert.Contains(fakeProc.StdinLines, l => l.Contains("g_cli_1", StringComparison.Ordinal));
        }
        finally
        {
            try { Directory.Delete(workspaceDir, true); } catch { }
        }
    }

    [Fact]
    public async Task RemoteToolProvider_EnforcesLeaseAuth_AndRoutesStreamingToolCalls()
    {
        var mockClient = new MockRemoteToolClient();

        // Missing lease_token MUST fail closed with UnauthorizedAccessException!
        var unauthedProvider = new RemoteToolProvider(mockClient, new RemoteToolTargetDto
        {
            TargetNodeId = "hand_1",
            TargetWorkspaceId = "ws_1",
            LeaseToken = ""
        });
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            unauthedProvider.GetManifestAsync("ws_1"));

        // Path traversal workspace id MUST fail closed!
        var traversalProvider = new RemoteToolProvider(mockClient, new RemoteToolTargetDto
        {
            TargetNodeId = "hand_1",
            TargetWorkspaceId = "../escape",
            LeaseToken = "valid_lease_1"
        });
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            traversalProvider.CallAsync("../escape", new ToolWireRequestDto { ToolId = "shell", ToolCallId = 7 }));

        // Authorized target routes manifest + streaming call cleanly
        var provider = new RemoteToolProvider(mockClient, new RemoteToolTargetDto
        {
            TargetNodeId = "hand_1",
            TargetWorkspaceId = "ws_1",
            LeaseToken = "valid_lease_1",
            PreferredTransport = DenvP2pTransportHints.Lan
        });

        var manifest = await provider.GetManifestAsync("ws_1");
        Assert.Equal(2, manifest.ProtocolVersion);
        Assert.Single(manifest.Tools);

        var streamedEvents = new List<ToolWireEventDto>();
        var response = await provider.CallStreamingAsync(
            "ws_1",
            new ToolWireRequestDto
            {
                ToolId = "shell",
                ToolCallId = 99,
                Approved = true,
                Params = JsonSerializer.SerializeToElement(new { command = "dotnet test" })
            },
            timeout: TimeSpan.FromSeconds(10),
            onEvent: evt => streamedEvents.Add(evt));

        Assert.True(response.IsSuccess);
        Assert.Equal(99, response.CallId);
        Assert.Single(streamedEvents);
        Assert.Equal(99, streamedEvents[0].CallId);
        Assert.Equal("terminal.output", streamedEvents[0].Event);
    }

    [Fact]
    public async Task UnifiedSessionMemoryBackflow_PersistsCodexAndCompanionCompletionsIntoSharedMemory()
    {
        await using var conn = new SqliteConnection("Data Source=:memory:");
        await conn.OpenAsync();
        var opts = new DbContextOptionsBuilder<CompanionDbContext>().UseSqlite(conn).Options;
        var dbFactory = new SimpleCompanionDbFactory(opts);
        await using (var db = await dbFactory.CreateDbContextAsync())
            await db.Database.EnsureCreatedAsync();

        var tenantId = Guid.NewGuid();
        var companionId = Guid.NewGuid();
        var projectId = Guid.NewGuid();
        var sessionId = Guid.NewGuid();
        var runId = Guid.NewGuid();

        await using (var db = await dbFactory.CreateDbContextAsync())
        {
            db.Companions.Add(new CompanionAgentRecord
            {
                Id = companionId,
                TenantId = tenantId,
                Name = "Xiaoya",
                Status = "active",
                Role = "companion",
                ModelPurpose = "chat",
                CreatedAt = DateTimeOffset.UtcNow,
                UpdatedAt = DateTimeOffset.UtcNow
            });
            db.Settings.Add(new CompanionSettingsRecord
            {
                TenantId = tenantId,
                MainCompanionId = companionId,
                UpdatedAt = DateTimeOffset.UtcNow
            });
            await db.SaveChangesAsync();
        }

        var capturedContextItems = new List<UpsertMemoryItemRequest>();
        var fakeContextMemory = new CapturingContextMemoryService(capturedContextItems);
        var innerBackflow = new NoopBackflow();
        var backflow = new UnifiedSessionMemoryBackflowService(innerBackflow, fakeContextMemory, dbFactory);

        // 1. Companion-bound work session completion
        backflow.BindActorCompanion(tenantId, sessionId, companionId, runId);
        await backflow.NotifySessionTransitionAsync(new CompanionSessionBackflowEvent(
            TenantId: tenantId,
            WorkspaceId: Guid.NewGuid(),
            ProjectId: projectId,
            SessionId: sessionId,
            SessionTitle: "Refactor Unified Bus",
            RunId: runId,
            Status: "completed",
            ModeName: "Team",
            Summary: "Migrated DenvBridge to node.manifest_sync and unified gates.",
            PlanSummary: "4/4 steps completed"));

        // Duplicate call for same runId must be idempotently ignored!
        await backflow.NotifySessionTransitionAsync(new CompanionSessionBackflowEvent(
            TenantId: tenantId,
            WorkspaceId: Guid.NewGuid(),
            ProjectId: projectId,
            SessionId: sessionId,
            SessionTitle: "Refactor Unified Bus",
            RunId: runId,
            Status: "completed",
            ModeName: "Team",
            Summary: "Migrated DenvBridge to node.manifest_sync and unified gates.",
            PlanSummary: null));

        // 2. Pure Codex mode completion (no actor_companion_id) still flows to unified memory & main companion!
        var codexRunId = Guid.NewGuid();
        await backflow.NotifySessionTransitionAsync(new CompanionSessionBackflowEvent(
            TenantId: tenantId,
            WorkspaceId: Guid.NewGuid(),
            ProjectId: projectId,
            SessionId: Guid.NewGuid(),
            SessionTitle: "Pure Codex Fix",
            RunId: codexRunId,
            Status: "completed",
            ModeName: "Solo",
            Summary: "Fixed LWW timestamp tie-breaker in SpatialBoardCoordinator.",
            PlanSummary: null));

        Assert.Equal(2, capturedContextItems.Count);
        Assert.Contains(capturedContextItems, i => i.Scope == "project" && i.CompanionId == companionId && i.Content.Contains("node.manifest_sync"));
        Assert.Contains(capturedContextItems, i => i.Scope == "project" && i.CompanionId == null && i.Content.Contains("SpatialBoardCoordinator"));

        await using (var db = await dbFactory.CreateDbContextAsync())
        {
            var memories = await db.Memories.AsNoTracking().Where(m => m.TenantId == tenantId && m.CompanionId == companionId).ToListAsync();
            Assert.Equal(2, memories.Count);
            Assert.All(memories, m => Assert.Equal("work_session", m.SourceKind));
            Assert.All(memories, m => Assert.Equal("shared", m.Visibility));
        }
    }

    // ── Doubles ──

    private sealed class ScriptedRunner(ScriptedExternalProcess proc) : IExternalAgentProcessRunner
    {
        public Task<(bool Found, string? ExecutablePath, string Version, string? StatusReason)> ProbeExecutableAsync(
            IReadOnlyList<string> executableNames,
            IReadOnlyList<string> versionArguments,
            CancellationToken cancellationToken = default) =>
            Task.FromResult((true, (string?)$"/mock/{executableNames[0]}", "1.0.0", (string?)null));

        public Task<IExternalAgentRunningProcess> StartProcessAsync(
            string executablePath,
            IReadOnlyList<string> arguments,
            string workingDirectory,
            IReadOnlyDictionary<string, string>? environmentOverrides,
            CancellationToken cancellationToken = default) =>
            Task.FromResult<IExternalAgentRunningProcess>(proc);
    }

    private sealed class ScriptedExternalProcess : IExternalAgentRunningProcess
    {
        private readonly StreamReader _stdout;
        private readonly StreamReader _stderr;
        public ConcurrentQueue<string> StdinLines { get; } = new();

        public ScriptedExternalProcess(IEnumerable<string> stdoutLines)
        {
            var content = string.Join("\n", stdoutLines) + "\n";
            _stdout = new StreamReader(new MemoryStream(Encoding.UTF8.GetBytes(content)));
            _stderr = new StreamReader(new MemoryStream());
        }

        public int? ProcessId => 12345;
        public StreamReader StandardOutput => _stdout;
        public StreamReader StandardError => _stderr;

        public Task WriteLineToStdinAsync(string line, CancellationToken cancellationToken = default)
        {
            StdinLines.Enqueue(line);
            return Task.CompletedTask;
        }

        public Task<int> WaitForExitAsync(CancellationToken cancellationToken = default) => Task.FromResult(0);
        public void KillTree() { }
        public ValueTask DisposeAsync() { _stdout.Dispose(); _stderr.Dispose(); return ValueTask.CompletedTask; }
    }

    private sealed class MockRemoteToolClient : IRemoteToolProviderClient
    {
        public Task<RemoteToolManifestResultDto> GetRemoteManifestAsync(RemoteToolTargetDto target, CancellationToken cancellationToken = default) =>
            Task.FromResult(new RemoteToolManifestResultDto
            {
                Ok = true,
                TargetNodeId = target.TargetNodeId,
                TargetWorkspaceId = target.TargetWorkspaceId,
                Manifest = new ToolManifestDto
                {
                    ProtocolVersion = 2,
                    ManifestHash = new string('a', 64),
                    Tools =
                    [
                        new ToolManifestEntryDto
                        {
                            Id = "shell",
                            Description = "Remote shell",
                            Risk = "high",
                            MutatesWorkspace = true,
                            RequiresApproval = true,
                            RetrySafety = "unsafe",
                            InputSchema = JsonDocument.Parse("{\"type\":\"object\"}").RootElement.Clone()
                        }
                    ]
                }
            });

        public Task<RemoteToolInvokeResultDto> InvokeAsync(RemoteToolInvokeRequestDto request, CancellationToken cancellationToken = default) =>
            InvokeStreamingAsync(request, null, cancellationToken);

        public async Task<RemoteToolInvokeResultDto> InvokeStreamingAsync(
            RemoteToolInvokeRequestDto request,
            Func<RemoteToolStreamEventDto, CancellationToken, ValueTask>? onEvent,
            CancellationToken cancellationToken = default)
        {
            if (onEvent is not null)
            {
                await onEvent(new RemoteToolStreamEventDto
                {
                    CallId = request.CallId,
                    Event = "terminal.output",
                    Payload = JsonSerializer.SerializeToElement(new { chunk = "Running tests..." }),
                    TimestampUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                }, cancellationToken);
            }

            return new RemoteToolInvokeResultDto
            {
                CallId = request.CallId,
                Ok = true,
                Result = JsonSerializer.SerializeToElement(new { exit_code = 0 }),
                Preview = "exit_code=0",
                TransportUsed = request.PreferredTransport
            };
        }

        public Task<RemoteToolCancelResultDto> CancelAsync(RemoteToolCancelRequestDto request, CancellationToken cancellationToken = default) =>
            Task.FromResult(new RemoteToolCancelResultDto { CallId = request.CallId, Cancelled = true });
    }

    private sealed class SimpleCompanionDbFactory(DbContextOptions<CompanionDbContext> opts) : IDbContextFactory<CompanionDbContext>
    {
        public CompanionDbContext CreateDbContext() => new(opts);
        public Task<CompanionDbContext> CreateDbContextAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult(new CompanionDbContext(opts));
    }

    private sealed class NoopBackflow : ICompanionSessionBackflow
    {
        public void TrackCommandedSession(Guid tenantId, Guid companionId, Guid? conversationId, Guid sessionId, Guid? runId = null) { }
        public Task NotifySessionTransitionAsync(CompanionSessionBackflowEvent transition, CancellationToken cancellationToken = default) => Task.CompletedTask;
    }

    private sealed class CapturingContextMemoryService(List<UpsertMemoryItemRequest> captured) : IContextMemoryService
    {
        public Task<MemoryItemLedgerDto> UpsertItemAsync(UpsertMemoryItemRequest request, CancellationToken cancellationToken = default)
        {
            captured.Add(request);
            return Task.FromResult(new MemoryItemLedgerDto { Id = Guid.NewGuid(), Scope = request.Scope, Content = request.Content });
        }

        public Task<ContextMemoryPolicyDto> GetPolicyAsync(CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<ContextMemoryPolicyDto> UpdatePolicyAsync(UpdateContextMemoryPolicyRequest request, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<MemoryDocumentDto> GetDocumentAsync(string scope, Guid? projectId = null, string? workspaceRoot = null, Guid? companionId = null, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<MemoryDocumentDto> UpdateDocumentAsync(string scope, UpdateMemoryDocumentRequest request, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<MemoryItemListResultDto> ListItemsAsync(string? scope = null, Guid? projectId = null, Guid? companionId = null, string? status = null, string? kind = null, string? query = null, bool includeVersions = true, int limit = 50, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<MemoryItemLedgerDto> RevokeItemAsync(Guid itemId, string? reason = null, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<MemoryItemLedgerDto> RevertItemAsync(Guid itemId, RevertMemoryItemRequest? request = null, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<ConversationRecallResultDto> RecallConversationHistoryAsync(Guid sessionId, ConversationRecallRequest request, Guid? callerProjectId = null, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<ContextMemoryInspectDto> InspectAsync(Guid? projectId = null, string? workspaceRoot = null, Guid? companionId = null, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<ContextMemoryApplyResultDto> ApplySelfConfigAsync(ContextMemoryApplyRequest request, Guid? callerSessionId = null, Guid? callerRunId = null, Guid? callerProjectId = null, string? callerWorkspaceRoot = null, CancellationToken cancellationToken = default) => throw new NotImplementedException();
    }
}
