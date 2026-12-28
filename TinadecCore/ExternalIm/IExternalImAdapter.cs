namespace TinadecCore.ExternalIm;

public sealed record ExternalImInboundEvent(
    string ConnectionId,
    string Platform,
    string ExternalMessageId,
    string ExternalChatId,
    string ExternalUserId,
    string ExternalDisplayName,
    string Text,
    string? ReplyContextToken = null,
    string? ThreadKey = null);

public sealed record ExternalImSendRequest(
    string ExternalChatId,
    string Text,
    string? DeepLink = null,
    string? ReplyContextToken = null,
    string? ThreadKey = null);

public sealed class ExternalImAdapterContext
{
    public required ExternalImConnectionRecord Connection { get; init; }
    public required IReadOnlyDictionary<string, string> Secrets { get; init; }
    public required HttpClient HttpClient { get; init; }
    public required Func<ExternalImInboundEvent, CancellationToken, Task> OnInboundAsync { get; init; }
    public required Action<string> OnStatusChanged { get; init; }
    public required Action<string> OnCursorUpdated { get; init; }
}

/// <summary>
/// Unified contract implemented by all 8 external IM long-connection / long-poll adapters.
/// </summary>
public interface IExternalImAdapter
{
    string Platform { get; }
    Task RunAsync(ExternalImAdapterContext context, CancellationToken cancellationToken);
    Task<string?> SendMessageAsync(
        ExternalImConnectionRecord connection,
        IReadOnlyDictionary<string, string> secrets,
        HttpClient httpClient,
        ExternalImSendRequest request,
        CancellationToken cancellationToken);
}

public interface IExternalImTextChunker
{
    static IReadOnlyList<string> Split(string text, int maxChars)
    {
        if (string.IsNullOrEmpty(text)) return [];
        if (maxChars <= 0 || text.Length <= maxChars) return [text];
        var chunks = new List<string>();
        for (var i = 0; i < text.Length; i += maxChars)
        {
            var len = Math.Min(maxChars, text.Length - i);
            chunks.Add(text.Substring(i, len));
        }
        return chunks;
    }
}
