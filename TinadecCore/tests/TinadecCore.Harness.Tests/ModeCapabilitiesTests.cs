using System.Text.Json;
using Microsoft.Extensions.AI;
using TinadecCore.Abstractions.Ports;
using TinadecCore.AgentConfiguration;
using TinadecCore.DmaEA;
using Xunit;

namespace TinadecCore.Harness.Tests;

public sealed class ModeCapabilitiesTests
{
    private static FrozenRunConfigurationV1 BuildConfig(
        SpaceRunOptions? defaultOptions = null,
        SpaceRunOptions? spaceOptions = null) =>
        new(
            FrozenRunConfigurationV1.CurrentSchemaVersion,
            "hash",
            1,
            Guid.NewGuid(),
            "mode:test:1",
            "default",
            new SpawnPolicy(2, 16, 6),
            new SchedulingPolicy(2, 2, true),
            new SupervisionPolicy(false, 2),
            new ContextPolicy(65536, 24, true) { Strategy = "managed" },
            new MemoryPolicy(false, 8, ["workspace"], ["fact"]),
            new ToolRuntimePolicy("none", true, true, 60, 24),
            [],
            [],
            [])
        {
            DefaultOptions = defaultOptions,
            SpaceOptions = spaceOptions,
        };

    [Fact]
    public void SpaceRunOptionsJson_parses_all_new_capability_options_in_snake_and_camel_case()
    {
        var pid = Guid.NewGuid();
        using var snake = JsonDocument.Parse($$"""
        {
          "plan_first": true,
          "spec_enabled": false,
          "multi_agent": true,
          "bulletin_board": true,
          "worktree": true,
          "advisor_enabled": true,
          "advisor_model": { "provider_instance_id": "{{pid}}", "model": "claude-opus-4-6" },
          "swarm_board": true,
          "hierarchical_delegation": true,
          "peer_delegation": true,
          "strict_review_gate": true,
          "persistent_run": true,
          "max_parallel_workers": 6,
          "max_worker_turns": 64
        }
        """);
        var parsedSnake = SpaceRunOptionsJson.Parse(snake.RootElement, rejectUnknownFields: true);
        Assert.True(parsedSnake.AdvisorEnabled);
        Assert.Equal(pid, parsedSnake.AdvisorModel?.ProviderInstanceId);
        Assert.Equal("claude-opus-4-6", parsedSnake.AdvisorModel?.Model);
        Assert.True(parsedSnake.SwarmBoard);
        Assert.True(parsedSnake.HierarchicalDelegation);
        Assert.True(parsedSnake.PeerDelegation);
        Assert.True(parsedSnake.StrictReviewGate);
        Assert.True(parsedSnake.PersistentRun);
        Assert.Equal(6, parsedSnake.MaxParallelWorkers);
        Assert.Equal(64, parsedSnake.MaxWorkerTurns);

        using var camel = JsonDocument.Parse($$"""
        {
          "advisorEnabled": true,
          "advisorModel": { "providerInstanceId": "{{pid}}", "modelId": "gpt-5.4" },
          "swarmBoard": true,
          "hierarchicalDelegation": true,
          "peerDelegation": true,
          "strictReviewGate": true,
          "persistentRun": true,
          "maxParallelWorkers": 8,
          "maxWorkerTurns": 96
        }
        """);
        var parsedCamel = SpaceRunOptionsJson.Parse(camel.RootElement, rejectUnknownFields: true);
        Assert.True(parsedCamel.AdvisorEnabled);
        Assert.Equal("gpt-5.4", parsedCamel.AdvisorModel?.Model);
        Assert.Equal(8, parsedCamel.MaxParallelWorkers);
        Assert.Equal(96, parsedCamel.MaxWorkerTurns);
    }

    [Fact]
    public void GraphValidation_preserves_legacy_canonical_default_options_and_emits_new_fields_only_when_active()
    {
        using var legacyDoc = JsonDocument.Parse("""
        {
          "plan_first": true,
          "spec_enabled": false,
          "multi_agent": false,
          "bulletin_board": false,
          "worktree": false
        }
        """);
        var legacyCanonical = GraphValidation.NormalizeDefaultOptionsJson(legacyDoc.RootElement, "test");
        Assert.Equal(
            """{"bulletin_board":false,"multi_agent":false,"plan_first":true,"spec_enabled":false,"worktree":false}""",
            legacyCanonical);

        using var richDoc = JsonDocument.Parse("""
        {
          "plan_first": false,
          "spec_enabled": false,
          "multi_agent": true,
          "bulletin_board": true,
          "worktree": true,
          "hierarchical_delegation": true,
          "strict_review_gate": true,
          "max_parallel_workers": 6
        }
        """);
        var richCanonical = GraphValidation.NormalizeDefaultOptionsJson(richDoc.RootElement, "test");
        Assert.NotNull(richCanonical);
        Assert.Contains("\"hierarchical_delegation\":true", richCanonical);
        Assert.Contains("\"strict_review_gate\":true", richCanonical);
        Assert.Contains("\"max_parallel_workers\":6", richCanonical);
        Assert.DoesNotContain("advisor_enabled", richCanonical);
        Assert.DoesNotContain("persistent_run", richCanonical);
    }

