using System.Collections.Concurrent;
using System.Text;
using Microsoft.Extensions.Logging.Abstractions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.ExternalIm;
using TinadecCore.ExternalIm.Adapters;
using TinadecCore.Persistence;

namespace TinadecCore.Harness.Tests.ExternalIm;

public sealed class ExternalImModuleTests
{
    private sealed class MemorySecretStore : ISecretStore
    {
        private readonly ConcurrentDictionary<string, string> _map = new(StringComparer.Ordinal);
        public Task<string> PutAsync(string key, string value, CancellationToken ct = default) { _map[key] = value; return Task.FromResult(key); }
        public Task<string?> GetAsync(string key, CancellationToken ct = default) => Task.FromResult(_map.TryGetValue(key, out var v) ? v : null);
        public Task DeleteAsync(string key, CancellationToken ct = default) { _map.TryRemove(key, out _); return Task.CompletedTask; }
        public Task<bool> ExistsAsync(string key, CancellationToken ct = default) => Task.FromResult(_map.ContainsKey(key));
    }

    private sealed class RecordingAdapter(string platform) : IExternalImAdapter
    {
        public string Platform { get; } = platform;
        public List<ExternalImSendRequest> Sent { get; } = [];
        public Task RunAsync(ExternalImAdapterContext context, CancellationToken cancellationToken) => Task.CompletedTask;
        public Task<string?> SendMessageAsync(ExternalImConnectionRecord c, IReadOnlyDictionary<string, string> s, HttpClient h, ExternalImSendRequest r, CancellationToken ct)
        {
            Sent.Add(r);
            return Task.FromResult<string?>($"msg_{Sent.Count}");
        }
    }

    private sealed class FakeCompanionIngress : ICompanionIngressPort
    {
        public List<ExternalImIngressMessage> Received { get; } = [];
        public Task<ExternalImIngressReply> HandleMessageAsync(ExternalImIngressMessage msg, CancellationToken ct = default)
        {
            Received.Add(msg);
            return Task.FromResult(new ExternalImIngressReply(true, "Companion reply", RunOrSessionId: "run_1"));
        }
    }

    private sealed class FakeWorkSessionIngress : IWorkSessionIngressPort
    {
        public List<string> Steers { get; } = [];
        public List<string> Stops { get; } = [];
        public Task<ExternalImIngressReply> HandleMessageAsync(ExternalImIngressMessage msg, CancellationToken ct = default)
            => Task.FromResult(new ExternalImIngressReply(true, "WorkSession reply", RunOrSessionId: "sess_1"));
        public Task<ExternalImIngressReply> SteerAsync(Guid t, string s, string text, CancellationToken ct = default)
        { Steers.Add(text); return Task.FromResult(new ExternalImIngressReply(true, "Steered")); }
        public Task<ExternalImIngressReply> StopAsync(Guid t, string s, CancellationToken ct = default)
        { Stops.Add(s); return Task.FromResult(new ExternalImIngressReply(true, "Stopped")); }
    }

    private sealed class FakeDeepLinkProvider(string? link) : IDenvDeepLinkProvider
    {
        public string? TryBuildDeepLink(Guid t, string? k, string? id, string? f = null) => link;
    }

