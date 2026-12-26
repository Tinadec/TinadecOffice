using Microsoft.Extensions.AI;
using TinadecCore.Abstractions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.DmaEA;

namespace TinadecCore.Harness.Tests;

/// <summary>Hard insert (todo D2): the interrupt signal and the record an interrupted worker reads.</summary>
public sealed class RunInterruptsTests
{
    private static RunInterruptRequest Steering(string text = "stop") => new(Guid.NewGuid(), text, DateTimeOffset.UtcNow);

    [Fact]
    public void Request_CutsOffTheRunsCallsOnly_AndStaysPendingUntilTaken()
    {
        var registry = new RunInterruptRegistry();
        var run = Guid.NewGuid();
        using var mine = registry.Track(run);
        using var other = registry.Track(Guid.NewGuid());

        var request = Steering();
        Assert.Equal(1, registry.Request(run, request));
        Assert.True(mine.Token.IsCancellationRequested);
        Assert.Same(request, mine.Request);
        Assert.False(other.Token.IsCancellationRequested);

        Assert.Same(request, registry.PeekPending(run));
        Assert.Same(request, registry.TakePending(run));
        Assert.Null(registry.TakePending(run));
    }

    /// <summary>A call that starts before the engine acted on the request may have missed the steering.</summary>
    [Fact]
    public void ACallStartedWhileARequestIsPending_IsCutOffToo_ButNotOnceItWasTaken()
    {
        var registry = new RunInterruptRegistry();
        var run = Guid.NewGuid();
        Assert.Equal(0, registry.Request(run, Steering()));

        using (var early = registry.Track(run)) Assert.True(early.Interrupted);
        registry.TakePending(run);
        using var later = registry.Track(run);
        Assert.False(later.Interrupted);
        Assert.False(later.Token.IsCancellationRequested);
    }

    [Fact]
    public void AnEndedCallIsNotSignalled()
    {
        var registry = new RunInterruptRegistry();
        var run = Guid.NewGuid();
        registry.Track(run).Dispose();
        Assert.Equal(0, registry.Request(run, Steering()));
    }

    /// <summary>
    /// The interrupted round sits in the transcript where it happened — after the whole tool round
    /// before it, never between a call and its result — with what the worker had said and the steering.
    /// </summary>
    [Fact]
    public async Task TheWorkerReadsTheInterruptionWhereItHappened()
    {
        var client = new CapturingClient();
        var agent = new ExecutionAgent(new Factory(client));
        var history = new List<WorkerToolTurn>
        {
            new() { CallId = "c1", ToolId = "read_file", ArgumentsJson = "{}", ResultJson = "{\"ok\":true}" },
            new() { CallId = "c2", ToolId = "read_file", ArgumentsJson = "{}", ResultJson = "{\"ok\":true}" }
        };
        var interruptions = new[] { new WorkerInterruption(1, "STEER-9 只看 a", "我正在读第二个文件", 0, DateTimeOffset.UtcNow) };

        await agent.GetNextTurnAsync(new DmaeaRunContext { RunId = Guid.NewGuid(), SessionId = Guid.NewGuid(), TenantId = Guid.NewGuid(), WorkspaceId = Guid.NewGuid(), TriggerMessageId = Guid.NewGuid(), UserGoal = "goal" },
            new AgentDefinition { Id = Guid.NewGuid(), Name = "worker", Layer = "execution", AgentType = "worker", Enabled = true },
            new PlannedTask { Title = "t", SuccessCriteria = ["done"] },
            history, [], null, 64, CancellationToken.None, interruptions);

        var messages = client.Messages!;
        var note = messages.FindIndex(message => message.Role == ChatRole.User && message.Text.Contains("[用户打断]", StringComparison.Ordinal));
        Assert.True(note > 0);
        Assert.Contains("STEER-9 只看 a", messages[note].Text);
        Assert.Equal("我正在读第二个文件", messages[note - 1].Text);
        // After c1's result, before c2's call.
        Assert.Contains(messages[note - 2].Contents, content => content is FunctionResultContent { CallId: "c1" });
        Assert.Contains(messages[note + 1].Contents, content => content is FunctionCallContent { CallId: "c2" });
    }