    [Fact]
    public void GraphValidation_rejects_out_of_range_parallel_workers_and_turns()
    {
        using var badParallel = JsonDocument.Parse("""{"max_parallel_workers": 99}""");
        Assert.ThrowsAny<Exception>(() => GraphValidation.NormalizeDefaultOptionsJson(badParallel.RootElement, "test"));

        using var badTurns = JsonDocument.Parse("""{"max_worker_turns": 2}""");
        Assert.ThrowsAny<Exception>(() => GraphValidation.NormalizeDefaultOptionsJson(badTurns.RootElement, "test"));
    }

    [Fact]
    public void SpaceToolRefusal_blocks_root_coordinator_direct_mutations_under_hierarchical_delegation()
    {
        var config = BuildConfig(defaultOptions: new SpaceRunOptions(MultiAgent: true, HierarchicalDelegation: true));
        var checkpoint = new FullDuplexCheckpointV1 { RunId = Guid.NewGuid(), SessionId = Guid.NewGuid() };
        var coordinatorTask = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "coordinator",
            IsCoordinatorTask = true,
        };
        var writeTurn = new WorkerToolTurn { CallId = "c1", ToolId = "write_file", ArgumentsJson = "{}" };
        var readTurn = new WorkerToolTurn { CallId = "c2", ToolId = "read_file", ArgumentsJson = "{}" };
        var spawnTurn = new WorkerToolTurn { CallId = "c3", ToolId = "team_spawn", ArgumentsJson = "{}" };

