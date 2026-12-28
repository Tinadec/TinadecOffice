using System.Net.Http.Json;
using System.Text.Json;

namespace TinadecCore.ExternalIm.Adapters;

public sealed class TelegramAdapter : IExternalImAdapter
{
    public string Platform => ExternalImPlatforms.Telegram;

    private static string ApiBase(ExternalImConnectionRecord rec) =>
        rec.Settings.TryGetValue("api_base_url", out var b) && !string.IsNullOrWhiteSpace(b)
            ? b.TrimEnd('/')
            : "https://api.telegram.org";

    public async Task RunAsync(ExternalImAdapterContext context, CancellationToken cancellationToken)
    {
        if (!context.Secrets.TryGetValue("bot_token", out var token) || string.IsNullOrWhiteSpace(token))
            throw new InvalidOperationException("Telegram bot_token is required.");

        var apiBase = ApiBase(context.Connection);
        long offset = 0;
        if (long.TryParse(context.Connection.LastCursor, out var saved))
            offset = saved;

        context.OnStatusChanged("connected");
        while (!cancellationToken.IsCancellationRequested)
        {
            var url = $"{apiBase}/bot{token}/getUpdates?offset={offset}&timeout=20";
            using var resp = await context.HttpClient.GetAsync(url, cancellationToken).ConfigureAwait(false);
            resp.EnsureSuccessStatusCode();
            await using var stream = await resp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
            using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: cancellationToken).ConfigureAwait(false);

            if (!doc.RootElement.TryGetProperty("ok", out var okEl) || !okEl.GetBoolean())
                continue;
            if (!doc.RootElement.TryGetProperty("result", out var results) || results.ValueKind != JsonValueKind.Array)
                continue;

            foreach (var upd in results.EnumerateArray())
            {
                if (upd.TryGetProperty("update_id", out var uidEl) && uidEl.TryGetInt64(out var uid) && uid >= offset)
                {
                    offset = uid + 1;
                    context.OnCursorUpdated(offset.ToString());
                }
                if (!upd.TryGetProperty("message", out var msgEl) || msgEl.ValueKind != JsonValueKind.Object)
                    continue;
                if (!msgEl.TryGetProperty("text", out var txtEl) || txtEl.ValueKind != JsonValueKind.String)
                    continue;
                var text = txtEl.GetString() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(text)) continue;

                var msgId = msgEl.TryGetProperty("message_id", out var midEl) ? midEl.ToString() : Guid.NewGuid().ToString("N");
                var chatId = msgEl.TryGetProperty("chat", out var chatEl) && chatEl.TryGetProperty("id", out var cidEl) ? cidEl.ToString() : string.Empty;
                var fromEl = msgEl.TryGetProperty("from", out var f) ? f : default;
                var userId = fromEl.ValueKind == JsonValueKind.Object && fromEl.TryGetProperty("id", out var fidEl) ? fidEl.ToString() : "tg_user";
                var name = fromEl.ValueKind == JsonValueKind.Object && fromEl.TryGetProperty("username", out var fnEl) ? fnEl.GetString() ?? userId : userId;

                await context.OnInboundAsync(new ExternalImInboundEvent(
                    context.Connection.Id,
                    Platform,
                    msgId,
                    chatId,
                    userId,
                    name,
                    text), cancellationToken).ConfigureAwait(false);
            }
        }
    }

    public async Task<string?> SendMessageAsync(
        ExternalImConnectionRecord connection,
        IReadOnlyDictionary<string, string> secrets,
        HttpClient httpClient,
        ExternalImSendRequest request,
        CancellationToken cancellationToken)
    {
        if (!secrets.TryGetValue("bot_token", out var token) || string.IsNullOrWhiteSpace(token))
            return null;
        var apiBase = ApiBase(connection);
        object payload = string.IsNullOrWhiteSpace(request.DeepLink)
            ? new { chat_id = request.ExternalChatId, text = request.Text }
            : new
            {
                chat_id = request.ExternalChatId,
                text = request.Text,
                reply_markup = new
                {
                    inline_keyboard = new[]
                    {
                        new[] { new { text = "在 Denv 中查看", url = request.DeepLink } }
                    }
                }
            };
        using var resp = await httpClient.PostAsJsonAsync($"{apiBase}/bot{token}/sendMessage", payload, cancellationToken).ConfigureAwait(false);
        if (!resp.IsSuccessStatusCode) return null;
        using var doc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken).ConfigureAwait(false);
        return doc.RootElement.TryGetProperty("result", out var r) && r.TryGetProperty("message_id", out var m) ? m.ToString() : "tg_ok";
    }
}