    [Fact]
    public void InterruptionNote_DoesNotFrameLiveTeamBoardMessageAsUserInterrupt()
    {
        var note = ExecutionAgent.InterruptionNote(new WorkerInterruption(
            1,
            "[LIVE TEAM BOARD MESSAGE #4 from @sec-audit (handoff)]: risk summary",
            null,
            0,
            DateTimeOffset.UtcNow));

        Assert.Contains("[团队看板消息]", note, StringComparison.Ordinal);
        Assert.DoesNotContain("[用户打断]", note, StringComparison.Ordinal);
        Assert.Contains("非用户指令", note, StringComparison.Ordinal);
    }

    [Fact]
    public void CoreCorrectionTraceTool_SchemaIsValidAndPlacesRequiredAtRoot()
    {
        var schema = TinadecCore.Tools.CoreCorrectionTraceTool.ManifestEntry().InputSchema;
        Assert.Equal("object", schema.GetProperty("type").GetString());
        Assert.True(schema.TryGetProperty("required", out var rootReq));
        var reqNames = rootReq.EnumerateArray().Select(e => e.GetString()).ToArray();
        Assert.Equal(["phase", "reason"], reqNames);
        var props = schema.GetProperty("properties");
        Assert.False(props.TryGetProperty("required", out _));
        foreach (var prop in props.EnumerateObject())
        {
            Assert.Equal(System.Text.Json.JsonValueKind.Object, prop.Value.ValueKind);
        }
    }

    [Fact]
    public void RecallEvidence_AndTeamPlanSchemas_ExposeExpectedRequiredAndOptionalFields()
    {
        var recall = TinadecCore.Abstractions.Ports.OrganizationToolCatalog.Find("recall_evidence")!;
        using var recallDoc = System.Text.Json.JsonDocument.Parse(recall.SchemaJson);
        var recallReq = recallDoc.RootElement.GetProperty("required").EnumerateArray().Select(e => e.GetString()).ToArray();
        Assert.Equal(["query"], recallReq);

        var envRel = TinadecCore.Abstractions.Ports.OrganizationToolCatalog.Find("environment_release")!;
        using var envDoc = System.Text.Json.JsonDocument.Parse(envRel.SchemaJson);
        var envReq = envDoc.RootElement.GetProperty("required").EnumerateArray().Select(e => e.GetString()).ToArray();
        Assert.Equal(["key"], envReq);

        var teamPlan = TinadecCore.Abstractions.Ports.TeamToolCatalog.Find("team_plan")!;
        using var planDoc = System.Text.Json.JsonDocument.Parse(teamPlan.SchemaJson);
        var stepProps = planDoc.RootElement.GetProperty("properties").GetProperty("steps").GetProperty("items").GetProperty("properties");
        Assert.True(stepProps.TryGetProperty("depends_on", out _));
        Assert.True(stepProps.TryGetProperty("verify", out _));
    }

    [Fact]
    public void CorrectionTrace_BlockingQuestion_ResetsReadyState()
    {
        var trace = new CorrectionTraceState
        {
            Status = "ready",
            Phase = "CONVERGE",
            Completion = new CorrectionCompletionState { Status = "ready", VerifiedAt = DateTimeOffset.UtcNow }
        };
        using var doc = System.Text.Json.JsonDocument.Parse("""
            {"phase":"OBSERVE","reason":"Need clarification","open_questions":[{"id":"q1","question":"Zero out tax too?","blocking":true}]}
            """);
        var err = CorrectionTracePolicy.ApplyProposal(trace, doc.RootElement);
        Assert.Null(err);
        Assert.Equal("investigating", trace.Status);
        Assert.Equal("blocked", trace.Completion.Status);
        Assert.Null(trace.Completion.VerifiedAt);
    }

