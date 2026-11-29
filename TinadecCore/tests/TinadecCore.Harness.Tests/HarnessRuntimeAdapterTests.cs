using System.Diagnostics;
using System.Text.Json;
using Microsoft.Extensions.AI;
using TinadecCore.Abstractions.Ports;
using TinadecCore.DmaEA;

namespace TinadecCore.Harness.Tests;

public sealed class HarnessRuntimeAdapterTests
{
    [Fact]
    public async Task GovernanceTurnSendsDeclarationsAndRecordsOnlyAgentIdentity()
    {
        const string id = "test.governance";
        Activity? span = null;
        using var listener = new ActivityListener
        {
            ShouldListenTo = source => source.Name == "TinadecCore.Harness",
            Sample = (ref ActivityCreationOptions<ActivityContext> _) => ActivitySamplingResult.AllData,
            ActivityStopped = activity => { if (Equals(activity.GetTagItem("agent.id"), id)) span = activity; }
        };
        ActivitySource.AddActivityListener(listener);
        var schema = JsonSerializer.SerializeToElement(new { type = "object" });
        var options = new ChatOptions { Instructions = "private instructions", Tools = [AIFunctionFactory.CreateDeclaration("lookup", "private arguments", schema, null)] };
        var image = new DataContent(new byte[] { 1, 2 }, "image/png");
        using var client = new TurnClient((messages, receivedOptions) =>
        {
            var message = Assert.Single(messages);
            Assert.Equal(ChatRole.User, message.Role);
            Assert.Equal("private prompt", Assert.IsType<TextContent>(message.Contents[0]).Text);
            Assert.Same(image, message.Contents[1]);
            Assert.Same(options, receivedOptions);
            Assert.Equal(HarnessRuntimeAdapter.DefaultMaxOutputTokens, receivedOptions!.MaxOutputTokens);
            return new ChatResponse(new ChatMessage(ChatRole.Assistant, "<think>private reasoning</think>private answer"))
                { Usage = new UsageDetails { InputTokenCount = 12, OutputTokenCount = 5, TotalTokenCount = 17 } };
        });

        var turn = await HarnessRuntimeAdapter.RunGovernanceTurnAsync(client, id, "reviewer", options, "private prompt", default, [image]);

        Assert.Contains("private reasoning", turn.RawText);
        Assert.Equal("private answer", turn.AnswerText);
        Assert.True(turn.HasAnswer);
        Assert.Equal(17, turn.Usage!.TotalTokens);
        Assert.NotNull(span);
        Assert.Equal(new Dictionary<string, object?> { ["agent.id"] = id, ["agent.name"] = "reviewer" }, span.TagObjects.ToDictionary());
        Assert.Empty(span.Events);
    }

    [Fact]
    public async Task GovernanceTurnRejectsCallableToolsBeforeCallingTheClient()
    {
        var options = new ChatOptions { Tools = [AIFunctionFactory.Create(() => "wrote", "write_file")] };
        using var client = new TurnClient((_, _) => throw new NotSupportedException());
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => HarnessRuntimeAdapter.RunGovernanceTurnAsync(
            client, "operation.review", "reviewer", options, "goal", default));
        Assert.Contains("declarative tools", error.Message);
        Assert.Contains("write_file", error.Message);
        Assert.Contains("owns authorization and dispatch", error.Message);
    }

    [Fact]
    public async Task GovernanceTurnPreservesTheProviderException()
    {
        foreach (var error in new Exception[] { new OperationCanceledException(), new InvalidOperationException("rate limit") })
        {
            using var client = new TurnClient((_, _) => throw error);
            Assert.Same(error, await Record.ExceptionAsync(() => HarnessRuntimeAdapter.RunGovernanceTurnAsync(
                client, "operation.review", "reviewer", new ChatOptions(), "goal", default)));
        }
    }

    [Fact]
    public void UsageSinceMergesOnlyNewCountsFromParallelWorkers()
    {
        var baseline = new ModelUsage(10, 2, null, AdditionalCounts: new Dictionary<string, long> { ["requests"] = 1 });
        var worker = HarnessRuntimeAdapter.NormalizeUsage(new UsageDetails
        {
            InputTokenCount = 3, OutputTokenCount = 1, CachedInputTokenCount = 2, ReasoningTokenCount = 1,
            AdditionalCounts = new() { ["requests"] = 2 }
        });
        var delta = HarnessRuntimeAdapter.UsageSince(HarnessRuntimeAdapter.AddUsage(baseline, worker), baseline);
        var total = HarnessRuntimeAdapter.AddUsage(HarnessRuntimeAdapter.AddUsage(baseline, delta), delta)!;
        Assert.Equal(16, total.InputTokens);
        Assert.Equal(4, total.OutputTokens);
        Assert.Null(total.TotalTokens);
        Assert.Equal(4, total.CachedInputTokens);
        Assert.Equal(2, total.ReasoningTokens);
        Assert.Equal(5, total.AdditionalCounts!["requests"]);
        Assert.Equal(20, HarnessRuntimeAdapter.BudgetTokens(total));
    }

    [Fact]
    public async Task CompactionKeepsCallsResultsAndVisualOutputInTheSameGroup()
    {
        var goal = new ChatMessage(ChatRole.User, "goal");
        var history = new List<ChatMessage> { new(ChatRole.User, "oldest") };
        foreach (var turn in new[] { "old", "keep" })
        {
            history.Add(new(ChatRole.Assistant, [new FunctionCallContent(turn, "read"), new FunctionCallContent(turn + "-2", "scan")]));
            history.Add(new(ChatRole.Tool, [new FunctionResultContent(turn, "image")]));
            history.Add(new(ChatRole.User, [new TextContent($"[Visual output from tool 'read' (call {turn})]"), new DataContent(new byte[] { 1 }, "image/png")]));
            history.Add(new(ChatRole.Tool, [new FunctionResultContent(turn + "-2", "done")]));
        }
        history.Add(new(ChatRole.User, "continue"));

        var compacted = await HarnessRuntimeAdapter.CompactWorkerConversationAsync(goal, history, 4, default);
        Assert.Equal(new[] { goal }.Concat(history.TakeLast(5)), compacted);
        var original = await HarnessRuntimeAdapter.CompactWorkerConversationAsync(goal, history, history.Count + 1, default);
        Assert.Equal(new[] { goal }.Concat(history), original);
    }

    private sealed class TurnClient(Func<IEnumerable<ChatMessage>, ChatOptions?, ChatResponse> respond) : IChatClient
    {
        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null,
            CancellationToken cancellationToken = default) => Task.FromResult(respond(messages, options));
        public IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(IEnumerable<ChatMessage> messages,
            ChatOptions? options = null, CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public object? GetService(Type serviceType, object? serviceKey = null) => null;
        public void Dispose() { }
    }
}