        var writeRefusal = FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, coordinatorTask, writeTurn);
        Assert.NotNull(writeRefusal);
        Assert.Contains("Hierarchical orchestration", writeRefusal);
        Assert.Null(FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, coordinatorTask, readTurn));
        Assert.Null(FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, coordinatorTask, spawnTurn));
    }

    [Fact]
    public void FeatureInstructions_and_effective_context_strategy_reflect_persistent_and_advisor_flags()
    {
        var opts = new SpaceRunOptions(
            AdvisorEnabled: true,
            SwarmBoard: true,
            HierarchicalDelegation: true,
            PeerDelegation: true,
            StrictReviewGate: true,
            PersistentRun: true,
            MaxParallelWorkers: 6,
            MaxWorkerTurns: 64);

        var text = SpaceCompositionPolicy.FeatureInstructions(opts);
        Assert.Contains("consult_advisor", text);
        Assert.Contains("team_tasks", text);
        Assert.Contains("Hierarchical orchestration", text);
        Assert.Contains("peer_list_nodes", text);
        Assert.Contains("Strict review gate", text);
        Assert.Contains("Persistent long-horizon", text);
        Assert.Contains("6 concurrent workers", text);
        Assert.Contains("64 turns", text);

        var config = BuildConfig(defaultOptions: new SpaceRunOptions(PersistentRun: true));
        Assert.Equal("deep_curator", FullDuplexRunEngine.ResolveEffectiveContextStrategy(config));
    }

    [Fact]
    public void CollectRunWorktreeSpecs_deduplicates_inherited_child_tasks_sharing_parent_worktree_path()
    {
        var wtPath = Path.Combine(Path.GetTempPath(), "tinadec-test-wt", "task-lead");
        var cp = new FullDuplexCheckpointV1
        {
            RunId = Guid.NewGuid(),
            SessionId = Guid.NewGuid(),
            Teammates =
            [
                new DurableTeammateState { Handle = "pricing-lead", AgentSlug = "global_engineering", WorktreePath = wtPath, BranchName = "tinadec/lead" },
                new DurableTeammateState { Handle = "test-scout", AgentSlug = "search", WorktreePath = wtPath, BranchName = "tinadec/lead" }
            ],
            Tasks =
            [
                new DurableTaskNode { TaskId = Guid.NewGuid(), TaskKey = "pricing-lead", TeammateHandle = "pricing-lead", Worktree = true, TaskWorktreePath = wtPath, TaskWorktreeBranch = "tinadec/lead" },
                new DurableTaskNode { TaskId = Guid.NewGuid(), TaskKey = "test-scout", TeammateHandle = "test-scout", Worktree = false, TaskWorktreePath = wtPath, TaskWorktreeBranch = "tinadec/lead" }
            ]
        };

        var specs = FullDuplexRunEngine.CollectRunWorktreeSpecs(cp, [], out var missing);
        Assert.Empty(missing);
        var single = Assert.Single(specs);
        Assert.Equal("pricing-lead", single.Handle);
    }

    [Fact]
    public void EnforceTaskOutcomeFacts_replaces_stale_pass_reasons_when_overriding_to_revise()
    {
        var tasks = new List<DurableTaskNode>
        {
            new() { TaskId = Guid.NewGuid(), TaskKey = "lead", Status = "completed", ResultSummary = "Done" },
            new() { TaskId = Guid.NewGuid(), TaskKey = "reviewer", Status = "blocked", ResultSummary = "Worktree read blocked" }
        };
        var passVerdict = new SupervisionVerdict(SupervisionDecision.Pass, ["All criteria verified."], []);

        var enforced = FullDuplexRunEngine.EnforceTaskOutcomeFacts(tasks, passVerdict, revisionRound: 0, maxRevisionRounds: 2);
        Assert.Equal(SupervisionDecision.Revise, enforced.Decision);
        Assert.DoesNotContain(enforced.Reasons, r => r.Contains("All criteria verified", StringComparison.Ordinal));
        Assert.Contains(enforced.Reasons, r => r.Contains("task_outcome:reviewer:blocked", StringComparison.Ordinal));
    }

    [Fact]
    public void DeferredToolGroups_does_not_auto_unlock_tinadec_config_on_ordinary_mode_or_memory_prompts()
    {
        var tools = new List<WorkerToolDescriptor>
        {
            new("read_file", "read", JsonDocument.Parse("{}").RootElement.Clone()),
            new("tinadec_mode_apply", "apply mode", JsonDocument.Parse("{}").RootElement.Clone()),
            new("tinadec_agent_apply", "apply agent", JsonDocument.Parse("{}").RootElement.Clone())
        };
        var codingCheckpoint = new FullDuplexCheckpointV1 { UserGoal = "请以指挥模式修复内存泄漏和定价 bug" };
        var codingTools = DeferredToolGroups.Apply(tools, codingCheckpoint);
        Assert.DoesNotContain(codingTools, t => t.ToolId == "tinadec_mode_apply");
        Assert.Contains(codingTools, t => t.ToolId == DeferredToolGroups.EnableToolId);

        var configCheckpoint = new FullDuplexCheckpointV1 { UserGoal = "请帮我编辑智能体配置并发布自定义模式" };
        var configTools = DeferredToolGroups.Apply(tools, configCheckpoint);
        Assert.Contains(configTools, t => t.ToolId == "tinadec_mode_apply");
    }

    [Fact]
    public void FreezeSpawnableTemplates_trims_unavailable_workspace_and_browser_tools_fail_closed()
    {
        var template = new FrozenSpawnableTemplate(
            "global_engineering",
            Guid.NewGuid(),
            Guid.NewGuid(),
            "hash-eng",
            "task_executor",
            ["read_file", "write_file", "browser_click", "git_commit", "create_workspace", "consult_advisor"],
            ["task.dispatch"]);

        // Free-chat projectless manifest only authorizes Core virtual tools.
        var projectlessManifest = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "create_workspace",
            "consult_advisor"
        };

        var frozenProjectless = FullDuplexRunCoordinator.FreezeSpawnableTemplates([template], projectlessManifest);
        Assert.Single(frozenProjectless);
        Assert.Equal(["create_workspace", "consult_advisor"], frozenProjectless[0].ToolCeiling);

        // Code-only workspace manifest without browser_* trims browser_click fail-closed.
        var codeOnlyManifest = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "read_file",
            "write_file",
            "git_commit"
        };

        var frozenCodeOnly = FullDuplexRunCoordinator.FreezeSpawnableTemplates([template], codeOnlyManifest);
        Assert.Equal(["read_file", "write_file", "git_commit"], frozenCodeOnly[0].ToolCeiling);
    }

    [Fact]
    public async Task ExecutionAgent_DisambiguatesDuplicateAndMissingCallIds_AndMarksMalformedCallRecoverable()
    {
        var duplicateBatchResponse = new ChatResponse(new ChatMessage(ChatRole.Assistant,
        [
            new FunctionCallContent("call_0", "read_file", new Dictionary<string, object?> { ["path"] = "a.ts" }),
            new FunctionCallContent("call_0", "read_file", new Dictionary<string, object?> { ["path"] = "b.ts" }),
            new FunctionCallContent("", "stat", new Dictionary<string, object?> { ["path"] = "c.ts" })
        ]));
        var agent = new ExecutionAgent(new SingleResponseFactory(duplicateBatchResponse));
        var ctx = new DmaeaRunContext
        {
            SessionId = Guid.NewGuid(),
            TenantId = Guid.NewGuid(),
            WorkspaceId = Guid.NewGuid(),
            UserGoal = "Inspect files",
            TriggerMessageId = Guid.NewGuid(),
            RunId = Guid.NewGuid()
        };
        var def = new AgentDefinition { Id = Guid.NewGuid(), Name = "meeting", Layer = "operation", AgentType = "meeting", Enabled = true };
        var task = new PlannedTask { TaskKey = "solo", Title = "Inspect files" };

        var turn = await agent.GetNextTurnAsync(ctx, def, task, [], [], null, 24, CancellationToken.None);
        Assert.True(turn.IsAvailable);
        Assert.Null(turn.Error);
        Assert.False(turn.RecoverableFormatError);
        Assert.Equal(3, turn.Calls.Count);
        Assert.Equal(3, turn.Calls.Select(c => c.CallId).Distinct(StringComparer.Ordinal).Count());

        var malformedCall = new FunctionCallContent("call_bad", "write_file")
        {
            Exception = new JsonException("Unexpected end of JSON in tool arguments")
        };
        var malformedAgent = new ExecutionAgent(new SingleResponseFactory(
            new ChatResponse(new ChatMessage(ChatRole.Assistant, [malformedCall]))));
        var malformedTurn = await malformedAgent.GetNextTurnAsync(ctx, def, task, [], [], null, 24, CancellationToken.None);
        Assert.True(malformedTurn.IsAvailable);
        Assert.True(malformedTurn.RecoverableFormatError);
        Assert.Contains("write_file", malformedTurn.Error, StringComparison.Ordinal);
    }

    [Fact]
    public void SoloMaster_CompletesNaturallyWithoutSyntheticCriterionEcho_WhileHonoringExplicitBlockedAndToolFailures()
    {
        var workerId = Guid.NewGuid();
        var soloTask = new DurableTaskNode
        {
            TaskId = Guid.NewGuid(),
            TaskKey = "solo",
            Title = "修复登录页校验 bug",
            WorkerAssignmentReason = "solo_master",
            SuccessCriteria = [FullDuplexRunEngine.DefaultTopLevelSuccessCriterion]
        };

        var natural = FullDuplexRunEngine.BuildWorkerStepResult(soloTask, workerId, "已修复登录页校验问题，并通过全部单元测试。");
        Assert.Equal("completed", natural.Status);
        Assert.Single(natural.CriterionVerdicts);
        Assert.True(natural.CriterionVerdicts[0].Satisfied);

        var blocked = FullDuplexRunEngine.BuildWorkerStepResult(soloTask, workerId, "缺少数据库连接串。\nTASK_OUTCOME: blocked");
        Assert.Equal("blocked", blocked.Status);

        soloTask.ToolTurns.Add(new WorkerToolTurn { CallId = "c1", ToolId = "shell", ToolSuccess = false, ResultJson = "{\"success\":false}" });
        var unresolved = FullDuplexRunEngine.BuildWorkerStepResult(soloTask, workerId, "已经修好了。\nTASK_OUTCOME: completed");
        Assert.Equal("failed", unresolved.Status);
    }

    private sealed class SingleResponseFactory(ChatResponse response) : IAgentChatClientFactory
    {
        public Task<ChatResolution> ResolveChatAsync(string routePurpose, CancellationToken cancellationToken = default) =>
            Task.FromResult(new ChatResolution { IsAvailable = true, Model = "fake", Protocol = "openai-chat" });

        public Task<IChatClient> CreateAsync(ChatResolution resolution, CancellationToken cancellationToken = default) =>
            Task.FromResult<IChatClient>(new SingleResponseClient(response));

        private sealed class SingleResponseClient(ChatResponse response) : IChatClient
        {
            public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default) =>
                Task.FromResult(response);

            public async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null, [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancellationToken = default)
            {
                await Task.Yield();
                yield return new ChatResponseUpdate(ChatRole.Assistant, response.Text ?? string.Empty);
            }

            public object? GetService(Type serviceType, object? serviceKey = null) => null;
            public void Dispose() { }
        }
    }
}
