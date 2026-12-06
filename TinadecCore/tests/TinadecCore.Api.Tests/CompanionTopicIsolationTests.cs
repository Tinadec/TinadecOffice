using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.AI;
using Microsoft.Extensions.Logging.Abstractions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Persistence;
using Xunit;

namespace TinadecCore.Api.Tests;

/// <summary>
/// End-to-end backend tests for Workstream 4A: true context-isolated Companion Topics,
/// Flow (a) create-or-enter from message, Flow (b) start new topic, Flow (c) also_send_to_main,
/// strict LLM prompt/history scoping across parallel topics and parent conversation,
/// work-session/approval backflow attribution, and companion.topic_updated SSE notifications.
/// </summary>
public sealed class CompanionTopicIsolationTests
{
    private static readonly JsonSerializerOptions SnakeCase = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    [Fact]
    public async Task EnsureTables_ReconcilesTopicColumnsOnExistingCompanionDatabase()
    {
        var databasePath = Path.Combine(Path.GetTempPath(), $"tinadec-companion-topics-schema-{Guid.NewGuid():N}.db");
        try
        {
            var options = new DbContextOptionsBuilder<CompanionDbContext>()
                .UseSqlite($"Data Source={databasePath}")
                .Options;

            await using (var db = new CompanionDbContext(options))
            {
                await db.Database.ExecuteSqlRawAsync("""
                    create table companion_conversations (
                        id text primary key, tenant_id text not null, kind text not null, origin text null,
                        title text null, parent_conversation_id text null, autonomy_paused integer not null,
                        turn_budget integer not null, revision integer not null, created_at text not null,
                        last_message_at text null);
                    create table companion_messages (
                        id text primary key, tenant_id text not null, conversation_id text not null,
                        seq integer not null, author_kind text not null, author_companion_id text null,
                        body text not null, addressed_to_json text not null, idempotency_key text null,
                        created_at text not null);
                    """);

                await DbContextSchemaBootstrapper.EnsureTablesAsync(db);

                var convCols = await ColumnsAsync(db, "companion_conversations");
                Assert.Contains("root_message_id", convCols);

                var msgCols = await ColumnsAsync(db, "companion_messages");
                Assert.Contains("source_topic_id", msgCols);
                Assert.Contains("source_topic_message_id", msgCols);
                Assert.Contains("mirrored_parent_message_id", msgCols);
            }

            await using (var db = new CompanionDbContext(options))
                await DbContextSchemaBootstrapper.EnsureTablesAsync(db);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            if (File.Exists(databasePath)) File.Delete(databasePath);
        }
    }

