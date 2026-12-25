using System.Text.Json;
using Microsoft.Extensions.AI;
using TinadecCore.Abstractions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.DmaEA;
using TinadecCore.DmaEA.Orchestration;

namespace TinadecCore.Harness.Tests;

/// <summary>
/// DmaEA runtime tests. Planning/execution agents run against a fake chat client via the
/// injected chat-client factory (no HTTP).
/// </summary>
public sealed class DmaeaOrchestrationTests
{
    // ──────────────────────────────────────────────────────────
    // Planning layer
    // ──────────────────────────────────────────────────────────

    [Fact]
    public async Task PlanningAgent_ParsesTaskArrayFromModelOutput()
    {
        var resolver = new FakeChatResolver(true);
        var client = new StubChatClient("[{\"title\":\"任务A\",\"description\":\"\",\"success_criteria\":[\"完成\"],\"dependencies\":[],\"required_capabilities\":[],\"priority\":1,\"risk\":\"low\"}]");
        var planner = new PlanningAgent(new FakeFactory(resolver, client));
        var ctx = Context("用户目标");

        var tasks = await planner.PlanAsync(ctx, [Planner()], CancellationToken.None);

        var task = Assert.Single(tasks);
        Assert.Equal("任务A", task.Title);
        Assert.Equal(new[] { "完成" }, task.SuccessCriteria);
        Assert.Equal("low", task.Risk);
    }

    [Fact]
    public async Task PlanningAgent_DegradesToSingleTaskWhenOutputIsNotJson()
    {
        var resolver = new FakeChatResolver(true);
        var client = new StubChatClient("I will think about it later.");
        var planner = new PlanningAgent(new FakeFactory(resolver, client));

        var tasks = await planner.PlanAsync(Context("用户目标"), [Planner()], CancellationToken.None);

        var task = Assert.Single(tasks);
        Assert.Equal("用户目标", task.Title);
        Assert.Equal("Task is complete when the goal is satisfied", task.SuccessCriteria[0]);
        // 缺口①修复 C：回落任务必须可被引擎识别，声明边模式下拒绝静默派发。
        Assert.True(task.IsFallback);
        Assert.False(planner.LastPlanWasParsed);
    }

    /// <summary>
    /// 「你好」这类目标，模型会**正确地**返回空数组：没有要执行的子任务，会议智能体直接
    /// 从对话作答。空数组曾被当成解析失败（`Length > 0` 才算解析成功），于是注入回落目标
    /// 任务，而声明边模式拒绝派发回落任务——于是一句问候在任何模型、任何 provider 下都必然
    /// 把 run 打成 plan_parse_failed。空计划是结果，不是错误。
    /// </summary>
    [Theory]
    [InlineData("[]")]
    [InlineData("```json\n[]\n```")]
    [InlineData("<think>没有需要执行的子任务。</think>\n[]")]
    [InlineData("好的，这个目标不需要执行任何子任务：\n[]\n以上。")]
    public async Task PlanningAgent_TreatsParsedEmptyArrayAsNoWorkRatherThanParseFailure(string modelOutput)
    {
        var client = new StubChatClient(modelOutput);
        var planner = new PlanningAgent(new FakeFactory(new FakeChatResolver(true), client));

        var tasks = await planner.PlanAsync(Context("你好"), [Planner()], CancellationToken.None);

        Assert.Empty(tasks);
        Assert.True(planner.LastPlanWasParsed);
    }

    [Fact]
    public async Task PlanningAgent_ReceivesFrozenSpecialistRosterInInstructions()
    {
        var client = new StubChatClient("""[{"task_key":"code-task","title":"Code","description":"","success_criteria":["done"],"dependencies":[],"required_capabilities":["tool.code"],"required_tools":["write_file"],"priority":1,"risk":"low"}]""");
        var planner = new PlanningAgent(new FakeFactory(new FakeChatResolver(true), client));
        var specialist = new AgentDefinition
        {
            Id = Guid.NewGuid(),
            Name = "worker.code",
            Layer = "execution",
            AgentType = "task_executor",
            Capabilities = ["tool.file", "tool.code"],
            AllowedTools = ["write_file", "read_file"],
            Enabled = true
        };

        _ = await planner.PlanAsync(Context("Implement"), [specialist], "frozen-prompt:task_planner", CancellationToken.None);

        Assert.NotNull(client.LastInstructions);
        Assert.Contains("frozen-prompt:task_planner", client.LastInstructions, StringComparison.Ordinal);
        // One responsibility line per executor; the planner names it in `assignee`.
        Assert.Contains("可派发执行者（assignee 取值", client.LastInstructions, StringComparison.Ordinal);
        Assert.Contains("- worker.code: task_executor | 工具: read_file, write_file | 能力: tool.code, tool.file", client.LastInstructions, StringComparison.Ordinal);
        Assert.Contains("每个任务必须用 assignee 指定执行者", client.LastInstructions, StringComparison.Ordinal);
    }

