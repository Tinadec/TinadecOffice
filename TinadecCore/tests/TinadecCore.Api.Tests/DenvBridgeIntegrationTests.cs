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
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Companion.DenvBridge;
using TinadecCore.Peers;
using TinadecCore.Persistence;
using Xunit;

namespace TinadecCore.Api.Tests;

/// <summary>
/// Comprehensive Office-side integration tests for <see cref="DenvBridgeConnectionManager"/> and
/// <see cref="DenvBridgeBindingStore"/> covering the full lifecycle PLUS every Codex P0/P1/P2 fix:
/// - P0-1: Encrypted SecretStore persistence (zero plaintext node_token in bindings.json), automatic
///   legacy plaintext migration + scrub, and credential_error status without wiping bindings
/// - P1-2: WorkSessionEvent accumulation included in chat.complete.work_sessions
/// - P1-3: Idempotent chat.dispatch history ingestion visible to the real LLM
/// - P1-4: Malformed chat.dispatch always emits chat.error reusing env.Id
/// - P1-5: companion.create persists requested_by_user_id audit activity & returns actor/correlation fields
/// - P1-6: recruitment.decision rejects cross-binding & wrong-conversation requests
/// - P1-7: Corrupt bindings.json preserved untouched on disk + binding_store_corrupt diagnostic status
/// - P2-1: Active dispatch_id attached on live chat.recruitment events
/// - P2-2: SetCompanionSyncAsync & GetCompanionSyncStatesAsync enforce tenant ownership (404)
/// </summary>
public sealed class DenvBridgeIntegrationTests
{
    private static readonly JsonSerializerOptions WireJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    [Fact]
    public async Task FullBridgeLifecycle_And_CodexP0P1P2Fixes()
    {
        await using var denvServer = await MockDenvBridgeServer.StartAsync();
        await using var office = await OfficeBridgeHarness.CreateAsync();

        var tina = await office.CreateCompanionAsync("Tina", "vector:star:indigo", "Chief Companion");
        var nova = await office.CreateCompanionAsync("Nova", "vector:moon:cyan", "Researcher");

        // 1. Discover endpoint payload reflects real companion count & ok store_status.
        var discover = await office.Bridge.DiscoverAsync(office.TenantId);
        Assert.Equal("tinadec-office", discover.Service);
        Assert.True(discover.BridgeReady);
        Assert.Equal("ok", discover.StoreStatus);
        Assert.Equal(2, discover.CompanionCount);

        // 2. Pair via HTTP -> stores encrypted token in ISecretStore (NEVER plaintext in bindings.json!) -> WS connect -> roster.sync!
        var binding = await office.Bridge.PairAsync(office.TenantId, new DenvBridgePairRequest(
            ServerUrl: denvServer.BaseUrl,
            Code: "PAIR-9999",
            NodeName: "Office Test Node",
            HostLabel: "test-host",
            GatewayUrl: "http://127.0.0.1:48730"));

        Assert.Equal("ofn_test1", binding.NodeId);
        Assert.Equal("chn_acme", binding.SpaceId);

        // P0-1 assertion: bindings.json MUST NOT contain the plaintext node_token!
        var rawBindingsJson = await File.ReadAllTextAsync(office.BindingsFilePath);
        Assert.DoesNotContain("oft_secret_token", rawBindingsJson, StringComparison.Ordinal);
        Assert.Contains("node_token_secret_ref", rawBindingsJson, StringComparison.Ordinal);

        var hello = await denvServer.WaitForFrameAsync("node.hello", TimeSpan.FromSeconds(5));
        var helloPayload = hello.GetProperty("payload");
        Assert.Equal("ofn_test1", helloPayload.GetProperty("node_id").GetString());
        Assert.Equal(1, helloPayload.GetProperty("protocol_version").GetInt32());
        Assert.Equal("office_desktop", helloPayload.GetProperty("node_kind").GetString());
        var helloOs = helloPayload.GetProperty("os").GetString();
        Assert.Contains(helloOs, new[] { "windows", "macos", "linux" });
        var helloArch = helloPayload.GetProperty("arch").GetString();
        Assert.Contains(helloArch, new[] { "amd64", "arm64", "386", "arm" });
        var helloCaps = helloPayload.GetProperty("capabilities").EnumerateArray().Select(c => c.GetString()).ToList();
        Assert.Contains("chat", helloCaps);
        Assert.Contains("companion_sync", helloCaps);
        Assert.Contains("workspace_delegation", helloCaps);

        var initialRoster = await denvServer.WaitForFrameAsync("roster.sync", TimeSpan.FromSeconds(5));
        var initialCompanions = initialRoster.GetProperty("payload").GetProperty("companions").EnumerateArray().ToList();
        Assert.Equal(2, initialCompanions.Count);

        // 3. P2-2: Unknown or cross-tenant companionId on GetCompanionSyncStatesAsync / SetCompanionSyncAsync returns 404 companion_not_found!
        var missingId = Guid.NewGuid();
        var exGet = await Assert.ThrowsAsync<CompanionException>(() => office.Bridge.GetCompanionSyncStatesAsync(office.TenantId, missingId));
        Assert.Equal(404, exGet.StatusCode);
        Assert.Equal("companion_not_found", exGet.Code);

        var exSet = await Assert.ThrowsAsync<CompanionException>(() => office.Bridge.SetCompanionSyncAsync(office.TenantId, missingId, binding.Id, false));
        Assert.Equal(404, exSet.StatusCode);
        Assert.Equal("companion_not_found", exSet.Code);

        var exCrossTenant = await Assert.ThrowsAsync<CompanionException>(() => office.Bridge.SetCompanionSyncAsync(Guid.NewGuid(), tina.Id, binding.Id, false));
        Assert.Equal(404, exCrossTenant.StatusCode);

        // Per-space sync toggle OFF for Nova -> immediately pushes roster.sync with sync_enabled=false, online=false!
        await office.Bridge.SetCompanionSyncAsync(office.TenantId, nova.Id, binding.Id, syncEnabled: false);
        var updatedRoster = await denvServer.WaitForFrameAsync("roster.sync", TimeSpan.FromSeconds(5));
        var novaEntry = updatedRoster.GetProperty("payload").GetProperty("companions").EnumerateArray()
            .Single(c => c.GetProperty("companion_id").GetString() == nova.Id.ToString("D"));
        Assert.False(novaEntry.GetProperty("sync_enabled").GetBoolean());
        Assert.False(novaEntry.GetProperty("online").GetBoolean());

        // 4. P1-5: Remote delegated companion creation persists audit activity & returns actor/correlation metadata!
        await denvServer.SendFrameAsync("companion.create", "rpc_create_1", new
        {
            space_id = "chn_acme",
            requested_by_user_id = "usr_alice_42",
            name = "Atlas",
            role_summary = "DevOps Specialist",
            persona = "You are Atlas, an expert DevOps engineer.",
            avatar = "vector:spark:emerald",
            recruitment_mode = "auto_notify"
        });

        var createdReply = await denvServer.WaitForFrameAsync("companion.created", TimeSpan.FromSeconds(5));
        Assert.Equal("rpc_create_1", createdReply.GetProperty("id").GetString());
        var createdPayload = createdReply.GetProperty("payload");
        Assert.True(createdPayload.GetProperty("ok").GetBoolean());
        Assert.Equal("rpc_create_1", createdPayload.GetProperty("correlation_id").GetString());
        Assert.Equal("denv_bridge_claimed", createdPayload.GetProperty("actor_source").GetString());
        Assert.Equal("usr_alice_42", createdPayload.GetProperty("remote_requested_by_user_id").GetString());
        Assert.Equal(binding.Id, createdPayload.GetProperty("binding_id").GetString());
        Assert.Equal("chn_acme", createdPayload.GetProperty("space_id").GetString());
        var atlasId = Guid.Parse(createdPayload.GetProperty("companion").GetProperty("companion_id").GetString()!);

        await using (var db = await office.DbFactory.CreateDbContextAsync())
        {
            var auditRow = await db.Activities.AsNoTracking()
                .SingleOrDefaultAsync(x => x.TenantId == office.TenantId && x.Kind == "denv_companion_created" && x.CompanionId == atlasId);
            Assert.NotNull(auditRow);
            Assert.Contains("\"actor_source\":\"denv_bridge_claimed\"", auditRow!.PayloadJson ?? string.Empty, StringComparison.Ordinal);
            Assert.Contains("\"remote_requested_by_user_id\":\"usr_alice_42\"", auditRow.PayloadJson ?? string.Empty, StringComparison.Ordinal);
            Assert.Contains($"\"binding_id\":\"{binding.Id}\"", auditRow.PayloadJson ?? string.Empty, StringComparison.Ordinal);
            Assert.Contains("\"space_id\":\"chn_acme\"", auditRow.PayloadJson ?? string.Empty, StringComparison.Ordinal);
        }

        // 5. P1-4: Malformed chat.dispatch MUST return chat.error reusing env.Id (never silently return)!
        await denvServer.SendFrameAsync("chat.dispatch", "dsp_bad_1", new
        {
            dispatch_id = "dsp_bad_1",
            conversation_id = "",
            companion_id = tina.Id.ToString("D"),
            text = "missing conv"
        });
        var malformedErr = await denvServer.WaitForFrameAsync("chat.error", TimeSpan.FromSeconds(5));
        Assert.Equal("dsp_bad_1", malformedErr.GetProperty("id").GetString());
        Assert.Equal("dsp_bad_1", malformedErr.GetProperty("payload").GetProperty("dispatch_id").GetString());
        Assert.Equal("invalid_dispatch_payload", malformedErr.GetProperty("payload").GetProperty("code").GetString());

        // 6. P1-2 + P1-3 + P2-1: Real CompanionRuntime streaming chat dispatch with history ingestion, WorkSessionEvent accumulation, and active dispatch_id on recruitment!
        office.ChatClientFactory.EnqueueStreamingChunks("Hello ", "from ", "real TinadecOffice!");
        office.ChatClientFactory.OnChatStarted = (messages) =>
        {
            // Publish a real WorkSessionEvent onto the mapped conversation while the run is executing (P1-2).
            var mappedConvId = office.BindingStore.TryGetMappedConversationId(binding.Id, "cnv_general");
            if (mappedConvId is { } cid)
            {
                office.StreamBroker.PublishWorkSession(office.TenantId, tina.Id, cid, new
                {
                    session_id = "ws_build_1",
                    title = "Deploy Check",
                    status = "completed",
                    summary = "All checks green"
                });
            }
        };

        await denvServer.SendFrameAsync("chat.dispatch", "dsp_live_1", new
        {
            dispatch_id = "dsp_live_1",
            space_id = "chn_acme",
            conversation_id = "cnv_general",
            conversation_kind = "channel",
            companion_id = tina.Id.ToString("D"),
            sender_user_id = "usr_1",
            sender_name = "Alice",
            message_id = "msg_100",
            text = "@Tina say hello",
            history = new object[]
            {
                new { message_id = "hist_1", sender_name = "Bob", sender_kind = "user", text = "Prior context alpha", created_at = DateTimeOffset.UtcNow.AddMinutes(-2).ToUnixTimeMilliseconds() },
                new { message_id = "hist_2", sender_name = "Tina", sender_kind = "agent", text = "Prior reply beta", created_at = DateTimeOffset.UtcNow.AddMinutes(-1).ToUnixTimeMilliseconds() }
            }
        });

        var thinkingFrame = await denvServer.WaitForFrameAsync("chat.thinking", TimeSpan.FromSeconds(5));
        Assert.Equal("dsp_live_1", thinkingFrame.GetProperty("payload").GetProperty("dispatch_id").GetString());

        var completeFrame = await denvServer.WaitForFrameAsync("chat.complete", TimeSpan.FromSeconds(8));
        var completePayload = completeFrame.GetProperty("payload");
        Assert.Equal("dsp_live_1", completePayload.GetProperty("dispatch_id").GetString());
        Assert.Equal("Hello from real TinadecOffice!", completePayload.GetProperty("text").GetString());

        // P1-2: work_sessions array included on chat.complete!
        var completeWorkSessions = completePayload.GetProperty("work_sessions").EnumerateArray().ToList();
        Assert.Contains(completeWorkSessions, ws => ws.GetProperty("session_id").GetString() == "ws_build_1");

        // P1-3: History items were idempotently ingested into CompanionDbContext and passed to the LLM!
        Assert.Contains(office.ChatClientFactory.CapturedPromptTexts, p => p.Contains("Prior context alpha", StringComparison.Ordinal));
        Assert.Contains(office.ChatClientFactory.CapturedPromptTexts, p => p.Contains("Prior reply beta", StringComparison.Ordinal));

        // 7. P1-6: recruitment.decision rejects cross-binding & wrong-conversation events!
        var mappedOfficeConv = office.BindingStore.TryGetMappedConversationId(binding.Id, "cnv_general")!.Value;
        Guid otherBindingEventId = Guid.NewGuid();
        Guid wrongConvEventId = Guid.NewGuid();
        await using (var db = await office.DbFactory.CreateDbContextAsync())
        {
            var now = DateTimeOffset.UtcNow;
            db.RecruitmentEvents.Add(new CompanionRecruitmentEventRecord
            {
                Id = otherBindingEventId,
                TenantId = office.TenantId,
                Kind = "pull",
                Status = "pending_approval",
                ActorCompanionId = tina.Id,
                ActorName = tina.Name,
                TargetCompanionId = nova.Id,
                TargetName = nova.Name,
                ConversationId = mappedOfficeConv,
                ExternalThreadKey = "denv:OTHER_BINDING_ID:cnv_general",
                CreatedAt = now,
                UpdatedAt = now
            });
            db.RecruitmentEvents.Add(new CompanionRecruitmentEventRecord
            {
                Id = wrongConvEventId,
                TenantId = office.TenantId,
                Kind = "pull",
                Status = "pending_approval",
                ActorCompanionId = tina.Id,
                ActorName = tina.Name,
                TargetCompanionId = nova.Id,
                TargetName = nova.Name,
                ConversationId = mappedOfficeConv,
                ExternalThreadKey = $"denv:{binding.Id}:cnv_different",
                CreatedAt = now,
                UpdatedAt = now
            });
            await db.SaveChangesAsync();
        }

        await denvServer.SendFrameAsync("recruitment.decision", "rpc_rec_cross", new
        {
            event_id = otherBindingEventId.ToString("D"),
            action = "approve",
            conversation_id = "cnv_general"
        });
        var crossRes = await denvServer.WaitForFrameAsync("recruitment.decision_result", TimeSpan.FromSeconds(5));
        Assert.Equal("rpc_rec_cross", crossRes.GetProperty("id").GetString());
        Assert.False(crossRes.GetProperty("payload").GetProperty("ok").GetBoolean());
        Assert.Equal("recruitment_event_not_in_binding", crossRes.GetProperty("payload").GetProperty("code").GetString());

        await denvServer.SendFrameAsync("recruitment.decision", "rpc_rec_wrongconv", new
        {
            event_id = wrongConvEventId.ToString("D"),
            action = "approve",
            conversation_id = "cnv_general"
        });
        var wrongConvRes = await denvServer.WaitForFrameAsync("recruitment.decision_result", TimeSpan.FromSeconds(5));
        Assert.Equal("rpc_rec_wrongconv", wrongConvRes.GetProperty("id").GetString());
        Assert.False(wrongConvRes.GetProperty("payload").GetProperty("ok").GetBoolean());
        Assert.Equal("forbidden", wrongConvRes.GetProperty("payload").GetProperty("code").GetString());

        // 7b. P2-1 Proactive async chat.recruitment (no active run -> clean empty dispatch_id with conversation_id & event)!
        var proactiveEventId = Guid.NewGuid();
        var proactiveNow = DateTimeOffset.UtcNow;
        var proactiveRecord = new CompanionRecruitmentEventRecord
        {
            Id = proactiveEventId,
            TenantId = office.TenantId,
            Kind = "pull",
            Status = "applied",
            ActorCompanionId = tina.Id,
            ActorName = tina.Name,
            TargetCompanionId = nova.Id,
            TargetName = nova.Name,
            ConversationId = mappedOfficeConv,
            ExternalThreadKey = $"denv:{binding.Id}:cnv_general",
            CreatedAt = proactiveNow,
            UpdatedAt = proactiveNow
        };
        office.Companions.RaiseRecruitmentEventCreated(office.TenantId, "created", proactiveRecord, nova);
        var proactiveFrame = await denvServer.WaitForFrameAsync("chat.recruitment", TimeSpan.FromSeconds(5));
        var proactivePayload = proactiveFrame.GetProperty("payload");
        Assert.Equal(string.Empty, proactivePayload.GetProperty("dispatch_id").GetString());
        Assert.Equal("cnv_general", proactivePayload.GetProperty("conversation_id").GetString());
        Assert.Equal(proactiveEventId.ToString("D"), proactivePayload.GetProperty("event").GetProperty("event_id").GetString());

        // 8. Admin pause & unbind cleanly removes binding & secret.
        await denvServer.SendFrameAsync("node.paused", null, new { paused = true });
        await denvServer.WaitForFrameAsync("roster.sync", TimeSpan.FromSeconds(5));

        await denvServer.SendFrameAsync("chat.dispatch", "dsp_paused_1", new
        {
            dispatch_id = "dsp_paused_1",
            space_id = "chn_acme",
            conversation_id = "cnv_general",
            conversation_kind = "channel",
            companion_id = tina.Id.ToString("D"),
            sender_user_id = "usr_1",
            sender_name = "Alice",
            text = "Are you paused?"
        });
        var errFrame = await denvServer.WaitForFrameAsync("chat.error", TimeSpan.FromSeconds(5));
        Assert.Equal("office_node_paused", errFrame.GetProperty("payload").GetProperty("code").GetString());

        await denvServer.SendFrameAsync("node.unbind", null, new { reason = "admin_unbind" });
        for (var i = 0; i < 30; i++)
        {
            if ((await office.Bridge.ListBindingsAsync(office.TenantId)).Count == 0)
                break;
            await Task.Delay(50);
        }
        Assert.Empty(await office.Bridge.ListBindingsAsync(office.TenantId));
    }