    [Fact]
    public async Task FlowA_EnsureTopicFromMessage_IsIdempotentAggregatesSummaryAndEmitsSse()
    {
        await using var harness = await TestHarness.CreateAsync();
        var nova = await harness.CreateCompanionAsync("Nova", "vector:fox:amber");
        var dm = ToElement(await harness.Conversations.EnsurePrivateAsync(nova.Id));
        var dmId = dm.GetProperty("id").GetGuid();

        var posted = ToElement(await harness.Conversations.PostMessageAsync(
            dmId,
            new CompanionMessagePostRequest(Body: "Let's check the auth token refresh flow"),
            null));
        var rootMsgId = posted.GetProperty("message").GetProperty("id").GetGuid();

        // First call creates the topic.
        var first = ToElement(await harness.Conversations.EnsureTopicFromMessageAsync(dmId, rootMsgId, "Auth Refresh"));
        Assert.True(first.GetProperty("created").GetBoolean());
        var topicId = first.GetProperty("topic").GetProperty("id").GetGuid();
        Assert.Equal("topic", first.GetProperty("topic").GetProperty("kind").GetString());
        Assert.Equal(dmId, first.GetProperty("topic").GetProperty("parent_conversation_id").GetGuid());
        Assert.Equal(rootMsgId, first.GetProperty("topic").GetProperty("root_message_id").GetGuid());
        Assert.Equal("Auth Refresh", first.GetProperty("topic").GetProperty("title").GetString());

        // Second call is idempotent.
        var second = ToElement(await harness.Conversations.EnsureTopicFromMessageAsync(dmId, rootMsgId, null));
        Assert.False(second.GetProperty("created").GetBoolean());
        Assert.Equal(topicId, second.GetProperty("topic").GetProperty("id").GetGuid());

        // Sidebar ListAll excludes topics by default; ListTopics returns them.
        var sidebar = ToElement(await harness.Conversations.ListAllAsync(null, null, null, 50));
        Assert.DoesNotContain(sidebar.EnumerateArray(), x => x.GetProperty("id").GetGuid() == topicId);

        var topicList = ToElement(await harness.Conversations.ListTopicsAsync(dmId, 50));
        Assert.Single(topicList.EnumerateArray());
        Assert.Equal(topicId, topicList[0].GetProperty("id").GetGuid());

        // Post a message inside the topic (DM topic auto-addresses Nova) and execute the run.
        var topicPost = ToElement(await harness.Conversations.PostMessageAsync(
            topicId,
            new CompanionMessagePostRequest(Body: "Can you inspect refresh token expiry?"),
            null));
        var runIds = topicPost.GetProperty("runs").EnumerateArray().Select(r => r.GetProperty("id").GetGuid()).ToList();
        Assert.Single(runIds);
        Assert.Equal(topicId, topicPost.GetProperty("runs")[0].GetProperty("conversation_id").GetGuid());

        harness.ChatClients.NextReply = "Checked: refresh tokens expire after 14 days.";
        await harness.Runtime.ExecuteAsync(runIds[0], CancellationToken.None);

        // Parent root message now exposes aggregated topic metadata.
        var parentMessages = ToElement(await harness.Conversations.ListMessagesAsync(dmId, null, 50));
        var rootProjection = parentMessages.EnumerateArray().Single(m => m.GetProperty("id").GetGuid() == rootMsgId);
        Assert.Equal(topicId, rootProjection.GetProperty("topic_id").GetGuid());
        Assert.Equal("Auth Refresh", rootProjection.GetProperty("topic_title").GetString());
        Assert.Equal(2, rootProjection.GetProperty("reply_count").GetInt32());
        Assert.Equal("Checked: refresh tokens expire after 14 days.", rootProjection.GetProperty("last_reply_preview").GetString());
        Assert.NotEqual(JsonValueKind.Null, rootProjection.GetProperty("last_reply_at").ValueKind);

        var participants = rootProjection.GetProperty("participant_companions").EnumerateArray().ToList();
        Assert.Single(participants);
        Assert.Equal(nova.Id, participants[0].GetProperty("companion_id").GetGuid());
        Assert.Equal("Nova", participants[0].GetProperty("name").GetString());
        Assert.Equal("vector:fox:amber", participants[0].GetProperty("avatar").GetString());

        // SSE stream emitted companion.topic_updated with refreshed reply_count=2.
        Assert.Contains(harness.Broker.TopicUpdates, u =>
            u.ParentConversationId == dmId
            && u.RootMessageId == rootMsgId
            && u.TopicId == topicId
            && u.ReplyCount == 2
            && u.LastReplyPreview == "Checked: refresh tokens expire after 14 days.");
    }

