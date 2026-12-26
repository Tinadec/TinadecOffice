using System.Text.Json;
using TinadecCore.Abstractions.Ports;
using TinadecCore.DmaEA;

namespace TinadecCore.Harness.Tests;

public sealed class SpaceCompositionTests
{
    [Fact]
    public void SpecificationReviewProjectsTheEntireDocument_AndRejectsOversizeProposals()
    {
        var text = "# Requirements\n" + new string('规', 2000) + "\nTHE_END";
        var json = JsonSerializer.Serialize(new { stage = "requirements", document = text });
        var projection = ApprovalEvidenceProjector.Project("spec_propose", json);
        using var args = JsonDocument.Parse(projection.Arguments);
        Assert.Equal(text, args.RootElement.GetProperty("document").GetString());
        var stored = ApprovalEvidenceProjector.Encode(projection);
        Assert.True(stored.Length <= ApprovalEvidenceProjector.MaximumDigestLength);
        Assert.True(ApprovalEvidenceProjector.TryDecode(stored, out var restored));
        using var restoredArgs = JsonDocument.Parse(restored.Arguments);
        Assert.Equal(text, restoredArgs.RootElement.GetProperty("document").GetString());
        Assert.Null(ApprovalEvidenceProjector.SpecificationArguments("requirements", new string('x', 3001)));
        Assert.Null(ApprovalEvidenceProjector.SpecificationArguments("requirements", new string('"', 3000)));
    }
    private static FrozenRunConfigurationV1 Configuration(SpaceRunOptions options) => new(
        FrozenRunConfigurationV1.CurrentSchemaVersion, "baseline", 1, Guid.NewGuid(), "space", "ask",
        new(2, 16, 4), new(2, 2, true), new(true, 2), new(65536, 128, true),
        new(true, 8, [], []), new("test", true, true, 60, 0), [], [], [])
    {
        SpaceOptions = options,
        ToolManifest =
        [
            new("read_file", "read", JsonSerializer.SerializeToElement(new { }), "low", false, false, "safe", []),
            new("write_file", "write", JsonSerializer.SerializeToElement(new { }), "medium", true, true, "unsafe", []),
        ],
    };

