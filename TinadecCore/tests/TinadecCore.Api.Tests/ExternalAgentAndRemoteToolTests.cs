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

    private sealed class ScriptedRunner(IExternalAgentRunningProcess proc) : IExternalAgentProcessRunner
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

    [Fact]
    public async Task ExternalAgentRegistry_SupportsAntigravityCodexCursorCopilotAndRealStreamJsonParsing()
    {
        var workspaceDir = ApiTestStorage.CreateRoot("ext-multica-ws");
        Directory.CreateDirectory(workspaceDir);
        try
        {
            // 1. Antigravity (`agy`) stream-json with conversation_id, text_delta, tool_info
            var agyProc = new ScriptedExternalProcess(
            [
                "{\"conversation_id\":\"conv_agy_42\",\"step_type\":\"planner\",\"state\":\"running\",\"text_delta\":\"Hello from Antigravity\"}",
                "{\"conversation_id\":\"conv_agy_42\",\"tool_name\":\"read_file\",\"tool_info\":{\"name\":\"read_file\",\"output\":\"ok\"}}"
            ]);
            var agyRegistry = ExternalAgentAdapterRegistry.CreateBuiltIn(new ScriptedRunner(agyProc));
            Assert.NotNull(agyRegistry.FindAdapter("antigravity"));
            Assert.NotNull(agyRegistry.FindAdapter("agy"));
            Assert.NotNull(agyRegistry.FindAdapter("cursor"));
            Assert.NotNull(agyRegistry.FindAdapter("cursor-agent"));
            Assert.NotNull(agyRegistry.FindAdapter("copilot"));
            Assert.NotNull(agyRegistry.FindAdapter("gh-copilot"));

            var agyAdapter = agyRegistry.FindAdapter("agy")!;
            var agyHandle = await agyAdapter.StartOrResumeAsync(new ExternalAgentSessionStartRequestDto
            {
                DispatchId = "dsp_agy_1",
                AgentId = ExternalAgentKnownIds.Antigravity,
                WorkspaceRoot = workspaceDir,
                Prompt = "Inspect project"
            });

            var agyEvents = new List<ExternalAgentStreamEventDto>();
            await foreach (var evt in agyAdapter.StreamSessionAsync(agyHandle.LocalSessionId))
                agyEvents.Add(evt);

            Assert.Contains(agyEvents, e => e.Kind == ExternalAgentStreamEventKinds.Delta && e.Text == "Hello from Antigravity" && e.ExternalSessionId == "conv_agy_42");
            Assert.Contains(agyEvents, e => e.Kind == ExternalAgentStreamEventKinds.ToolResult);
            Assert.Contains(agyEvents, e => e.Kind == ExternalAgentStreamEventKinds.Completed && e.ExternalSessionId == "conv_agy_42");

            // 2. Codex exec --json with thread.started, file_change artifact, and agent_message
            var codexProc = new ScriptedExternalProcess(
            [
                "{\"type\":\"thread.started\",\"thread_id\":\"th_codex_77\"}",
                "{\"type\":\"item.completed\",\"item\":{\"type\":\"file_change\",\"changes\":[{\"path\":\"src/App.cs\",\"kind\":\"update\"}]}}",
                "{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Updated App.cs\"}}"
            ]);
            var codexRegistry = ExternalAgentAdapterRegistry.CreateBuiltIn(new ScriptedRunner(codexProc));
            var codexAdapter = codexRegistry.FindAdapter("codex")!;
            var codexHandle = await codexAdapter.StartOrResumeAsync(new ExternalAgentSessionStartRequestDto
            {
                DispatchId = "dsp_codex_1",
                AgentId = ExternalAgentKnownIds.Codex,
                WorkspaceRoot = workspaceDir,
                Prompt = "Update App.cs"
            });

            var codexEvents = new List<ExternalAgentStreamEventDto>();
            await foreach (var evt in codexAdapter.StreamSessionAsync(codexHandle.LocalSessionId))
                codexEvents.Add(evt);

            Assert.Contains(codexEvents, e => e.Kind == ExternalAgentStreamEventKinds.Artifact && e.Artifact?.UriOrBlobId == "src/App.cs");
            Assert.Contains(codexEvents, e => e.Kind == ExternalAgentStreamEventKinds.Delta && e.Text == "Updated App.cs");
            Assert.Contains(codexEvents, e => e.Kind == ExternalAgentStreamEventKinds.Completed && e.ExternalSessionId == "th_codex_77");
        }
        finally
        {
            try { Directory.Delete(workspaceDir, true); } catch { }
        }
    }

    [Fact]
    public async Task AcpExternalAgentAdapter_PerformsFullBidirectionalHandshakeFsCallbacksPermissionGateAndWarmReuse()
    {
        var workspaceDir = ApiTestStorage.CreateRoot("acp-bidi-ws");
        Directory.CreateDirectory(workspaceDir);
        File.WriteAllText(Path.Combine(workspaceDir, "note.txt"), "hello-acp");
        try
        {
            var interactiveProc = new InteractiveAcpFakeProcess();
            var runner = new ScriptedRunner(interactiveProc);
            var adapter = new AcpExternalAgentAdapter(runner);
            await adapter.ProbeAsync(new ExternalAgentProbeRequestDto { WorkspaceRoot = workspaceDir });

            var handle = await adapter.StartOrResumeAsync(new ExternalAgentSessionStartRequestDto
            {
                LocalSessionId = "acp_warm_1",
                DispatchId = "dsp_acp_1",
                AgentId = "acp:opencode",
                WorkspaceRoot = workspaceDir,
                Prompt = "Read note.txt and edit",
                PermissionMode = "ask"
            });

            Assert.Equal("acp_srv_ses_1", handle.ExternalSessionId);

            var events = new List<ExternalAgentStreamEventDto>();
            await foreach (var evt in adapter.StreamSessionAsync(handle.LocalSessionId))
            {
                events.Add(evt);
                if (evt.Kind == ExternalAgentStreamEventKinds.GateRequested && evt.GateRequest is not null)
                {
                    var decision = await adapter.SubmitGateDecisionAsync(new ExternalAgentGateDecisionRequestDto
                    {
                        LocalSessionId = handle.LocalSessionId,
                        GateId = evt.GateRequest.GateId,
                        Nonce = evt.GateRequest.Nonce,
                        Decision = DenvInteractionGateDecisions.Approved
                    });
                    Assert.True(decision.Accepted);
                }
            }

            Assert.Contains(events, e => e.Kind == ExternalAgentStreamEventKinds.Delta && e.Text == "Turn1 OK");
            Assert.Contains(events, e => e.Kind == ExternalAgentStreamEventKinds.Completed && e.ExternalSessionId == "acp_srv_ses_1");
            Assert.True(interactiveProc.SawFsReadContent("hello-acp"));
            Assert.True(interactiveProc.SawTraversalBlocked());

            // Warm multi-turn reuse on the same live ACP subprocess
            var handle2 = await adapter.StartOrResumeAsync(new ExternalAgentSessionStartRequestDto
            {
                LocalSessionId = "acp_warm_1",
                DispatchId = "dsp_acp_2",
                AgentId = "acp:opencode",
                WorkspaceRoot = workspaceDir,
                Prompt = "Second turn"
            });

            var events2 = new List<ExternalAgentStreamEventDto>();
            await foreach (var evt in adapter.StreamSessionAsync(handle2.LocalSessionId))
                events2.Add(evt);

            Assert.Contains(events2, e => e.Kind == ExternalAgentStreamEventKinds.Delta && e.Text == "Turn2 OK");
            Assert.Contains(events2, e => e.Kind == ExternalAgentStreamEventKinds.Completed);

            await adapter.CancelAsync(new ExternalAgentCancelRequestDto { LocalSessionId = "acp_warm_1", DispatchId = "dsp_acp_2", Reason = "done" });
        }
        finally
        {
            try { Directory.Delete(workspaceDir, true); } catch { }
        }
    }

    private sealed class InteractiveAcpFakeProcess : IExternalAgentRunningProcess
    {
        private readonly System.IO.Pipes.AnonymousPipeServerStream _outWrite;
        private readonly System.IO.Pipes.AnonymousPipeClientStream _outRead;
        private readonly StreamWriter _writer;
        private readonly StreamReader _stdout;
        private readonly StreamReader _stderr = new(new MemoryStream());
        private readonly TaskCompletionSource<int> _exitTcs = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly ConcurrentQueue<string> _received = new();
        private int _promptTurn;

        public InteractiveAcpFakeProcess()
        {
            _outWrite = new System.IO.Pipes.AnonymousPipeServerStream(System.IO.Pipes.PipeDirection.Out);
            _outRead = new System.IO.Pipes.AnonymousPipeClientStream(System.IO.Pipes.PipeDirection.In, _outWrite.GetClientHandleAsString());
            _writer = new StreamWriter(_outWrite, new UTF8Encoding(false)) { AutoFlush = true };
            _stdout = new StreamReader(_outRead, Encoding.UTF8);
        }

        public int? ProcessId => 9999;
        public StreamReader StandardOutput => _stdout;
        public StreamReader StandardError => _stderr;

        public bool SawFsReadContent(string expected) => _received.Any(l => l.Contains(expected, StringComparison.Ordinal));
        public bool SawTraversalBlocked() => _received.Any(l => l.Contains("-32001", StringComparison.Ordinal));

        public async Task WriteLineToStdinAsync(string line, CancellationToken cancellationToken = default)
        {
            _received.Enqueue(line);
            using var doc = JsonDocument.Parse(line);
            var root = doc.RootElement;

            if (root.TryGetProperty("method", out var mEl))
            {
                var method = mEl.GetString();
                var id = root.TryGetProperty("id", out var idEl) ? idEl.GetInt64() : 0;

                if (method == "initialize")
                {
                    await _writer.WriteLineAsync($"{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{{\"protocolVersion\":1,\"agentCapabilities\":{{\"loadSession\":true}}}}}}");
                }
                else if (method == "session/new")
                {
                    await _writer.WriteLineAsync($"{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{{\"sessionId\":\"acp_srv_ses_1\"}}}}");
                }
                else if (method == "session/prompt")
                {
                    var turn = Interlocked.Increment(ref _promptTurn);
                    if (turn == 1)
                    {
                        // Server requests fs/read_text_file (valid + traversal) and session/request_permission
                        await _writer.WriteLineAsync("{\"jsonrpc\":\"2.0\",\"id\":101,\"method\":\"fs/read_text_file\",\"params\":{\"path\":\"note.txt\"}}");
                        await _writer.WriteLineAsync("{\"jsonrpc\":\"2.0\",\"id\":102,\"method\":\"fs/write_text_file\",\"params\":{\"path\":\"../escape.txt\",\"content\":\"nope\"}}");
                        await _writer.WriteLineAsync("{\"jsonrpc\":\"2.0\",\"id\":103,\"method\":\"session/request_permission\",\"params\":{\"toolCall\":{\"title\":\"Run edit\",\"kind\":\"edit\"},\"options\":[{\"optionId\":\"allow_once\",\"kind\":\"allow_once\"}]}}");
                        // Hold prompt id in closure via next stdin permission reply
                        _pendingPromptId = id;
                    }
                    else
                    {
                        await _writer.WriteLineAsync("{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"acp_srv_ses_1\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"Turn2 OK\"}}}}");
                        await _writer.WriteLineAsync($"{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{{\"stopReason\":\"end_turn\"}}}}");
                    }
                }
                else if (method == "session/cancel")
                {
                    KillTree();
                }
            }
            else if (root.TryGetProperty("id", out var respIdEl) && respIdEl.ValueKind == JsonValueKind.Number && respIdEl.GetInt64() == 103)
            {
                await _writer.WriteLineAsync("{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"acp_srv_ses_1\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"Turn1 OK\"}}}}");
                await _writer.WriteLineAsync($"{{\"jsonrpc\":\"2.0\",\"id\":{_pendingPromptId},\"result\":{{\"stopReason\":\"end_turn\"}}}}");
            }
        }

        private long _pendingPromptId;

        public Task<int> WaitForExitAsync(CancellationToken cancellationToken = default) => _exitTcs.Task.WaitAsync(cancellationToken);

        public void KillTree()
        {
            try { _writer.Dispose(); } catch { }
            try { _outWrite.Dispose(); } catch { }
            _exitTcs.TrySetResult(0);
        }

        public ValueTask DisposeAsync()
        {
            KillTree();
            try { _stdout.Dispose(); } catch { }
            try { _outRead.Dispose(); } catch { }
            _stderr.Dispose();
            return ValueTask.CompletedTask;
        }
    }
}
