using System.Diagnostics;
using System.Text.Json;
using Microsoft.Extensions.AI;
using TinadecCore.Abstractions.Ports;

namespace TinadecCore.DmaEA;

internal static class HarnessRuntimeAdapter
{
    private static readonly ActivitySource ActivitySource = new("TinadecCore.Harness");
    internal const int DefaultMaxOutputTokens = ModelParameters.DefaultMaxOutputTokens;

    internal sealed record GovernanceTurn(string RawText, string AnswerText, ModelUsage? Usage)
    {
        public bool HasAnswer => !string.IsNullOrWhiteSpace(AnswerText);
        public string AnswerOr(string fallback) => HasAnswer ? AnswerText : fallback;
    }

    internal static async Task<GovernanceTurn> RunGovernanceTurnAsync(
        IChatClient chatClient, string id, string name, ChatOptions chatOptions, string prompt,
        CancellationToken cancellationToken, IReadOnlyList<AIContent>? userParts = null)
    {
        if (chatOptions.Tools?.OfType<AIFunction>().FirstOrDefault(tool => tool.UnderlyingMethod is not null) is { } callable)
            throw new InvalidOperationException($"Tinadec Harness accepts only declarative tools; '{callable.Name}' is callable. TinadecCore owns authorization and dispatch.");

        chatOptions.MaxOutputTokens ??= DefaultMaxOutputTokens;
        using var activity = ActivitySource.StartActivity("governance.turn");
        activity?.SetTag("agent.id", id);
        activity?.SetTag("agent.name", name);
        var message = new ChatMessage(ChatRole.User, [new TextContent(prompt), .. userParts ?? []]);
        var response = await chatClient.GetResponseAsync([message], chatOptions, cancellationToken).ConfigureAwait(false);
        return new GovernanceTurn(response.Text, ModelOutputText.AnswerText(response.Text), NormalizeUsage(response.Usage));
    }

    internal static ValueTask<IReadOnlyList<ChatMessage>> CompactWorkerConversationAsync(
        ChatMessage goal, IReadOnlyList<ChatMessage> history, int maxHistoryMessages, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var limit = Math.Max(2, maxHistoryMessages - 1);
        if (history.Count <= limit) return new([goal, .. history]);

        var starts = new List<int>();
        var index = 0;
        while (index < history.Count)
        {
            starts.Add(index);
            var message = history[index++];
            if (message.Role != ChatRole.Assistant) continue;
            var calls = message.Contents.OfType<FunctionCallContent>().ToDictionary(call => call.CallId,
                call => ExecutionAgent.VisualOutputLabel(call.Name, call.CallId));
            while (index < history.Count && history[index].Role == ChatRole.Tool)
            {
                var results = history[index].Contents.OfType<FunctionResultContent>().ToArray();
                if (results.Length == 0 || !results.All(result => calls.ContainsKey(result.CallId))) break;
                index++;
                while (index < history.Count && history[index].Role == ChatRole.User &&
                       history[index].Contents is [TextContent label, ..] && calls.ContainsValue(label.Text))
                    index++;
            }
        }

        const int minimumPreservedGroups = 2;
        var first = 0;
        while (starts.Count - first > minimumPreservedGroups && history.Count - starts[first] > limit) first++;
        return new([goal, .. history.Skip(starts[first])]);
    }

    internal static ModelUsage? NormalizeUsage(UsageDetails? usage) => usage is null ? null : new(
        usage.InputTokenCount, usage.OutputTokenCount, usage.TotalTokenCount, usage.CachedInputTokenCount,
        usage.ReasoningTokenCount, usage.AdditionalCounts is { Count: > 0 } counts ? new Dictionary<string, long>(counts) : null);

    internal static ModelUsage? AddUsage(ModelUsage? current, ModelUsage? next)
    {
        if (current is null) return next;
        if (next is null) return current;

        static long? Add(long? left, long? right) =>
            left is null && right is null ? null : left.GetValueOrDefault() + right.GetValueOrDefault();

        var additional = current.AdditionalCounts?.ToDictionary();
        if (next.AdditionalCounts is { Count: > 0 } counts)
        {
            additional ??= new(StringComparer.Ordinal);
            foreach (var (key, value) in counts) additional[key] = additional.GetValueOrDefault(key) + value;
        }

        return new(Add(current.InputTokens, next.InputTokens), Add(current.OutputTokens, next.OutputTokens),
            Add(current.TotalTokens, next.TotalTokens), Add(current.CachedInputTokens, next.CachedInputTokens),
            Add(current.ReasoningTokens, next.ReasoningTokens), additional);
    }

    internal static string? SerializeUsage(ModelUsage? usage) => usage is null ? null : JsonSerializer.Serialize(usage);

    internal static ModelUsage? UsageSince(ModelUsage? current, ModelUsage? baseline)
    {
        if (current is null || baseline is null) return current;
        static long? Delta(long? value, long? before) => value - before.GetValueOrDefault();
        return new(Delta(current.InputTokens, baseline.InputTokens), Delta(current.OutputTokens, baseline.OutputTokens),
            Delta(current.TotalTokens, baseline.TotalTokens), Delta(current.CachedInputTokens, baseline.CachedInputTokens),
            Delta(current.ReasoningTokens, baseline.ReasoningTokens), current.AdditionalCounts?.ToDictionary(
                pair => pair.Key, pair => pair.Value - (baseline.AdditionalCounts?.GetValueOrDefault(pair.Key) ?? 0)));
    }

    internal static long BudgetTokens(ModelUsage? usage) =>
        usage?.TotalTokens ?? (usage?.InputTokens).GetValueOrDefault() + (usage?.OutputTokens).GetValueOrDefault();
}