    [Fact]
    public void CorrectionTrace_HypothesisCannotBeConfirmedWithoutEvidence()
    {
        var trace = new CorrectionTraceState();
        using var doc = System.Text.Json.JsonDocument.Parse("""
            {"phase":"OBSERVE","reason":"Testing hypothesis","hypotheses":[{"id":"h1","statement":"Tax before discount","status":"confirmed","kill_criterion":"Still wrong after fix"}]}
            """);
        Assert.Null(CorrectionTracePolicy.ApplyProposal(trace, doc.RootElement));
        var h1 = Assert.Single(trace.Hypotheses);
        Assert.Equal("testing", h1.Status);
        Assert.Equal("low", h1.Confidence);
    }

    [Fact]
    public void SessionPlan_ComputeProgressExcludesExecutionPhase_AndLooksLikePathRejectsProse()
    {
        var progress = SessionPlanService.ComputeProgress(
        [
            new SessionPlanPhaseDto
            {
                Id = "phase-team",
                Title = "Execution Plan",
                Order = 1,
                Steps =
                [
                    new() { Id = "step-1", Title = "One", Status = SessionPlanStatuses.StepPending },
                    new() { Id = "step-2", Title = "Two", Status = SessionPlanStatuses.StepCompleted },
                ]
            },
            new SessionPlanPhaseDto
            {
                Id = "phase-execution",
                Title = "Execution",
                Order = 2,
                Steps =
                [
                    new() { Id = "step-plan", Title = "Plan", Status = SessionPlanStatuses.StepCompleted },
                ]
            }
        ]);
        Assert.Equal(2, progress.TotalSteps);
        Assert.Equal(1, progress.CompletedSteps);
        Assert.Equal(1, progress.PendingSteps);

        Assert.False(SessionPlanService.LooksLikePath("### 结论\n修改 `src/pricing.js` 后复验"));
        Assert.False(SessionPlanService.LooksLikePath("criterion_evidence:foo||src/pricing.js"));
        Assert.True(SessionPlanService.LooksLikePath("src/pricing.js"));
        Assert.True(SessionPlanService.LooksLikePath(@"C:\repo\demo-shop\src\pricing.js"));
    }

    [Fact]
    public void RecallEvidence_SupportsOptionalEvidenceId_WhileKeepingQueryRequired()
    {
        var recall = TinadecCore.Abstractions.Ports.OrganizationToolCatalog.Find("recall_evidence")!;
        using var schemaDoc = System.Text.Json.JsonDocument.Parse(recall.SchemaJson);
        var req = schemaDoc.RootElement.GetProperty("required").EnumerateArray().Select(e => e.GetString()).ToArray();
        Assert.Equal(["query"], req);
        Assert.True(schemaDoc.RootElement.GetProperty("properties").TryGetProperty("evidence_id", out _));

        var expectedId = Guid.NewGuid();
        using var argsDoc = System.Text.Json.JsonDocument.Parse($"{{\"query\":\"unused\",\"evidence_id\":\"{expectedId}\"}}");
        var parsed = TinadecCore.Abstractions.Ports.EvidenceRecallArguments.Parse(argsDoc.RootElement);
        Assert.Null(parsed.Error);
        Assert.Equal(expectedId, parsed.EvidenceId);
    }

