using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;

namespace TinadecCore.ExternalIm.Adapters;

/// <summary>
/// DingTalk Stream mode outbound WebSocket adapter.
/// </summary>
public sealed class DingTalkAdapter : IExternalImAdapter
{
    public string Platform => ExternalImPlatforms.DingTalk;

    private static string ApiBase(ExternalImConnectionRecord rec) =>
        rec.Settings.TryGetValue("api_base_url", out var b) && !string.IsNullOrWhiteSpace(b)
            ? b.TrimEnd('/')
            : "https://api.dingtalk.com";

    public async Task RunAsync(ExternalImAdapterContext context, CancellationToken cancellationToken)
    {
        if (!context.Secrets.TryGetValue("client_id", out var clientId) || !context.Secrets.TryGetValue("client_secret", out var clientSecret))
            throw new InvalidOperationException("DingTalk client_id and client_secret are required.");

        var wsUrl = context.Connection.Settings.TryGetValue("ws_url", out var u) ? u : string.Empty;
        if (string.IsNullOrWhiteSpace(wsUrl))
        {
            using var resp = await context.HttpClient.PostAsJsonAsync($"{ApiBase(context.Connection)}/v1.0/gateway/connections/open", new
            {
                clientId,
                clientSecret,
                subscriptions = new[] { new { type = "CALLBACK", topic = "/v1.0/im/bot/messages/get" } },
                ua = "tinadec-office/1.0"
            }, cancellationToken).ConfigureAwait(false);
            resp.EnsureSuccessStatusCode();
            using var doc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken).ConfigureAwait(false);
            var endpoint = doc.RootElement.GetProperty("endpoint").GetString() ?? "";
            var ticket = doc.RootElement.TryGetProperty("ticket", out var tEl) ? tEl.GetString() : null;
            wsUrl = string.IsNullOrEmpty(ticket) ? endpoint : $"{endpoint}?ticket={Uri.EscapeDataString(ticket)}";
        }

        using var ws = new ClientWebSocket();
        await ws.ConnectAsync(new Uri(wsUrl), cancellationToken).ConfigureAwait(false);
        context.OnStatusChanged("connected");
        var buf = new byte[64 * 1024];

        while (ws.State == WebSocketState.Open && !cancellationToken.IsCancellationRequested)
        {
            var raw = await DiscordAdapter.ReceiveTextAsync(ws, buf, cancellationToken).ConfigureAwait(false);
            if (raw is null) break;
            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            var type = root.TryGetProperty("type", out var tEl) ? tEl.GetString() : "";
            var headers = root.TryGetProperty("headers", out var hEl) ? hEl : default;
            var msgIdHdr = headers.ValueKind == JsonValueKind.Object && headers.TryGetProperty("messageId", out var mEl) ? mEl.GetString() ?? "" : "";
            var topic = headers.ValueKind == JsonValueKind.Object && headers.TryGetProperty("topic", out var tpEl) ? tpEl.GetString() ?? "" : "";
            var dataStr = root.TryGetProperty("data", out var dEl) ? dEl.GetString() ?? "{}" : "{}";

            if (type == "SYSTEM" && topic == "ping")
            {
                await DiscordAdapter.SendTextAsync(ws, JsonSerializer.Serialize(new
                {
                    code = 200,
                    headers = new { contentType = "application/json", messageId = msgIdHdr },
                    message = "OK",
                    data = dataStr
                }), cancellationToken).ConfigureAwait(false);
                continue;
            }
            if (type != "CALLBACK") continue;
            using var inner = JsonDocument.Parse(dataStr);
            var ir = inner.RootElement;
            var extMsgId = ir.TryGetProperty("msgId", out var idEl) ? idEl.GetString() ?? "" : "";
            var convId = ir.TryGetProperty("conversationId", out var cEl) ? cEl.GetString() ?? "" : "";
            var uid = ir.TryGetProperty("senderStaffId", out var sEl) ? sEl.GetString() ?? "dt_user" : "dt_user";
            var nick = ir.TryGetProperty("senderNick", out var nEl) ? nEl.GetString() ?? uid : uid;
            var content = ir.TryGetProperty("text", out var txEl) && txEl.TryGetProperty("content", out var tcEl) ? tcEl.GetString() ?? "" : "";
            if (!string.IsNullOrWhiteSpace(extMsgId) && !string.IsNullOrWhiteSpace(content))
            {
                await context.OnInboundAsync(new ExternalImInboundEvent(
                    context.Connection.Id, Platform, extMsgId, convId, uid, nick, content.Trim()), cancellationToken).ConfigureAwait(false);
            }
            await DiscordAdapter.SendTextAsync(ws, JsonSerializer.Serialize(new
            {
                code = 200,
                headers = new { contentType = "application/json", messageId = msgIdHdr },
                message = "OK",
                data = "{\"response\":{\"ok\":true}}"
            }), cancellationToken).ConfigureAwait(false);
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
            return resp.IsSuccessStatusCode ? $"dt_{Guid.NewGuid():N}" : null;
        }
        return null;
    }
}