    [Fact]
    public async Task FlowB_StartTopic_CreatesRootMessageAndExecutesRunStrictlyInsideTopic()
    {
        await using var harness = await TestHarness.CreateAsync();
        var nova = await harness.CreateCompanionAsync("Nova");
        var dm = ToElement(await harness.Conversations.EnsurePrivateAsync(nova.Id));
        var dmId = dm.GetProperty("id").GetGuid();

        var started = ToElement(await harness.Conversations.StartTopicAsync(
            dmId,
            new CompanionTopicStartRequest(Title: "OAuth Callback Debug", Body: "Investigate 401 on OAuth callback"),
            headerIdempotencyKey: "start-topic-idem-1"));

        Assert.False(started.GetProperty("duplicate").GetBoolean());
        var topicId = started.GetProperty("topic").GetProperty("id").GetGuid();
        var rootMsgId = started.GetProperty("root_message").GetProperty("id").GetGuid();
        Assert.Equal(dmId, started.GetProperty("root_message").GetProperty("conversation_id").GetGuid());
        Assert.Equal(topicId, started.GetProperty("root_message").GetProperty("topic_id").GetGuid());
        Assert.Equal("OAuth Callback Debug", started.GetProperty("root_message").GetProperty("topic_title").GetString());

        var runs = started.GetProperty("runs").EnumerateArray().ToList();
        Assert.Single(runs);
        var runId = runs[0].GetProperty("id").GetGuid();
        Assert.Equal(topicId, runs[0].GetProperty("conversation_id").GetGuid());

        // Replay with same Idempotency-Key returns duplicate without creating another topic.
        var replayed = ToElement(await harness.Conversations.StartTopicAsync(
            dmId,
            new CompanionTopicStartRequest(Title: "OAuth Callback Debug", Body: "Investigate 401 on OAuth callback"),
            headerIdempotencyKey: "start-topic-idem-1"));
        Assert.True(replayed.GetProperty("duplicate").GetBoolean());
        Assert.Equal(topicId, replayed.GetProperty("topic").GetProperty("id").GetGuid());

        // Execute the topic run; verify reply lands inside the topic (NOT parent) and root message updates.
        harness.ChatClients.NextReply = "Found missing state parameter validation.";
        await harness.Runtime.ExecuteAsync(runId, CancellationToken.None);

        var parentMsgs = ToElement(await harness.Conversations.ListMessagesAsync(dmId, null, 50)).EnumerateArray().ToList();
        Assert.Single(parentMsgs);
        Assert.Equal(1, parentMsgs[0].GetProperty("reply_count").GetInt32());
        Assert.Equal("Found missing state parameter validation.", parentMsgs[0].GetProperty("last_reply_preview").GetString());

        var topicMsgs = ToElement(await harness.Conversations.ListMessagesAsync(topicId, null, 50)).EnumerateArray().ToList();
        Assert.Single(topicMsgs);
        Assert.Equal("companion", topicMsgs[0].GetProperty("author_kind").GetString());
        Assert.Equal("Found missing state parameter validation.", topicMsgs[0].GetProperty("body").GetString());
    }

