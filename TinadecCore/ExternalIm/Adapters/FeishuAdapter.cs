using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace TinadecCore.ExternalIm.Adapters;

/// <summary>
/// Feishu/Lark outbound long-connection adapter using the official <c>/callback/ws/endpoint</c>
/// endpoint and a minimal zero-dependency <c>pbbp2.Frame</c> protobuf codec.
/// </summary>
public sealed class FeishuAdapter : IExternalImAdapter
{
    public string Platform => ExternalImPlatforms.Feishu;

    private static string ApiBase(ExternalImConnectionRecord rec) =>
        rec.Settings.TryGetValue("api_base_url", out var b) && !string.IsNullOrWhiteSpace(b)
            ? b.TrimEnd('/')
            : "https://open.feishu.cn";

    public async Task RunAsync(ExternalImAdapterContext context, CancellationToken cancellationToken)
    {
        var apiBase = ApiBase(context.Connection);
        var wsUrl = context.Connection.Settings.TryGetValue("ws_url", out var u) ? u : string.Empty;
        var pingIntervalSec = 120;
        var serviceId = 0;

        if (string.IsNullOrWhiteSpace(wsUrl))
        {
            if (!context.Secrets.TryGetValue("app_id", out var appId) || !context.Secrets.TryGetValue("app_secret", out var appSecret))
                throw new InvalidOperationException("Feishu app_id and app_secret are required.");
            using var resp = await context.HttpClient.PostAsJsonAsync(
                $"{apiBase}/callback/ws/endpoint",
                new { AppID = appId, AppSecret = appSecret },
                cancellationToken).ConfigureAwait(false);
            resp.EnsureSuccessStatusCode();
            using var doc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken).ConfigureAwait(false);
            if (!doc.RootElement.TryGetProperty("code", out var codeEl) || codeEl.GetInt32() != 0)
                throw new InvalidOperationException("Feishu /callback/ws/endpoint returned non-zero code.");
            var data = doc.RootElement.GetProperty("data");
            wsUrl = data.GetProperty("URL").GetString() ?? string.Empty;
            if (data.TryGetProperty("ClientConfig", out var cc) && cc.TryGetProperty("PingInterval", out var pi))
                pingIntervalSec = Math.Max(15, pi.GetInt32());
            var sidIdx = wsUrl.IndexOf("service_id=", StringComparison.Ordinal);
            if (sidIdx >= 0)
            {
                var tail = wsUrl[(sidIdx + "service_id=".Length)..];
                var amp = tail.IndexOf('&');
                if (amp >= 0) tail = tail[..amp];
                int.TryParse(tail, out serviceId);
            }
        }

        using var ws = new ClientWebSocket();
        await ws.ConnectAsync(new Uri(wsUrl), cancellationToken).ConfigureAwait(false);
        context.OnStatusChanged("connected");

        using var pingCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var pingTask = Task.Run(async () =>
        {
            using var timer = new PeriodicTimer(TimeSpan.FromSeconds(pingIntervalSec));
            while (await timer.WaitForNextTickAsync(pingCts.Token).ConfigureAwait(false))
            {
                var ping = EncodePbbp2Frame(new Pbbp2Frame(0, 0, serviceId, 0, [("type", "ping")], null, null, null));
                await ws.SendAsync(ping, WebSocketMessageType.Binary, true, pingCts.Token).ConfigureAwait(false);
            }
        }, pingCts.Token);

