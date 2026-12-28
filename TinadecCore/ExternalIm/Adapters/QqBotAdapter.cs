using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;

namespace TinadecCore.ExternalIm.Adapters;

/// <summary>
/// QQ Official Bot Gateway WSS adapter.
/// </summary>
public sealed class QqBotAdapter : IExternalImAdapter
{
    public string Platform => ExternalImPlatforms.Qq;

    private static string ApiBase(ExternalImConnectionRecord rec) =>
        rec.Settings.TryGetValue("api_base_url", out var b) && !string.IsNullOrWhiteSpace(b)
            ? b.TrimEnd('/')
            : "https://api.sgroup.qq.com";

    private static async Task<string?> GetTokenAsync(IReadOnlyDictionary<string, string> secrets, HttpClient httpClient, CancellationToken ct)
    {
        if (!secrets.TryGetValue("app_id", out var appId) || !secrets.TryGetValue("client_secret", out var secret))
            return null;
        using var resp = await httpClient.PostAsJsonAsync("https://bots.qq.com/app/getAppAccessToken", new { appId, clientSecret = secret }, ct).ConfigureAwait(false);
        if (!resp.IsSuccessStatusCode) return null;
        using var doc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(ct).ConfigureAwait(false), cancellationToken: ct).ConfigureAwait(false);
        return doc.RootElement.TryGetProperty("access_token", out var tok) ? tok.GetString() : null;
    }

    public async Task RunAsync(ExternalImAdapterContext context, CancellationToken cancellationToken)
    {
        var token = await GetTokenAsync(context.Secrets, context.HttpClient, cancellationToken).ConfigureAwait(false)
            ?? throw new InvalidOperationException("QQ Bot access token failed.");

        var wsUrl = context.Connection.Settings.TryGetValue("ws_url", out var u) ? u : string.Empty;
        if (string.IsNullOrWhiteSpace(wsUrl))
        {
            using var gwReq = new HttpRequestMessage(HttpMethod.Get, $"{ApiBase(context.Connection)}/gateway");
            gwReq.Headers.Authorization = new AuthenticationHeaderValue("QQBot", token);
            using var gwResp = await context.HttpClient.SendAsync(gwReq, cancellationToken).ConfigureAwait(false);
            gwResp.EnsureSuccessStatusCode();
            using var gwDoc = await JsonDocument.ParseAsync(await gwResp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken).ConfigureAwait(false);
            wsUrl = gwDoc.RootElement.GetProperty("url").GetString() ?? "";
        }

        using var ws = new ClientWebSocket();
        await ws.ConnectAsync(new Uri(wsUrl), cancellationToken).ConfigureAwait(false);
        context.OnStatusChanged("connected");
        using var hbCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        Task? hbTask = null;
        int? lastSeq = null;
        var buf = new byte[64 * 1024];

        try
        {
            while (ws.State == WebSocketState.Open && !cancellationToken.IsCancellationRequested)
            {
                var raw = await DiscordAdapter.ReceiveTextAsync(ws, buf, cancellationToken).ConfigureAwait(false);
                if (raw is null) break;
                using var doc = JsonDocument.Parse(raw);
                var root = doc.RootElement;
                if (root.TryGetProperty("s", out var sEl) && sEl.ValueKind == JsonValueKind.Number)
                    lastSeq = sEl.GetInt32();
                var op = root.TryGetProperty("op", out var opEl) ? opEl.GetInt32() : -1;
                if (op == 10)
                {
                    var iv = root.GetProperty("d").GetProperty("heartbeat_interval").GetInt32();
                    hbTask = Task.Run(async () =>
                    {
                        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(Math.Max(iv, 5000)));
                        while (await timer.WaitForNextTickAsync(hbCts.Token).ConfigureAwait(false))
                        {
                            await DiscordAdapter.SendTextAsync(ws, JsonSerializer.Serialize(new { op = 1, d = lastSeq }), hbCts.Token).ConfigureAwait(false);
                        }
                    }, hbCts.Token);
                    await DiscordAdapter.SendTextAsync(ws, JsonSerializer.Serialize(new
                    {
                        op = 2,
                        d = new
                        {
                            token = $"QQBot {token}",
                            intents = (1 << 25) | (1 << 30), // GROUP_AND_C2C_EVENT | PUBLIC_GUILD_MESSAGES
                            shard = new[] { 0, 1 }
                        }
                    }), cancellationToken).ConfigureAwait(false);
                }
                else if (op == 0 && root.TryGetProperty("t", out var tEl))
                {
                    var evtName = tEl.GetString() ?? "";
                    if (evtName != "C2C_MESSAGE_CREATE" && evtName != "GROUP_AT_MESSAGE_CREATE" && evtName != "AT_MESSAGE_CREATE") continue;
                    var d = root.GetProperty("d");
                    var msgId = d.TryGetProperty("id", out var idEl) ? idEl.GetString() ?? "" : "";
                    var content = d.TryGetProperty("content", out var cEl) ? cEl.GetString() ?? "" : "";
                    var chatId = d.TryGetProperty("group_openid", out var goEl) ? goEl.GetString() ?? "" :
                        d.TryGetProperty("channel_id", out var chEl) ? chEl.GetString() ?? "" : "";
                    var author = d.TryGetProperty("author", out var aEl) ? aEl : default;
                    var uid = author.ValueKind == JsonValueKind.Object && author.TryGetProperty("user_openid", out var uo) ? uo.GetString() ?? "qq_user" : "qq_user";
                    if (string.IsNullOrWhiteSpace(chatId)) chatId = uid;
                    if (string.IsNullOrWhiteSpace(msgId) || string.IsNullOrWhiteSpace(content)) continue;

                    await context.OnInboundAsync(new ExternalImInboundEvent(
                        context.Connection.Id, Platform, msgId, chatId, uid, uid, content.Trim(), ThreadKey: msgId), cancellationToken).ConfigureAwait(false);
                }
            }
        }
        finally
        {
            hbCts.Cancel();
            if (hbTask is not null) try { await hbTask.ConfigureAwait(false); } catch { }
        }
    }

    public async Task<string?> SendMessageAsync(
        ExternalImConnectionRecord connection,
        IReadOnlyDictionary<string, string> secrets,
        HttpClient httpClient,
        ExternalImSendRequest request,
        CancellationToken cancellationToken)
    {
        var token = await GetTokenAsync(secrets, httpClient, cancellationToken).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(token)) return null;
        var path = connection.Settings.TryGetValue("mode", out var m) && m == "group"
            ? $"/v2/groups/{request.ExternalChatId}/messages"
            : $"/v2/users/{request.ExternalChatId}/messages";
        using var req = new HttpRequestMessage(HttpMethod.Post, ApiBase(connection) + path);
        req.Headers.Authorization = new AuthenticationHeaderValue("QQBot", token);
        req.Content = JsonContent.Create(new { content = request.Text, msg_type = 0, msg_id = request.ThreadKey });
        using var resp = await httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false);
        return resp.IsSuccessStatusCode ? $"qq_{Guid.NewGuid():N}" : null;
    }
}