    [Fact]
    public async Task StrictContextIsolation_ParallelTopicsAndParentNeverBleedIntoEachOthersLlmPrompt()
    {
        await using var harness = await TestHarness.CreateAsync();
        var nova = await harness.CreateCompanionAsync("Nova");
        var atlas = await harness.CreateCompanionAsync("Atlas");
        var group = ToElement(await harness.Conversations.CreateGroupAsync("Core Team", [nova.Id, atlas.Id]));
        var groupId = group.GetProperty("id").GetGuid();

        // 1. Unrelated parent main-stream message.
        var parentOnly = ToElement(await harness.Conversations.PostMessageAsync(
            groupId,
            new CompanionMessagePostRequest(Body: "PARENT_ONLY_SECRET_999 @Nova"),
            null));
        var parentRunId = parentOnly.GetProperty("runs")[0].GetProperty("id").GetGuid();

        // 2. Topic A anchored to root A.
        var rootA = ToElement(await harness.Conversations.PostMessageAsync(
            groupId,
            new CompanionMessagePostRequest(Body: "ROOT_A_ALPHA"),
            null));
        var rootAId = rootA.GetProperty("message").GetProperty("id").GetGuid();
        var topicA = ToElement(await harness.Conversations.EnsureTopicFromMessageAsync(groupId, rootAId, "Topic Alpha"));
        var topicAId = topicA.GetProperty("topic").GetProperty("id").GetGuid();
        var postA = ToElement(await harness.Conversations.PostMessageAsync(
            topicAId,
            new CompanionMessagePostRequest(Body: "@Nova analyze TOPIC_A_SECRET_111"),
            null));
        var runAId = postA.GetProperty("runs")[0].GetProperty("id").GetGuid();

        // 3. Topic B anchored to root B.
        var rootB = ToElement(await harness.Conversations.PostMessageAsync(
            groupId,
            new CompanionMessagePostRequest(Body: "ROOT_B_BETA"),
            null));
        var rootBId = rootB.GetProperty("message").GetProperty("id").GetGuid();
        var topicB = ToElement(await harness.Conversations.EnsureTopicFromMessageAsync(groupId, rootBId, "Topic Beta"));
        var topicBId = topicB.GetProperty("topic").GetProperty("id").GetGuid();
        var postB = ToElement(await harness.Conversations.PostMessageAsync(
            topicBId,
            new CompanionMessagePostRequest(Body: "@Nova analyze TOPIC_B_SECRET_222"),
            null));
        var runBId = postB.GetProperty("runs")[0].GetProperty("id").GetGuid();

        // Execute Topic A run and inspect exact LLM prompt transcript.
        harness.ChatClients.CapturedTranscripts.Clear();
        harness.ChatClients.NextReply = "Reply for Topic A";
        await harness.Runtime.ExecuteAsync(runAId, CancellationToken.None);
        var transcriptA = string.Join("\n", harness.ChatClients.CapturedTranscripts[^1].Select(m => m.Text));
        Assert.Contains("ROOT_A_ALPHA", transcriptA);
        Assert.Contains("TOPIC_A_SECRET_111", transcriptA);
        Assert.DoesNotContain("PARENT_ONLY_SECRET_999", transcriptA);
        Assert.DoesNotContain("ROOT_B_BETA", transcriptA);
        Assert.DoesNotContain("TOPIC_B_SECRET_222", transcriptA);

        // Execute Topic B run and inspect exact LLM prompt transcript.
        harness.ChatClients.NextReply = "Reply for Topic B";
        await harness.Runtime.ExecuteAsync(runBId, CancellationToken.None);
        var transcriptB = string.Join("\n", harness.ChatClients.CapturedTranscripts[^1].Select(m => m.Text));
        Assert.Contains("ROOT_B_BETA", transcriptB);
        Assert.Contains("TOPIC_B_SECRET_222", transcriptB);
        Assert.DoesNotContain("PARENT_ONLY_SECRET_999", transcriptB);
        Assert.DoesNotContain("ROOT_A_ALPHA", transcriptB);
        Assert.DoesNotContain("TOPIC_A_SECRET_111", transcriptB);

        // Execute Parent run and verify topic-internal secrets never leak back into parent prompt.
        harness.ChatClients.NextReply = "Reply in Parent";
        await harness.Runtime.ExecuteAsync(parentRunId, CancellationToken.None);
        var transcriptParent = string.Join("\n", harness.ChatClients.CapturedTranscripts[^1].Select(m => m.Text));
        Assert.Contains("PARENT_ONLY_SECRET_999", transcriptParent);
        Assert.DoesNotContain("TOPIC_A_SECRET_111", transcriptParent);
        Assert.DoesNotContain("TOPIC_B_SECRET_222", transcriptParent);
        Assert.DoesNotContain("Reply for Topic A", transcriptParent);
        Assert.DoesNotContain("Reply for Topic B", transcriptParent);
    }

