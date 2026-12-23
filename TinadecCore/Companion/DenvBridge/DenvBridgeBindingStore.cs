using System.Text.Json;
using TinadecCore.Persistence;

namespace TinadecCore.Companion.DenvBridge;

/// <summary>
/// Crash-safe persistent store for bound TinadecDenv servers, per-companion per-binding sync toggles
/// (defaulting to <c>true</c>), and Denv ↔ Office conversation mappings.
///
/// Security &amp; integrity invariants:
/// - <c>node_token</c> is NEVER persisted in plaintext in <c>bindings.json</c>; it is encrypted via
///   Core's <see cref="ISecretStore"/> and referenced by <c>node_token_secret_ref</c>. Any legacy
///   plaintext file is migrated automatically and scrubbed on first load/use.
/// - Corrupt JSON or I/O read failures are distinguished from missing files: the file on disk is
///   preserved untouched (NEVER overwritten/wiped) and the store enters <c>binding_store_corrupt</c>
///   diagnostic state until repaired.
/// </summary>
public sealed class DenvBridgeBindingStore
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    private readonly string _filePath;
    private readonly ISecretStore _secretStore;
    private readonly object _gate = new();
    private DenvBridgeStoreDocument _doc;

    public bool IsStoreCorrupt { get; private set; }
    public string? StoreError { get; private set; }
    public string StoreStatus => IsStoreCorrupt ? "binding_store_corrupt" : "ok";

    public DenvBridgeBindingStore(StoragePaths paths, ISecretStore secretStore)
        : this(Path.Combine(paths.Root, "denv-bridge", "bindings.json"), secretStore)
    {
    }

    public DenvBridgeBindingStore(string filePath, ISecretStore secretStore)
    {
        _filePath = filePath;
        _secretStore = secretStore ?? throw new ArgumentNullException(nameof(secretStore));
        _doc = LoadFromDisk(filePath, out var corrupt, out var error);
        IsStoreCorrupt = corrupt;
        StoreError = error;
    }

    public static string BuildTokenSecretRef(string bindingId) => $"denv-bridge.node-token.{bindingId}";

    /// <summary>
    /// Stores the bearer token encrypted in <see cref="ISecretStore"/> and returns its reference key.
    /// </summary>
    public async Task<string> SaveNodeTokenAsync(string bindingId, string nodeToken, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(bindingId))
            throw new ArgumentException("bindingId is required.", nameof(bindingId));
        if (string.IsNullOrWhiteSpace(nodeToken))
            throw new ArgumentException("nodeToken is required.", nameof(nodeToken));

        var secretRef = BuildTokenSecretRef(bindingId);
        await _secretStore.PutAsync(secretRef, nodeToken, ct).ConfigureAwait(false);
        return secretRef;
    }

    /// <summary>
    /// Resolves the bearer token for <paramref name="binding"/> from <see cref="ISecretStore"/>.
    /// If the binding was loaded from a legacy plaintext file, migrates the token into
    /// <see cref="ISecretStore"/> and immediately scrubs plaintext from <c>bindings.json</c>.
    /// Throws <see cref="DenvBridgeCredentialException"/> if the credential cannot be read,
    /// NEVER wiping or deleting the binding.
    /// </summary>
    public async Task<string> ResolveNodeTokenAsync(DenvBridgeBindingRecord binding, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(binding);

        if (!string.IsNullOrWhiteSpace(binding.LegacyPlaintextNodeToken))
        {
            try
            {
                var legacy = binding.LegacyPlaintextNodeToken;
                var secretRef = await SaveNodeTokenAsync(binding.Id, legacy, ct).ConfigureAwait(false);
                ScrubLegacyPlaintextToken(binding.Id, secretRef);
                binding.NodeTokenSecretRef = secretRef;
                binding.LegacyPlaintextNodeToken = null;
                return legacy;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                throw new DenvBridgeCredentialException($"Failed to migrate legacy node token for binding '{binding.Id}' into SecretStore: {ex.Message}", ex);
            }
        }

        if (string.IsNullOrWhiteSpace(binding.NodeTokenSecretRef))
        {
            throw new DenvBridgeCredentialException($"Binding '{binding.Id}' is missing node_token_secret_ref.");
        }

        try
        {
            var token = await _secretStore.GetAsync(binding.NodeTokenSecretRef, ct).ConfigureAwait(false);
            if (string.IsNullOrWhiteSpace(token))
            {
                throw new DenvBridgeCredentialException($"Credential '{binding.NodeTokenSecretRef}' for binding '{binding.Id}' was not found in SecretStore.");
            }
            return token;
        }
        catch (DenvBridgeCredentialException)
        {
            throw;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            throw new DenvBridgeCredentialException($"Failed to read credential '{binding.NodeTokenSecretRef}' for binding '{binding.Id}': {ex.Message}", ex);
        }
    }

    /// <summary>
    /// Migrates all legacy plaintext tokens currently in memory into <see cref="ISecretStore"/>
    /// and scrubs them from <c>bindings.json</c>. Errors on individual bindings are reported
    /// without clearing any binding.
    /// </summary>
    public async Task<IReadOnlyDictionary<string, string>> MigrateLegacyPlaintextTokensAsync(CancellationToken ct = default)
    {
        var errors = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (IsStoreCorrupt) return errors;

        var legacyItems = ListAll().Where(b => !string.IsNullOrWhiteSpace(b.LegacyPlaintextNodeToken)).ToList();
        foreach (var item in legacyItems)
        {
            try
            {
                _ = await ResolveNodeTokenAsync(item, ct).ConfigureAwait(false);
            }
            catch (DenvBridgeCredentialException ex)
            {
                errors[item.Id] = ex.Message;
            }
        }
        return errors;
    }

    public IReadOnlyList<DenvBridgeBindingRecord> ListAll()
    {
        lock (_gate)
        {
            return _doc.Bindings.Select(Clone).ToList();
        }
    }

    public IReadOnlyList<DenvBridgeBindingRecord> ListForTenant(Guid tenantId)
    {
        lock (_gate)
        {
            return _doc.Bindings.Where(x => x.TenantId == tenantId).Select(Clone).ToList();
        }
    }

    /// <summary>
    /// Lists bindings visible to the current signed-in Lincube account: manual <c>pairing_code</c>
    /// bindings (legacy / enterprise) plus <c>lincube_account</c> bindings owned by <paramref name="accountSubject"/>.
    /// Bindings belonging to a different Lincube account are strictly excluded.
    /// </summary>
    public IReadOnlyList<DenvBridgeBindingRecord> ListForTenantAndAccount(Guid tenantId, string? accountSubject)
    {
        lock (_gate)
        {
            return _doc.Bindings
                .Where(x => x.TenantId == tenantId && IsVisibleToAccount(x, accountSubject))
                .Select(Clone)
                .ToList();
        }
    }

    public static bool IsVisibleToAccount(DenvBridgeBindingRecord binding, string? accountSubject)
    {
        if (!string.Equals(binding.AuthSource, "lincube_account", StringComparison.OrdinalIgnoreCase))
            return true;
        if (string.IsNullOrWhiteSpace(accountSubject))
            return false;
        return string.Equals(binding.AccountSubject, accountSubject, StringComparison.Ordinal);
    }

    public DenvBridgeBindingRecord? GetById(string bindingId)
    {
        lock (_gate)
        {
            var found = _doc.Bindings.FirstOrDefault(x => string.Equals(x.Id, bindingId, StringComparison.OrdinalIgnoreCase));
            return found is null ? null : Clone(found);
        }
    }

    public DenvBridgeBindingRecord? GetForTenant(Guid tenantId, string bindingId)
    {
        lock (_gate)
        {
            var found = _doc.Bindings.FirstOrDefault(x =>
                x.TenantId == tenantId && string.Equals(x.Id, bindingId, StringComparison.OrdinalIgnoreCase));
            return found is null ? null : Clone(found);
        }
    }

    public DenvBridgeBindingRecord AddOrUpdate(DenvBridgeBindingRecord record)
    {
        lock (_gate)
        {
            EnsureWritableLocked();
            var idx = _doc.Bindings.FindIndex(x =>
                string.Equals(x.Id, record.Id, StringComparison.OrdinalIgnoreCase)
                || (x.TenantId == record.TenantId
                    && string.Equals(x.ServerUrl, record.ServerUrl, StringComparison.OrdinalIgnoreCase)
                    && string.Equals(x.SpaceId, record.SpaceId, StringComparison.OrdinalIgnoreCase)));
            var copy = Clone(record);
            // Enforce zero plaintext token persistence on write.
            copy.LegacyPlaintextNodeToken = null;
            if (idx >= 0)
                _doc.Bindings[idx] = copy;
            else
                _doc.Bindings.Add(copy);
            PersistLocked();
            return Clone(copy);
        }
    }

    public bool UpdatePaused(string bindingId, bool paused)
    {
        lock (_gate)
        {
            if (IsStoreCorrupt) return false;
            var found = _doc.Bindings.FirstOrDefault(x => string.Equals(x.Id, bindingId, StringComparison.OrdinalIgnoreCase));
            if (found is null) return false;
            found.Paused = paused;
            PersistLocked();
            return true;
        }
    }

    public async Task<bool> RemoveAsync(string bindingId, CancellationToken ct = default)
    {
        string? secretRefToDelete;
        lock (_gate)
        {
            EnsureWritableLocked();
            var target = _doc.Bindings.FirstOrDefault(x => string.Equals(x.Id, bindingId, StringComparison.OrdinalIgnoreCase));
            if (target is null) return false;
            secretRefToDelete = target.NodeTokenSecretRef;

            _doc.Bindings.Remove(target);
            var prefix = bindingId + ":";
            foreach (var key in _doc.CompanionSyncOverrides.Keys.Where(k => k.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)).ToList())
                _doc.CompanionSyncOverrides.Remove(key);
            foreach (var key in _doc.ConversationMappings.Keys.Where(k => k.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)).ToList())
                _doc.ConversationMappings.Remove(key);

            PersistLocked();
        }

        if (!string.IsNullOrWhiteSpace(secretRefToDelete))
        {
            try
            {
                await _secretStore.DeleteAsync(secretRefToDelete, ct).ConfigureAwait(false);
            }
            catch
            {
                // Best-effort secret cleanup on unbind
            }
        }
        return true;
    }

    /// <summary>
    /// Returns whether <paramref name="companionId"/> should be synced to <paramref name="bindingId"/>.
    /// Defaults to <c>true</c> when no explicit override has been stored.
    /// </summary>
    public bool IsCompanionSyncEnabled(string bindingId, Guid companionId)
    {
        lock (_gate)
        {
            var key = SyncKey(bindingId, companionId);
            return !_doc.CompanionSyncOverrides.TryGetValue(key, out var enabled) || enabled;
        }
    }

    public void SetCompanionSyncEnabled(string bindingId, Guid companionId, bool syncEnabled)
    {
        lock (_gate)
        {
            EnsureWritableLocked();
            var key = SyncKey(bindingId, companionId);
            _doc.CompanionSyncOverrides[key] = syncEnabled;
            PersistLocked();
        }
    }

    public Guid? TryGetMappedConversationId(string bindingId, string denvConversationId)
    {
        lock (_gate)
        {
            return _doc.ConversationMappings.TryGetValue(ConvKey(bindingId, denvConversationId), out var id)
                ? id
                : null;
        }
    }

    public void SetMappedConversationId(string bindingId, string denvConversationId, Guid officeConversationId)
    {
        lock (_gate)
        {
            if (IsStoreCorrupt) return;
            _doc.ConversationMappings[ConvKey(bindingId, denvConversationId)] = officeConversationId;
            PersistLocked();
        }
    }

    private void ScrubLegacyPlaintextToken(string bindingId, string secretRef)
    {
        lock (_gate)
        {
            if (IsStoreCorrupt) return;
            var found = _doc.Bindings.FirstOrDefault(x => string.Equals(x.Id, bindingId, StringComparison.OrdinalIgnoreCase));
            if (found is null) return;
            found.NodeTokenSecretRef = secretRef;
            found.LegacyPlaintextNodeToken = null;
            PersistLocked();
        }
    }

    private void EnsureWritableLocked()
    {
        if (IsStoreCorrupt)
        {
            throw new CompanionException(
                "binding_store_corrupt",
                $"Denv bridge binding store is corrupt and preserved untouched on disk until repaired: {StoreError}",
                500);
        }
    }

    private static string SyncKey(string bindingId, Guid companionId) => $"{bindingId}:{companionId:D}";
    private static string ConvKey(string bindingId, string denvConversationId) => $"{bindingId}:{denvConversationId}";

    private static DenvBridgeBindingRecord Clone(DenvBridgeBindingRecord src) => new()
    {
        Id = src.Id,
        TenantId = src.TenantId,
        NodeId = src.NodeId,
        NodeTokenSecretRef = src.NodeTokenSecretRef,
        LegacyPlaintextNodeToken = src.LegacyPlaintextNodeToken,
        ServerUrl = src.ServerUrl,
        WsUrl = src.WsUrl,
        SpaceId = src.SpaceId,
        SpaceName = src.SpaceName,
        NodeName = src.NodeName,
        LocalDeviceId = src.LocalDeviceId,
        AccountSubject = src.AccountSubject,
        ClientAppId = src.ClientAppId,
        AuthSource = string.IsNullOrWhiteSpace(src.AuthSource) ? "pairing_code" : src.AuthSource,
        HostLabel = src.HostLabel,
        GatewayUrl = src.GatewayUrl,
        Paused = src.Paused,
        CreatedAt = src.CreatedAt
    };

    private static DenvBridgeStoreDocument LoadFromDisk(string path, out bool isCorrupt, out string? error)
    {
        isCorrupt = false;
        error = null;
        try
        {
            if (!File.Exists(path))
                return new DenvBridgeStoreDocument();

            var raw = File.ReadAllText(path);
            if (string.IsNullOrWhiteSpace(raw))
            {
                isCorrupt = true;
                error = "Binding store file exists but is empty.";
                return new DenvBridgeStoreDocument();
            }

            var doc = JsonSerializer.Deserialize<DenvBridgeStoreDocument>(raw, JsonOptions);
            if (doc is null)
            {
                isCorrupt = true;
                error = "Binding store JSON deserialized to null.";
                return new DenvBridgeStoreDocument();
            }
            doc.Bindings ??= [];
            doc.CompanionSyncOverrides ??= new(StringComparer.OrdinalIgnoreCase);
            doc.ConversationMappings ??= new(StringComparer.Ordinal);
            doc.ChannelBridges ??= [];
            doc.ChannelOutbox ??= [];
            doc.CompanionLive2dSyncs ??= new(StringComparer.OrdinalIgnoreCase);
            return doc;
        }
        catch (FileNotFoundException)
        {
            return new DenvBridgeStoreDocument();
        }
        catch (DirectoryNotFoundException)
        {
            return new DenvBridgeStoreDocument();
        }
        catch (Exception ex) when (ex is JsonException or IOException or UnauthorizedAccessException)
        {
            // Preserve the file on disk untouched and surface diagnostic state.
            isCorrupt = true;
            error = ex.Message;
            return new DenvBridgeStoreDocument();
        }
    }

    public IReadOnlyList<DenvChannelBridgeRecord> ListChannelBridgesForTenant(Guid tenantId)
    {
        lock (_gate)
        {
            return _doc.ChannelBridges
                .Where(x => x.TenantId == tenantId)
                .Select(CloneBridge)
                .ToList();
        }
    }

    public DenvChannelBridgeRecord? GetChannelBridgeById(string bridgeId)
    {
        lock (_gate)
        {
            var found = _doc.ChannelBridges.FirstOrDefault(x => string.Equals(x.Id, bridgeId, StringComparison.OrdinalIgnoreCase));
            return found is null ? null : CloneBridge(found);
        }
    }

    public DenvChannelBridgeRecord? FindChannelBridgeByDenvChannel(string bindingId, string denvChannelId)
    {
        lock (_gate)
        {
            var found = _doc.ChannelBridges.FirstOrDefault(x =>
                string.Equals(x.BindingId, bindingId, StringComparison.OrdinalIgnoreCase)
                && string.Equals(x.DenvChannelId, denvChannelId, StringComparison.Ordinal));
            return found is null ? null : CloneBridge(found);
        }
    }

    public DenvChannelBridgeRecord UpsertChannelBridge(DenvChannelBridgeRecord record)
    {
        lock (_gate)
        {
            var existingIdx = _doc.ChannelBridges.FindIndex(x =>
                string.Equals(x.Id, record.Id, StringComparison.OrdinalIgnoreCase)
                || (x.TenantId == record.TenantId
                    && string.Equals(x.LocalConversationId, record.LocalConversationId, StringComparison.Ordinal)));
            var cloned = CloneBridge(record);
            if (existingIdx >= 0) _doc.ChannelBridges[existingIdx] = cloned;
            else _doc.ChannelBridges.Add(cloned);
            PersistLocked();
            return CloneBridge(cloned);
        }
    }

    public bool RemoveChannelBridge(Guid tenantId, string bridgeId)
    {
        lock (_gate)
        {
            var removed = _doc.ChannelBridges.RemoveAll(x =>
                x.TenantId == tenantId && string.Equals(x.Id, bridgeId, StringComparison.OrdinalIgnoreCase)) > 0;
            if (removed)
            {
                _doc.ChannelOutbox.RemoveAll(m => string.Equals(m.BridgeId, bridgeId, StringComparison.OrdinalIgnoreCase));
                PersistLocked();
            }
            return removed;
        }
    }

    public IReadOnlyList<DenvChannelOutboxMessageRecord> ListChannelOutbox(string? bindingId = null)
    {
        lock (_gate)
        {
            var query = string.IsNullOrWhiteSpace(bindingId)
                ? _doc.ChannelOutbox
                : _doc.ChannelOutbox.Where(m => string.Equals(m.BindingId, bindingId, StringComparison.OrdinalIgnoreCase));
            return query.Select(CloneOutbox).ToList();
        }
    }

    public DenvChannelOutboxMessageRecord EnqueueChannelOutbox(DenvChannelOutboxMessageRecord item)
    {
        lock (_gate)
        {
            var cloned = CloneOutbox(item);
            if (!string.IsNullOrWhiteSpace(cloned.ClientMessageId)
                && _doc.ChannelOutbox.Any(x => string.Equals(x.ClientMessageId, cloned.ClientMessageId, StringComparison.Ordinal)))
            {
                return cloned;
            }
            _doc.ChannelOutbox.Add(cloned);
            PersistLocked();
            return CloneOutbox(cloned);
        }
    }

    public void RemoveChannelOutbox(string outboxId)
    {
        lock (_gate)
        {
            if (_doc.ChannelOutbox.RemoveAll(m => string.Equals(m.Id, outboxId, StringComparison.OrdinalIgnoreCase)) > 0)
            {
                PersistLocked();
            }
        }
    }

    public CompanionLive2dSyncRecord UpsertCompanionLive2dSync(CompanionLive2dSyncRecord record)
    {
        lock (_gate)
        {
            var key = $"{record.BindingId}:{record.CompanionId:D}";
            _doc.CompanionLive2dSyncs[key] = new CompanionLive2dSyncRecord
            {
                BindingId = record.BindingId,
                CompanionId = record.CompanionId,
                ModelId = record.ModelId,
                SyncModelBundle = record.SyncModelBundle,
                BundleUrl = record.BundleUrl,
                UpdatedAt = record.UpdatedAt,
            };
            PersistLocked();
            return _doc.CompanionLive2dSyncs[key];
        }
    }

    public CompanionLive2dSyncRecord? GetCompanionLive2dSync(string bindingId, Guid companionId)
    {
        lock (_gate)
        {
            return _doc.CompanionLive2dSyncs.TryGetValue($"{bindingId}:{companionId:D}", out var item) ? item : null;
        }
    }

    private static DenvChannelBridgeRecord CloneBridge(DenvChannelBridgeRecord src) => new()
    {
        Id = src.Id,
        TenantId = src.TenantId,
        LocalConversationId = src.LocalConversationId,
        BindingId = src.BindingId,
        SpaceId = src.SpaceId,
        SpaceName = src.SpaceName,
        DenvChannelId = src.DenvChannelId,
        DenvChannelName = src.DenvChannelName,
        HistoryMode = src.HistoryMode,
        SyncStatus = src.SyncStatus,
        LastSyncedAt = src.LastSyncedAt,
        CreatedAt = src.CreatedAt,
    };

    private static DenvChannelOutboxMessageRecord CloneOutbox(DenvChannelOutboxMessageRecord src) => new()
    {
        Id = src.Id,
        BridgeId = src.BridgeId,
        BindingId = src.BindingId,
        LocalConversationId = src.LocalConversationId,
        DenvChannelId = src.DenvChannelId,
        TopicId = src.TopicId,
        Body = src.Body,
        AuthorName = src.AuthorName,
        ClientMessageId = src.ClientMessageId,
        Attempts = src.Attempts,
        CreatedAt = src.CreatedAt,
    };

    private void PersistLocked()
    {
        if (IsStoreCorrupt)
            throw new InvalidOperationException("Refusing to overwrite corrupt Denv bridge binding store.");

        // Defense in depth: ensure no plaintext token ever gets serialized.
        foreach (var b in _doc.Bindings)
            b.LegacyPlaintextNodeToken = null;

        var dir = Path.GetDirectoryName(_filePath);
        if (!string.IsNullOrEmpty(dir))
            Directory.CreateDirectory(dir);
        var tmp = _filePath + ".tmp." + Guid.NewGuid().ToString("N");
        var json = JsonSerializer.Serialize(_doc, JsonOptions);
        File.WriteAllText(tmp, json);
        File.Move(tmp, _filePath, overwrite: true);
    }
}