    [Fact]
    public async Task ZeroAccountLocalPairingGateAndDualTargetRoutingAndOptionalDeepLink()
    {
        var tmp = Path.Combine(Path.GetTempPath(), $"extim_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tmp);
        try
        {
            var secrets = new MemorySecretStore();
            var store = new ExternalImStore(Path.Combine(tmp, "connections.json"), secrets);
            var companion = new FakeCompanionIngress();
            var work = new FakeWorkSessionIngress();
            var adapter = new RecordingAdapter(ExternalImPlatforms.Telegram);
            var tenantId = Guid.NewGuid();

            var mgr = new ExternalImManager(store, companion, work, NullLogger<ExternalImManager>.Instance,
                deepLinkProvider: new FakeDeepLinkProvider(null), adapters: [adapter]);

            var conn = await mgr.UpsertConnectionAsync(tenantId, null, new ExternalImUpsertRequest(
                ExternalImPlatforms.Telegram, "My TG", true, "companion", Guid.NewGuid().ToString(), true, [], null,
                new Dictionary<string, string> { ["bot_token"] = "secret-tok" }));

            // Secret must NOT be in connections.json plaintext
            var rawJson = await File.ReadAllTextAsync(Path.Combine(tmp, "connections.json"));
            Assert.DoesNotContain("secret-tok", rawJson);

            // Stranger blocked by pairing gate
            await mgr.HandleInboundAsync(new ExternalImInboundEvent(conn.Id, "telegram", "m1", "c1", "stranger", "Stranger", "hello"));
            Assert.Empty(companion.Received);
            var pending = mgr.ListPairingRequests(tenantId, "pending");
            Assert.Single(pending);
            Assert.Contains(pending[0].PairingCode, adapter.Sent[0].Text);

            // Duplicate inbound message ignored
            await mgr.HandleInboundAsync(new ExternalImInboundEvent(conn.Id, "telegram", "m1", "c1", "stranger", "Stranger", "hello"));
            Assert.Single(adapter.Sent);

            // Approve pairing -> next message reaches Companion without Denv link (zero-account mode)
            mgr.DecidePairing(tenantId, pending[0].Id, true);
            await mgr.HandleInboundAsync(new ExternalImInboundEvent(conn.Id, "telegram", "m2", "c1", "stranger", "Stranger", "hi companion"));
            Assert.Single(companion.Received);
            Assert.Equal("Companion reply", adapter.Sent[1].Text);

            // Switch target to work_session and attach optional Denv deep link provider
            var mgrWithDenv = new ExternalImManager(store, companion, work, NullLogger<ExternalImManager>.Instance,
                deepLinkProvider: new FakeDeepLinkProvider("https://denv.lincube.top/s/sp1?focus=sess_1"), adapters: [adapter]);
            await mgrWithDenv.UpsertConnectionAsync(tenantId, conn.Id, new ExternalImUpsertRequest(
                ExternalImPlatforms.Telegram, "My TG", true, "work_session", "sess_1", true, ["stranger"], null, null));
            await mgrWithDenv.HandleInboundAsync(new ExternalImInboundEvent(conn.Id, "telegram", "m3", "c1", "stranger", "Stranger", "/steer check tests"));
            await mgrWithDenv.HandleInboundAsync(new ExternalImInboundEvent(conn.Id, "telegram", "m4", "c1", "stranger", "Stranger", "/stop"));
            Assert.Equal(["check tests"], work.Steers);
            Assert.Equal(["sess_1"], work.Stops);
            Assert.Contains("https://denv.lincube.top/s/sp1", adapter.Sent.Last().Text);
        }
        finally
        {
            try { Directory.Delete(tmp, true); } catch { }
        }
    }

    [Fact]
    public void FeishuPbbp2CodecAndWeixinSsrfGuard()
    {
        var orig = new FeishuAdapter.Pbbp2Frame(7, 99, 3, 1, [("type", "event")], "json", "im.message", Encoding.UTF8.GetBytes("{\"ok\":true}"));
        var decoded = FeishuAdapter.DecodePbbp2Frame(FeishuAdapter.EncodePbbp2Frame(orig));
        Assert.Equal((ulong)7, decoded.SeqId);
        Assert.Equal(3, decoded.Service);
        Assert.Equal(1, decoded.Method);
        Assert.Equal("{\"ok\":true}", Encoding.UTF8.GetString(decoded.Payload!));

        Assert.True(WeixinIlinkAdapter.IsTrustedIlinkBase("https://ilinkai.weixin.qq.com/"));
        Assert.False(WeixinIlinkAdapter.IsTrustedIlinkBase("http://ilinkai.weixin.qq.com/"));
        Assert.False(WeixinIlinkAdapter.IsTrustedIlinkBase("https://evil.example.com/"));
        Assert.False(WeixinIlinkAdapter.IsTrustedIlinkBase("https://169.254.169.254/latest/meta-data"));
        Assert.Equal(8, ExternalImPlatforms.All.Count);
    }
}
