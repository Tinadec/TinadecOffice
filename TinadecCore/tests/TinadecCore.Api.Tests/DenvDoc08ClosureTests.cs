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
using Microsoft.Extensions.AI;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Companion.DenvBridge;
using TinadecCore.Contracts.Dtos;
using TinadecCore.DmaEA;
using TinadecCore.Memory;
using TinadecCore.Persistence;
using TinadecCore.Runtime.DenvBridge;
using Xunit;

namespace TinadecCore.Api.Tests;

/// <summary>
/// End-to-end Office-side tests for Doc 08 Unified Node Bus closure:
/// 1. Automatic extraction of PR, Live Preview, Canvas, explicit artifact markers, and Repo Wiki
///    snapshots using strictly valid TinadecDenv <c>SessionArtifactKind</c> values.
/// 2. Native <c>tinadec_mode</c> dispatch with Denv <c>prj_*</c> project IDs, auto-emitted
///    <c>session.artifact</c> + populated <c>session.complete.artifacts</c>, and same-thread
///    <c>office_session_id</c> continuation for Acceptance <c>changes_requested</c> re-runs.
/// 3. External CLI dispatch resolving Denv <c>prj_*</c> project IDs to active workspace roots
///    while still rejecting unknown non-Denv project identifiers.
/// 4. Wire-level <c>DenvBridgeConnectionManager</c> serialization of <c>session.artifact</c> and
///    <c>session.complete</c> matching <c>TinadecDenv</c>'s <c>SessionArtifactPayload</c> and
///    <c>SessionCompletePayload</c> JSON schemas.
/// </summary>
public sealed class DenvDoc08ClosureTests
{
    private static readonly HashSet<string> DenvValidArtifactKinds = new(StringComparer.Ordinal)
    {
        DenvSessionArtifactKinds.Diff,
        DenvSessionArtifactKinds.File,
        DenvSessionArtifactKinds.Image,
        DenvSessionArtifactKinds.PullRequest,
        DenvSessionArtifactKinds.CanvasRef
    };

    [Fact]
    public void ArtifactExtractor_ExtractsPrPreviewCanvasWikiAndExplicitMarkers_WithStrictDenvWireKinds()
    {
        const string prompt = "Scan project **TinadecOffice** (backend) and generate concise Repo Wiki knowledge cards covering: 1) Architecture & Directory Map, 2) Build/Test Commands.";
        const string output = """
            # Repo Wiki: TinadecOffice
            ## Architecture & Directory Map
            - Core runtime lives in `TinadecCore/`.

            Opened PR: https://github.com/Tinadec/TinadecOffice/pull/42.
            Mirror PR: https://cnb.cool/tinadec/office/-/pulls/7)
            Live Preview: https://preview-demo-42.trycloudflare.com/app,
            Tailscale Preview: https://office-node.tail88a.ts.net:3000/dashboard
            Canvas board: canvas://board/arch-map-1
            <!-- denv:artifact kind="preview" title="Staging Preview" uri="https://staging.example.com/v2" -->
            """;

        var artifacts = DenvSessionArtifactExtractor.Extract(output, toolOutputText: null, dispatchId: "dsp_wiki_1", promptContext: prompt);

        Assert.NotEmpty(artifacts);
        foreach (var art in artifacts)
        {
            Assert.Contains(art.Kind, DenvValidArtifactKinds);
            Assert.False(string.IsNullOrWhiteSpace(art.ArtifactId));
            Assert.False(string.IsNullOrWhiteSpace(art.Title));
            Assert.False(string.IsNullOrWhiteSpace(art.UriOrBlobId));
        }

        // PR URLs cleaned of trailing punctuation and marked kind="pr"
        var ghPr = Assert.Single(artifacts, a => a.UriOrBlobId == "https://github.com/Tinadec/TinadecOffice/pull/42");
        Assert.Equal(DenvSessionArtifactKinds.PullRequest, ghPr.Kind);
        Assert.Equal("PR #42", ghPr.Title);

        var cnbPr = Assert.Single(artifacts, a => a.UriOrBlobId == "https://cnb.cool/tinadec/office/-/pulls/7");
        Assert.Equal(DenvSessionArtifactKinds.PullRequest, cnbPr.Kind);
        Assert.Equal("PR #7", cnbPr.Title);

        // Live preview URLs emitted as kind="file" with "Preview" title + meta.preview_url for Denv WorkItem backfill
        var cfPreview = Assert.Single(artifacts, a => a.UriOrBlobId == "https://preview-demo-42.trycloudflare.com/app");
        Assert.Equal(DenvSessionArtifactKinds.File, cfPreview.Kind);
        Assert.Contains("preview", cfPreview.Title, StringComparison.OrdinalIgnoreCase);
        Assert.NotNull(cfPreview.Meta);
        Assert.Equal("https://preview-demo-42.trycloudflare.com/app", cfPreview.Meta!.Value.GetProperty("preview_url").GetString());

        var tsPreview = Assert.Single(artifacts, a => a.UriOrBlobId == "https://office-node.tail88a.ts.net:3000/dashboard");
        Assert.Equal(DenvSessionArtifactKinds.File, tsPreview.Kind);
        Assert.Equal("https://office-node.tail88a.ts.net:3000/dashboard", tsPreview.Meta!.Value.GetProperty("preview_url").GetString());

        // Explicit marker normalized from kind="preview" -> kind="file" + meta.preview_url
        var stagingPreview = Assert.Single(artifacts, a => a.UriOrBlobId == "https://staging.example.com/v2");
        Assert.Equal(DenvSessionArtifactKinds.File, stagingPreview.Kind);
        Assert.Equal("Staging Preview", stagingPreview.Title);
        Assert.Equal("https://staging.example.com/v2", stagingPreview.Meta!.Value.GetProperty("preview_url").GetString());

        // Canvas reference
        var canvas = Assert.Single(artifacts, a => a.UriOrBlobId == "canvas://board/arch-map-1");
        Assert.Equal(DenvSessionArtifactKinds.CanvasRef, canvas.Kind);

        // Repo Wiki snapshot
        var wiki = Assert.Single(artifacts, a => a.UriOrBlobId == "wiki://dsp_wiki_1");
        Assert.Equal(DenvSessionArtifactKinds.File, wiki.Kind);
        Assert.Equal("repo_wiki", wiki.Meta!.Value.GetProperty("artifact_role").GetString());
    }