    [Fact]
    public async Task PlanningAgent_ThrowsWhenChatRouteUnavailable()
    {
        var resolver = new FakeChatResolver(false, "Provider API key is not stored.");
        var planner = new PlanningAgent(new FakeFactory(resolver, new StubChatClient("unused")));

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => planner.PlanAsync(Context("用户目标"), [Planner()], CancellationToken.None));
        Assert.Equal("Provider API key is not stored.", ex.Message);
    }

    [Fact]
    public async Task PlanningAgent_ExtractsTaskArrayFromReasoningWrappedOutput()
    {
        // A reasoning model emits a thinking block (with a stray bracket), prose, and a
        // fenced JSON array. The planner must still recover the real task array instead
        // of degrading to the tool-less fallback task.
        var client = new StubChatClient(
            "让我先想想。\n\n<think>\n用户问这是什么项目，我需要 [分析] 目录结构。\n</think>\n\n好的，计划如下：\n```json\n[{\"title\":\"分析项目结构\",\"success_criteria\":[\"列出关键目录\"],\"dependencies\":[],\"required_capabilities\":[],\"priority\":1,\"risk\":\"low\"}]\n```");
        var planner = new PlanningAgent(new FakeFactory(new FakeChatResolver(true), client));

        var tasks = await planner.PlanAsync(Context("这是什么项目"), [Planner()], CancellationToken.None);

        var task = Assert.Single(tasks);
        Assert.Equal("分析项目结构", task.Title);
        Assert.Equal(new[] { "列出关键目录" }, task.SuccessCriteria);
    }

    // ──────────────────────────────────────────────────────────
    // Planner output leniency (2026-09-17 plan_parse_failed cluster)
    // ──────────────────────────────────────────────────────────

    [Theory]
    [InlineData("success_criteria")]
    [InlineData("dependencies")]
    [InlineData("required_capabilities")]
    [InlineData("required_tools")]
    public async Task PlanningAgent_RepairsScalarArrayFieldsInsteadOfFailing(string field)
    {
        // Live failure shape (runs feb146e4/05a89fc3, qwen3.8-27b): the JSON is
        // well-formed but an array-typed field carries a single scalar string.
        // System.Text.Json does not coerce scalar → array, so the whole plan used
        // to die as plan_parse_failed even though the intent was fully readable.
        var scalarValue = field == "dependencies" ? "" : "列出关键目录";
        var shape = $$"""
            [{"task_key":"t1","title":"任务A","description":"读取 README",
              "success_criteria":{{(field == "success_criteria" ? $"\"{scalarValue}\"" : "[\"列出关键目录\"]")}},
              "dependencies":{{(field == "dependencies" ? $"\"{scalarValue}\"" : "[]")}},
              "required_capabilities":{{(field == "required_capabilities" ? $"\"{scalarValue}\"" : "[]")}},
              "required_tools":{{(field == "required_tools" ? $"\"{scalarValue}\"" : "[]")}},
              "priority":1,"risk":"low"}]
            """;
        var client = new StubChatClient(shape);
        var planner = new PlanningAgent(new FakeFactory(new FakeChatResolver(true), client));

        var tasks = await planner.PlanAsync(Context("介绍项目"), [Planner()], CancellationToken.None);

        var task = Assert.Single(tasks);
        Assert.True(planner.LastPlanWasParsed, shape);
        Assert.Equal("任务A", task.Title);
        var repaired = field switch
        {
            "success_criteria" => task.SuccessCriteria,
            "dependencies" => task.Dependencies,
            "required_capabilities" => task.RequiredCapabilities,
            _ => task.RequiredTools
        };
        var expected = field == "dependencies" ? Array.Empty<string>() : new[] { "列出关键目录" };
        Assert.Equal(expected, repaired);
    }

    [Fact]
    public async Task PlanningAgent_DropsNullAndNonStringArrayEntries()
    {
        // Array form with junk entries: nulls, empties, and nested junk are dropped
        // instead of throwing the whole plan away.
        var client = new StubChatClient("""[{"task_key":"t1","title":"任务A","description":"","success_criteria":["判据",null,"","完成",["嵌套"]],"dependencies":[null,""],"required_capabilities":[42],"priority":1,"risk":"low"}]""");
        var planner = new PlanningAgent(new FakeFactory(new FakeChatResolver(true), client));

        var tasks = await planner.PlanAsync(Context("目标"), [Planner()], CancellationToken.None);

        var task = Assert.Single(tasks);
        Assert.True(planner.LastPlanWasParsed);
        Assert.Equal(new[] { "判据", "完成" }, task.SuccessCriteria);
        Assert.Empty(task.Dependencies);
        Assert.Empty(task.RequiredCapabilities);
    }

    [Fact]
    public async Task PlanningAgent_CapturesParseErrorDetailForDiagnostics()
    {
        // An unrecoverable shape must carry the JSON-level reason, not just
        // "not a task array": the retry hint and plan_diagnostic consume it.
        var client = new StubChatClient("""[{"task_key":"t1","title":"任务A","description":"","success_criteria":42,"dependencies":[],"required_capabilities":[],"required_tools":[],"priority":1,"risk":"low"}]""");
        var planner = new PlanningAgent(new FakeFactory(new FakeChatResolver(true), client));

        var tasks = await planner.PlanAsync(Context("目标"), [Planner()], CancellationToken.None);

        Assert.False(planner.LastPlanWasParsed);
        // The converter-level detail names the shape it rejected (the property name
        // itself is only available at the object layer, so the JSON path is not
        // reproduced here — the response_head still carries the full shape).
        Assert.Contains("expected a string array or a string", planner.LastParseErrorDetail, StringComparison.Ordinal);
        Assert.Single(tasks);
        Assert.True(tasks[0].IsFallback);
    }

    [Fact]
    public async Task PlanningAgent_ReportsNoArrayCandidateWhenAnswerCarriesNoJson()
    {
        var client = new StubChatClient("你好！很高兴见到你。");
        var planner = new PlanningAgent(new FakeFactory(new FakeChatResolver(true), client));

        var tasks = await planner.PlanAsync(Context("你好"), [Planner()], CancellationToken.None);

        Assert.False(planner.LastPlanWasParsed);
        Assert.Contains("no balanced JSON array candidate", planner.LastParseErrorDetail, StringComparison.Ordinal);
        Assert.Single(tasks);
    }

    [Fact]
    public async Task ExecutionAgent_ReturnsCompletedResultWithSummary()
    {
        var resolver = new FakeChatResolver(true);
        var client = new StubChatClient("任务A 完成");
        var executor = new ExecutionAgent(new FakeFactory(resolver, client));
        var task = new PlannedTask { Title = "任务A", SuccessCriteria = ["完成"] };
        var nodeId = Guid.NewGuid();

        var result = await executor.ExecuteAsync(Context("用户目标"), Executor(), task, nodeId, CancellationToken.None);

        Assert.Equal(nodeId, result.TaskNodeId);
        Assert.Equal("completed", result.Status);
        Assert.Equal("任务A 完成", result.Summary);
        Assert.Equal(new[] { "任务A 完成", "worker_outcome:completed:legacy" }, result.Evidence);
    }

    [Fact]
    public async Task ExecutionAgent_ReturnsFailedResultWithoutThrowingWhenRouteUnavailable()
    {
        var resolver = new FakeChatResolver(false, "No chat model route is configured for this workspace.");
        var executor = new ExecutionAgent(new FakeFactory(resolver, null));
        var task = new PlannedTask { Title = "任务A" };

        var result = await executor.ExecuteAsync(Context("用户目标"), Executor(), task, Guid.NewGuid(), CancellationToken.None);

        Assert.Equal("failed", result.Status);
        Assert.Equal("No chat model route is configured for this workspace.", result.Summary);
    }

    [Fact]
    public async Task ExecutionAgent_StripsReasoningFromCompletedSummary()
    {
        // The worker's stored summary/evidence (also echoed into multi-turn history)
        // must not carry thinking markup or orphan tags.
        var client = new StubChatClient("让我处理一下。\n\n<think>\n先读取文件再说。\n</think>\n\n任务A 已完成。");
        var executor = new ExecutionAgent(new FakeFactory(new FakeChatResolver(true), client));
        var task = new PlannedTask { Title = "任务A", SuccessCriteria = ["完成"] };

        var result = await executor.ExecuteAsync(Context("用户目标"), Executor(), task, Guid.NewGuid(), CancellationToken.None);

        Assert.Equal("completed", result.Status);
        Assert.Contains("任务A 已完成。", result.Summary, StringComparison.Ordinal);
        Assert.DoesNotContain("先读取文件再说", result.Summary, StringComparison.Ordinal);
        Assert.DoesNotContain("<think>", result.Summary, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void WorkerOutcomeProtocol_RequiresAnExplicitOutcomeForFullDuplexCompletion()
    {
        var parsed = WorkerOutcomeProtocol.Parse("实现已经完成。", requireExplicit: true);

        Assert.Equal("blocked", parsed.Status);
        Assert.True(parsed.MissingRequiredMarker);
        Assert.False(parsed.Explicit);
    }

    [Theory]
    [InlineData("Task not completed: unable to invoke write_file.")]
    [InlineData("任务未完成：当前执行者没有 write_file。")]
    public void WorkerOutcomeProtocol_RecognizesHistoricalFalseCompletionReports(string output)
    {
        var parsed = WorkerOutcomeProtocol.Parse(output, requireExplicit: true);

        Assert.Equal("blocked", parsed.Status);
        Assert.False(parsed.MissingRequiredMarker);
        Assert.True(
            parsed.Summary.Contains("not completed", StringComparison.OrdinalIgnoreCase)
            || parsed.Summary.Contains("未完成", StringComparison.Ordinal),
            parsed.Summary);
    }

    [Fact]
    public void WorkerOutcomeProtocol_ParsesAndRemovesTheExplicitMarker()
    {
        var parsed = WorkerOutcomeProtocol.Parse("已写入文件并通过测试。\nTASK_OUTCOME: completed", requireExplicit: true);

        Assert.Equal("completed", parsed.Status);
        Assert.Equal("已写入文件并通过测试。", parsed.Summary);
        Assert.True(parsed.Explicit);
        Assert.False(parsed.MissingRequiredMarker);
    }

    [Fact]
    public void WorkerOutcomeProtocol_ToleratesTrailingContextPatchAfterTaskOutcome()
    {
        const string output = "已读取所有文件。\nCRITERION_EVIDENCE: Read files || 已读取\nTASK_OUTCOME: completed\nCONTEXT_PATCH: summary || detail";
        var parsed = WorkerOutcomeProtocol.Parse(output, requireExplicit: true);

        Assert.Equal("completed", parsed.Status);
        Assert.True(parsed.Explicit);
        Assert.False(parsed.MissingRequiredMarker);
        Assert.Single(parsed.Criteria);
        Assert.Contains("CONTEXT_PATCH: summary || detail", parsed.Summary, StringComparison.Ordinal);
    }

    [Fact]
    public void FormatTaskEvidenceForMeeting_MarksUnmetCriterionEvidenceWithCross()
    {
        var task = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "verify-ps",
            Title = "Verify with PowerShell",
            Status = "blocked",
            ResultStatus = "blocked",
            ResultSummary = "UAC cancelled",
            Evidence =
            [
                "criterion_evidence: Files updated || Config.ps1 written",
                "criterion_evidence: PowerShell test passes || 未满足：两次调用 shell 均因 UAC 取消失败"
            ]
        };

        var formatted = FullDuplexRunEngine.FormatTaskEvidenceForMeeting(task);

        Assert.Contains("- ✓ Files updated — Config.ps1 written", formatted, StringComparison.Ordinal);
        Assert.Contains("- ✗ PowerShell test passes — 未满足：两次调用 shell 均因 UAC 取消失败", formatted, StringComparison.Ordinal);
    }

    [Fact]
    public void WorkerOutcomeProtocol_ReplacesPureDsmlToolTextWithABlockedSummary()
    {
        const string output = """
            <｜DSML｜ calls>
            <｜DSML｜ invoke name="update_correction_trace">
            <｜DSML｜ parameter name="phase">CONVERGE</｜DSML｜ parameter>
            </｜DSML｜ invoke>
            </｜DSML｜ calls>
            """;

        var parsed = WorkerOutcomeProtocol.Parse(output, requireExplicit: true);

        Assert.Equal("blocked", parsed.Status);
        Assert.Equal(
            "The worker emitted a tool call as text; tool calls are only accepted as structured function calls.",
            parsed.Summary);
        Assert.DoesNotContain("DSML", parsed.Summary, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("update_correction_trace", parsed.Summary, StringComparison.Ordinal);
    }

    [Fact]
    public void WorkerOutcomeProtocol_KeepsProseAroundDsmlToolText()
    {
        const string output = """
            已定位求和函数，但预算在复验前耗尽。
            <｜DSML｜ calls>
            <｜DSML｜ invoke name="update_correction_trace">
            <｜DSML｜ parameter name="phase">CONVERGE</｜DSML｜ parameter>
            </｜DSML｜ invoke>
            </｜DSML｜ calls>
            TASK_OUTCOME: blocked
            """;

        var parsed = WorkerOutcomeProtocol.Parse(output, requireExplicit: true);

        Assert.Equal("blocked", parsed.Status);
        Assert.Equal("已定位求和函数，但预算在复验前耗尽。", parsed.Summary);
        Assert.True(parsed.Explicit);
        Assert.DoesNotContain("DSML", parsed.Summary, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void TaskOutcomeFacts_OverrideASyntheticPassAndEventuallyEscalate()
    {
        var task = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "write",
            Title = "写文件",
            Status = "blocked",
            ResultStatus = "blocked",
            ResultSummary = "Task not completed: write_file was unavailable."
        };
        var pass = new SupervisionVerdict(SupervisionDecision.Pass, ["no supervisor"], []);

        var revise = FullDuplexRunEngine.EnforceTaskOutcomeFacts([task], pass, revisionRound: 0, maxRevisionRounds: 2);
        Assert.Equal(SupervisionDecision.Revise, revise.Decision);
        Assert.Equal([0], revise.ReviseTaskIndexes);
        Assert.Contains(revise.Reasons, reason => reason.Contains("task_outcome:write:blocked", StringComparison.Ordinal));

        var escalate = FullDuplexRunEngine.EnforceTaskOutcomeFacts([task], pass, revisionRound: 2, maxRevisionRounds: 2);
        Assert.Equal(SupervisionDecision.Escalate, escalate.Decision);
        Assert.Empty(escalate.ReviseTaskIndexes);
        Assert.Contains(escalate.Reasons, reason => reason.Contains("require user review", StringComparison.Ordinal));
    }

    [Fact]
    public void SupervisionReviewBrief_CountsTaskOutcomesAndUnmetCriteria()
    {
        var completed = new DurableTaskNode
        {
            TaskKey = "done",
            Status = "completed",
            SuccessCriteria = ["has-evidence", "missing-evidence"],
            CriteriaVerdicts =
            [
                new CriterionVerdict("has-evidence", true, "worker evidence", "worker:search#1"),
                new CriterionVerdict("missing-evidence", false, null, "worker:search#1")
            ]
        };
        var blocked = new DurableTaskNode { TaskKey = "blocked", Status = "blocked" };
        var failed = new DurableTaskNode { TaskKey = "failed", Status = "failed" };
        var pending = new DurableTaskNode { TaskKey = "pending", Status = "pending" };

        var brief = FullDuplexRunEngine.BuildSupervisionReviewBrief(
            [completed, blocked, failed, pending],
            revisionRound: 2,
            maxRevisionRounds: 2,
            supervisorRequired: true,
            supervisorAvailable: false);

        Assert.Equal(4, brief.TotalTasks);
        Assert.Equal(1, brief.CompletedTasks);
        Assert.Equal(1, brief.BlockedTasks);
        Assert.Equal(1, brief.FailedTasks);
        Assert.Equal(1, brief.PendingTasks);
        Assert.Equal(1, brief.UnmetCriteria);
        Assert.Equal(2, brief.RevisionRound);
        Assert.Equal(2, brief.MaxRevisionRounds);
        Assert.True(brief.SupervisorRequired);
        Assert.False(brief.SupervisorAvailable);
    }

    /// <summary>
    /// A task the execution loop closed as failed already has an answer: reopening it
    /// re-dispatches the same demand and fails identically every round, so the revision
    /// budget would end with the whole run parked on user review instead of finishing
    /// with the failure visible.
    /// </summary>
    [Fact]
    public void TaskOutcomeFacts_ReportAFailedTaskWithoutReopeningIt()
    {
        var failed = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "ghost",
            Title = "需要不存在的工具",
            Status = "failed",
            ResultStatus = "failed",
            ResultSummary = "Task 'ghost' requires tool 'ghost_tool', which is not in the frozen run manifest."
        };
        var completed = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "probe",
            Title = "写探针",
            Status = "completed",
            ResultStatus = "completed",
            ResultSummary = "已写入 probe.txt"
        };
        var pass = new SupervisionVerdict(SupervisionDecision.Pass, [], []);

        var enforced = FullDuplexRunEngine.EnforceTaskOutcomeFacts([failed, completed], pass, revisionRound: 2, maxRevisionRounds: 2);

        Assert.Equal(SupervisionDecision.Pass, enforced.Decision);
        Assert.Empty(enforced.ReviseTaskIndexes);
        Assert.Contains(enforced.Reasons, reason =>
            reason.Contains("task_outcome:ghost:failed", StringComparison.Ordinal)
            && reason.Contains("ghost_tool", StringComparison.Ordinal));
    }

    /// <summary>
    /// The exemption stops exactly where "success" would become a claim with nothing
    /// behind it: with no completed task in the graph the closed failures go straight to
    /// the user instead of burning revision rounds on a demand that cannot be met.
    /// </summary>
    [Fact]
    public void TaskOutcomeFacts_EscalateWhenNoTaskCompletedAtAll()
    {
        var failed = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "probe",
            Title = "写探针",
            Status = "failed",
            ResultStatus = "failed",
            ResultSummary = "the deterministic tier denies spawn (graph_tier_spawn_denied)"
        };
        var pass = new SupervisionVerdict(SupervisionDecision.Pass, ["no supervisor"], []);

        var enforced = FullDuplexRunEngine.EnforceTaskOutcomeFacts([failed], pass, revisionRound: 0, maxRevisionRounds: 2);

        Assert.Equal(SupervisionDecision.Escalate, enforced.Decision);
        Assert.Empty(enforced.ReviseTaskIndexes);
        Assert.Contains(enforced.Reasons, reason => reason.Contains("requires user review", StringComparison.Ordinal));
        Assert.Contains(enforced.Reasons, reason => reason.Contains("task_outcome:probe:failed", StringComparison.Ordinal));
    }

    /// <summary>
    /// Only a closed failure is exempt. An open outcome in the same graph still drives
    /// the revision ladder, so the escape hatch cannot quietly disable escalation.
    /// </summary>
    [Fact]
    public void TaskOutcomeFacts_ABlockedTaskStillEscalatesBesideAFailedOne()
    {
        var failed = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "ghost",
            Title = "需要不存在的工具",
            Status = "failed",
            ResultStatus = "failed",
            ResultSummary = "not in the frozen run manifest"
        };
        var blocked = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "write",
            Title = "写文件",
            Status = "blocked",
            ResultStatus = "blocked",
            ResultSummary = "Task not completed: write_file was unavailable."
        };
        var pass = new SupervisionVerdict(SupervisionDecision.Pass, [], []);

        var revise = FullDuplexRunEngine.EnforceTaskOutcomeFacts([failed, blocked], pass, revisionRound: 0, maxRevisionRounds: 2);
        Assert.Equal(SupervisionDecision.Revise, revise.Decision);
        Assert.Equal([1], revise.ReviseTaskIndexes);

        var escalate = FullDuplexRunEngine.EnforceTaskOutcomeFacts([failed, blocked], pass, revisionRound: 2, maxRevisionRounds: 2);
        Assert.Equal(SupervisionDecision.Escalate, escalate.Decision);
        Assert.Contains(escalate.Reasons, reason => reason.Contains("task_outcome:ghost:failed", StringComparison.Ordinal));
    }

    [Fact]
    public void ToolOutcomeFacts_RejectCompletedImmediatelyAfterEmbeddedFailure()
    {
        var task = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "write",
            Title = "写文件",
            ToolTurns =
            [
                new WorkerToolTurn
                {
                    CallId = "call-1",
                    ToolId = "write_file",
                    ResultJson = "{\"success\":false,\"error\":\"invalid path\"}",
                    DispatchStatus = ToolDispatchStatus.Completed,
                    ErrorCategory = RunErrorTaxonomy.ToolError,
                    ToolSuccess = false
                }
            ]
        };

        Assert.False(FullDuplexRunEngine.LatestEmbeddedToolOutcome(task));
        Assert.Equal("failed", FullDuplexRunEngine.EnforceLatestToolOutcomeFact(task, "completed"));
    }

    [Fact]
    public void ToolOutcomeFacts_LaterExplicitSuccessClearsEmbeddedFailureFence()
    {
        var task = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "write",
            Title = "写文件",
            ToolTurns =
            [
                new WorkerToolTurn
                {
                    CallId = "call-1",
                    ToolId = "write_file",
                    ToolSuccess = false
                },
                new WorkerToolTurn
                {
                    CallId = "call-2",
                    ToolId = "write_file",
                    ToolSuccess = true
                }
            ]
        };

        Assert.True(FullDuplexRunEngine.LatestEmbeddedToolOutcome(task));
        Assert.Equal("completed", FullDuplexRunEngine.EnforceLatestToolOutcomeFact(task, "completed"));
    }

    [Fact]
    public void MeetingEvidenceFallback_OnlyActivatesAfterCompletedWorkAndRetryExhaustion()
    {
        var checkpoint = new FullDuplexCheckpointV1
        {
            UserGoal = "介绍项目",
            TransientModelRetryCount = FullDuplexRunEngine.MaxDurableModelRetries,
            Tasks =
            [
                new DurableTaskNode
                {
                    TaskId = Guid.NewGuid(),
                    TaskKey = "inspect",
                    Title = "检查项目",
                    Status = "completed",
                    ResultStatus = "completed",
                    ResultSummary = "已读取 README 并完成介绍。"
                }
            ]
        };
        var failure = new ModelInvocationExhaustedException(
            "provider_server_error",
            "The model provider returned a server error.",
            new HttpRequestException());

        Assert.True(FullDuplexRunEngine.CanUseMeetingEvidenceFallback(checkpoint, failure));
        var response = FullDuplexRunEngine.BuildMeetingEvidenceFallback(checkpoint, failure.Category);
        Assert.Contains("已读取 README", response, StringComparison.Ordinal);
        Assert.Contains("provider_server_error", response, StringComparison.Ordinal);

        checkpoint.TransientModelRetryCount--;
        Assert.False(FullDuplexRunEngine.CanUseMeetingEvidenceFallback(checkpoint, failure));
        checkpoint.Tasks[0].Status = "blocked";
        checkpoint.TransientModelRetryCount = FullDuplexRunEngine.MaxDurableModelRetries;
        Assert.False(FullDuplexRunEngine.CanUseMeetingEvidenceFallback(checkpoint, failure));
    }

    [Fact]
    public void QueuedInteractionPayload_PreservesFrozenModePermissionAndMeetingOverride()
    {
        var modeVersionId = Guid.NewGuid();
        var providerInstanceId = Guid.NewGuid();
        var payload = FullDuplexRunEngine.ParseQueuedInteractionPayload(JsonSerializer.Serialize(new
        {
            content = "继续执行",
            client_message_id = "queued-1",
            permission_mode = "full-access",
            mode_version_id = modeVersionId,
            space_options = new { plan_first = true, spec_enabled = true, multi_agent = true, workflow_mode_version_id = modeVersionId, bulletin_board = true, worktree = false },
            meeting_model_override = new
            {
                provider_instance_id = providerInstanceId,
                model = "qwen-test"
            }
        }));

        Assert.NotNull(payload);
        Assert.Equal("继续执行", payload!.Content);
        Assert.Equal("queued-1", payload.ClientMessageId);
        Assert.Equal("full-access", payload.PermissionMode);
        Assert.Equal(modeVersionId, payload.ModeVersionId);
        Assert.Equal(providerInstanceId, payload.MeetingModelOverride?.ProviderInstanceId);
        Assert.Equal("qwen-test", payload.MeetingModelOverride?.Model);
        Assert.Equal(new SpaceRunOptions(true, true, true, modeVersionId, true, false), payload.SpaceOptions);
    }

    // ──────────────────────────────────────────────────────────
    // Supervision layer
    // ──────────────────────────────────────────────────────────

    [Fact]
    public async Task SupervisionAgent_ParsesVerdictFromReasoningWrappedOutput()
    {
        // The supervisor's verdict object is wrapped in a think block and a fence;
        // it must still parse to a real decision instead of escalating as unparsable.
        var client = new StubChatClient(
            "<think>\n证据充分，可以通过。\n</think>\n\n```json\n{\"decision\":\"pass\",\"reasons\":[\"证据充分\"],\"revise_task_indexes\":[]}\n```");
        var supervisor = new SupervisionAgent(new FakeFactory(new FakeChatResolver(true), client));
        var tasks = new[] { new PlannedTask { Title = "任务A", SuccessCriteria = ["完成"] } };
        var results = new[]
        {
            new StepResult { TaskNodeId = Guid.NewGuid(), AgentId = "x", Status = "completed", Summary = "任务A 完成", Evidence = ["任务A 完成"] }
        };

        var verdict = await supervisor.ReviewAsync("用户目标", tasks, results, 0, CancellationToken.None);

        Assert.Equal(SupervisionDecision.Pass, verdict.Decision);
        Assert.Contains("证据充分", verdict.Reasons);
    }

    [Fact]
    public async Task SupervisionAgent_ParsesEvidenceRefsFromVerdict()
    {
        var client = new StubChatClient(
            "{\"decision\":\"pass\",\"reasons\":[],\"revise_task_indexes\":[],\"criteria_verdicts\":[{\"task_key\":\"t\",\"criterion\":\"完成\",\"satisfied\":true,\"evidence\":\"测试通过\",\"evidence_refs\":[\"tool:shell\",\" task:t \",\"\"]}]}");
        var supervisor = new SupervisionAgent(new FakeFactory(new FakeChatResolver(true), client));
        var tasks = new[] { new PlannedTask { TaskKey = "t", Title = "任务A", SuccessCriteria = ["完成"] } };
        var results = new[]
        {
            new StepResult { TaskNodeId = Guid.NewGuid(), AgentId = "x", Status = "completed", Summary = "任务A 完成", Evidence = ["完成"] }
        };

        var verdict = await supervisor.ReviewAsync("用户目标", tasks, results, 0, null, CancellationToken.None, requireEvidenceRefs: true);

        var item = Assert.Single(verdict.CriterionVerdicts!);
        Assert.Equal(new[] { "tool:shell", "task:t" }, item.EvidenceRefs);
    }

    [Fact]
    public async Task SupervisionAgent_RequestsEvidenceRefsOnlyWhenRequired()
    {
        var client = new StubChatClient("{\"decision\":\"pass\",\"reasons\":[]}");
        var supervisor = new SupervisionAgent(new FakeFactory(new FakeChatResolver(true), client));
        var tasks = new[] { new PlannedTask { TaskKey = "t", Title = "任务A", SuccessCriteria = ["完成"] } };
        var results = Array.Empty<StepResult>();

        await supervisor.ReviewAsync("用户目标", tasks, results, 0, null, CancellationToken.None, requireEvidenceRefs: true);
        Assert.Contains("evidence_refs", client.LastInstructions, StringComparison.Ordinal);

        await supervisor.ReviewAsync("用户目标", tasks, results, 0, null, CancellationToken.None);
        Assert.DoesNotContain("evidence_refs", client.LastInstructions, StringComparison.Ordinal);
    }

    /// <summary>
    /// evidence_refs_required: a satisfied verdict must cite at least one reference.
    /// The missing-citation case escalates immediately — a revision round cannot
    /// manufacture a citation for evidence the supervisor did not have — while an
    /// unsatisfied verdict may omit references and keeps the normal revise path.
    /// </summary>
    [Theory]
    [InlineData(true, true, true, SupervisionDecision.Pass)]
    [InlineData(true, false, true, SupervisionDecision.Escalate)]
    [InlineData(false, false, true, SupervisionDecision.Revise)]
    [InlineData(false, true, true, SupervisionDecision.Revise)]
    [InlineData(true, false, false, SupervisionDecision.Pass)]
    public void EvidenceRefsGate_RequiresCitationsForSatisfiedVerdictsOnly(
        bool satisfied,
        bool withRefs,
        bool refsRequired,
        SupervisionDecision expected)
    {
        var task = new DurableTaskNode
        {
            TaskKey = "t",
            Status = "completed",
            SuccessCriteria = ["完成"],
            CriteriaVerdicts =
            [
                new CriterionVerdict("完成", satisfied, "worker evidence", "worker:agent", 0,
                    withRefs ? new[] { "tool:shell" } : null)
            ]
        };
        var pass = new SupervisionVerdict(SupervisionDecision.Pass, [], []);

        var verdict = FullDuplexRunEngine.EnforceCriterionFacts(
            [task], pass, revisionRound: 0, maxRevisionRounds: 2,
            requireSupervisorEvidence: false, evidenceRefsRequired: refsRequired);

        Assert.Equal(expected, verdict.Decision);
        if (satisfied && !withRefs && refsRequired)
        {
            Assert.Empty(verdict.ReviseTaskIndexes);
            Assert.Contains(verdict.Reasons, reason => reason.Contains("evidence_refs", StringComparison.Ordinal));
        }
    }

    // ──────────────────────────────────────────────────────────
    // Helpers
    // ──────────────────────────────────────────────────────────

    private static DmaeaRunContext Context(string goal) => new()
    {
        SessionId = Guid.NewGuid(),
        TenantId = Guid.NewGuid(),
        WorkspaceId = Guid.NewGuid(),
        UserGoal = goal,
        TriggerMessageId = Guid.NewGuid(),
        RunId = Guid.NewGuid()
    };

    private static AgentDefinition Planner() => new() { Id = Guid.NewGuid(), Name = "planner", Layer = "planning", AgentType = "planner", Enabled = true };
    private static AgentDefinition Executor() => new() { Id = Guid.NewGuid(), Name = "executor", Layer = "execution", AgentType = "executor", Enabled = true };

    private sealed class FakeFactory : IAgentChatClientFactory
    {
        private readonly FakeChatResolver _resolver;
        private readonly IChatClient? _client;
        public FakeFactory(FakeChatResolver resolver, IChatClient? client)
        {
            _resolver = resolver;
            _client = client;
        }

        public Task<ChatResolution> ResolveChatAsync(string routePurpose, CancellationToken cancellationToken = default)
            => _resolver.ResolveChatAsync(routePurpose, cancellationToken);

        public Task<IChatClient> CreateAsync(ChatResolution resolution, CancellationToken cancellationToken = default)
            => Task.FromResult<IChatClient>(_client ?? new StubChatClient("unused"));
    }

    private sealed class FakeChatResolver : IChatResolver
    {
        private readonly bool _available;
        private readonly string? _error;
        public FakeChatResolver(bool available, string? error = null)
        {
            _available = available;
            _error = error;
        }

        public Task<ChatResolution> ResolveChatAsync(string? routePurpose = null, CancellationToken cancellationToken = default)
            => Task.FromResult(_available
                ? new ChatResolution { IsAvailable = true, BaseUrl = "http://localhost", Model = "fake", ApiKey = "x", ModelId = "openai/fake" }
                : new ChatResolution { IsAvailable = false, Error = _error ?? "Chat route unavailable." });
    }

    private sealed class StubChatClient : IChatClient
    {
        private readonly string _text;
        public StubChatClient(string text) => _text = text;

        public string? LastInstructions { get; private set; }

        public void Dispose() { }

        public object? GetService(Type serviceType, object? serviceKey = null) => null;

        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default)
        {
            LastInstructions = options?.Instructions;
            return Task.FromResult(new ChatResponse(new ChatMessage(ChatRole.Assistant, _text)));
        }

        public IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(
            IEnumerable<ChatMessage> messages,
            ChatOptions? options = null,
            CancellationToken cancellationToken = default)
            => GetStreamingResponseAsyncCore(cancellationToken);

        private async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsyncCore(
            [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancellationToken)
        {
            await Task.Delay(1, cancellationToken);
            yield return new ChatResponseUpdate(ChatRole.Assistant, _text);
        }
    }

}
