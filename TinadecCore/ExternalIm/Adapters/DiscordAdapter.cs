using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace TinadecCore.ExternalIm.Adapters;

public sealed class DiscordAdapter : IExternalImAdapter
{
    public string Platform => ExternalImPlatforms.Discord;

    private static string ApiBase(ExternalImConnectionRecord rec) =>
        rec.Settings.TryGetValue("api_base_url", out var b) && !string.IsNullOrWhiteSpace(b)
            ? b.TrimEnd('/')
            : "https://discord.com/api/v10";

    private static string GatewayUrl(ExternalImConnectionRecord rec) =>
        rec.Settings.TryGetValue("ws_url", out var u) && !string.IsNullOrWhiteSpace(u)
            ? u
            : "wss://gateway.discord.gg/?v=10&encoding=json";

    public async Task RunAsync(ExternalImAdapterContext context, CancellationToken cancellationToken)
    {
        if (!context.Secrets.TryGetValue("bot_token", out var token) || string.IsNullOrWhiteSpace(token))
            throw new InvalidOperationException("Discord bot_token is required.");

        using var ws = new ClientWebSocket();
        await ws.ConnectAsync(new Uri(GatewayUrl(context.Connection)), cancellationToken).ConfigureAwait(false);
        context.OnStatusChanged("connected");

        using var hbCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var buf = new byte[64 * 1024];
        long? seq = null;
        Task? hbTask = null;

        try
        {
            while (ws.State == WebSocketState.Open && !cancellationToken.IsCancellationRequested)
            {
                var raw = await ReceiveTextAsync(ws, buf, cancellationToken).ConfigureAwait(false);
                if (raw is null) break;
                using var doc = JsonDocument.Parse(raw);
                var root = doc.RootElement;
                if (root.TryGetProperty("s", out var sEl) && sEl.ValueKind == JsonValueKind.Number)
                    seq = sEl.GetInt64();
                var op = root.TryGetProperty("op", out var opEl) ? opEl.GetInt32() : -1;
                if (op == 10)
                {
                    var ms = root.GetProperty("d").GetProperty("heartbeat_interval").GetInt32();
                    hbTask = Task.Run(async () =>
                    {
                        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(Math.Max(ms, 5000)));
                        while (await timer.WaitForNextTickAsync(hbCts.Token).ConfigureAwait(false))
                        {
                            var hb = JsonSerializer.Serialize(new { op = 1, d = seq });
                            await SendTextAsync(ws, hb, hbCts.Token).ConfigureAwait(false);
                        }
                    }, hbCts.Token);

                    var identify = JsonSerializer.Serialize(new
                    {
                        op = 2,
                        d = new
                        {
                            token,
                            intents = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15),
                            properties = new { os = "windows", browser = "tinadec-office", device = "tinadec-office" }
                        }
                    });
                    await SendTextAsync(ws, identify, cancellationToken).ConfigureAwait(false);
                }
                else if (op == 0 && root.TryGetProperty("t", out var tEl) && tEl.GetString() == "MESSAGE_CREATE")
                {
                    var d = root.GetProperty("d");
                    var author = d.GetProperty("author");
                    if (author.TryGetProperty("bot", out var isBot) && isBot.GetBoolean()) continue;
                    var content = d.TryGetProperty("content", out var cEl) ? cEl.GetString() ?? "" : "";
                    if (string.IsNullOrWhiteSpace(content)) continue;
                    var msgId = d.GetProperty("id").GetString() ?? "";
                    var chId = d.GetProperty("channel_id").GetString() ?? "";
                    var uid = author.GetProperty("id").GetString() ?? "";
                    var uname = author.TryGetProperty("username", out var unEl) ? unEl.GetString() ?? uid : uid;

                    await context.OnInboundAsync(new ExternalImInboundEvent(
                        context.Connection.Id, Platform, msgId, chId, uid, uname, content), cancellationToken).ConfigureAwait(false);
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
        if (!secrets.TryGetValue("bot_token", out var token) || string.IsNullOrWhiteSpace(token))
            return null;
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{ApiBase(connection)}/channels/{request.ExternalChatId}/messages");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bot", token);
        req.Content = JsonContent.Create(new { content = request.Text });
        using var resp = await httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false);
        if (!resp.IsSuccessStatusCode) return null;
        using var doc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken).ConfigureAwait(false);
        return doc.RootElement.TryGetProperty("id", out var idEl) ? idEl.GetString() : "discord_ok";
    }

    internal static async Task SendTextAsync(ClientWebSocket ws, string text, CancellationToken ct) =>
        await ws.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, ct).ConfigureAwait(false);

    internal static async Task<string?> ReceiveTextAsync(ClientWebSocket ws, byte[] buffer, CancellationToken ct)
    {
        using var ms = new MemoryStream();
        WebSocketReceiveResult result;
        do
        {
            result = await ws.ReceiveAsync(buffer, ct).ConfigureAwait(false);
            if (result.MessageType == WebSocketMessageType.Close) return null;
            ms.Write(buffer, 0, result.Count);
        } while (!result.EndOfMessage);
        return Encoding.UTF8.GetString(ms.ToArray());
    }
}