    [Fact]
    public async Task FlowC_AlsoSendToMain_MirrorsMessageIntoParentWithoutTriggeringParentRuns()
    {
        await using var harness = await TestHarness.CreateAsync();
        var nova = await harness.CreateCompanionAsync("Nova");
        var dm = ToElement(await harness.Conversations.EnsurePrivateAsync(nova.Id));
        var dmId = dm.GetProperty("id").GetGuid();

        var rootPost = ToElement(await harness.Conversations.PostMessageAsync(
            dmId,
            new CompanionMessagePostRequest(Body: "Deployment checklist"),
            null));
        var rootMsgId = rootPost.GetProperty("message").GetProperty("id").GetGuid();
        var ensured = ToElement(await harness.Conversations.EnsureTopicFromMessageAsync(dmId, rootMsgId, "Release v2"));
        var topicId = ensured.GetProperty("topic").GetProperty("id").GetGuid();

        var sent = ToElement(await harness.Conversations.PostMessageAsync(
            topicId,
            new CompanionMessagePostRequest(Body: "Production migration approved!", AlsoSendToMain: true),
            null));

        var topicMsg = sent.GetProperty("message");
        var mirrored = sent.GetProperty("mirrored_message");
        Assert.True(topicMsg.GetProperty("also_sent_to_main").GetBoolean());
        Assert.Equal(mirrored.GetProperty("id").GetGuid(), topicMsg.GetProperty("mirrored_parent_message_id").GetGuid());
        Assert.Equal(dmId, mirrored.GetProperty("conversation_id").GetGuid());
        Assert.Equal(topicId, mirrored.GetProperty("source_topic_id").GetGuid());
        Assert.Equal("Release v2", mirrored.GetProperty("source_topic_title").GetString());
        Assert.Equal(topicMsg.GetProperty("id").GetGuid(), mirrored.GetProperty("source_topic_message_id").GetGuid());

        // Runs belong strictly to the topic (no duplicate run on parent!).
        var runs = sent.GetProperty("runs").EnumerateArray().ToList();
        Assert.Single(runs);
        Assert.Equal(topicId, runs[0].GetProperty("conversation_id").GetGuid());

        await using var db = await harness.DbFactory.CreateDbContextAsync();
        var parentRunsAfterMirror = await db.Runs.AsNoTracking()
            .Where(r => r.ConversationId == dmId && r.TriggerMessageId == mirrored.GetProperty("id").GetGuid())
            .CountAsync();
        Assert.Equal(0, parentRunsAfterMirror);

        // Parent message list includes the mirrored message with source_topic metadata.
        var parentMsgs = ToElement(await harness.Conversations.ListMessagesAsync(dmId, null, 50)).EnumerateArray().ToList();
        var mirroredInList = parentMsgs.Single(m => m.GetProperty("id").GetGuid() == mirrored.GetProperty("id").GetGuid());
        Assert.Equal(topicId, mirroredInList.GetProperty("source_topic_id").GetGuid());
        Assert.Equal("Release v2", mirroredInList.GetProperty("source_topic_title").GetString());
    }

    [Fact]
    public async Task WorkSessionBackflow_InsideTopic_AttributesSseAndWakeRunToTopicAndRefreshesParentSummary()
    {
        await using var harness = await TestHarness.CreateAsync();
        var nova = await harness.CreateCompanionAsync("Nova");
        var dm = ToElement(await harness.Conversations.EnsurePrivateAsync(nova.Id));
        var dmId = dm.GetProperty("id").GetGuid();

        var started = ToElement(await harness.Conversations.StartTopicAsync(
            dmId,
            new CompanionTopicStartRequest(Title: "Build Fix", Body: "Dispatch engineering session to fix tests"),
            null));
        var topicId = started.GetProperty("topic").GetProperty("id").GetGuid();
        var rootMsgId = started.GetProperty("root_message").GetProperty("id").GetGuid();

        var workSessionId = Guid.NewGuid();
        var workRunId = Guid.NewGuid();
        var approvalId = Guid.NewGuid();

        harness.Backflow.TrackCommandedSession(harness.TenantId, nova.Id, topicId, workSessionId, workRunId);
        await harness.Backflow.NotifySessionTransitionAsync(new CompanionSessionBackflowEvent(
            TenantId: harness.TenantId,
            WorkspaceId: Guid.NewGuid(),
            ProjectId: Guid.NewGuid(),
            SessionId: workSessionId,
            SessionTitle: "Fix unit tests",
            RunId: workRunId,
            Status: "awaiting_approval",
            ModeName: "Team",
            Summary: "Needs approval to run dotnet test",
            PlanSummary: "1/2",
            PendingApprovals:
            [
                new CompanionPendingApprovalItem(approvalId, "shell", "Run dotnet test", "high", DateTimeOffset.UtcNow)
            ]));

        // Verify companion.work_session SSE frame is attributed to topicId with parent/root pointers.
        var wsEvent = Assert.Single(harness.Broker.WorkSessionEvents);
        Assert.Equal(topicId, wsEvent.ConversationId);
        var wsPayload = ToElement(wsEvent.Payload);
        Assert.Equal(topicId, wsPayload.GetProperty("conversation_id").GetGuid());
        Assert.Equal(dmId, wsPayload.GetProperty("parent_conversation_id").GetGuid());
        Assert.Equal(rootMsgId, wsPayload.GetProperty("root_message_id").GetGuid());
        Assert.Equal(approvalId, wsPayload.GetProperty("pending_approvals")[0].GetProperty("approval_id").GetGuid());

        // Verify the backflow wake created a run inside topicId (not parent) and completing it updates parent summary.
        await using var db = await harness.DbFactory.CreateDbContextAsync();
        var wakeRun = await db.Runs.AsNoTracking()
            .Where(r => r.ConversationId == topicId && r.ThreadKey == $"work-session:{workSessionId:N}")
            .SingleAsync();
        harness.ChatClients.NextReply = "Please approve `dotnet test` in the card above.";
        await harness.Runtime.ExecuteAsync(wakeRun.Id, CancellationToken.None);

        var parentMsgs = ToElement(await harness.Conversations.ListMessagesAsync(dmId, null, 50)).EnumerateArray().ToList();
        var root = parentMsgs.Single(m => m.GetProperty("id").GetGuid() == rootMsgId);
        Assert.Equal(1, root.GetProperty("reply_count").GetInt32());
        Assert.Equal("Please approve `dotnet test` in the card above.", root.GetProperty("last_reply_preview").GetString());
    }

