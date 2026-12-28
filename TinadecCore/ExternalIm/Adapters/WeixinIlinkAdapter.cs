using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace TinadecCore.ExternalIm.Adapters;

/// <summary>
/// Personal WeChat iLink QR-login + <c>getupdates</c> long-poll adapter.
/// STRICTLY local-only (direct from the user's machine; NEVER proxied through Denv cloud).
/// </summary>
public sealed class WeixinIlinkAdapter : IExternalImAdapter
{
    public const string DefaultBaseUrl = "https://ilinkai.weixin.qq.com/";
    private const string BotType = "3";
    private const string IlinkAppId = "bot";
    private const int IlinkClientVersion = (2 << 16) | (4 << 8) | 6;

    private readonly ConcurrentDictionary<string, QrSession> _qrSessions = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, string> _contextTokens = new(StringComparer.Ordinal);

    private sealed record QrSession(string QrCode, DateTimeOffset ExpiresAt);

    public string Platform => ExternalImPlatforms.Weixin;

    public static bool IsTrustedIlinkBase(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw) || !Uri.TryCreate(raw.Trim(), UriKind.Absolute, out var uri))
            return false;
        if (!string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase))
            return false;
        if (!string.IsNullOrEmpty(uri.UserInfo) || !string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment))
            return false;
        var host = uri.Host.ToLowerInvariant();
        return host.EndsWith(".weixin.qq.com", StringComparison.Ordinal)
            || host == "weixin.qq.com"
            || host.EndsWith(".wechat.qq.com", StringComparison.Ordinal)
            || host.EndsWith(".wechat.com", StringComparison.Ordinal);
    }

    private static void AddClientHeaders(HttpRequestMessage req, string? botToken = null)
    {
        req.Headers.TryAddWithoutValidation("iLink-App-Id", IlinkAppId);
        req.Headers.TryAddWithoutValidation("iLink-App-ClientVersion", IlinkClientVersion.ToString());
        Span<byte> uinBytes = stackalloc byte[4];
        RandomNumberGenerator.Fill(uinBytes);
        var uin = BitConverter.ToUInt32(uinBytes);
        req.Headers.TryAddWithoutValidation("X-WECHAT-UIN", Convert.ToBase64String(Encoding.UTF8.GetBytes(uin.ToString())));
        if (!string.IsNullOrWhiteSpace(botToken))
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", botToken);
    }

    public async Task<ExternalImQrStartResult> StartQrLoginAsync(HttpClient httpClient, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, $"{DefaultBaseUrl}ilink/bot/get_bot_qrcode?bot_type={BotType}");
        AddClientHeaders(req);
        req.Content = JsonContent.Create(new { local_token_list = Array.Empty<string>() });
        using var resp = await httpClient.SendAsync(req, ct).ConfigureAwait(false);
        resp.EnsureSuccessStatusCode();
        using var doc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(ct).ConfigureAwait(false), cancellationToken: ct).ConfigureAwait(false);
        var qr = doc.RootElement.TryGetProperty("qrcode", out var qrEl) ? qrEl.GetString() : null;
        if (string.IsNullOrWhiteSpace(qr))
            throw new InvalidOperationException("WeChat iLink did not return a QR code.");
        var qrContent = doc.RootElement.TryGetProperty("qrcode_img_content", out var imgEl) ? imgEl.GetString() ?? qr : qr;
        var loginId = $"wx_{Guid.NewGuid():N}"[..19];
        var exp = DateTimeOffset.UtcNow.AddMinutes(5);
        _qrSessions[loginId] = new QrSession(qr, exp);
        return new ExternalImQrStartResult(loginId, qrContent, exp.ToUnixTimeMilliseconds());
    }

    public async Task<ExternalImQrStatusResult> PollQrStatusAsync(
        string loginId,
        HttpClient httpClient,
        Func<string, string, string, string, Task<string>> onConfirmedAsync,
        CancellationToken ct = default)
    {
        if (!_qrSessions.TryGetValue(loginId, out var session) || session.ExpiresAt < DateTimeOffset.UtcNow)
        {
            _qrSessions.TryRemove(loginId, out _);
            return new ExternalImQrStatusResult("expired");
        }
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{DefaultBaseUrl}ilink/bot/get_qrcode_status?qrcode={Uri.EscapeDataString(session.QrCode)}");
        AddClientHeaders(req);
        using var resp = await httpClient.SendAsync(req, ct).ConfigureAwait(false);
        if (!resp.IsSuccessStatusCode)
            return new ExternalImQrStatusResult("waiting");
        using var doc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(ct).ConfigureAwait(false), cancellationToken: ct).ConfigureAwait(false);
        var root = doc.RootElement;
        var status = root.TryGetProperty("status", out var sEl) ? sEl.GetString() ?? "wait" : "wait";
        if (status is "expired" or "invalid")
        {
            _qrSessions.TryRemove(loginId, out _);
            return new ExternalImQrStatusResult("expired");
        }
        if (status is "scaned" or "scaned_but_redirect" or "binded_redirect")
            return new ExternalImQrStatusResult("scanned");
        if (status != "confirmed")
            return new ExternalImQrStatusResult("waiting");

        _qrSessions.TryRemove(loginId, out _);
        var baseUrl = DefaultBaseUrl;
        if (root.TryGetProperty("baseurl", out var bEl) && bEl.ValueKind == JsonValueKind.String)
        {
            var candidate = bEl.GetString();
            if (!IsTrustedIlinkBase(candidate))
                return new ExternalImQrStatusResult("expired", Error: "WeChat returned an untrusted base URL.");
            baseUrl = candidate!.TrimEnd('/') + "/";
        }
        var botToken = root.TryGetProperty("bot_token", out var bt) ? bt.GetString() ?? "" : "";
        var botId = root.TryGetProperty("ilink_bot_id", out var bi) ? bi.GetString() ?? "" : "";
        var ownerId = root.TryGetProperty("ilink_user_id", out var oi) ? oi.GetString() ?? "" : "";
        var connId = await onConfirmedAsync(baseUrl, botToken, botId, ownerId).ConfigureAwait(false);
        return new ExternalImQrStatusResult("done", connId, botId, ownerId);
    }

    public async Task RunAsync(ExternalImAdapterContext context, CancellationToken cancellationToken)
    {
        if (!context.Secrets.TryGetValue("token", out var token) || string.IsNullOrWhiteSpace(token))
            throw new InvalidOperationException("WeChat iLink token is required (scan QR first).");

        var rawBase = context.Connection.Settings.TryGetValue("base_url", out var b) ? b : DefaultBaseUrl;
        if (!IsTrustedIlinkBase(rawBase))
            throw new InvalidOperationException("Untrusted WeChat iLink base_url.");
        var baseUrl = rawBase.TrimEnd('/') + "/";
        var cursor = context.Connection.LastCursor ?? string.Empty;

        context.OnStatusChanged("connected");
        while (!cancellationToken.IsCancellationRequested)
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}ilink/bot/getupdates");
            AddClientHeaders(req, token);
            req.Content = JsonContent.Create(new
            {
                get_updates_buf = cursor,
                timeout_ms = 25000,
                base_info = new { channel_version = "tinadec-office" }
            });
            using var resp = await context.HttpClient.SendAsync(req, cancellationToken).ConfigureAwait(false);
            resp.EnsureSuccessStatusCode();
            using var doc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false), cancellationToken: cancellationToken).ConfigureAwait(false);
            var root = doc.RootElement;
            if (root.TryGetProperty("ret", out var retEl) && retEl.GetInt32() == -14)
                throw new InvalidOperationException("WeChat session expired (-14); please re-scan QR code.");
            if (root.TryGetProperty("get_updates_buf", out var bufEl) && bufEl.ValueKind == JsonValueKind.String)
            {
                cursor = bufEl.GetString() ?? cursor;
                context.OnCursorUpdated(cursor);
            }
            if (!root.TryGetProperty("msgs", out var msgs) || msgs.ValueKind != JsonValueKind.Array)
                continue;
            foreach (var m in msgs.EnumerateArray())
            {
                var msgId = m.TryGetProperty("message_id", out var mid) ? mid.ToString() : Guid.NewGuid().ToString("N");
                var fromUser = m.TryGetProperty("from_user_id", out var fu) ? fu.GetString() ?? "" : "";
                var ctxTok = m.TryGetProperty("context_token", out var ctEl) ? ctEl.GetString() : null;
                if (!string.IsNullOrWhiteSpace(fromUser) && !string.IsNullOrWhiteSpace(ctxTok))
                    _contextTokens[$"{context.Connection.Id}:{fromUser}"] = ctxTok!;

                var text = string.Empty;
                if (m.TryGetProperty("item_list", out var items) && items.ValueKind == JsonValueKind.Array)
                {
                    foreach (var it in items.EnumerateArray())
                    {
                        if (it.TryGetProperty("text_item", out var ti) && ti.TryGetProperty("text", out var tx))
                            text = tx.GetString() ?? "";
                    }
                }
                if (string.IsNullOrWhiteSpace(fromUser) || string.IsNullOrWhiteSpace(text)) continue;

                await context.OnInboundAsync(new ExternalImInboundEvent(
                    context.Connection.Id,
                    Platform,
                    msgId,
                    fromUser,
                    fromUser,
                    fromUser,
                    text.Trim(),
                    ReplyContextToken: ctxTok), cancellationToken).ConfigureAwait(false);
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
        if (!secrets.TryGetValue("token", out var token) || string.IsNullOrWhiteSpace(token))
            return null;
        var rawBase = connection.Settings.TryGetValue("base_url", out var b) ? b : DefaultBaseUrl;
        if (!IsTrustedIlinkBase(rawBase)) return null;
        var baseUrl = rawBase.TrimEnd('/') + "/";
        var ctxTok = request.ReplyContextToken;
        if (string.IsNullOrWhiteSpace(ctxTok))
            _contextTokens.TryGetValue($"{connection.Id}:{request.ExternalChatId}", out ctxTok);

        using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}ilink/bot/sendmessage");
        AddClientHeaders(req, token);
        req.Content = JsonContent.Create(new
        {
            msg = new
            {
                to_user_id = request.ExternalChatId,
                client_id = $"to_{Guid.NewGuid():N}",
                context_token = ctxTok ?? string.Empty,
                item_list = new[] { new { type = 1, text_item = new { text = request.Text } } }
            },
            base_info = new { channel_version = "tinadec-office" }
        });
        using var resp = await httpClient.SendAsync(req, cancellationToken).ConfigureAwait(false);
        return resp.IsSuccessStatusCode ? $"wx_{Guid.NewGuid():N}" : null;
    }
}
