using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.AI;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Contracts.Events;
using TinadecCore.DmaEA;
using TinadecCore.Persistence;
using TinadecCore.Runtime;
using TinadecCore.TinaChat;
using Xunit;

namespace TinadecCore.Api.Tests;

public sealed class TinaChatPerformanceAndFusionTests
{
    [Fact]
    public async Task WakeService_EventDrivenInstantWake_ProcessesMessageInUnder250ms()
    {
        await using var harness = await TestHarness.CreateAsync(wakeIntervalSeconds: 30, wakeBatchSize: 5);
        var (human, alice, _, conversation) = await harness.CreateGroupWithInterpretersAsync();

        var processed = new TaskCompletionSource<TinaChatInterpretationInput>(TaskCreationOptions.RunContinuationsAsynchronously);
        harness.Interpreter.OnInterpret = input =>
        {
            processed.TrySetResult(input);
            return DefaultIntent("Handled instantly");
        };

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        // Warm up EF Core query plans so the latency assertion measures signal wakeups rather than one-time JIT.
        await harness.WakeService.RunPassAsync(5, cts.Token);
        await harness.WakeService.StartAsync(cts.Token);
        try
        {
            // Give the background loop a brief moment to enter the signal wait state.
            await Task.Delay(30, cts.Token);

            await harness.Chat.SendAsync(conversation.Id, new TinaChatSendMessageRequest(
                human.Id, $"@{alice.Handle} urgent check", "instant-wake-1"), cts.Token);
            var sw = Stopwatch.StartNew();

            var input = await processed.Task.WaitAsync(TimeSpan.FromMilliseconds(1500), cts.Token);
            sw.Stop();

            Assert.Equal(alice.DisplayName, input.AuthorName);
            Assert.True(sw.ElapsedMilliseconds < 250,
                $"Expected event-driven instant wake under 250ms (fallback interval is 30s), got {sw.ElapsedMilliseconds}ms.");
        }
        finally
        {
            await cts.CancelAsync();
            await harness.WakeService.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task WakeService_MultiBatchDrain_DrainsBacklogImmediatelyWhenHandledMeetsBatchSize()
    {
        var signal = new TinaChatWakeSignal();
        var remaining = 7;
        var batchCalls = new ConcurrentQueue<int>();
        var allDrained = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

        var services = new ServiceCollection();
        services.AddSingleton<ITinaChatWakeSignal>(signal);
        services.AddSingleton<ITinaChatWakeProcessor>(new CountingWakeProcessor((max, _) =>
        {
            var take = Math.Min(max, Interlocked.CompareExchange(ref remaining, 0, 0));
            if (take > 0)
            {
                Interlocked.Add(ref remaining, -take);
                batchCalls.Enqueue(take);
                if (Volatile.Read(ref remaining) == 0)
                    allDrained.TrySetResult(true);
            }
            return Task.FromResult(take);
        }));

        await using var sp = services.BuildServiceProvider();
        var options = Options.Create(new TinaChatWakeOptions
        {
            WakeDrainEnabled = true,
            WakeIntervalSeconds = 30, // Huge fallback interval proves no blind sleep occurs between batches.
            WakeBatchSize = 3,
        });
        var wakeService = new TinaChatWakeService(sp, NullLogger<TinaChatWakeService>.Instance, options, signal);

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var sw = Stopwatch.StartNew();
        await wakeService.StartAsync(cts.Token);
        try
        {
            await allDrained.Task.WaitAsync(TimeSpan.FromMilliseconds(1500), cts.Token);
            sw.Stop();

            Assert.Equal(new[] { 3, 3, 1 }, batchCalls.ToArray());
            Assert.True(sw.ElapsedMilliseconds < 500,
                $"Expected 3 consecutive batches (3+3+1) to drain without waiting 30s fallback, got {sw.ElapsedMilliseconds}ms.");
        }
        finally
        {
            await cts.CancelAsync();
            await wakeService.StopAsync(CancellationToken.None);
        }
    }

    [Theory]
    [InlineData(RunStatus.Completed, "completed")]
    [InlineData(RunStatus.Failed, "failed")]
    [InlineData(RunStatus.Cancelled, "cancelled")]
    public async Task WakeService_EventDrivenOutcomeCollection_PostsImmediatelyOnRunTerminalEvent(
        RunStatus terminalStatus,
        string expectedStatus)
    {
        var signal = new TinaChatWakeSignal();
        var lifecycle = new FakeTerminalLifecycleManager();
        var runId = Guid.NewGuid();
        var executionId = Guid.NewGuid();
        lifecycle.SetState(runId, RunStatus.Executing, summary: null, errorCategory: null);

        var recorded = new TaskCompletionSource<TinaChatRunOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        var executionResults = new FakeExecutionResults(
            new TinaChatOpenExecution(executionId, Guid.NewGuid(), Guid.NewGuid(), runId),
            outcome => recorded.TrySetResult(outcome));

        var services = new ServiceCollection();
        services.AddSingleton<ITinaChatWakeSignal>(signal);
        services.AddSingleton<ILifecycleManager>(lifecycle);
        services.AddSingleton<IRunTerminalPublicationSource>(lifecycle);
        services.AddSingleton<ITinaChatExecutionResults>(executionResults);

        await using var sp = services.BuildServiceProvider();
        var options = Options.Create(new TinaChatWakeOptions
        {
            WakeDrainEnabled = true,
            WakeIntervalSeconds = 30, // Huge fallback interval proves event-driven outcome wake.
            WakeBatchSize = 5,
        });
        var wakeService = new TinaChatWakeService(sp, NullLogger<TinaChatWakeService>.Instance, options, signal);

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await wakeService.StartAsync(cts.Token);
        try
        {
            // Initial pass sees RunStatus.Executing and enters wait state.
            await Task.Delay(30, cts.Token);
            Assert.False(recorded.Task.IsCompleted);

            var sw = Stopwatch.StartNew();
            lifecycle.TransitionToTerminal(runId, terminalStatus, "Done summary", terminalStatus == RunStatus.Failed ? "tool_error" : null);

            var outcome = await recorded.Task.WaitAsync(TimeSpan.FromMilliseconds(1500), cts.Token);
            sw.Stop();

            Assert.Equal(expectedStatus, outcome.Status);
            Assert.Equal("Done summary", outcome.Summary);
            Assert.True(sw.ElapsedMilliseconds < 250,
                $"Expected event-driven outcome collection under 250ms (fallback is 30s), got {sw.ElapsedMilliseconds}ms.");
        }
        finally
        {
            await cts.CancelAsync();
            await wakeService.StopAsync(CancellationToken.None);
        }
    }

    [Fact]
    public async Task ExplicitHandleFastPath_EnqueuesOnlyTargetedWakeWithZeroLlmClassifierCalls()
    {
        await using var harness = await TestHarness.CreateAsync(wakeIntervalSeconds: 30, wakeBatchSize: 5);
        var (human, alice, bob, conversation) = await harness.CreateGroupWithInterpretersAsync();

        // 1. Explicit @handle in content targets ONLY @alice (and email user@bob.com must NOT falsely target @bob).
        var msg1 = await harness.Chat.SendAsync(conversation.Id, new TinaChatSendMessageRequest(
            human.Id, $"Hey @{alice.Handle}, please check logs and email user@{bob.Handle}.com if needed.", "mention-fastpath-1"));

        Assert.Equal(0, harness.Interpreter.CallCount);
        await using (var db = await harness.DbFactory.CreateDbContextAsync())
        {
            var wakes = await db.Wakes.AsNoTracking()
                .Where(x => x.ConversationId == conversation.Id && x.Status == "pending")
                .ToArrayAsync();
            var single = Assert.Single(wakes);
            Assert.Equal(alice.Id, single.ParticipantId);
            Assert.Contains(msg1.Id.ToString(), single.SourceMessageIdsJson, StringComparison.OrdinalIgnoreCase);
        }

        // 2. Explicit MentionParticipantIds targets ONLY @bob with zero LLM calls.
        var msg2 = await harness.Chat.SendAsync(conversation.Id, new TinaChatSendMessageRequest(
            human.Id, "Please take over deployment.", "mention-fastpath-2",
            MentionParticipantIds: [bob.Id]));

        Assert.Equal(0, harness.Interpreter.CallCount);
        await using (var db = await harness.DbFactory.CreateDbContextAsync())
        {
            var bobWake = await db.Wakes.AsNoTracking()
                .SingleAsync(x => x.ConversationId == conversation.Id && x.ParticipantId == bob.Id && x.Status == "pending");
            Assert.Contains(msg2.Id.ToString(), bobWake.SourceMessageIdsJson, StringComparison.OrdinalIgnoreCase);
            // Alice's pending wake must NOT have absorbed msg2 because msg2 explicitly targeted bob.
            var aliceWake = await db.Wakes.AsNoTracking()
                .SingleAsync(x => x.ConversationId == conversation.Id && x.ParticipantId == alice.Id && x.Status == "pending");
            Assert.DoesNotContain(msg2.Id.ToString(), aliceWake.SourceMessageIdsJson, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task WakeParallelism_BoundsConcurrentExecution()
    {
        await using var harness = await TestHarness.CreateAsync(wakeIntervalSeconds: 30, wakeBatchSize: 10, wakeParallelism: 2);
        var human = await harness.Chat.RegisterAsync(new TinaChatRegisterParticipantRequest("human-p", "Human", "human"));
        var conversations = new List<TinaChatConversationDto>();
        for (var i = 0; i < 6; i++)
        {
            var agent = await harness.Chat.RegisterAsync(new TinaChatRegisterParticipantRequest(
                $"worker-{i}", $"Worker {i}", "agent", ReceiveHumanMessages: true, CanInterpretIntent: true));
            var conv = await harness.Chat.CreateConversationAsync(new TinaChatCreateConversationRequest(
                human.Id, $"Parallel Room {i}", [agent.Id], "direct"));
            conv = await harness.Chat.ChangeMemberAsync(conv.Id, new TinaChatMemberRequest(agent.Id, agent.Id, "accept", conv.Revision));
            conversations.Add(conv);
        }

        var inFlight = 0;
        var maxInFlight = 0;
        harness.Interpreter.OnInterpretAsync = async (_, ct) =>
        {
            var current = Interlocked.Increment(ref inFlight);
            while (true)
            {
                var snapshot = Volatile.Read(ref maxInFlight);
                if (current <= snapshot || Interlocked.CompareExchange(ref maxInFlight, current, snapshot) == snapshot)
                    break;
            }
            await Task.Delay(40, ct);
            Interlocked.Decrement(ref inFlight);
            return DefaultIntent("Bounded turn");
        };

        for (var i = 0; i < conversations.Count; i++)
        {
            await harness.Chat.SendAsync(conversations[i].Id, new TinaChatSendMessageRequest(human.Id, $"Task {i}", $"parallel-{i}"));
        }
        var handled = await harness.Chat.ProcessPendingWakesAsync(10);

        Assert.Equal(6, handled);
        Assert.InRange(maxInFlight, 1, 2);
    }

    [Fact]
    public async Task DenvFusionMetadata_PersistsAcrossDtosAndPreservesIdempotency()
    {
        await using var harness = await TestHarness.CreateAsync(wakeIntervalSeconds: 30, wakeBatchSize: 5);

        var human = await harness.Chat.RegisterAsync(new TinaChatRegisterParticipantRequest(
            "denv-user", "Denv User", "human", ExternalParticipantRef: "denv:user:u-100"));
        var agent = await harness.Chat.RegisterAsync(new TinaChatRegisterParticipantRequest(
            "denv-bot", "Denv Bot", "agent", ReceiveHumanMessages: true, CanInterpretIntent: false,
            ExternalParticipantRef: "denv:bot:b-200"));

        Assert.Equal("denv:user:u-100", human.ExternalParticipantRef);
        Assert.Equal("denv:bot:b-200", agent.ExternalParticipantRef);
        Assert.Equal("denv:bot:b-200", (await harness.Chat.GetParticipantAsync(agent.Id)).ExternalParticipantRef);

        var conv = await harness.Chat.CreateConversationAsync(new TinaChatCreateConversationRequest(
            human.Id, "Denv Bridge Channel", [agent.Id], "group",
            ClientRequestId: "denv-conv-create-1",
            ExternalChannelRef: "denv:channel:space-xyz",
            ExternalConversationId: "denv:thread:t-999",
            ExternalProvider: "denv",
            ExternalChannelKey: "space-xyz:channel-main",
            ExternalParentChannelKey: "space-xyz"));
        Assert.Equal("denv:channel:space-xyz", conv.ExternalChannelRef);
        Assert.Equal("denv:thread:t-999", conv.ExternalConversationId);
        Assert.Equal("denv", conv.ExternalProvider);
        Assert.Equal("space-xyz:channel-main", conv.ExternalChannelKey);
        Assert.Equal("space-xyz", conv.ExternalParentChannelKey);

        conv = await harness.Chat.ChangeMemberAsync(conv.Id, new TinaChatMemberRequest(agent.Id, agent.Id, "accept", conv.Revision));
        var fetchedConv = await harness.Chat.GetConversationAsync(conv.Id, human.Id);
        Assert.Equal("denv:channel:space-xyz", fetchedConv.ExternalChannelRef);
        Assert.Equal("denv:thread:t-999", fetchedConv.ExternalConversationId);
        Assert.Equal("denv", fetchedConv.ExternalProvider);
        Assert.Equal("space-xyz:channel-main", fetchedConv.ExternalChannelKey);
        Assert.Equal("space-xyz", fetchedConv.ExternalParentChannelKey);

        var sent = await harness.Chat.SendAsync(conv.Id, new TinaChatSendMessageRequest(
            human.Id, "Hello from Denv", "denv-idem-key-1",
            ExternalMessageId: "denv:msg:m-555",
            ExternalProvider: "denv",
            ExternalChannelKey: "space-xyz:channel-main"));
        Assert.Equal("denv:msg:m-555", sent.ExternalMessageId);
        Assert.Equal("denv", sent.ExternalProvider);
        Assert.Equal("space-xyz:channel-main", sent.ExternalChannelKey);

        // Idempotent replay with same ClientMessageId returns the exact same message with ExternalMessageId intact.
        var replayed = await harness.Chat.SendAsync(conv.Id, new TinaChatSendMessageRequest(
            human.Id, "Hello from Denv", "denv-idem-key-1",
            ExternalMessageId: "denv:msg:m-555",
            ExternalProvider: "denv",
            ExternalChannelKey: "space-xyz:channel-main"));
        Assert.Equal(sent.Id, replayed.Id);
        Assert.Equal("denv:msg:m-555", replayed.ExternalMessageId);
        Assert.Equal("denv", replayed.ExternalProvider);
        Assert.Equal("space-xyz:channel-main", replayed.ExternalChannelKey);

        var page = await harness.Chat.ReadMessagesAsync(conv.Id, agent.Id);
        var read = Assert.Single(page.Items);
        Assert.Equal("denv:msg:m-555", read.ExternalMessageId);
        Assert.Equal("denv", read.ExternalProvider);
        Assert.Equal("space-xyz:channel-main", read.ExternalChannelKey);

        var inbox = await harness.Chat.ReadInboxAsync(agent.Id);
        var inboxItem = Assert.Single(inbox.Items);
        Assert.Equal("denv:msg:m-555", inboxItem.Message.ExternalMessageId);
        Assert.Equal("denv", inboxItem.Message.ExternalProvider);
        Assert.Equal("space-xyz:channel-main", inboxItem.Message.ExternalChannelKey);
    }

    [Fact]
    public async Task WakeService_RevisionConflictRetry_ReusesCachedLlmInterpretationOnce()
    {
        await using var harness = await TestHarness.CreateAsync(wakeIntervalSeconds: 30, wakeBatchSize: 5);
        var (human, alice, _, conversation) = await harness.CreateGroupWithInterpretersAsync();

        await harness.Chat.SendAsync(conversation.Id, new TinaChatSendMessageRequest(
            human.Id, $"@{alice.Handle} analyze architecture", "rev-conflict-trigger"));

        var bumpedOnce = 0;
        harness.Interpreter.OnInterpretAsync = async (_, ct) =>
        {
            // Simulate a concurrent revision bump between InterpretAsync and SaveIntentAsync,
            // forcing SaveIntentAsync to return 412 tina_chat_revision_conflict on attempt 0.
            if (Interlocked.Exchange(ref bumpedOnce, 1) == 0)
            {
                await harness.Chat.SendAsync(conversation.Id, new TinaChatSendMessageRequest(
                    human.Id, "Concurrent addendum while interpreter is thinking", "rev-conflict-bump"), ct);
            }
            return DefaultIntent("Cached interpretation survives revision conflict");
        };

        var handled = await harness.Chat.ProcessPendingWakesAsync(5);

        Assert.Equal(1, handled);
        // Revision-conflict retry MUST reuse the cached interpretation without re-invoking the LLM.
        Assert.Equal(1, harness.Interpreter.CallCount);

        var intents = await harness.Chat.ListIntentsAsync(conversation.Id, human.Id);
        var intent = Assert.Single(intents);
        Assert.Equal("Cached interpretation survives revision conflict", intent.Content.Goal);
    }

    [Fact]
    public void PostgresBatchClaimSql_UsesForUpdateSkipLockedAndReturning()
    {
        var sql = TinaChatService.BuildPostgresBatchClaimSql();
        Assert.Contains("FOR UPDATE SKIP LOCKED", sql, StringComparison.Ordinal);
        Assert.Contains("RETURNING", sql, StringComparison.Ordinal);
        Assert.Contains("updated_at_unix_ms", sql, StringComparison.Ordinal);
        Assert.Contains("status = 'pending'", sql, StringComparison.Ordinal);
    }

    [Fact]
    public async Task MemberTurnRunner_ExecutesReadOnlyToolsInParallelAndMutatingToolsSequentially()
    {
        var lifecycle = new FakeTerminalLifecycleManager();
        var roundIndex = 0;
        List<AIContent>? observedRound1ToolResults = null;
        var chatClient = new ScriptedChatClient((messages, _) =>
        {
            var currentRound = Interlocked.Increment(ref roundIndex);
            if (currentRound == 1)
            {
                return new ChatResponse(new Microsoft.Extensions.AI.ChatMessage(ChatRole.Assistant,
                [
                    new FunctionCallContent("ro-1", "org_directory", new Dictionary<string, object?>()),
                    new FunctionCallContent("ro-2", "org_read", new Dictionary<string, object?> { ["room"] = "lobby" }),
                    new FunctionCallContent("ro-3", "org_read", new Dictionary<string, object?> { ["room"] = "board" }),
                ]));
            }
            if (currentRound == 2)
            {
                observedRound1ToolResults = messages.Last(m => m.Role == ChatRole.Tool).Contents.ToList();
                return new ChatResponse(new Microsoft.Extensions.AI.ChatMessage(ChatRole.Assistant,
                [
                    new FunctionCallContent("mix-1", "org_read", new Dictionary<string, object?> { ["room"] = "lobby" }),
                    new FunctionCallContent("mix-2", "org_send", new Dictionary<string, object?> { ["content"] = "mutating" }),
                    new FunctionCallContent("mix-3", "org_read", new Dictionary<string, object?> { ["room"] = "board" }),
                ]));
            }
            return new ChatResponse(new Microsoft.Extensions.AI.ChatMessage(ChatRole.Assistant, "All checks complete."));
        });

        var factory = new FixedAgentChatClientFactory(chatClient);
        await using var sp = new ServiceCollection().BuildServiceProvider();
        var runner = new TinaChatMemberTurnRunner(lifecycle, factory, sp);

        // Deterministic concurrency barrier: all 3 round-1 read-only calls must enter simultaneously
        // to release the latch; if executed sequentially, the test would deadlock/timeout.
        var round1Arrivals = 0;
        var round1AllEntered = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var inFlight = 0;
        var maxInFlight = 0;
        var mutatingOverlapDetected = false;
        var mutatingActive = 0;
        var mixLog = new ConcurrentQueue<string>();

        var toolbox = new ScriptedMemberToolbox(async (toolId, _, callKey, ct) =>
        {
            var current = Interlocked.Increment(ref inFlight);
            while (true)
            {
                var snap = Volatile.Read(ref maxInFlight);
                if (current <= snap || Interlocked.CompareExchange(ref maxInFlight, current, snap) == snap) break;
            }
            try
            {
                if (callKey.Contains(":0:ro-", StringComparison.Ordinal))
                {
                    if (Interlocked.Increment(ref round1Arrivals) == 3)
                        round1AllEntered.TrySetResult(true);
                    await round1AllEntered.Task.WaitAsync(TimeSpan.FromSeconds(2), ct);
                    return new TinaChatToolOutcome(true, JsonSerializer.Serialize(new { ok = true, call = callKey }));
                }

                if (toolId == "org_send")
                {
                    Interlocked.Increment(ref mutatingActive);
                    if (Volatile.Read(ref inFlight) > 1) mutatingOverlapDetected = true;
                    mixLog.Enqueue("send-start");
                    await Task.Delay(30, ct);
                    mixLog.Enqueue("send-end");
                    Interlocked.Decrement(ref mutatingActive);
                }
                else
                {
                    if (Volatile.Read(ref mutatingActive) > 0) mutatingOverlapDetected = true;
                    mixLog.Enqueue($"read-{callKey[^5..]}");
                    await Task.Delay(15, ct);
                }
                return new TinaChatToolOutcome(true, JsonSerializer.Serialize(new { ok = true, call = callKey }));
            }
            finally
            {
                Interlocked.Decrement(ref inFlight);
            }
        });

        var turn = new TinaChatMemberTurn(
            Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
            Guid.NewGuid(), "Reviewer", "reviewer", "Check status", RunId: null, TurnKey: "turn-parallel");

        var outcome = await runner.RunAsync(turn, toolbox);

        Assert.Equal("All checks complete.", outcome.FinalText);
        Assert.Equal(3, maxInFlight);
        Assert.False(mutatingOverlapDetected);
        Assert.NotNull(observedRound1ToolResults);
        Assert.Equal(new[] { "ro-1", "ro-2", "ro-3" },
            observedRound1ToolResults!.OfType<FunctionResultContent>().Select(r => r.CallId).ToArray());

        var log = mixLog.ToArray();
        Assert.Equal(new[] { "read-mix-1", "send-start", "send-end", "read-mix-3" }, log);
    }

    private static TinaChatIntentContent DefaultIntent(string goal) =>
        new(goal, ["user request"], [], [], [], [], ["done"]);

    private sealed class TestHarness : IAsyncDisposable
    {
        private readonly string _dbPath;
        private readonly ServiceProvider _sp;

        public IDbContextFactory<TinaChatDbContext> DbFactory { get; }
        public TinaChatService Chat { get; }
        public TinaChatWakeService WakeService { get; }
        public TinaChatWakeSignal Signal { get; }
        public FakeIntentInterpreter Interpreter { get; }

        private TestHarness(
            string dbPath,
            ServiceProvider sp,
            IDbContextFactory<TinaChatDbContext> dbFactory,
            TinaChatService chat,
            TinaChatWakeService wakeService,
            TinaChatWakeSignal signal,
            FakeIntentInterpreter interpreter)
        {
            _dbPath = dbPath;
            _sp = sp;
            DbFactory = dbFactory;
            Chat = chat;
            WakeService = wakeService;
            Signal = signal;
            Interpreter = interpreter;
        }

        public static async Task<TestHarness> CreateAsync(int wakeIntervalSeconds, int wakeBatchSize, int wakeParallelism = 4)
        {
            var dbPath = Path.Combine(Path.GetTempPath(), $"tinadec-tinachat-perf-{Guid.NewGuid():N}.db");
            var options = new DbContextOptionsBuilder<TinaChatDbContext>()
                .UseSqlite($"Data Source={dbPath}")
                .Options;
            await using (var init = new TinaChatDbContext(options))
            {
                await DbContextSchemaBootstrapper.EnsureTablesAsync(init);
            }

            var factory = new SimpleDbContextFactory(options);
            var tenantId = Guid.NewGuid();
            var workspaceId = Guid.NewGuid();
            var principalId = Guid.NewGuid();
            var tenant = new FixedTenantAccessor(new TenantContext(tenantId, workspaceId, principalId, "test"));
            var identity = new AllowAllIdentityBoundary();
            var content = new InMemoryContentStore();
            var interpreter = new FakeIntentInterpreter();
            var observerAuth = new AllowAllObserverAuthority(workspaceId);
            var signal = new TinaChatWakeSignal();
            var wakeOptions = Options.Create(new TinaChatWakeOptions
            {
                WakeDrainEnabled = true,
                WakeIntervalSeconds = wakeIntervalSeconds,
                WakeBatchSize = wakeBatchSize,
                WakeParallelism = wakeParallelism,
            });

            var services = new ServiceCollection();
            services.AddSingleton<ITinaChatWakeSignal>(signal);
            var chat = new TinaChatService(factory, tenant, identity, content, interpreter, observerAuth, null, wakeOptions, signal);
            services.AddSingleton(chat);
            services.AddSingleton<ITinaChatService>(chat);
            services.AddSingleton<ITinaChatWakeProcessor>(chat);
            services.AddSingleton<ITinaChatExecutionResults>(chat);
            var sp = services.BuildServiceProvider();
            var wakeService = new TinaChatWakeService(sp, NullLogger<TinaChatWakeService>.Instance, wakeOptions, signal);

            return new TestHarness(dbPath, sp, factory, chat, wakeService, signal, interpreter);
        }

        public async Task<(TinaChatParticipantDto Human, TinaChatParticipantDto Alice, TinaChatParticipantDto Bob, TinaChatConversationDto Conversation)>
            CreateGroupWithInterpretersAsync()
        {
            var human = await Chat.RegisterAsync(new TinaChatRegisterParticipantRequest("owner", "Owner", "human"));
            var alice = await Chat.RegisterAsync(new TinaChatRegisterParticipantRequest(
                "alice", "Alice", "agent", ReceiveHumanMessages: true, CanInterpretIntent: true));
            var bob = await Chat.RegisterAsync(new TinaChatRegisterParticipantRequest(
                "bob", "Bob", "agent", ReceiveHumanMessages: true, CanInterpretIntent: true));
            var conv = await Chat.CreateConversationAsync(new TinaChatCreateConversationRequest(
                human.Id, "Team Room", [alice.Id, bob.Id], "group"));
            conv = await Chat.ChangeMemberAsync(conv.Id, new TinaChatMemberRequest(alice.Id, alice.Id, "accept", conv.Revision));
            conv = await Chat.ChangeMemberAsync(conv.Id, new TinaChatMemberRequest(bob.Id, bob.Id, "accept", conv.Revision));
            return (human, alice, bob, conv);
        }

        public async ValueTask DisposeAsync()
        {
            await _sp.DisposeAsync();
            SqliteConnection.ClearAllPools();
            if (File.Exists(_dbPath)) File.Delete(_dbPath);
        }
    }

    private sealed class SimpleDbContextFactory(DbContextOptions<TinaChatDbContext> options) : IDbContextFactory<TinaChatDbContext>
    {
        public TinaChatDbContext CreateDbContext() => new(options);
        public Task<TinaChatDbContext> CreateDbContextAsync(CancellationToken cancellationToken = default) => Task.FromResult(new TinaChatDbContext(options));
    }

    private sealed class FixedTenantAccessor(TenantContext context) : ITenantContextAccessor
    {
        public TenantContext Current => context;
    }

    private sealed class AllowAllIdentityBoundary : ITinaChatIdentityBoundary
    {
        public Task<bool> IsWorkspaceMemberAsync(Guid tenantId, Guid workspaceId, Guid principalId, CancellationToken ct) => Task.FromResult(true);
        public Task<bool> IsWorkspaceAdministratorAsync(Guid tenantId, Guid workspaceId, Guid principalId, CancellationToken ct) => Task.FromResult(true);
        public Task<bool> IsAgentDefinitionAvailableAsync(Guid tenantId, Guid workspaceId, Guid definitionId, CancellationToken ct) => Task.FromResult(true);
        public Task<bool> IsCompanionAvailableAsync(Guid tenantId, Guid workspaceId, Guid companionId, CancellationToken ct) => Task.FromResult(true);
    }

    private sealed class AllowAllObserverAuthority(Guid workspaceId) : ITinaChatObserverAuthority
    {
        public Task<TinaChatObserverAccessDto?> ResolveObserverAccessAsync(Guid tenantId, Guid principalId, CancellationToken ct) =>
            Task.FromResult<TinaChatObserverAccessDto?>(new TinaChatObserverAccessDto("tenant", [new TinaChatObserverWorkspaceDto(workspaceId, "Default")]));
    }

    private sealed class InMemoryContentStore : IContentStore
    {
        private readonly ConcurrentDictionary<string, byte[]> _blobs = new();

        public async Task<ContentReference> PutAsync(ContentWriteRequest request, CancellationToken cancellationToken = default)
        {
            using var ms = new MemoryStream();
            await request.Content.CopyToAsync(ms, cancellationToken);
            var bytes = ms.ToArray();
            var key = Guid.NewGuid().ToString("N");
            _blobs[key] = bytes;
            var sha = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
            return new ContentReference(key, sha, bytes.LongLength, request.MediaType);
        }

        public Task<Stream> OpenReadAsync(ContentReference reference, CancellationToken cancellationToken = default)
        {
            var bytes = _blobs.TryGetValue(reference.Value, out var found) ? found : [];
            return Task.FromResult<Stream>(new MemoryStream(bytes, writable: false));
        }

        public Task<bool> ExistsAsync(ContentReference reference, CancellationToken cancellationToken = default) =>
            Task.FromResult(_blobs.ContainsKey(reference.Value));

        public Task DeleteAsync(ContentReference reference, CancellationToken cancellationToken = default)
        {
            _blobs.TryRemove(reference.Value, out _);
            return Task.CompletedTask;
        }
    }

    private sealed class FakeIntentInterpreter : ITinaChatIntentInterpreter
    {
        private int _callCount;
        public int CallCount => Volatile.Read(ref _callCount);
        public Func<TinaChatInterpretationInput, TinaChatIntentContent>? OnInterpret { get; set; }
        public Func<TinaChatInterpretationInput, CancellationToken, Task<TinaChatIntentContent>>? OnInterpretAsync { get; set; }

        public Task<TinaChatIntentContent> InterpretAsync(TinaChatInterpretationInput input, CancellationToken ct)
        {
            Interlocked.Increment(ref _callCount);
            if (OnInterpretAsync is not null) return OnInterpretAsync(input, ct);
            return Task.FromResult(OnInterpret?.Invoke(input) ?? DefaultIntent("interpreted"));
        }
    }

    private sealed class CountingWakeProcessor(Func<int, CancellationToken, Task<int>> handler) : ITinaChatWakeProcessor
    {
        public Task<int> ProcessPendingWakesAsync(int maxWakes, CancellationToken ct = default) => handler(maxWakes, ct);
    }

    private sealed class FakeExecutionResults(TinaChatOpenExecution execution, Action<TinaChatRunOutcome> onRecorded) : ITinaChatExecutionResults
    {
        private int _posted;

        public Task<TinaChatOpenExecution[]> ListOpenExecutionsAsync(int max, CancellationToken ct = default) =>
            Task.FromResult(Volatile.Read(ref _posted) == 0 ? [execution] : Array.Empty<TinaChatOpenExecution>());

        public Task<TinaChatExecutionResultOutcome> RecordResultAsync(Guid executionId, TinaChatRunOutcome outcome, CancellationToken ct = default)
        {
            if (Interlocked.Exchange(ref _posted, 1) != 0)
                return Task.FromResult(TinaChatExecutionResultOutcome.AlreadyPosted);
            onRecorded(outcome);
            return Task.FromResult(TinaChatExecutionResultOutcome.Posted);
        }
    }

    private sealed class FakeTerminalLifecycleManager : ILifecycleManager, IRunTerminalPublicationSource
    {
        private readonly ConcurrentDictionary<Guid, RunState> _runs = new();
        private readonly List<Action<Guid, RunStatus>> _listeners = [];

        public void SetState(Guid runId, RunStatus status, string? summary, string? errorCategory)
        {
            _runs[runId] = new RunState
            {
                RunId = runId.ToString("N"),
                Status = status,
                Summary = summary,
                TerminalErrorCategory = errorCategory
            };
        }

        public void TransitionToTerminal(Guid runId, RunStatus status, string? summary, string? errorCategory)
        {
            SetState(runId, status, summary, errorCategory);
            Action<Guid, RunStatus>[] snapshot;
            lock (_listeners) snapshot = _listeners.ToArray();
            foreach (var listener in snapshot) listener(runId, status);
        }

        public IDisposable SubscribeRunTerminal(Action<Guid, RunStatus> listener)
        {
            lock (_listeners) _listeners.Add(listener);
            return new Sub(_listeners, listener);
        }

        private sealed class Sub(List<Action<Guid, RunStatus>> list, Action<Guid, RunStatus> item) : IDisposable
        {
            public void Dispose() { lock (list) list.Remove(item); }
        }

        public Task<RunState> GetRunStateAsync(string runId, CancellationToken cancellationToken = default)
        {
            var id = Guid.Parse(runId);
            return Task.FromResult(_runs[id]);
        }

        public Task<string> StartRunAsync(string sessionId, string? triggerMessageId = null, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<string> StartRunAsync(RunStartRequest request, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<RunStartResult> StartOrGetRunAsync(RunStartRequest request, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<RunState?> FindRunByTriggerMessageAsync(string sessionId, string triggerMessageId, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task CompleteRunAsync(string runId, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task SetRunStatusAsync(string runId, string status, string? summary = null, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<int> CountActiveRunsAsync(string sessionId, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task AdvanceRunContextRevisionAsync(string runId, long contextRevision, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<long> AppendEventAsync(Guid runId, string eventType, object? payload, string summary, string severity = "info", Guid? taskId = null, Guid? approvalId = null, string? toolId = null, CancellationToken cancellationToken = default, string? idempotencyKey = null) => throw new NotImplementedException();
        public Task<string> StartToolExecutionAsync(ToolExecutionStart start, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task CompleteToolExecutionAsync(string executionId, ToolExecutionCompletion completion, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task FailToolExecutionAsync(string executionId, string errorCategory, string safeMessage, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<IReadOnlyList<RunState>> ListNonTerminalRunsAsync(CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<IReadOnlyList<RunState>> ListActiveRunsAsync(Guid sessionId, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<IReadOnlyList<RunState>> ListLeaseEligibleRunsAsync(DateTimeOffset now, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<FrozenRunConfiguration> FreezeRunConfigurationAsync(string runId, FrozenRunConfigurationWrite configuration, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<FrozenRunConfiguration?> GetFrozenRunConfigurationAsync(string runId, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<RunCheckpoint> SaveRunCheckpointAsync(string runId, RunCheckpointWrite checkpoint, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<RunCheckpoint?> GetCurrentRunCheckpointAsync(string runId, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<IReadOnlyList<RunDirective>> ListPendingRunDirectivesAsync(Guid runId, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<RunDirectiveDrainResult> DrainRunDirectivesAsync(Guid runId, IReadOnlyList<Guid> directiveIds, string drainedStatus, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<int> RequeueRunDirectivesAsync(Guid fromRunId, IReadOnlyList<Guid> directiveIds, Guid toRunId, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<RunDirective> EnqueueRunDirectiveAsync(RunDirectiveWrite write, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<RunLease> TryAcquireRunLeaseAsync(string runId, string ownerId, TimeSpan duration, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<bool> HeartbeatRunLeaseAsync(string runId, string ownerId, TimeSpan duration, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task ReleaseRunLeaseAsync(string runId, string ownerId, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task UpdateTaskSnapshotAsync(Guid runId, object taskNode, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<IReadOnlyList<EventEnvelope>> ReplayEventsAsync(Guid? sessionId, long afterSequence, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<DurableRunStreamChunk> AppendRunStreamAsync(string runId, DurableRunStreamAppend item, CancellationToken cancellationToken = default) => throw new NotImplementedException();
        public Task<IReadOnlyList<DurableRunStreamChunk>> ReplayRunStreamAsync(string runId, Guid? turnId, long afterSequence, CancellationToken cancellationToken = default) => throw new NotImplementedException();
    }

    private sealed class ScriptedChatClient(Func<IReadOnlyList<Microsoft.Extensions.AI.ChatMessage>, ChatOptions?, ChatResponse> respond) : IChatClient
    {
        public Task<ChatResponse> GetResponseAsync(IEnumerable<Microsoft.Extensions.AI.ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default) =>
            Task.FromResult(respond(messages.ToList(), options));

        public async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(
            IEnumerable<Microsoft.Extensions.AI.ChatMessage> messages,
            ChatOptions? options = null,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            await Task.CompletedTask;
            yield break;
        }

        public object? GetService(Type serviceType, object? serviceKey = null) => null;
        public void Dispose() { }
    }

    private sealed class FixedAgentChatClientFactory(IChatClient client) : IAgentChatClientFactory
    {
        public Task<ChatResolution> ResolveChatAsync(string routePurpose, CancellationToken cancellationToken = default) =>
            Task.FromResult(new ChatResolution { IsAvailable = true, Model = "test-model" });

        public Task<IChatClient> CreateAsync(ChatResolution resolution, CancellationToken cancellationToken = default) =>
            Task.FromResult(client);
    }

    private sealed class ScriptedMemberToolbox(Func<string, JsonElement?, string, CancellationToken, Task<TinaChatToolOutcome>> handler) : ITinaChatMemberToolbox
    {
        private static readonly JsonElement EmptySchema = JsonDocument.Parse("{\"type\":\"object\",\"properties\":{}}").RootElement.Clone();

        public IReadOnlyList<TinaChatToolDeclaration> Tools { get; } =
        [
            new("org_directory", "List directory", EmptySchema),
            new("org_read", "Read room", EmptySchema),
            new("org_send", "Send message", EmptySchema),
        ];

        public Task<TinaChatToolOutcome> ExecuteAsync(string toolId, JsonElement? arguments, string callKey, CancellationToken cancellationToken = default) =>
            handler(toolId, arguments, callKey, cancellationToken);
    }
}