    [Fact]
    public void DeferredToolGroups_DefersHeavyClusters_AndUnlocksOnIntentOrCall()
    {
        using var emptySchema = System.Text.Json.JsonDocument.Parse("""{"type":"object","properties":{}}""");
        var tools = new[]
        {
            new WorkerToolDescriptor("read_file", "read", emptySchema.RootElement.Clone()),
            new WorkerToolDescriptor("tinadec_inspect", "inspect", emptySchema.RootElement.Clone()),
            new WorkerToolDescriptor("browser_run", "run", emptySchema.RootElement.Clone()),
            new WorkerToolDescriptor("browser_click", "click", emptySchema.RootElement.Clone()),
            new WorkerToolDescriptor("tinadec_mode_apply", "apply", emptySchema.RootElement.Clone()),
        };

        // Ordinary coding goal (contains "build" / "guide" — must NOT trigger "ui" false positive)
        var cpCode = new FullDuplexCheckpointV1 { UserGoal = "Fix build guide in src/pricing.js" };
        var narrowed = DeferredToolGroups.Apply(tools, cpCode);
        Assert.Equal(["read_file", "tinadec_inspect", "enable_tool_group"], narrowed.Select(t => t.ToolId).ToArray());

        // Explicit unlock via EnabledToolGroups
        cpCode.EnabledToolGroups.Add(DeferredToolGroups.BrowserGroup);
        var browserUnlocked = DeferredToolGroups.Apply(tools, cpCode);
        Assert.Contains(browserUnlocked, t => t.ToolId == "browser_run");
        Assert.DoesNotContain(browserUnlocked, t => t.ToolId == "tinadec_mode_apply");
        Assert.Contains(browserUnlocked, t => t.ToolId == "enable_tool_group");

        // Auto-unlock on explicit browser + config keywords
        var cpBoth = new FullDuplexCheckpointV1 { UserGoal = "Open http://localhost:3000 screenshot and update agent pack" };
        var bothUnlocked = DeferredToolGroups.Apply(tools, cpBoth);
        Assert.Equal(tools.Length, bothUnlocked.Count);
        Assert.DoesNotContain(bothUnlocked, t => t.ToolId == "enable_tool_group");
    }

    [Fact]
    public void TaskEvidenceText_DoesNotDuplicateResultSummaryInEvidence()
    {
        var task = new DurableTaskNode
        {
            TaskKey = "pricing-audit",
            Title = "Audit",
            Status = "completed",
            ResultSummary = "Fixed tax order in src/pricing.js.",
            Evidence = ["Fixed tax order in src/pricing.js.", "execution:abc123"]
        };
        var text = FullDuplexRunEngine.TaskEvidenceText(task);
        Assert.Equal(1, text.Split("Fixed tax order in src/pricing.js.", StringSplitOptions.None).Length - 1);
        Assert.Contains("execution:abc123", text);
    }

    [Fact]
    public void CorrectionTrace_PromptContextIncludesEvidenceIds_AndClearsResolvedBlockingQuestion()
    {
        var trace = new CorrectionTraceState
        {
            Status = "investigating",
            Phase = "OBSERVE",
            Goal = "Fix pricing tax",
            Evidence =
            [
                new CorrectionEvidenceState { Id = "ev:1234", Kind = "observation", Summary = "read_file · src/pricing.js" }
            ],
            OpenQuestions =
            [
                new CorrectionQuestionState { Id = "q1", Question = "Order?", Blocking = true, Answer = "Discount first", AnsweredAt = DateTimeOffset.UtcNow }
            ],
            Completion = new CorrectionCompletionState
            {
                Status = "blocked",
                UnresolvedReason = "A blocking correction question is still unanswered."
            }
        };

        var ctx = trace.PromptContext();
        Assert.Contains("ev:1234=observation:read_file", ctx);

        using var doc = System.Text.Json.JsonDocument.Parse("""{"phase":"INTERVENE","reason":"Applying answer"}""");
        Assert.Null(CorrectionTracePolicy.ApplyProposal(trace, doc.RootElement));
        Assert.Null(trace.Completion.UnresolvedReason);
        Assert.Equal("pending", trace.Completion.Status);
    }

    private sealed class Factory(IChatClient client) : IAgentChatClientFactory
    {
        public Task<ChatResolution> ResolveChatAsync(string routePurpose, CancellationToken cancellationToken = default) =>
            Task.FromResult(new ChatResolution { IsAvailable = true, Model = "fake", ModelId = "openai/fake" });

        public Task<IChatClient> CreateAsync(ChatResolution resolution, CancellationToken cancellationToken = default) => Task.FromResult(client);
    }

    private sealed class CapturingClient : IChatClient
    {
        public List<ChatMessage>? Messages { get; private set; }

        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default)
        {
            Messages = messages.ToList();
            return Task.FromResult(new ChatResponse(new ChatMessage(ChatRole.Assistant, "ok")));
        }

        public IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public object? GetService(Type serviceType, object? serviceKey = null) => null;

        public void Dispose() { }
    }
}