    [Fact]
    public void PlanGate_ReadsAndConversationStayOpen_WritesWaitForActualPlan()
    {
        var config = Configuration(new(PlanFirst: true));
        var checkpoint = new FullDuplexCheckpointV1();
        var task = new DurableTaskNode();
        Assert.Null(FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, task, new() { ToolId = "read_file" }));
        Assert.Contains("plan_update", FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, task, new() { ToolId = "write_file" }));
        task.Plan = [new("Change the verified file", "pending")];
        Assert.Null(FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, task, new() { ToolId = "write_file" }));
        Assert.Null(FullDuplexRunEngine.SpaceToolRefusal(Configuration(new()), checkpoint, new(), new() { ToolId = "write_file" }));
    }

    [Fact]
    public void ModelCannotSpoofProvisioningUsingTheReservedCallId()
    {
        var config = Configuration(new(PlanFirst: true, SpecEnabled: true, Worktree: true));
        var call = new WorkerToolTurn { CallId = "core-space-worktree", ToolId = "write_file" };
        Assert.NotNull(FullDuplexRunEngine.SpaceToolRefusal(config, new(), new() { IsSpacePreparation = true }, call));
        call.IsSpaceWorktreeProvisioning = true;
        Assert.NotNull(FullDuplexRunEngine.SpaceToolRefusal(config, new(), new() { IsSpacePreparation = true }, call));
        call.ToolId = "git_worktree_create";
        Assert.Null(FullDuplexRunEngine.SpaceToolRefusal(config, new(), new() { IsSpacePreparation = true }, call));
    }

    [Fact]
    public void SpecEnforcesOrderedDocumentReviewAndBlocksImplementation()
    {
        var config = Configuration(new(SpecEnabled: true, MultiAgent: true));
        var checkpoint = new FullDuplexCheckpointV1();
        var task = new DurableTaskNode();
        WorkerToolTurn Proposal(string stage, string document) => new()
        { ToolId = "spec_propose", ArgumentsJson = JsonSerializer.Serialize(new { stage, document }) };
        Assert.NotNull(FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, task, Proposal("tasks", "- [ ] Write tests")));
        Assert.Null(FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, task, Proposal("requirements", "A requirement")));
        Assert.NotNull(FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, task, new() { ToolId = "write_file" }));
        Assert.NotNull(FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, task, new() { ToolId = "task_dispatch" }));
        foreach (var stage in new[] { "requirements", "design", "tasks" })
            checkpoint.SpaceSpecDocuments.Add(new(stage, stage, "hash", checkpoint.SpaceSpecDocuments.Count + 1, "execution"));
        Assert.Null(FullDuplexRunEngine.SpaceToolRefusal(config, checkpoint, task, new() { ToolId = "write_file" }));
        Assert.True(FullDuplexRunEngine.SpacePreparationReady(config, checkpoint));
    }

    [Fact]
    public void CollaborationOffNarrowsBothToolsAndSpawnAuthority()
    {
        RuntimeAgentDefinition root = new("meeting", "operation", "conversation", "on_demand",
            ["user.respond", "agent.create_temporary"], true, "full")
        { AllowedTools = ["read_file", "task_dispatch", "task_wait", "tina_chat_execute_intent"] };
        var narrowed = Assert.Single(SpaceCompositionPolicy.Narrow([root], new()));
        Assert.Equal(["read_file"], narrowed.AllowedTools);
        Assert.Equal(["user.respond"], narrowed.Capabilities);
        Assert.Empty(narrowed.AllowedDispatchTargets!);
    }

    [Fact]
    public void QueueTaskWorktree_AssignsDistinctBranchesPerTaskInSameRun()
    {
        var runId = Guid.NewGuid();
        var config = Configuration(new(MultiAgent: true)) with
        {
            Workspace = new FrozenWorkspaceBinding(Guid.NewGuid(), @"C:\repo", [], true, "main", [], false, WorkspacePathContracts.AbsoluteInRoot)
        };
        var checkpoint = new FullDuplexCheckpointV1 { RunId = runId };
        var taskA = new DurableTaskNode { TaskId = Guid.NewGuid(), TaskKey = "tax-fixer", Worktree = true };
        var taskB = new DurableTaskNode { TaskId = Guid.NewGuid(), TaskKey = "config-guard", Worktree = true };

        Assert.True(FullDuplexRunEngine.QueueTaskWorktree(config, checkpoint, taskA));
        Assert.True(FullDuplexRunEngine.QueueTaskWorktree(config, checkpoint, taskB));

        using var argsA = JsonDocument.Parse(Assert.Single(taskA.ToolTurns).ArgumentsJson);
        using var argsB = JsonDocument.Parse(Assert.Single(taskB.ToolTurns).ArgumentsJson);
        var branchA = argsA.RootElement.GetProperty("branch").GetString()!;
        var branchB = argsB.RootElement.GetProperty("branch").GetString()!;

        Assert.StartsWith($"tinadec/task-{runId.ToString("N")[..8]}-", branchA, StringComparison.Ordinal);
        Assert.StartsWith($"tinadec/task-{runId.ToString("N")[..8]}-", branchB, StringComparison.Ordinal);
        Assert.NotEqual(branchA, branchB);
    }

    [Fact]
    public void TaskWriteScopeRefusal_BlocksOutOfScopeEditsPreApproval_AndAllowsScopedWorktreeEdits()
    {
        var worktreeRoot = Path.Combine(Path.GetTempPath(), "ws-scope-test", ".tinadec", "worktrees", "task-1");
        var config = Configuration(new(MultiAgent: true)) with
        {
            Workspace = new FrozenWorkspaceBinding(Guid.NewGuid(), Path.Combine(Path.GetTempPath(), "ws-scope-test"), [], true, "main", [], false, WorkspacePathContracts.AbsoluteInRoot)
        };
        var checkpoint = new FullDuplexCheckpointV1();
        var task = new DurableTaskNode
        {
            TaskKey = "config-guard",
            Worktree = true,
            TaskWorktreePath = worktreeRoot,
            WriteScope = ["src/config.js", "docs/"]
        };

        var denied = new WorkerToolTurn
        {
            ToolId = "replace_lines",
            ArgumentsJson = JsonSerializer.Serialize(new { filepath = Path.Combine(worktreeRoot, "src", "pricing.js") })
        };
        var refusal = FullDuplexRunEngine.TaskWriteScopeRefusal(config, checkpoint, task, denied);
        Assert.NotNull(refusal);
        Assert.Contains("outside write_scope", refusal, StringComparison.Ordinal);

        var wrongRoot = new WorkerToolTurn
        {
            ToolId = "insert_line",
            ArgumentsJson = JsonSerializer.Serialize(new { filepath = Path.Combine(config.Workspace!.RootPath, "src", "config.js") })
        };
        Assert.Contains("outside write_scope", FullDuplexRunEngine.TaskWriteScopeRefusal(config, checkpoint, task, wrongRoot), StringComparison.Ordinal);

        var allowedExact = new WorkerToolTurn
        {
            ToolId = "insert_line",
            ArgumentsJson = JsonSerializer.Serialize(new { filepath = Path.Combine(worktreeRoot, "src", "config.js") })
        };
        Assert.Null(FullDuplexRunEngine.TaskWriteScopeRefusal(config, checkpoint, task, allowedExact));

        var allowedDir = new WorkerToolTurn
        {
            ToolId = "write_file",
            ArgumentsJson = JsonSerializer.Serialize(new { filepath = Path.Combine(worktreeRoot, "docs", "notes.md") })
        };
        Assert.Null(FullDuplexRunEngine.TaskWriteScopeRefusal(config, checkpoint, task, allowedDir));

        var readAllowed = new WorkerToolTurn
        {
            ToolId = "read_file",
            ArgumentsJson = JsonSerializer.Serialize(new { filepath = Path.Combine(worktreeRoot, "src", "pricing.js") })
        };
        Assert.Null(FullDuplexRunEngine.TaskWriteScopeRefusal(config, checkpoint, task, readAllowed));
    }

    [Fact]
    public void DropDeliveredBoardInterruptions_RemovesOnlyDeliveredBoardSeqs_AndPreservesHumanSteers()
    {
        var task = new DurableTaskNode
        {
            Interruptions =
            [
                new(1, "[LIVE TEAM BOARD MESSAGE #3 from @tax-fixer (handoff)]: done", null, 0, DateTimeOffset.UtcNow),
                new(1, "[LIVE TEAM BOARD MESSAGE #4 from @config-guard (handoff)]: done", null, 0, DateTimeOffset.UtcNow),
                new(1, "[LIVE TEAM BOARD MESSAGE #5 from @reviewer (review)]: new note", null, 0, DateTimeOffset.UtcNow),
                new(1, "[DIRECT HUMAN STEER -> @coordinator]: keep going", null, 0, DateTimeOffset.UtcNow),
            ]
        };

        FullDuplexRunEngine.DropDeliveredBoardInterruptions(task, new HashSet<long> { 3, 4 });

        Assert.Equal(2, task.Interruptions.Count);
        Assert.Contains(task.Interruptions, i => i.Steering.Contains("#5", StringComparison.Ordinal));
        Assert.Contains(task.Interruptions, i => i.Steering.Contains("DIRECT HUMAN STEER", StringComparison.Ordinal));
    }
}