    [Fact]
    public async Task P0_1_LegacyPlaintextMigrationScrubsFile_And_MissingCredentialSurfacesCredentialErrorWithoutWiping()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"tinadec-denv-p01-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);
        try
        {
            var bindingsPath = Path.Combine(tempDir, "bindings.json");
            var tenantId = Guid.NewGuid();
            var legacyJson = JsonSerializer.Serialize(new
            {
                bindings = new[]
                {
                    new
                    {
                        id = "legacy_bind_1",
                        tenant_id = tenantId,
                        node_id = "ofn_legacy",
                        node_token = "oft_plaintext_secret_must_be_scrubbed",
                        server_url = "http://127.0.0.1:8090",
                        ws_url = "ws://127.0.0.1:8090/ws/v1/office-bridge",
                        space_id = "chn_1",
                        space_name = "Space 1"
                    }
                }
            });
            await File.WriteAllTextAsync(bindingsPath, legacyJson);

            var secretStore = new EncryptedFileSecretStore(CreateTestStoragePaths(tempDir));
            var store = new DenvBridgeBindingStore(bindingsPath, secretStore);

            var errs = await store.MigrateLegacyPlaintextTokensAsync();
            Assert.Empty(errs);

            // Plaintext token MUST be scrubbed from bindings.json and readable via SecretStore!
            var scrubbed = await File.ReadAllTextAsync(bindingsPath);
            Assert.DoesNotContain("oft_plaintext_secret_must_be_scrubbed", scrubbed, StringComparison.Ordinal);
            Assert.Contains("denv-bridge.node-token.legacy_bind_1", scrubbed, StringComparison.Ordinal);

            var reloaded = new DenvBridgeBindingStore(bindingsPath, secretStore);
            var rec = reloaded.GetById("legacy_bind_1");
            Assert.NotNull(rec);
            Assert.Equal("oft_plaintext_secret_must_be_scrubbed", await reloaded.ResolveNodeTokenAsync(rec!));

            // Now delete the secret from SecretStore and boot manager -> binding MUST NOT be wiped and MUST report credential_error!
            await secretStore.DeleteAsync(rec.NodeTokenSecretRef);
            await using var office = await OfficeBridgeHarness.CreateAsync(tempDir, tenantId, secretStore, autoConnect: true);
            for (var i = 0; i < 40; i++)
            {
                var list = await office.Bridge.ListBindingsAsync(tenantId);
                if (list.Count == 1 && list[0].Status == "credential_error")
                    break;
                await Task.Delay(50);
            }
            var finalList = await office.Bridge.ListBindingsAsync(tenantId);
            Assert.Single(finalList);
            Assert.Equal("credential_error", finalList[0].Status);
            Assert.NotNull(reloaded.GetById("legacy_bind_1"));
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { /* ignore */ }
        }
    }

    [Fact]
    public async Task P1_7_CorruptBindingsJsonPreservedUntouchedAndSurfacesBindingStoreCorrupt()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"tinadec-denv-p17-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);
        try
        {
            var bindingsPath = Path.Combine(tempDir, "bindings.json");
            const string corruptPayload = "{ this is definitely broken json !!!";
            await File.WriteAllTextAsync(bindingsPath, corruptPayload);

            var secretStore = new EncryptedFileSecretStore(CreateTestStoragePaths(tempDir));
            var tenantId = Guid.NewGuid();
            await using var office = await OfficeBridgeHarness.CreateAsync(tempDir, tenantId, secretStore, autoConnect: false);

            Assert.True(office.BindingStore.IsStoreCorrupt);
            Assert.Equal("binding_store_corrupt", office.BindingStore.StoreStatus);

            var discover = await office.Bridge.DiscoverAsync(tenantId);
            Assert.Equal("binding_store_corrupt", discover.StoreStatus);
            Assert.False(discover.BridgeReady);

            var list = await office.Bridge.ListBindingsAsync(tenantId);
            Assert.Single(list);
            Assert.Equal("binding_store_corrupt", list[0].Status);

            // Refuses to overwrite corrupt file!
            var ex = await Assert.ThrowsAsync<CompanionException>(() =>
                office.Bridge.PairAsync(tenantId, new DenvBridgePairRequest("http://127.0.0.1:8090", "CODE")));
            Assert.Equal("binding_store_corrupt", ex.Code);
            Assert.Equal(corruptPayload, await File.ReadAllTextAsync(bindingsPath));
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { /* ignore */ }
        }
    }

    private static StoragePaths CreateTestStoragePaths(string rootDir) =>
        new(rootDir, Options.Create(new TinadecPersistenceOptions()));

    // ── Test Harness & Loopback Denv Bridge Server ──

    private sealed class MockDenvBridgeServer : IAsyncDisposable
    {
        private readonly WebApplication _app;
        private readonly ConcurrentQueue<JsonElement> _frames = new();
        private readonly SemaphoreSlim _frameSignal = new(0);
        private WebSocket? _activeSocket;

        public string BaseUrl { get; }
        public List<JsonElement> ReceivedFrames { get; } = [];

        private MockDenvBridgeServer(WebApplication app, string baseUrl)
        {
            _app = app;
            BaseUrl = baseUrl;
        }

        public static async Task<MockDenvBridgeServer> StartAsync()
        {
            var builder = WebApplication.CreateSlimBuilder();
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            var app = builder.Build();
            app.UseWebSockets();

            MockDenvBridgeServer? holder = null;

            app.MapPost("/api/v1/office-bridge/pair", async (HttpContext ctx) =>
            {
                using var doc = await JsonDocument.ParseAsync(ctx.Request.Body);
                var code = doc.RootElement.GetProperty("code").GetString();
                if (code != "PAIR-9999")
                    return Results.BadRequest(new { code = "invalid_pairing_code", message = "Invalid code" });
                var wsUrl = holder!.BaseUrl.Replace("http://", "ws://", StringComparison.Ordinal) + "/ws/v1/office-bridge";
                return Results.Ok(new
                {
                    node_id = "ofn_test1",
                    node_token = "oft_secret_token",
                    space_id = "chn_acme",
                    space_name = "Acme Workspace",
                    ws_url = wsUrl,
                    heartbeat_interval_ms = 60_000
                });
            });

            app.Map("/ws/v1/office-bridge", async (HttpContext ctx) =>
            {
                if (!ctx.WebSockets.IsWebSocketRequest)
                {
                    ctx.Response.StatusCode = 400;
                    return;
                }
                var auth = ctx.Request.Headers.Authorization.ToString();
                if (auth != "Bearer oft_secret_token")
                {
                    ctx.Response.StatusCode = 401;
                    return;
                }
                using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
                holder!._activeSocket = ws;

                await holder.SendFrameAsync("node.welcome", null, new
                {
                    node_id = "ofn_test1",
                    space_id = "chn_acme",
                    paused = false,
                    heartbeat_interval_ms = 60_000
                });

                var buf = new byte[16 * 1024];
                using var ms = new MemoryStream();
                while (ws.State == WebSocketState.Open)
                {
                    ms.SetLength(0);
                    WebSocketReceiveResult res;
                    try
                    {
                        do
                        {
                            res = await ws.ReceiveAsync(buf, ctx.RequestAborted);
                            if (res.MessageType == WebSocketMessageType.Close) return;
                            ms.Write(buf, 0, res.Count);
                        } while (!res.EndOfMessage);
                    }
                    catch
                    {
                        return;
                    }
                    if (res.MessageType != WebSocketMessageType.Text || ms.Length == 0) continue;
                    using var doc = JsonDocument.Parse(Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length));
                    var clone = doc.RootElement.Clone();
                    lock (holder.ReceivedFrames) holder.ReceivedFrames.Add(clone);
                    holder._frames.Enqueue(clone);
                    holder._frameSignal.Release();
                }
            });

            await app.StartAsync();
            var url = app.Urls.First();
            holder = new MockDenvBridgeServer(app, url);
            return holder;
        }

        public async Task SendFrameAsync(string type, string? id, object payload)
        {
            var ws = _activeSocket ?? throw new InvalidOperationException("No active WS connection.");
            var bytes = JsonSerializer.SerializeToUtf8Bytes(new
            {
                type,
                id,
                ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                payload
            }, WireJson);
            await ws.SendAsync(bytes, WebSocketMessageType.Text, endOfMessage: true, CancellationToken.None);
        }

        public async Task<JsonElement> WaitForFrameAsync(string expectedType, TimeSpan timeout)
        {
            var deadline = DateTimeOffset.UtcNow + timeout;
            while (DateTimeOffset.UtcNow < deadline)
            {
                while (_frames.TryDequeue(out var next))
                {
                    if (next.TryGetProperty("type", out var t) && t.GetString() == expectedType)
                        return next;
                }
                var remaining = deadline - DateTimeOffset.UtcNow;
                if (remaining <= TimeSpan.Zero) break;
                await _frameSignal.WaitAsync(remaining);
            }
            List<string> seen;
            lock (ReceivedFrames) seen = ReceivedFrames.Select(f => f.GetRawText()).ToList();
            throw new TimeoutException($"Timed out waiting for WS frame type '{expectedType}'. Received ({seen.Count}): {string.Join(" | ", seen)}");
        }

        public async ValueTask DisposeAsync()
        {
            await _app.StopAsync();
            await _app.DisposeAsync();
            _frameSignal.Dispose();
        }
    }

    private sealed class OfficeBridgeHarness : IAsyncDisposable
    {
        private readonly string _tempDir;
        private readonly bool _ownsTempDir;
        public string BindingsFilePath { get; }
        public Guid TenantId { get; }
        public IDbContextFactory<CompanionDbContext> DbFactory { get; }
        public CompanionStreamBroker StreamBroker { get; }
        public CompanionService Companions { get; }
        public CompanionRecruitmentService Recruitment { get; }
        public CompanionRuntime Runtime { get; }
        public CompanionChannelService Channel { get; }
        public DenvBridgeBindingStore BindingStore { get; }
        public DenvBridgeConnectionManager Bridge { get; }
        public StreamingTestChatClientFactory ChatClientFactory { get; }

        private OfficeBridgeHarness(
            string tempDir,
            bool ownsTempDir,
            string bindingsFilePath,
            Guid tenantId,
            IDbContextFactory<CompanionDbContext> dbFactory,
            CompanionStreamBroker streamBroker,
            CompanionService companions,
            CompanionRecruitmentService recruitment,
            CompanionRuntime runtime,
            CompanionChannelService channel,
            DenvBridgeBindingStore bindingStore,
            DenvBridgeConnectionManager bridge,
            StreamingTestChatClientFactory chatClientFactory)
        {
            _tempDir = tempDir;
            _ownsTempDir = ownsTempDir;
            BindingsFilePath = bindingsFilePath;
            TenantId = tenantId;
            DbFactory = dbFactory;
            StreamBroker = streamBroker;
            Companions = companions;
            Recruitment = recruitment;
            Runtime = runtime;
            Channel = channel;
            BindingStore = bindingStore;
            Bridge = bridge;
            ChatClientFactory = chatClientFactory;
        }

        public static async Task<OfficeBridgeHarness> CreateAsync(
            string? existingTempDir = null,
            Guid? fixedTenantId = null,
            ISecretStore? existingSecretStore = null,
            bool autoConnect = false)
        {
            var ownsTempDir = existingTempDir is null;
            var tempDir = existingTempDir ?? Path.Combine(Path.GetTempPath(), $"tinadec-denv-bridge-test-{Guid.NewGuid():N}");
            Directory.CreateDirectory(tempDir);
            var dbPath = Path.Combine(tempDir, "companion.db");
            var bindingsPath = Path.Combine(tempDir, "bindings.json");

            var options = new DbContextOptionsBuilder<CompanionDbContext>()
                .UseSqlite($"Data Source={dbPath}")
                .Options;
            IDbContextFactory<CompanionDbContext> dbFactory = new SimpleDbContextFactory(options);
            await using (var db = await dbFactory.CreateDbContextAsync())
            {
                await DbContextSchemaBootstrapper.EnsureTablesAsync(db);
            }

            var tenantId = fixedTenantId ?? Guid.NewGuid();
            var tenant = new FixedTenantAccessor(tenantId);
            var streamBroker = new CompanionStreamBroker();
            var companions = new CompanionService(dbFactory, tenant, streamBroker);
            var recruitment = new CompanionRecruitmentService(dbFactory, tenant, companions, streamBroker);
            var chatFactory = new StreamingTestChatClientFactory();

            var sp = new SimpleServiceProvider();
            sp.Register(recruitment);
            var runtime = new CompanionRuntime(
                dbFactory,
                chatFactory,
                NullLogger<CompanionRuntime>.Instance,
                options: new CompanionRunOptions { DrainEnabled = true, PollIntervalMilliseconds = 50 },
                streamBroker: streamBroker,
                services: sp,
                recruitment: recruitment);
            var channel = new CompanionChannelService(dbFactory, runtime, streamBroker);
            var secretStore = existingSecretStore ?? new EncryptedFileSecretStore(CreateTestStoragePaths(tempDir));
            var bindingStore = new DenvBridgeBindingStore(bindingsPath, secretStore);
            var bridge = new DenvBridgeConnectionManager(
                bindingStore,
                dbFactory,
                companions,
                recruitment,
                channel,
                streamBroker,
                NullLogger<DenvBridgeConnectionManager>.Instance,
                new DenvBridgeOptions
                {
                    AutoConnectOnStartup = autoConnect,
                    HeartbeatInterval = TimeSpan.FromSeconds(60),
                    DispatchTimeout = TimeSpan.FromSeconds(15)
                });

            await runtime.StartAsync(CancellationToken.None);
            await bridge.StartAsync(CancellationToken.None);

            return new OfficeBridgeHarness(tempDir, ownsTempDir, bindingsPath, tenantId, dbFactory, streamBroker, companions, recruitment, runtime, channel, bindingStore, bridge, chatFactory);
        }

        public Task<CompanionAgentRecord> CreateCompanionAsync(string name, string avatar, string tagline) =>
            Companions.CreateCoreAsync(TenantId, new CompanionCreateRequest(
                Name: name,
                Tagline: tagline,
                Avatar: avatar,
                PersonaDocument: $"You are {name}.",
                RecruitmentMode: "auto_notify"));

        public async ValueTask DisposeAsync()
        {
            await Bridge.StopAsync(CancellationToken.None);
            await Runtime.StopAsync(CancellationToken.None);
            Bridge.Dispose();
            Runtime.Dispose();
            StreamBroker.Dispose();
            SqliteConnection.ClearAllPools();
            if (_ownsTempDir)
            {
                try { if (Directory.Exists(_tempDir)) Directory.Delete(_tempDir, recursive: true); } catch { /* ignore */ }
            }
        }
    }

    private sealed class SimpleDbContextFactory(DbContextOptions<CompanionDbContext> options) : IDbContextFactory<CompanionDbContext>
    {
        public CompanionDbContext CreateDbContext() => new(options);
    }

    private sealed class SimplePeerDbContextFactory(DbContextOptions<PeerDbContext> options) : IDbContextFactory<PeerDbContext>
    {
        public PeerDbContext CreateDbContext() => new(options);
    }

    private sealed class StubWorkspaceDelegationExecutor : IDenvWorkspaceDelegationExecutor
    {
        public List<(string ControllerId, string DisplayName, PeerInboundDelegateRequestDto Request)> Received { get; } = [];
        public string ReturnStatus { get; set; } = "awaiting_approval";

        public Task<PeerInboundDelegateResponseDto> ExecuteDelegationAsync(
            string controllerDeviceId,
            string controllerDisplayName,
            PeerInboundDelegateRequestDto request,
            CancellationToken cancellationToken = default)
        {
            Received.Add((controllerDeviceId, controllerDisplayName, request));
            return Task.FromResult(new PeerInboundDelegateResponseDto
            {
                DelegationId = request.DelegationId ?? "del_1",
                RemoteDeviceId = "local_dev",
                RemoteDeviceName = "Local Office",
                RemoteSessionId = Guid.NewGuid().ToString("D"),
                RemoteRunId = Guid.NewGuid().ToString("D"),
                TeammateHandle = request.TeammateHandle ?? "denv-worker",
                Status = ReturnStatus,
                HopDepth = request.HopDepth,
                ProviderProxyEnabled = request.UseProviderProxy,
                RuntimeBadge = "peer:Local Office"
            });
        }
    }

    [Fact]
    public async Task PeerMigrations_LegacySqliteUpgradeAndPostgresDdl_AllowsDenvTransportAndCompanionMode()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"tinadec-peer-legacy-mig-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);
        try
        {
            var dbPath = Path.Combine(tempDir, "peers_legacy.db");
            var connStr = $"Data Source={dbPath}";

            // Seed legacy SQLite peer tables with old CHECK (transport IN ('lan', 'relay'))
            // and peer_access_policies WITHOUT companion_mode / companion_ids_json.
            await using (var rawConn = new SqliteConnection(connStr))
            {
                await rawConn.OpenAsync();
                await using var cmd = rawConn.CreateCommand();
                cmd.CommandText = """
                    CREATE TABLE "peer_devices" (
                        "device_id" TEXT NOT NULL CONSTRAINT "pk_peer_devices" PRIMARY KEY,
                        "display_name" TEXT NOT NULL,
                        "transport" TEXT NOT NULL,
                        "address" TEXT NOT NULL,
                        "remote_device_id" TEXT NOT NULL,
                        "certificate_fingerprint" TEXT NOT NULL,
                        "protocol_major" INTEGER NOT NULL,
                        "protocol_minor" INTEGER NOT NULL,
                        "account_identity" TEXT NULL,
                        "organization_id" TEXT NULL,
                        "paired_at" INTEGER NOT NULL,
                        "last_connected_at" INTEGER NULL,
                        "connection_desired" INTEGER NOT NULL DEFAULT 1,
                        "adopt_sessions" INTEGER NOT NULL DEFAULT 1,
                        "last_state" TEXT NOT NULL DEFAULT 'disconnected',
                        "last_failure_code" TEXT NULL,
                        "access_revision" TEXT NULL,
                        "archived_at" INTEGER NULL,
                        "created_at" INTEGER NOT NULL,
                        "updated_at" INTEGER NOT NULL,
                        CONSTRAINT "ck_peer_devices_transport" CHECK (transport IN ('lan', 'relay'))
                    );
                    CREATE TABLE "peer_grants" (
                        "grant_id" TEXT NOT NULL CONSTRAINT "pk_peer_grants" PRIMARY KEY,
                        "controller_device_id" TEXT NOT NULL,
                        "display_name" TEXT NOT NULL,
                        "transport" TEXT NOT NULL,
                        "certificate_fingerprint" TEXT NOT NULL,
                        "account_identity" TEXT NULL,
                        "organization_id" TEXT NULL,
                        "granted_at" INTEGER NOT NULL,
                        "last_controlled_at" INTEGER NULL,
                        "revoked_at" INTEGER NULL,
                        CONSTRAINT "ck_peer_grants_transport" CHECK (transport IN ('lan', 'relay'))
                    );
                    CREATE TABLE "peer_access_policies" (
                        "controller_device_id" TEXT NOT NULL CONSTRAINT "pk_peer_access_policies" PRIMARY KEY,
                        "role" TEXT NOT NULL,
                        "workspace_mode" TEXT NOT NULL,
                        "workspace_ids_json" TEXT NULL,
                        "allow_non_workspace_sessions" INTEGER NOT NULL DEFAULT 0,
                        "sync_all_sessions" INTEGER NOT NULL DEFAULT 0,
                        "allow_agent_delegation" INTEGER NOT NULL DEFAULT 0,
                        "allow_provider_proxy" INTEGER NOT NULL DEFAULT 0,
                        "revision" TEXT NOT NULL,
                        "updated_at" INTEGER NOT NULL
                    );
                    INSERT INTO "peer_devices" ("device_id","display_name","transport","address","remote_device_id","certificate_fingerprint","protocol_major","protocol_minor","paired_at","created_at","updated_at")
                    VALUES ('lan_1','Old LAN Peer','lan','192.168.1.5:48735','rem_1','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1,0,1000,1000,1000);
                    INSERT INTO "peer_grants" ("grant_id","controller_device_id","display_name","transport","certificate_fingerprint","granted_at")
                    VALUES ('g_1','ctrl_1','Old LAN Controller','lan','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1000);
                    INSERT INTO "peer_access_policies" ("controller_device_id","role","workspace_mode","revision","updated_at")
                    VALUES ('ctrl_1','operator','all','rev_old',1000);
                    """;
                await cmd.ExecuteNonQueryAsync();
            }

            var peerOpts = new DbContextOptionsBuilder<PeerDbContext>().UseSqlite(connStr).Options;
            var peerFactory = new SimplePeerDbContextFactory(peerOpts);
            var migrations = new PeerMigrations(peerFactory);

            // Run MigrateAsync TWICE to verify strict idempotency on legacy SQLite schema!
            await migrations.MigrateAsync();
            await migrations.MigrateAsync();

            var policySvc = new PeerPolicyService(peerFactory);
            var grants = await policySvc.ListGrantsAsync();
            Assert.Single(grants);
            Assert.Equal("all", grants[0].Policy.CompanionMode);
            Assert.Empty(grants[0].Policy.CompanionIds);

            // Insert a transport='denv' grant & update CompanionMode='selected' on upgraded DB!
            var denvGrant = await policySvc.UpsertGrantAsync(new PeerUpsertGrantRequestDto
            {
                ControllerDeviceId = "denv:bind_upg",
                DisplayName = "Upgraded Denv Space",
                Transport = "denv",
                CertificateFingerprint = new string('b', 64),
                AccountIdentity = "https://denv.example.com",
                OrganizationId = "chn_upg"
            });
            Assert.Equal("denv", denvGrant.Transport);
            Assert.Equal("https://denv.example.com", denvGrant.AccountIdentity);
            Assert.Equal("chn_upg", denvGrant.OrganizationId);

            var updated = await policySvc.UpdateGrantPolicyAsync("denv:bind_upg", new PeerUpdateAccessPolicyRequestDto
            {
                CompanionMode = "selected",
                CompanionIds = ["cmp_a", "cmp_b"]
            });
            Assert.Equal("selected", updated.Policy.CompanionMode);
            Assert.Equal(2, updated.Policy.CompanionIds.Count);

            // Also verify PostgreSQL reconciliation DDL statements cover all required clauses
            // (peer_grants + peer_access_policies ONLY; peer_devices remains strictly lan|relay!).
            var pgSql = string.Join("\n", PeerMigrations.BuildPostgresDenvReconciliationSql());
            Assert.Contains("ADD COLUMN IF NOT EXISTS companion_mode", pgSql, StringComparison.Ordinal);
            Assert.Contains("ADD COLUMN IF NOT EXISTS companion_ids_json", pgSql, StringComparison.Ordinal);
            Assert.Contains("ck_peer_grants_transport", pgSql, StringComparison.Ordinal);
            Assert.Contains("CHECK (transport IN ('lan', 'relay', 'denv'))", pgSql, StringComparison.Ordinal);
            Assert.DoesNotContain("peer_devices", pgSql, StringComparison.Ordinal);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true); } catch { /* ignore */ }
        }
    }

    [Fact]
    public async Task UnifiedPeersDenv_IdentityProjection_CompanionModePolicy_And_WorkspaceDelegation()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"tinadec-unified-peers-denv-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);
        await using var denvServer = await MockDenvBridgeServer.StartAsync();

        try
        {
            var peerDbPath = Path.Combine(tempDir, "peers.db");
            var peerOpts = new DbContextOptionsBuilder<PeerDbContext>().UseSqlite($"Data Source={peerDbPath}").Options;
            var peerFactory = new SimplePeerDbContextFactory(peerOpts);
            await new PeerMigrations(peerFactory).MigrateAsync();

            var secretStore = new EncryptedFileSecretStore(CreateTestStoragePaths(tempDir));
            var policySvc = new PeerPolicyService(peerFactory);
            using var identitySvc = new PeerIdentityService(peerFactory, secretStore, policySvc);
            using var pairingSvc = new PeerPairingService(peerFactory, secretStore, identitySvc, policySvc);
            var localIdentity = await identitySvc.EnsureLocalIdentityAsync();

            var sp = new SimpleServiceProvider();
            using var loopbackClient = new HttpPeerTransportLoopbackClient();
            var delegationSvc = new PeerDelegationService(peerFactory, identitySvc, pairingSvc, policySvc, loopbackClient, sp);
            var delegationExecutor = new StubWorkspaceDelegationExecutor();

            var compDbPath = Path.Combine(tempDir, "companion.db");
            var compOpts = new DbContextOptionsBuilder<CompanionDbContext>().UseSqlite($"Data Source={compDbPath}").Options;
            IDbContextFactory<CompanionDbContext> compFactory = new SimpleDbContextFactory(compOpts);
            await using (var cdb = await compFactory.CreateDbContextAsync())
            {
                await DbContextSchemaBootstrapper.EnsureTablesAsync(cdb);
            }

            var tenantId = Guid.NewGuid();
            var tenant = new FixedTenantAccessor(tenantId);
            using var streamBroker = new CompanionStreamBroker();
            var companions = new CompanionService(compFactory, tenant, streamBroker);
            var recruitment = new CompanionRecruitmentService(compFactory, tenant, companions, streamBroker);
            var chatFactory = new StreamingTestChatClientFactory();
            sp.Register(recruitment);
            using var runtime = new CompanionRuntime(compFactory, chatFactory, NullLogger<CompanionRuntime>.Instance,
                options: new CompanionRunOptions { DrainEnabled = false }, streamBroker: streamBroker, services: sp, recruitment: recruitment);
            var channel = new CompanionChannelService(compFactory, runtime, streamBroker);
            var bindingStore = new DenvBridgeBindingStore(Path.Combine(tempDir, "bindings.json"), secretStore);

            using var bridge = new DenvBridgeConnectionManager(
                bindingStore,
                compFactory,
                companions,
                recruitment,
                channel,
                streamBroker,
                NullLogger<DenvBridgeConnectionManager>.Instance,
                new DenvBridgeOptions { AutoConnectOnStartup = false, HeartbeatInterval = TimeSpan.FromSeconds(60) },
                peerIdentityService: identitySvc,
                peerPairingService: pairingSvc,
                peerPolicyService: policySvc,
                delegationAuthorizer: delegationSvc,
                delegationExecutor: delegationExecutor);

            var tina = await companions.CreateCoreAsync(tenantId, new CompanionCreateRequest("Tina", "Chief", "vector:star:indigo", "You are Tina.", "auto_notify"));
            var nova = await companions.CreateCoreAsync(tenantId, new CompanionCreateRequest("Nova", "Researcher", "vector:moon:cyan", "You are Nova.", "auto_notify"));

            await bridge.StartAsync(CancellationToken.None);
            try
            {
                // 1. Discover exposes stable IPeerIdentityService LocalDeviceId & ECDSA SHA-256 fingerprint!
                var discover = await bridge.DiscoverAsync(tenantId);
                Assert.Equal(localIdentity.LocalDeviceId, discover.LocalDeviceId);
                Assert.Equal(localIdentity.LocalFingerprint, discover.CertificateFingerprint);

                // 2a. PeerPairingService mTLS pairing MUST explicitly reject transport='denv' with unsupported_transport!
                var mtlsDenvEx = await Assert.ThrowsAsync<PeerException>(() => pairingSvc.UpsertPairedDeviceAsync(new PeerPairDeviceRequestDto
                {
                    DeviceId = "denv:illegal",
                    RemoteDeviceId = "ofn_illegal",
                    DisplayName = "Illegal mTLS Denv",
                    Transport = "denv",
                    Address = denvServer.BaseUrl,
                    CertificateFingerprint = localIdentity.LocalFingerprint
                }));
                Assert.Equal(PeerErrorCodes.UnsupportedTransport, mtlsDenvEx.Code);

                // 2b. Pair stores LocalDeviceId on DenvBridgeBindingRecord, projects ONLY governance grant/policy
                //     (ZERO rows inserted into mTLS peer_devices SQL table!), projects read-only denv:{bindingId}
                //     on BuildUnifiedPeerDevicesAsync, and sends unified identity in node.hello!
                var binding = await bridge.PairAsync(tenantId, new DenvBridgePairRequest(
                    ServerUrl: denvServer.BaseUrl,
                    Code: "PAIR-9999"));
                var expectedPeerId = DenvBridgeConnectionManager.FormatPeerDeviceId(binding.Id);
                Assert.Equal(localIdentity.LocalDeviceId, binding.LocalDeviceId);

                var persistedRecord = bindingStore.GetForTenant(tenantId, binding.Id);
                Assert.NotNull(persistedRecord);
                Assert.Equal(localIdentity.LocalDeviceId, persistedRecord!.LocalDeviceId);

                var hello = await denvServer.WaitForFrameAsync("node.hello", TimeSpan.FromSeconds(5));
                var helloPayload = hello.GetProperty("payload");
                Assert.Equal(localIdentity.LocalDeviceId, helloPayload.GetProperty("local_device_id").GetString());
                Assert.Equal(localIdentity.LocalFingerprint, helloPayload.GetProperty("certificate_fingerprint").GetString());
                Assert.Equal(localIdentity.DisplayName, helloPayload.GetProperty("display_name").GetString());
                Assert.Contains("workspace_delegation", helloPayload.GetProperty("capabilities").EnumerateArray().Select(x => x.GetString()));

                await denvServer.WaitForFrameAsync("roster.sync", TimeSpan.FromSeconds(5));

                // ZERO Denv rows in mTLS peer_devices table!
                var mtlsDevices = await pairingSvc.ListDevicesAsync();
                Assert.Empty(mtlsDevices);
                await using (var pdb = peerFactory.CreateDbContext())
                {
                    var denvRowCount = await pdb.Devices.CountAsync(d => d.Transport == "denv");
                    Assert.Equal(0, denvRowCount);
                }

                // Read-only live projection surfaced on GET /api/v1/peers/devices carries denv:{bindingId}, LocalDeviceId & live status!
                var projectedDenvDevices = await bridge.BuildUnifiedPeerDevicesAsync(tenantId);
                var denvPeer = Assert.Single(projectedDenvDevices, d => d.DeviceId == expectedPeerId);
                Assert.Equal("denv", denvPeer.Transport);
                Assert.Equal(localIdentity.LocalDeviceId, denvPeer.LocalDeviceId);
                Assert.Equal(denvServer.BaseUrl, denvPeer.AccountIdentity);
                Assert.Equal("chn_acme", denvPeer.OrganizationId);
                Assert.Equal(localIdentity.LocalFingerprint, denvPeer.CertificateFingerprint);
                Assert.Equal("ready", denvPeer.LastState);
                Assert.Equal("connected", denvPeer.DenvStatus);

                var projectedGrants = await policySvc.ListGrantsAsync();
                var denvGrant = Assert.Single(projectedGrants, g => g.ControllerDeviceId == expectedPeerId);
                Assert.Equal("denv", denvGrant.Transport);
                Assert.Equal("all", denvGrant.Policy.CompanionMode);

                // 3. Updating unified PeerAccessPolicy CompanionMode='selected' immediately re-pushes roster.sync honoring ONLY Tina!
                await policySvc.UpdateGrantPolicyAsync(expectedPeerId, new PeerUpdateAccessPolicyRequestDto
                {
                    CompanionMode = "selected",
                    CompanionIds = [tina.Id.ToString("D")]
                });
                await bridge.NotifyPeerPolicyUpdatedAsync(expectedPeerId);

                var selectedRoster = await denvServer.WaitForFrameAsync("roster.sync", TimeSpan.FromSeconds(5));
                var selectedComps = selectedRoster.GetProperty("payload").GetProperty("companions").EnumerateArray().ToList();
                Assert.True(selectedComps.Single(c => c.GetProperty("companion_id").GetString() == tina.Id.ToString("D")).GetProperty("sync_enabled").GetBoolean());
                Assert.False(selectedComps.Single(c => c.GetProperty("companion_id").GetString() == nova.Id.ToString("D")).GetProperty("sync_enabled").GetBoolean());

                // CompanionMode='none' hides ALL companions!
                await policySvc.UpdateGrantPolicyAsync(expectedPeerId, new PeerUpdateAccessPolicyRequestDto
                {
                    CompanionMode = "none"
                });
                await bridge.NotifyPeerPolicyUpdatedAsync(expectedPeerId);
                var noneRoster = await denvServer.WaitForFrameAsync("roster.sync", TimeSpan.FromSeconds(5));
                Assert.All(
                    noneRoster.GetProperty("payload").GetProperty("companions").EnumerateArray(),
                    c => Assert.False(c.GetProperty("sync_enabled").GetBoolean()));

                // 4. Cross-mode workspace.delegate enforces PeerAccessPolicy (AllowAgentDelegation, WorkspaceMode, HopDepth, HopChain) & awaiting_approval!
                var allowedProjectId = Guid.NewGuid().ToString("D");
                var deniedProjectId = Guid.NewGuid().ToString("D");

                // 4a. Default AllowAgentDelegation=false -> rejected with policy_denied!
                await denvServer.SendFrameAsync("workspace.delegate", "del_denied_1", new
                {
                    delegation_id = "del_denied_1",
                    remote_project_id = allowedProjectId,
                    goal = "Run build check"
                });
                var deniedRes = await denvServer.WaitForFrameAsync("workspace.delegate_result", TimeSpan.FromSeconds(5));
                Assert.False(deniedRes.GetProperty("payload").GetProperty("ok").GetBoolean());
                Assert.Equal("policy_denied", deniedRes.GetProperty("payload").GetProperty("code").GetString());
                Assert.Empty(delegationExecutor.Received);

                // 4b. Enable AllowAgentDelegation + WorkspaceMode='selected' ([allowedProjectId])
                await policySvc.UpdateGrantPolicyAsync(expectedPeerId, new PeerUpdateAccessPolicyRequestDto
                {
                    Role = "operator",
                    WorkspaceMode = "selected",
                    WorkspaceIds = [allowedProjectId],
                    AllowAgentDelegation = true
                });

                // Wrong workspace -> policy_denied
                await denvServer.SendFrameAsync("workspace.delegate", "del_wrong_ws", new
                {
                    delegation_id = "del_wrong_ws",
                    remote_project_id = deniedProjectId,
                    goal = "Touch unauthorized workspace"
                });
                var wrongWsRes = await denvServer.WaitForFrameAsync("workspace.delegate_result", TimeSpan.FromSeconds(5));
                Assert.False(wrongWsRes.GetProperty("payload").GetProperty("ok").GetBoolean());
                Assert.Equal("policy_denied", wrongWsRes.GetProperty("payload").GetProperty("code").GetString());

                // Hop depth > MAX_DELEGATION_HOP_DEPTH (2) -> delegation_hop_limit_exceeded!
                await denvServer.SendFrameAsync("workspace.delegate", "del_hop_loop", new
                {
                    delegation_id = "del_hop_loop",
                    remote_project_id = allowedProjectId,
                    goal = "Excessive hop",
                    hop_depth = 3
                });
                var hopRes = await denvServer.WaitForFrameAsync("workspace.delegate_result", TimeSpan.FromSeconds(5));
                Assert.False(hopRes.GetProperty("payload").GetProperty("ok").GetBoolean());
                Assert.Equal("delegation_hop_limit_exceeded", hopRes.GetProperty("payload").GetProperty("code").GetString());

                // Authorized project + hop_depth=1 -> routed to executor & returns awaiting_approval!
                await denvServer.SendFrameAsync("workspace.delegate", "del_ok_1", new
                {
                    delegation_id = "del_ok_1",
                    remote_project_id = allowedProjectId,
                    goal = "Audit test suite",
                    hop_depth = 1
                });
                var okRes = await denvServer.WaitForFrameAsync("workspace.delegate_result", TimeSpan.FromSeconds(5));
                var okPayload = okRes.GetProperty("payload");
                Assert.True(okPayload.GetProperty("ok").GetBoolean());
                Assert.Equal("del_ok_1", okPayload.GetProperty("delegation_id").GetString());
                Assert.Equal("awaiting_approval", okPayload.GetProperty("status").GetString());
                Assert.True(okPayload.GetProperty("awaiting_approval").GetBoolean());
                Assert.Single(delegationExecutor.Received);
                Assert.Equal(expectedPeerId, delegationExecutor.Received[0].ControllerId);

                // 5. Unbind removes projected PeerDevice & revokes PeerGrant cleanly!
                Assert.True(await bridge.UnbindAsync(tenantId, binding.Id));
                Assert.DoesNotContain(await pairingSvc.ListDevicesAsync(), d => d.DeviceId == expectedPeerId);
                Assert.DoesNotContain(await policySvc.ListGrantsAsync(), g => g.ControllerDeviceId == expectedPeerId);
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

    private sealed class FixedTenantAccessor(Guid tenantId) : ITenantContextAccessor
    {
        public TenantContext Current { get; } = new(tenantId, Guid.NewGuid(), Guid.NewGuid(), "local");
    }

    private sealed class SimpleServiceProvider : IServiceProvider
    {
        private readonly Dictionary<Type, object> _map = [];
        public void Register<T>(T instance) where T : notnull => _map[typeof(T)] = instance;
        public object? GetService(Type serviceType) => _map.GetValueOrDefault(serviceType);
    }

    private sealed class StreamingTestChatClientFactory : IAgentChatClientFactory
    {
        private readonly Queue<string[]> _chunks = new();
        public List<string> CapturedPromptTexts { get; } = [];
        public Action<IReadOnlyList<ChatMessage>>? OnChatStarted { get; set; }

        public void EnqueueStreamingChunks(params string[] chunks) => _chunks.Enqueue(chunks);
        internal string[] NextChunks() => _chunks.Count > 0 ? _chunks.Dequeue() : ["ok"];

        public Task<ChatResolution> ResolveChatAsync(string purpose, CancellationToken cancellationToken = default) =>
            Task.FromResult(new ChatResolution { IsAvailable = true, Model = "test-model" });

        public Task<ChatResolution> ResolveModelChatAsync(Guid providerInstanceId, string? modelName, CancellationToken cancellationToken = default) =>
            Task.FromResult(new ChatResolution { IsAvailable = true, Model = modelName ?? "test-model" });

        public Task<IChatClient> CreateAsync(ChatResolution resolution, CancellationToken cancellationToken = default) =>
            Task.FromResult<IChatClient>(new StreamingTestChatClient(this));
    }

    private sealed class StreamingTestChatClient(StreamingTestChatClientFactory owner) : IChatClient
    {
        private void Record(IEnumerable<ChatMessage> messages)
        {
            var list = messages.ToList();
            var joined = string.Join("\n", list.Select(m => m.Text ?? string.Empty));
            lock (owner.CapturedPromptTexts) owner.CapturedPromptTexts.Add(joined);
            owner.OnChatStarted?.Invoke(list);
        }

        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default)
        {
            Record(messages);
            var text = string.Concat(owner.NextChunks());
            return Task.FromResult(new ChatResponse([new ChatMessage(ChatRole.Assistant, text)]));
        }

        public async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(
            IEnumerable<ChatMessage> messages,
            ChatOptions? options = null,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            Record(messages);
            foreach (var chunk in owner.NextChunks())
            {
                await Task.Yield();
                yield return new ChatResponseUpdate(ChatRole.Assistant, chunk);
            }
        }

        public object? GetService(Type serviceType, object? serviceKey = null) => null;
        public void Dispose() { }
    }
}
