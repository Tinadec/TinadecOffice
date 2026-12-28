using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;

namespace TinadecCore.ExternalIm.Adapters;

/// <summary>
/// WeCom intelligent bot <c>openws</c> outbound long-connection adapter.
/// </summary>
public sealed class WeComAdapter : IExternalImAdapter
{
    public string Platform => ExternalImPlatforms.WeCom;

    private static string WsUrl(ExternalImConnectionRecord rec) =>
        rec.Settings.TryGetValue("openws_url", out var u) && !string.IsNullOrWhiteSpace(u)
            ? u
            : "wss://openws.work.weixin.qq.com";

    public async Task RunAsync(ExternalImAdapterContext context, CancellationToken cancellationToken)
    {
        if (!context.Secrets.TryGetValue("bot_id", out var botId) || !context.Secrets.TryGetValue("bot_secret", out var secret))
            throw new InvalidOperationException("WeCom bot_id and bot_secret are required.");

        using var ws = new ClientWebSocket();
        await ws.ConnectAsync(new Uri(WsUrl(context.Connection)), cancellationToken).ConfigureAwait(false);
        var sub = JsonSerializer.Serialize(new
        {
            cmd = "aibot_subscribe",
            headers = new { req_id = $"sub_{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}" },
            body = new { bot_id = botId, secret }
        });
        await DiscordAdapter.SendTextAsync(ws, sub, cancellationToken).ConfigureAwait(false);
        context.OnStatusChanged("connected");

        var buf = new byte[64 * 1024];
        while (ws.State == WebSocketState.Open && !cancellationToken.IsCancellationRequested)
        {
            var raw = await DiscordAdapter.ReceiveTextAsync(ws, buf, cancellationToken).ConfigureAwait(false);
            if (raw is null) break;
            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            var cmd = root.TryGetProperty("cmd", out var cmdEl) ? cmdEl.GetString() : null;
            if (cmd == "ping")
            {
                var reqId = root.TryGetProperty("headers", out var h) && h.TryGetProperty("req_id", out var rid) ? rid.GetString() : "";
                await DiscordAdapter.SendTextAsync(ws, JsonSerializer.Serialize(new { cmd = "pong", headers = new { req_id = reqId } }), cancellationToken).ConfigureAwait(false);
                continue;
            }
            if (cmd != "aibot_msg_callback" || !root.TryGetProperty("body", out var body)) continue;
            var msgId = body.TryGetProperty("msgid", out var mid) ? mid.GetString() ?? "" : "";
            var chatId = body.TryGetProperty("chatid", out var cid) ? cid.GetString() ?? "" : "";
            var uid = body.TryGetProperty("from", out var f) && f.TryGetProperty("userid", out var u) ? u.GetString() ?? "wecom_user" : "wecom_user";
            var content = body.TryGetProperty("text", out var t) && t.TryGetProperty("content", out var c) ? c.GetString() ?? "" : "";
            if (string.IsNullOrWhiteSpace(msgId) || string.IsNullOrWhiteSpace(content)) continue;

            await context.OnInboundAsync(new ExternalImInboundEvent(
                context.Connection.Id, Platform, msgId, chatId, uid, uid, content.Trim()), cancellationToken).ConfigureAwait(false);
        }
    }

    public async Task<string?> SendMessageAsync(
        ExternalImConnectionRecord connection,
        IReadOnlyDictionary<string, string> secrets,
        HttpClient httpClient,
        ExternalImSendRequest request,
        CancellationToken cancellationToken)
    {
        if (connection.Settings.TryGetValue("webhook_url", out var webhook) && !string.IsNullOrWhiteSpace(webhook))
        {
            using var resp = await httpClient.PostAsJsonAsync(webhook, new
            {
                msgtype = "text",
                text = new { content = request.Text }
            }, cancellationToken).ConfigureAwait(false);
            return resp.IsSuccessStatusCode ? $"wecom_{Guid.NewGuid():N}" : null;
        }
        return null;
    }
}
