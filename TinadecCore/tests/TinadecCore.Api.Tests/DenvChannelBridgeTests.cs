using TinadecCore.Companion.DenvBridge;
using TinadecCore.Persistence;

namespace TinadecCore.Api.Tests;

public sealed class DenvChannelBridgeTests : IDisposable
{
    private readonly string _tempDir;
    private readonly InMemorySecretStore _secrets = new();

    public DenvChannelBridgeTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"tinadec-channel-bridge-{Guid.NewGuid():N}");
        Directory.CreateDirectory(_tempDir);
    }

    public void Dispose()
    {
        try { Directory.Delete(_tempDir, recursive: true); } catch { }
    }

    [Fact]
    public void ChannelBridgeStore_PersistsBridgesOfflineOutboxAndLive2dSync()
    {
        var storePath = Path.Combine(_tempDir, "bindings.json");
        var tenantId = Guid.NewGuid();
        var companionId = Guid.NewGuid();

        var store = new DenvBridgeBindingStore(storePath, _secrets);
        var bridge = store.UpsertChannelBridge(new DenvChannelBridgeRecord
        {
            Id = "br-alpha",
            TenantId = tenantId,
            LocalConversationId = "grp-core",
            BindingId = "bind-1",
            SpaceId = "space-core",
            SpaceName = "Tinadec Core",
            DenvChannelId = "ch-core",
            DenvChannelName = "core-squad",
            HistoryMode = "recent_summary",
            SyncStatus = "offline_queued",
        });

        Assert.Equal("br-alpha", bridge.Id);

        store.EnqueueChannelOutbox(new DenvChannelOutboxMessageRecord
        {
            Id = "out-1",
            BridgeId = "br-alpha",
            BindingId = "bind-1",
            LocalConversationId = "grp-core",
            DenvChannelId = "ch-core",
            TopicId = "topic-ci",
            Body = "Queued while offline",
            AuthorName = "Haru",
            ClientMessageId = "cm-unique-1",
        });
        // Duplicate client_message_id must not double-enqueue
        store.EnqueueChannelOutbox(new DenvChannelOutboxMessageRecord
        {
            Id = "out-2",
            BridgeId = "br-alpha",
            BindingId = "bind-1",
            LocalConversationId = "grp-core",
            DenvChannelId = "ch-core",
            TopicId = "topic-ci",
            Body = "Queued while offline",
            AuthorName = "Haru",
            ClientMessageId = "cm-unique-1",
        });

        store.UpsertCompanionLive2dSync(new CompanionLive2dSyncRecord
        {
            BindingId = "bind-1",
            CompanionId = companionId,
            ModelId = "l2d-haru",
            SyncModelBundle = true,
            BundleUrl = "https://denv.local/api/v1/office-bridge/companions/live2d",
        });

        // Reload fresh instance from disk to verify crash-safe persistence
        var reloaded = new DenvBridgeBindingStore(storePath, _secrets);
        Assert.False(reloaded.IsStoreCorrupt);
        Assert.Single(reloaded.ListChannelBridgesForTenant(tenantId));
        Assert.Single(reloaded.ListChannelOutbox("bind-1"));

        var live2d = reloaded.GetCompanionLive2dSync("bind-1", companionId);
        Assert.NotNull(live2d);
        Assert.True(live2d!.SyncModelBundle);
        Assert.Equal("l2d-haru", live2d.ModelId);

        // Removing bridge cleans outbox cleanly without failing
        Assert.True(reloaded.RemoveChannelBridge(tenantId, "br-alpha"));
        Assert.Empty(reloaded.ListChannelBridgesForTenant(tenantId));
        Assert.Empty(reloaded.ListChannelOutbox("bind-1"));
    }

    private sealed class InMemorySecretStore : ISecretStore
    {
        private readonly Dictionary<string, string> _map = new(StringComparer.Ordinal);
        public Task<string> PutAsync(string key, string value, CancellationToken ct = default)
        {
            _map[key] = value;
            return Task.FromResult(key);
        }
        public Task<string?> GetAsync(string key, CancellationToken ct = default) =>
            Task.FromResult(_map.TryGetValue(key, out var v) ? v : null);
        public Task DeleteAsync(string key, CancellationToken ct = default)
        {
            _map.Remove(key);
            return Task.CompletedTask;
        }
        public Task<bool> ExistsAsync(string key, CancellationToken ct = default) =>
            Task.FromResult(_map.ContainsKey(key));
    }
}