    [Fact]
    public async Task NativeModeDispatch_AutoExtractsArtifacts_AndReusesOfficeSessionOnAcceptanceRerun()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"tinadec-doc08-native-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);
        try
        {
            var tenantId = Guid.NewGuid();
            var modeId = Guid.NewGuid();
            var coordinator = new StubRunCoordinator();
            coordinator.EnqueueRun(
                new RunStreamChunk(Guid.Empty, Guid.Empty, null, 1, "answer.delta", "Implemented billing API fix.\n"),
                new RunStreamChunk(Guid.Empty, Guid.Empty, null, 2, "answer.delta", "PR: https://github.com/Tinadec/TinadecOffice/pull/108\nPreview URL: https://billing-fix.trycloudflare.com"),
                new RunStreamChunk(Guid.Empty, Guid.Empty, null, 3, "completed"));
            coordinator.EnqueueRun(
                new RunStreamChunk(Guid.Empty, Guid.Empty, null, 1, "answer.delta", "Addressed review feedback and re-ran tests."),
                new RunStreamChunk(Guid.Empty, Guid.Empty, null, 2, "completed"));

            var (sp, _) = await BuildMemoryServiceProviderAsync(tempDir, tenantId, coordinator);
            await using var provider = sp;

            var gateway = new DenvWorkSessionGateway(provider, new StubExternalAgentRegistry());

            // 1. Initial dispatch with Denv non-GUID project_id (`prj_*`)
            var firstResult = await gateway.DispatchAsync(new DenvWorkSessionDispatchRequestDto
            {
                DispatchId = "dsp_work_1",
                ThreadId = "wth_work_1",
                ConversationId = "cnv_eng",
                ProjectId = "prj_billing_api",
                ExecutorKind = DenvWorkExecutorKinds.TinadecMode,
                ModeVersionId = modeId.ToString("D"),
                PermissionMode = "auto-approve",
                Text = "# Work Item: Fix billing webhook retry\nPlease implement retry backoff."
            });

            Assert.True(firstResult.Accepted);
            Assert.False(string.IsNullOrWhiteSpace(firstResult.OfficeSessionId));

            var firstEvents = new List<DenvWorkSessionStreamEventDto>();
            await foreach (var evt in gateway.StreamEventsAsync(new DenvWorkSessionStreamRequestDto
            {
                DispatchId = firstResult.DispatchId,
                ThreadId = firstResult.ThreadId,
                OfficeSessionId = firstResult.OfficeSessionId
            }))
            {
                firstEvents.Add(evt);
            }

            var artifactEvents = firstEvents.Where(e => e.EventType == DenvNodeBusFrameTypes.SessionArtifact).ToList();
            Assert.Equal(2, artifactEvents.Count);
            Assert.Contains(artifactEvents, e => e.Artifact?.Kind == DenvSessionArtifactKinds.PullRequest
                && e.Artifact.UriOrBlobId == "https://github.com/Tinadec/TinadecOffice/pull/108");
            Assert.Contains(artifactEvents, e => e.Artifact?.Kind == DenvSessionArtifactKinds.File
                && e.Artifact.UriOrBlobId == "https://billing-fix.trycloudflare.com"
                && e.Artifact.Meta?.GetProperty("preview_url").GetString() == "https://billing-fix.trycloudflare.com");

            var completeEvt = Assert.Single(firstEvents, e => e.EventType == DenvNodeBusFrameTypes.SessionComplete);
            Assert.Equal(firstResult.OfficeSessionId, completeEvt.OfficeSessionId);
            Assert.NotNull(completeEvt.Artifacts);
            Assert.Equal(2, completeEvt.Artifacts!.Count);

            // 2. Acceptance changes_requested re-run passing the same office_session_id + Denv prj_* project_id
            var rerunResult = await gateway.DispatchAsync(new DenvWorkSessionDispatchRequestDto
            {
                DispatchId = "dsp_work_2",
                ThreadId = "wth_work_1",
                ConversationId = "cnv_eng",
                ProjectId = "prj_billing_api",
                ExecutorKind = DenvWorkExecutorKinds.TinadecMode,
                ModeVersionId = modeId.ToString("D"),
                OfficeSessionId = firstResult.OfficeSessionId,
                PermissionMode = "auto-approve",
                Text = "Acceptance feedback: please also cover 429 retry-after header."
            });

            Assert.True(rerunResult.Accepted);
            Assert.Equal(firstResult.OfficeSessionId, rerunResult.OfficeSessionId);

            Assert.Equal(2, coordinator.SubmittedInvocations.Count);
            Assert.Equal(Guid.Parse(firstResult.OfficeSessionId), coordinator.SubmittedInvocations[0].SessionId);
            Assert.Equal(Guid.Parse(firstResult.OfficeSessionId), coordinator.SubmittedInvocations[1].SessionId);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { /* ignore */ }
        }
    }

    [Fact]
    public async Task ExternalCliDispatch_ResolvesDenvProjectId_AndAutoExtractsStreamedArtifacts()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"tinadec-doc08-extcli-{Guid.NewGuid():N}");
        var workspaceDir = Path.Combine(tempDir, "workspace-alpha");
        Directory.CreateDirectory(workspaceDir);
        try
        {
            var tenantId = Guid.NewGuid();
            var coordinator = new StubRunCoordinator();
            var (sp, sessionStore) = await BuildMemoryServiceProviderAsync(tempDir, tenantId, coordinator);
            await using var provider = sp;

            await sessionStore.CreateProjectAsync("Workspace Alpha", workspaceDir);

            var adapter = new StubExternalCliAdapter("claude_code",
            [
                new ExternalAgentStreamEventDto
                {
                    Kind = ExternalAgentStreamEventKinds.Delta,
                    Text = "Finished CLI run. Opened https://github.com/Tinadec/TinadecDenv/pull/19 and deployed https://alpha-ui.pages.dev/demo."
                },
                new ExternalAgentStreamEventDto
                {
                    Kind = ExternalAgentStreamEventKinds.Completed,
                    Text = string.Empty
                }
            ]);

            var gateway = new DenvWorkSessionGateway(provider, new StubExternalAgentRegistry(adapter));

            // Denv prj_* project_id resolves cleanly to active workspace root!
            var okDispatch = await gateway.DispatchAsync(new DenvWorkSessionDispatchRequestDto
            {
                DispatchId = "dsp_cli_1",
                ThreadId = "wth_cli_1",
                ProjectId = "prj_denv_alpha",
                ExecutorKind = DenvWorkExecutorKinds.ExternalCli,
                ExternalAgentId = "claude_code",
                Text = "Fix responsive layout and deploy preview."
            });

            Assert.True(okDispatch.Accepted);
            Assert.Equal(workspaceDir, adapter.LastWorkspaceRoot);

            var events = new List<DenvWorkSessionStreamEventDto>();
            await foreach (var evt in gateway.StreamEventsAsync(new DenvWorkSessionStreamRequestDto
            {
                DispatchId = okDispatch.DispatchId,
                ThreadId = okDispatch.ThreadId,
                OfficeSessionId = okDispatch.OfficeSessionId
            }))
            {
                events.Add(evt);
            }

            var complete = Assert.Single(events, e => e.EventType == DenvNodeBusFrameTypes.SessionComplete);
            Assert.Contains("TinadecDenv/pull/19", complete.Summary ?? string.Empty, StringComparison.Ordinal);
            Assert.NotNull(complete.Artifacts);
            Assert.Equal(2, complete.Artifacts!.Count);
            Assert.Contains(events, e => e.EventType == DenvNodeBusFrameTypes.SessionArtifact
                && e.Artifact?.Kind == DenvSessionArtifactKinds.PullRequest
                && e.Artifact.UriOrBlobId == "https://github.com/Tinadec/TinadecDenv/pull/19");
            Assert.Contains(events, e => e.EventType == DenvNodeBusFrameTypes.SessionArtifact
                && e.Artifact?.Kind == DenvSessionArtifactKinds.File
                && e.Artifact.UriOrBlobId == "https://alpha-ui.pages.dev/demo");

            // Unknown non-Denv project ID is still safely rejected!
            var badDispatch = await gateway.DispatchAsync(new DenvWorkSessionDispatchRequestDto
            {
                DispatchId = "dsp_cli_bad",
                ThreadId = "wth_cli_bad",
                ProjectId = "unknown_unauthorized_project",
                ExecutorKind = DenvWorkExecutorKinds.ExternalCli,
                ExternalAgentId = "claude_code",
                Text = "Should fail."
            });

            Assert.False(badDispatch.Accepted);
            Assert.Equal("workspace_not_found", badDispatch.ErrorCode);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { /* ignore */ }
        }
    }

    [Fact]
    public async Task DenvBridgeConnectionManager_SerializesSessionArtifactAndComplete_MatchingDenvV4BusSchema()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"tinadec-doc08-wire-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);
        await using var denvServer = await MiniDenvWsServer.StartAsync();
        try
        {
            var dbPath = Path.Combine(tempDir, "companion.db");
            var compOpts = new DbContextOptionsBuilder<CompanionDbContext>().UseSqlite($"Data Source={dbPath}").Options;
            IDbContextFactory<CompanionDbContext> compFactory = new SimpleCompDbFactory(compOpts);
            await using (var db = await compFactory.CreateDbContextAsync())
            {
                await DbContextSchemaBootstrapper.EnsureTablesAsync(db);
            }

            var tenantId = Guid.NewGuid();
            var tenant = new FixedTenantAccessor(tenantId);
            using var streamBroker = new CompanionStreamBroker();
            var companions = new CompanionService(compFactory, tenant, streamBroker);
            var recruitment = new CompanionRecruitmentService(compFactory, tenant, companions, streamBroker);
            using var runtime = new CompanionRuntime(compFactory, new NoopChatClientFactory(), NullLogger<CompanionRuntime>.Instance,
                options: new CompanionRunOptions { DrainEnabled = false }, streamBroker: streamBroker, recruitment: recruitment);
            var channel = new CompanionChannelService(compFactory, runtime, streamBroker);
            var secretStore = new EncryptedFileSecretStore(CreateStoragePaths(tempDir));
            var bindingStore = new DenvBridgeBindingStore(Path.Combine(tempDir, "bindings.json"), secretStore);

            using var bridge = new DenvBridgeConnectionManager(
                bindingStore,
                compFactory,
                companions,
                recruitment,
                channel,
                streamBroker,
                NullLogger<DenvBridgeConnectionManager>.Instance,
                new DenvBridgeOptions { AutoConnectOnStartup = false, HeartbeatInterval = TimeSpan.FromSeconds(60) });

            var previewArtifact = new DenvSessionArtifactDto
            {
                ArtifactId = "art_preview_1",
                Kind = DenvSessionArtifactKinds.File,
                Title = "Live Preview",
                UriOrBlobId = "https://doc08-wire.trycloudflare.com",
                Meta = JsonSerializer.SerializeToElement(new { preview_url = "https://doc08-wire.trycloudflare.com" })
            };
            bridge.SetWorkSessionGateway(new StubWireWorkSessionGateway(previewArtifact));

            await bridge.StartAsync(CancellationToken.None);
            try
            {
                await bridge.PairAsync(tenantId, new DenvBridgePairRequest(
                    ServerUrl: denvServer.BaseUrl,
                    Code: "PAIR-DOC08",
                    NodeName: "Doc08 Wire Node",
                    HostLabel: "doc08-host",
                    GatewayUrl: "http://127.0.0.1:48730"));

                var manifest = await denvServer.WaitForFrameAsync(DenvNodeBusFrameTypes.NodeManifestSync, TimeSpan.FromSeconds(5));
                Assert.Equal("ofn_doc08", manifest.GetProperty("payload").GetProperty("node_id").GetString());

                await denvServer.SendFrameAsync(DenvNodeBusFrameTypes.SessionDispatch, "dsp_wire_1", new
                {
                    dispatch_id = "dsp_wire_1",
                    thread_id = "wth_wire_1",
                    conversation_id = "cnv_wire",
                    project_id = "prj_wire",
                    executor_kind = "tinadec_mode",
                    text = "Build and deploy preview"
                });

                var artFrame = await denvServer.WaitForFrameAsync(DenvNodeBusFrameTypes.SessionArtifact, TimeSpan.FromSeconds(5));
                var artPayload = artFrame.GetProperty("payload");
                Assert.Equal("dsp_wire_1", artPayload.GetProperty("dispatch_id").GetString());
                Assert.Equal("wth_wire_1", artPayload.GetProperty("thread_id").GetString());
                Assert.Equal("sess_wire_1", artPayload.GetProperty("office_session_id").GetString());
                Assert.Equal("art_preview_1", artPayload.GetProperty("artifact_id").GetString());
                Assert.Equal("file", artPayload.GetProperty("kind").GetString());
                Assert.Equal("Live Preview", artPayload.GetProperty("title").GetString());
                Assert.Equal("https://doc08-wire.trycloudflare.com", artPayload.GetProperty("uri_or_blob_id").GetString());
                Assert.Equal("https://doc08-wire.trycloudflare.com", artPayload.GetProperty("meta").GetProperty("preview_url").GetString());

                var completeFrame = await denvServer.WaitForFrameAsync(DenvNodeBusFrameTypes.SessionComplete, TimeSpan.FromSeconds(5));
                var completePayload = completeFrame.GetProperty("payload");
                Assert.Equal("dsp_wire_1", completePayload.GetProperty("dispatch_id").GetString());
                Assert.Equal("wth_wire_1", completePayload.GetProperty("thread_id").GetString());
                Assert.Equal("sess_wire_1", completePayload.GetProperty("office_session_id").GetString());
                Assert.Equal("Preview deployed cleanly.", completePayload.GetProperty("summary").GetString());
                Assert.Equal("sess_wire_1", completePayload.GetProperty("session_ref").GetString());

                var completeArtifacts = completePayload.GetProperty("artifacts").EnumerateArray().ToList();
                Assert.Single(completeArtifacts);
                Assert.Equal("dsp_wire_1", completeArtifacts[0].GetProperty("dispatch_id").GetString());
                Assert.Equal("wth_wire_1", completeArtifacts[0].GetProperty("thread_id").GetString());
                Assert.Equal("art_preview_1", completeArtifacts[0].GetProperty("artifact_id").GetString());
                Assert.Equal("file", completeArtifacts[0].GetProperty("kind").GetString());
                Assert.Equal("https://doc08-wire.trycloudflare.com", completeArtifacts[0].GetProperty("uri_or_blob_id").GetString());
            }
            finally
            {
                await bridge.StopAsync(CancellationToken.None);
            }
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { /* ignore */ }
        }
    }

    // ── Helpers & Stubs ──

    private static async Task<(ServiceProvider Provider, ProjectSessionStore Store)> BuildMemoryServiceProviderAsync(
        string rootDir,
        Guid tenantId,
        IFullDuplexRunCoordinator coordinator)
    {
        var paths = CreateStoragePaths(rootDir);
        var dbPath = Path.Combine(rootDir, "memory.db");
        var memOpts = new DbContextOptionsBuilder<MemoryDbContext>().UseSqlite($"Data Source={dbPath}").Options;
        IDbContextFactory<MemoryDbContext> memFactory = new SimpleMemoryDbFactory(memOpts);
        await using (var db = await memFactory.CreateDbContextAsync())
        {
            await DbContextSchemaBootstrapper.EnsureTablesAsync(db);
        }

        var tenant = new FixedTenantAccessor(tenantId);
        var content = new InMemoryTestContentStore();
        var store = new ProjectSessionStore(memFactory, paths, content, tenant);

        var services = new ServiceCollection();
        services.AddSingleton<ITenantContextAccessor>(tenant);
        services.AddSingleton<IDbContextFactory<MemoryDbContext>>(memFactory);
        services.AddSingleton(store);
        services.AddSingleton(coordinator);
        return (services.BuildServiceProvider(), store);
    }

    private static StoragePaths CreateStoragePaths(string rootDir) =>
        new(rootDir, Options.Create(new TinadecPersistenceOptions()));

    private sealed class FixedTenantAccessor(Guid tenantId) : ITenantContextAccessor
    {
        public TenantContext Current { get; } = new(tenantId, Guid.NewGuid(), Guid.NewGuid(), "local");
    }

    private sealed class InMemoryTestContentStore : IContentStore
    {
        private readonly ConcurrentDictionary<string, byte[]> _blobs = new(StringComparer.Ordinal);

        public async Task<ContentReference> PutAsync(ContentWriteRequest request, CancellationToken cancellationToken = default)
        {
            using var ms = new MemoryStream();
            await request.Content.CopyToAsync(ms, cancellationToken);
            var bytes = ms.ToArray();
            var key = $"mem_{Guid.NewGuid():N}";
            _blobs[key] = bytes;
            return new ContentReference(key, "0000", bytes.LongLength, request.MediaType);
        }

        public Task<Stream> OpenReadAsync(ContentReference reference, CancellationToken cancellationToken = default)
            => Task.FromResult<Stream>(new MemoryStream(_blobs.TryGetValue(reference.Value, out var b) ? b : []));

        public Task<bool> ExistsAsync(ContentReference reference, CancellationToken cancellationToken = default)
            => Task.FromResult(_blobs.ContainsKey(reference.Value));

        public Task DeleteAsync(ContentReference reference, CancellationToken cancellationToken = default)
        {
            _blobs.TryRemove(reference.Value, out _);
            return Task.CompletedTask;
        }
    }

    private sealed class SimpleMemoryDbFactory(DbContextOptions<MemoryDbContext> options) : IDbContextFactory<MemoryDbContext>
    {
        public MemoryDbContext CreateDbContext() => new(options);
    }

    private sealed class SimpleCompDbFactory(DbContextOptions<CompanionDbContext> options) : IDbContextFactory<CompanionDbContext>
    {
        public CompanionDbContext CreateDbContext() => new(options);
    }

    private sealed class NoopChatClientFactory : IAgentChatClientFactory
    {
        public Task<ChatResolution> ResolveChatAsync(string purpose, CancellationToken cancellationToken = default)
            => Task.FromResult(new ChatResolution { IsAvailable = false, Model = "noop" });
        public Task<ChatResolution> ResolveModelChatAsync(Guid providerInstanceId, string? modelName, CancellationToken cancellationToken = default)
            => Task.FromResult(new ChatResolution { IsAvailable = false, Model = modelName ?? "noop" });
        public Task<IChatClient> CreateAsync(ChatResolution resolution, CancellationToken cancellationToken = default)
            => throw new NotSupportedException();
    }

    private sealed class StubRunCoordinator : IFullDuplexRunCoordinator
    {
        private readonly Queue<RunStreamChunk[]> _runs = new();
        private readonly ConcurrentDictionary<Guid, RunStreamChunk[]> _byRun = new();
        public List<FullDuplexInvocation> SubmittedInvocations { get; } = [];

        public void EnqueueRun(params RunStreamChunk[] chunks) => _runs.Enqueue(chunks);

        public Task<RunSubmission> SubmitAsync(FullDuplexInvocation invocation, CancellationToken cancellationToken = default)
        {
            SubmittedInvocations.Add(invocation);
            var runId = Guid.NewGuid();
            var turnId = Guid.NewGuid();
            var chunks = _runs.Count > 0 ? _runs.Dequeue() : [new RunStreamChunk(runId, turnId, null, 1, "completed")];
            _byRun[runId] = chunks;
            return Task.FromResult(new RunSubmission(runId, turnId, Guid.NewGuid(), 1, "stub", false));
        }

        public async IAsyncEnumerable<RunStreamChunk> FollowAsync(
            Guid runId,
            Guid? turnId = null,
            long afterSequence = 0,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            await Task.Yield();
            if (_byRun.TryGetValue(runId, out var chunks))
            {
                foreach (var c in chunks)
                {
                    yield return c with { RunId = runId };
                }
            }
        }

        public Task<RunControlResult> ControlAsync(Guid runId, RunControlCommand command, CancellationToken cancellationToken = default)
            => Task.FromResult(new RunControlResult(runId, "ok", command.Action, true));
    }

    private sealed class StubExternalAgentRegistry(params IExternalAgentAdapter[] adapters) : IExternalAgentAdapterRegistry
    {
        private readonly IReadOnlyList<IExternalAgentAdapter> _adapters = adapters;
        public IReadOnlyList<IExternalAgentAdapter> ListAdapters() => _adapters;
        public IExternalAgentAdapter? FindAdapter(string agentIdOrAdapterId)
            => _adapters.FirstOrDefault(a => string.Equals(a.AdapterId, agentIdOrAdapterId, StringComparison.OrdinalIgnoreCase));
        public Task<IReadOnlyList<ExternalAgentProbeResultDto>> ProbeAllAsync(ExternalAgentProbeRequestDto? request = null, CancellationToken cancellationToken = default)
            => Task.FromResult<IReadOnlyList<ExternalAgentProbeResultDto>>([]);
    }

    private sealed class StubExternalCliAdapter(string adapterId, IReadOnlyList<ExternalAgentStreamEventDto> events) : IExternalAgentAdapter
    {
        public string AdapterId => adapterId;
        public string AdapterKind => "cli_stdio";
        public string DisplayName => adapterId;
        public string? LastWorkspaceRoot { get; private set; }

        public Task<IReadOnlyList<ExternalAgentProbeResultDto>> ProbeAsync(ExternalAgentProbeRequestDto? request = null, CancellationToken cancellationToken = default)
            => Task.FromResult<IReadOnlyList<ExternalAgentProbeResultDto>>([]);

        public Task<ExternalAgentSessionHandleDto> StartOrResumeAsync(ExternalAgentSessionStartRequestDto request, CancellationToken cancellationToken = default)
        {
            LastWorkspaceRoot = request.WorkspaceRoot;
            return Task.FromResult(new ExternalAgentSessionHandleDto
            {
                LocalSessionId = request.LocalSessionId ?? $"ext_{Guid.NewGuid():N}",
                AgentId = request.AgentId,
                Status = "running"
            });
        }

        public async IAsyncEnumerable<ExternalAgentStreamEventDto> StreamSessionAsync(
            string localSessionId,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            await Task.Yield();
            foreach (var evt in events)
            {
                yield return evt;
            }
        }

        public Task<ExternalAgentSteerResultDto> SteerAsync(ExternalAgentSteerRequestDto request, CancellationToken cancellationToken = default)
            => Task.FromResult(new ExternalAgentSteerResultDto { Accepted = true });

        public Task<ExternalAgentCancelResultDto> CancelAsync(ExternalAgentCancelRequestDto request, CancellationToken cancellationToken = default)
            => Task.FromResult(new ExternalAgentCancelResultDto { Cancelled = true });

        public Task<DenvInteractionGateResultDto> SubmitGateDecisionAsync(ExternalAgentGateDecisionRequestDto request, CancellationToken cancellationToken = default)
            => Task.FromResult(new DenvInteractionGateResultDto { Accepted = true });
    }

    private sealed class StubWireWorkSessionGateway(DenvSessionArtifactDto artifact) : IDenvWorkSessionGateway
    {
        public Task<DenvWorkSessionDispatchResultDto> DispatchAsync(DenvWorkSessionDispatchRequestDto request, CancellationToken cancellationToken = default)
            => Task.FromResult(new DenvWorkSessionDispatchResultDto
            {
                Accepted = true,
                DispatchId = request.DispatchId,
                ThreadId = request.ThreadId,
                OfficeSessionId = "sess_wire_1",
                ExecutorKind = request.ExecutorKind,
                Status = DenvWorkThreadStatuses.Running
            });

        public async IAsyncEnumerable<DenvWorkSessionStreamEventDto> StreamEventsAsync(
            DenvWorkSessionStreamRequestDto request,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            await Task.Yield();
            yield return new DenvWorkSessionStreamEventDto
            {
                EventType = DenvNodeBusFrameTypes.SessionArtifact,
                DispatchId = request.DispatchId,
                ThreadId = request.ThreadId,
                OfficeSessionId = request.OfficeSessionId,
                Seq = 1,
                Artifact = artifact,
                TimestampUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            };
            yield return new DenvWorkSessionStreamEventDto
            {
                EventType = DenvNodeBusFrameTypes.SessionComplete,
                DispatchId = request.DispatchId,
                ThreadId = request.ThreadId,
                OfficeSessionId = request.OfficeSessionId,
                Seq = 2,
                Summary = "Preview deployed cleanly.",
                SessionRef = request.OfficeSessionId,
                Artifacts = [artifact],
                TimestampUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            };
        }

        public Task<DenvWorkSessionSteerResultDto> SteerAsync(DenvWorkSessionSteerRequestDto request, CancellationToken cancellationToken = default)
            => Task.FromResult(new DenvWorkSessionSteerResultDto { Accepted = true });
        public Task<DenvWorkSessionCancelResultDto> CancelAsync(DenvWorkSessionCancelRequestDto request, CancellationToken cancellationToken = default)
            => Task.FromResult(new DenvWorkSessionCancelResultDto { Cancelled = true });
        public Task<DenvWorkSessionArchiveResultDto> ArchiveAsync(DenvWorkSessionArchiveRequestDto request, CancellationToken cancellationToken = default)
            => Task.FromResult(new DenvWorkSessionArchiveResultDto { Updated = true });
        public Task<DenvInteractionGateResultDto> SubmitGateDecisionAsync(DenvInteractionGateDecisionDto decision, CancellationToken cancellationToken = default)
            => Task.FromResult(new DenvInteractionGateResultDto { Accepted = true });
        public Task<IReadOnlyList<DenvInteractionGateRequestDto>> ListPendingGatesAsync(string? spaceId = null, string? threadId = null, CancellationToken cancellationToken = default)
            => Task.FromResult<IReadOnlyList<DenvInteractionGateRequestDto>>([]);
    }

    private sealed class MiniDenvWsServer : IAsyncDisposable
    {
        private readonly WebApplication _app;
        private readonly ConcurrentQueue<JsonElement> _frames = new();
        private readonly SemaphoreSlim _signal = new(0);
        private WebSocket? _ws;

        private MiniDenvWsServer(WebApplication app, string baseUrl)
        {
            _app = app;
            BaseUrl = baseUrl;
        }

        public string BaseUrl { get; }

        public static async Task<MiniDenvWsServer> StartAsync()
        {
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            var app = builder.Build();
            app.UseWebSockets();

            MiniDenvWsServer? holder = null;

            app.MapPost("/api/v1/office-bridge/pair", () => Results.Json(new
            {
                node_id = "ofn_doc08",
                node_token = "oft_doc08_secret",
                space_id = "chn_doc08",
                space_name = "Doc08 Space",
                ws_url = $"{holder!.BaseUrl.Replace("http://", "ws://", StringComparison.Ordinal)}/ws/v1/office-bridge"
            }));

            app.Map("/ws/v1/office-bridge", async context =>
            {
                if (!context.WebSockets.IsWebSocketRequest)
                {
                    context.Response.StatusCode = 400;
                    return;
                }
                using var ws = await context.WebSockets.AcceptWebSocketAsync();
                holder!._ws = ws;
                var buffer = new byte[65536];
                while (ws.State == WebSocketState.Open)
                {
                    using var ms = new MemoryStream();
                    WebSocketReceiveResult result;
                    do
                    {
                        result = await ws.ReceiveAsync(buffer, context.RequestAborted);
                        if (result.MessageType == WebSocketMessageType.Close) return;
                        ms.Write(buffer, 0, result.Count);
                    } while (!result.EndOfMessage);

                    using var doc = JsonDocument.Parse(ms.ToArray());
                    holder._frames.Enqueue(doc.RootElement.Clone());
                    holder._signal.Release();
                }
            });

            await app.StartAsync();
            var url = app.Urls.First();
            holder = new MiniDenvWsServer(app, url);
            return holder;
        }

        public async Task SendFrameAsync(string type, string? id, object payload)
        {
            var deadline = DateTime.UtcNow.AddSeconds(5);
            while (_ws is null && DateTime.UtcNow < deadline)
                await Task.Delay(25);
            Assert.NotNull(_ws);

            var json = JsonSerializer.Serialize(new { type, id, payload });
            var bytes = Encoding.UTF8.GetBytes(json);
            await _ws!.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None);
        }

        public async Task<JsonElement> WaitForFrameAsync(string expectedType, TimeSpan timeout)
        {
            var deadline = DateTime.UtcNow + timeout;
            while (DateTime.UtcNow < deadline)
            {
                while (_frames.TryDequeue(out var el))
                {
                    if (el.TryGetProperty("type", out var t) && t.GetString() == expectedType)
                        return el;
                }
                var remaining = deadline - DateTime.UtcNow;
                if (remaining <= TimeSpan.Zero) break;
                await _signal.WaitAsync(remaining);
            }
            throw new TimeoutException($"Timed out waiting for WS frame '{expectedType}'.");
        }

        public async ValueTask DisposeAsync()
        {
            try { await _app.StopAsync(); } catch { /* ignore */ }
            await _app.DisposeAsync();
        }
    }
}