        var buf = new byte[64 * 1024];
        try
        {
            while (ws.State == WebSocketState.Open && !cancellationToken.IsCancellationRequested)
            {
                using var ms = new MemoryStream();
                WebSocketReceiveResult r;
                do
                {
                    r = await ws.ReceiveAsync(buf, cancellationToken).ConfigureAwait(false);
                    if (r.MessageType == WebSocketMessageType.Close) return;
                    ms.Write(buf, 0, r.Count);
                } while (!r.EndOfMessage);

                var bytes = ms.ToArray();
                if (r.MessageType == WebSocketMessageType.Text)
                {
                    await HandleEventJsonAsync(context, Encoding.UTF8.GetString(bytes), cancellationToken).ConfigureAwait(false);
                    continue;
                }

                var frame = DecodePbbp2Frame(bytes);
                if (frame.Method == 0) continue; // pong
                if (frame.Payload is { Length: > 0 })
                {
                    await HandleEventJsonAsync(context, Encoding.UTF8.GetString(frame.Payload), cancellationToken).ConfigureAwait(false);
                }
                var ackPayload = Encoding.UTF8.GetBytes("{\"code\":200}");
                var ack = EncodePbbp2Frame(frame with { Payload = ackPayload });
                await ws.SendAsync(ack, WebSocketMessageType.Binary, true, cancellationToken).ConfigureAwait(false);
            }
        }
        finally
        {
            pingCts.Cancel();
            try { await pingTask.ConfigureAwait(false); } catch { }
        }
    }

    private async Task HandleEventJsonAsync(ExternalImAdapterContext context, string rawJson, CancellationToken ct)
    {
        using var doc = JsonDocument.Parse(rawJson);
        var root = doc.RootElement;
        if (!root.TryGetProperty("event", out var ev) || ev.ValueKind != JsonValueKind.Object) return;
        if (!ev.TryGetProperty("message", out var msg)) return;
        var msgId = msg.TryGetProperty("message_id", out var mid) ? mid.GetString() ?? "" : "";
        var chatId = msg.TryGetProperty("chat_id", out var cid) ? cid.GetString() ?? "" : "";
        var contentRaw = msg.TryGetProperty("content", out var ctEl) ? ctEl.GetString() ?? "" : "";
        var text = contentRaw;
        try
        {
            using var cd = JsonDocument.Parse(contentRaw);
            if (cd.RootElement.TryGetProperty("text", out var tEl))
                text = tEl.GetString() ?? contentRaw;
        }
        catch { }
        if (string.IsNullOrWhiteSpace(msgId) || string.IsNullOrWhiteSpace(text)) return;

        var uid = "lark_user";
        if (ev.TryGetProperty("sender", out var sender) && sender.TryGetProperty("sender_id", out var sid))
        {
            uid = sid.TryGetProperty("open_id", out var oid) ? oid.GetString() ?? uid : uid;
        }
        await context.OnInboundAsync(new ExternalImInboundEvent(
            context.Connection.Id, Platform, msgId, chatId, uid, uid, text.Trim()), ct).ConfigureAwait(false);
    }

    public async Task<string?> SendMessageAsync(
        ExternalImConnectionRecord connection,
        IReadOnlyDictionary<string, string> secrets,
        HttpClient httpClient,
        ExternalImSendRequest request,
        CancellationToken cancellationToken)
    {
        if (!secrets.TryGetValue("app_id", out var appId) || !secrets.TryGetValue("app_secret", out var appSecret))
            return null;
        var apiBase = ApiBase(connection);
        using var tokResp = await httpClient.PostAsJsonAsync(
            $"{apiBase}/open-apis/auth/v3/tenant_access_token/internal",
            new { app_id = appId, app_secret = appSecret },
            cancellationToken).ConfigureAwait(false);
        if (!tokResp.IsSuccessStatusCode) return null;
        using var tokDoc = await JsonDocument.ParseAsync(await tokResp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken).ConfigureAwait(false);
        var token = tokDoc.RootElement.TryGetProperty("tenant_access_token", out var tEl) ? tEl.GetString() : null;
        if (string.IsNullOrWhiteSpace(token)) return null;

        using var req = new HttpRequestMessage(HttpMethod.Post, $"{apiBase}/open-apis/im/v1/messages?receive_id_type=chat_id");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        req.Content = JsonContent.Create(new
        {
            receive_id = request.ExternalChatId,
            msg_type = "text",
            content = JsonSerializer.Serialize(new { text = request.Text })
        });
        using var resp = await httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false);
        if (!resp.IsSuccessStatusCode) return null;
        using var resDoc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken).ConfigureAwait(false);
        return resDoc.RootElement.TryGetProperty("data", out var d) && d.TryGetProperty("message_id", out var m) ? m.GetString() : "lark_ok";
    }

    public sealed record Pbbp2Frame(
        ulong SeqId,
        ulong LogId,
        int Service,
        int Method,
        IReadOnlyList<(string Key, string Value)> Headers,
        string? PayloadEncoding,
        string? PayloadType,
        byte[]? Payload);

    public static byte[] EncodePbbp2Frame(Pbbp2Frame f)
    {
        using var ms = new MemoryStream();
        if (f.SeqId != 0) WriteVarintField(ms, 1, f.SeqId);
        if (f.LogId != 0) WriteVarintField(ms, 2, f.LogId);
        if (f.Service != 0) WriteVarintField(ms, 3, (ulong)(uint)f.Service);
        if (f.Method != 0) WriteVarintField(ms, 4, (ulong)(uint)f.Method);
        foreach (var (k, v) in f.Headers)
        {
            using var hms = new MemoryStream();
            if (!string.IsNullOrEmpty(k)) WriteBytesField(hms, 1, Encoding.UTF8.GetBytes(k));
            if (!string.IsNullOrEmpty(v)) WriteBytesField(hms, 2, Encoding.UTF8.GetBytes(v));
            WriteBytesField(ms, 5, hms.ToArray());
        }
        if (!string.IsNullOrEmpty(f.PayloadEncoding)) WriteBytesField(ms, 6, Encoding.UTF8.GetBytes(f.PayloadEncoding));
        if (!string.IsNullOrEmpty(f.PayloadType)) WriteBytesField(ms, 7, Encoding.UTF8.GetBytes(f.PayloadType));
        if (f.Payload is { Length: > 0 }) WriteBytesField(ms, 8, f.Payload);
        return ms.ToArray();
    }

    public static Pbbp2Frame DecodePbbp2Frame(ReadOnlySpan<byte> raw)
    {
        ulong seq = 0, logId = 0;
        int service = 0, method = 0;
        var headers = new List<(string, string)>();
        string? enc = null, typ = null;
        byte[]? payload = null;
        var pos = 0;
        while (pos < raw.Length)
        {
            var tag = ReadVarint(raw, ref pos);
            var field = tag >> 3;
            var wire = tag & 7;
            if (wire == 0)
            {
                var v = ReadVarint(raw, ref pos);
                switch (field)
                {
                    case 1: seq = v; break;
                    case 2: logId = v; break;
                    case 3: service = (int)v; break;
                    case 4: method = (int)v; break;
                }
            }
            else if (wire == 2)
            {
                var len = (int)ReadVarint(raw, ref pos);
                var slice = raw.Slice(pos, len);
                pos += len;
                switch (field)
                {
                    case 5:
                        string hk = "", hv = "";
                        var hp = 0;
                        while (hp < slice.Length)
                        {
                            var htag = ReadVarint(slice, ref hp);
                            var hlen = (int)ReadVarint(slice, ref hp);
                            var hs = Encoding.UTF8.GetString(slice.Slice(hp, hlen));
                            hp += hlen;
                            if ((htag >> 3) == 1) hk = hs;
                            else if ((htag >> 3) == 2) hv = hs;
                        }
                        headers.Add((hk, hv));
                        break;
                    case 6: enc = Encoding.UTF8.GetString(slice); break;
                    case 7: typ = Encoding.UTF8.GetString(slice); break;
                    case 8: payload = slice.ToArray(); break;
                }
            }
            else break;
        }
        return new Pbbp2Frame(seq, logId, service, method, headers, enc, typ, payload);
    }

    private static void WriteVarint(Stream s, ulong v)
    {
        while (v >= 0x80) { s.WriteByte((byte)(v | 0x80)); v >>= 7; }
        s.WriteByte((byte)v);
    }
    private static void WriteVarintField(Stream s, ulong field, ulong v) { WriteVarint(s, (field << 3) | 0); WriteVarint(s, v); }
    private static void WriteBytesField(Stream s, ulong field, byte[] b) { WriteVarint(s, (field << 3) | 2); WriteVarint(s, (ulong)b.Length); s.Write(b); }
    private static ulong ReadVarint(ReadOnlySpan<byte> buf, ref int pos)
    {
        ulong result = 0;
        var shift = 0;
        while (pos < buf.Length)
        {
            var b = buf[pos++];
            result |= (ulong)(b & 0x7F) << shift;
            if ((b & 0x80) == 0) return result;
            shift += 7;
        }
        return result;
    }
}
