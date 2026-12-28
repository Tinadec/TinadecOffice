using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;

namespace TinadecCore.ExternalIm.Adapters;

public sealed class SlackAdapter : IExternalImAdapter
{
    public string Platform => ExternalImPlatforms.Slack;

    private static string ApiBase(ExternalImConnectionRecord rec) =>
        rec.Settings.TryGetValue("api_base_url", out var b) && !string.IsNullOrWhiteSpace(b)
            ? b.TrimEnd('/')
            : "https://slack.com/api";

    public async Task RunAsync(ExternalImAdapterContext context, CancellationToken cancellationToken)
    {
        var wsUrl = context.Connection.Settings.TryGetValue("ws_url", out var u) ? u : string.Empty;
        if (string.IsNullOrWhiteSpace(wsUrl))
        {
            if (!context.Secrets.TryGetValue("app_token", out var appToken) || string.IsNullOrWhiteSpace(appToken))
                throw new InvalidOperationException("Slack app_token is required for Socket Mode.");
            using var openReq = new HttpRequestMessage(HttpMethod.Post, $"{ApiBase(context.Connection)}/apps.connections.open");
            openReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", appToken);
            using var openResp = await context.HttpClient.SendAsync(openReq, cancellationToken).ConfigureAwait(false);
            openResp.EnsureSuccessStatusCode();
            using var openDoc = await JsonDocument.ParseAsync(await openResp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken).ConfigureAwait(false);
            if (!openDoc.RootElement.TryGetProperty("ok", out var okEl) || !okEl.GetBoolean())
                throw new InvalidOperationException("Slack apps.connections.open failed.");
            wsUrl = openDoc.RootElement.GetProperty("url").GetString() ?? string.Empty;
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
            var envId = root.TryGetProperty("envelope_id", out var eid) ? eid.GetString() : null;
            var type = root.TryGetProperty("type", out var tEl) ? tEl.GetString() : null;
            if (!string.IsNullOrWhiteSpace(envId))
            {
                await DiscordAdapter.SendTextAsync(ws, JsonSerializer.Serialize(new { envelope_id = envId }), cancellationToken).ConfigureAwait(false);
            }
            if (type == "events_api" && root.TryGetProperty("payload", out var payload) && payload.TryGetProperty("event", out var ev))
            {
                if (ev.TryGetProperty("bot_id", out _)) continue;
                if (!ev.TryGetProperty("type", out var et) || et.GetString() != "message") continue;
                var text = ev.TryGetProperty("text", out var txt) ? txt.GetString() ?? "" : "";
                if (string.IsNullOrWhiteSpace(text)) continue;
                var msgId = ev.TryGetProperty("client_msg_id", out var cid) ? cid.GetString() ?? "" :
                    ev.TryGetProperty("ts", out var tsEl) ? tsEl.GetString() ?? "" : Guid.NewGuid().ToString("N");
                var ch = ev.TryGetProperty("channel", out var chEl) ? chEl.GetString() ?? "" : "";
                var user = ev.TryGetProperty("user", out var uEl) ? uEl.GetString() ?? "slack_user" : "slack_user";
                var threadTs = ev.TryGetProperty("thread_ts", out var ttEl) ? ttEl.GetString() : null;

                await context.OnInboundAsync(new ExternalImInboundEvent(
                    context.Connection.Id, Platform, msgId, ch, user, user, text, ThreadKey: threadTs), cancellationToken).ConfigureAwait(false);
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
        if (!secrets.TryGetValue("bot_token", out var botToken) || string.IsNullOrWhiteSpace(botToken))
            return null;
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{ApiBase(connection)}/chat.postMessage");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", botToken);
        req.Content = JsonContent.Create(new
        {
            channel = request.ExternalChatId,
            text = request.Text,
            thread_ts = request.ThreadKey
        });
        using var resp = await httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false);
        if (!resp.IsSuccessStatusCode) return null;
        using var doc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken).ConfigureAwait(false);
        return doc.RootElement.TryGetProperty("ts", out var tsEl) ? tsEl.GetString() : "slack_ok";
    }
}