    private static JsonElement ToElement(object value) =>
        JsonSerializer.SerializeToElement(value, SnakeCase);

    private static async Task<string[]> ColumnsAsync(CompanionDbContext db, string table) =>
        (await db.Database.SqlQuery<string>($"SELECT name AS \"Value\" FROM pragma_table_info({table})").ToListAsync()).ToArray();

    private sealed class TestHarness : IAsyncDisposable
    {
        private readonly string _dbPath;
        public Guid TenantId { get; } = Guid.NewGuid();
        public IDbContextFactory<CompanionDbContext> DbFactory { get; }
        public RecordingStreamBroker Broker { get; } = new();
        public ScriptedChatClientFactory ChatClients { get; } = new();
        public CompanionRuntime Runtime { get; }
        public CompanionChannelService Channel { get; }
        public CompanionConversationService Conversations { get; }
        public CompanionSessionBackflowService Backflow { get; }

        private TestHarness(string dbPath)
        {
            _dbPath = dbPath;
            var options = new DbContextOptionsBuilder<CompanionDbContext>()
                .UseSqlite($"Data Source={dbPath}")
                .Options;
            DbFactory = new SimpleDbContextFactory(options);
            var tenantAccessor = new FixedTenantAccessor(TenantId);

            var services = new SimpleServiceProvider();
            Runtime = new CompanionRuntime(
                DbFactory,
                ChatClients,
                NullLogger<CompanionRuntime>.Instance,
                options: new CompanionRunOptions { DrainEnabled = false },
                streamBroker: Broker,
                services: services);
            Channel = new CompanionChannelService(DbFactory, Runtime, Broker);
            Conversations = new CompanionConversationService(DbFactory, tenantAccessor, Runtime, Channel, Broker);
            services.Register<ICompanionChannel>(Channel);
            Backflow = new CompanionSessionBackflowService(
                DbFactory,
                Broker,
                services,
                NullLogger<CompanionSessionBackflowService>.Instance);
        }

        public static async Task<TestHarness> CreateAsync()
        {
            var dbPath = Path.Combine(Path.GetTempPath(), $"tinadec-companion-topics-{Guid.NewGuid():N}.db");
            var harness = new TestHarness(dbPath);
            await using var db = await harness.DbFactory.CreateDbContextAsync();
            await DbContextSchemaBootstrapper.EnsureTablesAsync(db);
            return harness;
        }

        public async Task<CompanionAgentRecord> CreateCompanionAsync(string name, string? avatar = null)
        {
            await using var db = await DbFactory.CreateDbContextAsync();
            var now = DateTimeOffset.UtcNow;
            var row = new CompanionAgentRecord
            {
                Id = Guid.NewGuid(),
                TenantId = TenantId,
                Name = name,
                AvatarKey = avatar,
                PersonaDocument = $"You are {name}.",
                Status = "active",
                Role = "autonomous",
                Revision = 1,
                CreatedAt = now,
                UpdatedAt = now
            };
            db.Companions.Add(row);
            await db.SaveChangesAsync();
            return row;
        }

        public ValueTask DisposeAsync()
        {
            Runtime.Dispose();
            SqliteConnection.ClearAllPools();
            if (File.Exists(_dbPath)) File.Delete(_dbPath);
            return ValueTask.CompletedTask;
        }
    }

    private sealed class SimpleDbContextFactory(DbContextOptions<CompanionDbContext> options)
        : IDbContextFactory<CompanionDbContext>
    {
        public CompanionDbContext CreateDbContext() => new(options);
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

    private sealed record RecordedTopicUpdate(
        Guid ParentConversationId,
        Guid RootMessageId,
        Guid TopicId,
        string? TopicTitle,
        int ReplyCount,
        string? LastReplyPreview);

    private sealed record RecordedWorkSessionEvent(
        Guid? CompanionId,
        Guid? ConversationId,
        object Payload);

    private sealed class RecordingStreamBroker : ICompanionStreamBroker
    {
        public List<RecordedTopicUpdate> TopicUpdates { get; } = [];
        public List<RecordedWorkSessionEvent> WorkSessionEvents { get; } = [];

        public void PublishDelta(Guid tenantId, Guid runId, Guid companionId, Guid conversationId, string delta, int seq) { }
        public void PublishToolCall(Guid tenantId, Guid runId, Guid companionId, Guid conversationId, string callId, string toolName, string status, string? argumentsPreview = null, string? resultPreview = null) { }
        public void PublishProposal(Guid tenantId, Guid companionId, Guid? conversationId, string kind, Guid proposalId, string action, string status, string summary, object? payload = null) { }
        public void PublishStageCue(Guid tenantId, Guid companionId, Guid? conversationId, Guid? runId, string emotion, bool speaking, double intensity = 0.6, string? gesture = null) { }
        public void PublishWorkSession(Guid tenantId, Guid? companionId, Guid? conversationId, object payload) =>
            WorkSessionEvents.Add(new RecordedWorkSessionEvent(companionId, conversationId, payload));
        public void PublishTopicUpdated(Guid tenantId, Guid parentConversationId, Guid rootMessageId, Guid topicId, string? topicTitle, int replyCount, IReadOnlyList<object> participantCompanions, string? lastReplyPreview, DateTimeOffset? lastReplyAt, Guid? mirroredMessageId = null) =>
            TopicUpdates.Add(new RecordedTopicUpdate(parentConversationId, rootMessageId, topicId, topicTitle, replyCount, lastReplyPreview));
        public void NotifyActivityCommitted(Guid tenantId) { }
        public ICompanionStreamSubscription Subscribe(Guid tenantId) => throw new NotSupportedException();
    }

    private sealed class ScriptedChatClientFactory : IAgentChatClientFactory
    {
        public string NextReply { get; set; } = "ok";
        public List<IReadOnlyList<ChatMessage>> CapturedTranscripts { get; } = [];

        public Task<ChatResolution> ResolveChatAsync(string purpose, CancellationToken cancellationToken = default) =>
            Task.FromResult(new ChatResolution { IsAvailable = true, Model = "mock-model" });

        public Task<ChatResolution> ResolveModelChatAsync(Guid providerInstanceId, string? modelName, CancellationToken cancellationToken = default) =>
            Task.FromResult(new ChatResolution { IsAvailable = true, Model = modelName ?? "mock-model" });

        public Task<IChatClient> CreateAsync(ChatResolution resolution, CancellationToken cancellationToken = default) =>
            Task.FromResult<IChatClient>(new ScriptedChatClient(this));
    }

    private sealed class ScriptedChatClient(ScriptedChatClientFactory owner) : IChatClient
    {
        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default)
        {
            owner.CapturedTranscripts.Add(messages.ToList());
            return Task.FromResult(new ChatResponse([new ChatMessage(ChatRole.Assistant, owner.NextReply)]));
        }

        public async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(
            IEnumerable<ChatMessage> messages,
            ChatOptions? options = null,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            owner.CapturedTranscripts.Add(messages.ToList());
            await Task.Yield();
            yield return new ChatResponseUpdate(ChatRole.Assistant, owner.NextReply);
        }

        public object? GetService(Type serviceType, object? serviceKey = null) => null;
        public void Dispose() { }
    }
}
