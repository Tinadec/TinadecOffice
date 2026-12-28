using System.Security.Cryptography;
using System.Text.Json;
using TinadecCore.Persistence;

namespace TinadecCore.ExternalIm;

/// <summary>
/// Crash-safe persistent store for local external IM bindings, pairing approval queue,
/// and idempotent inbound dedup keys. All secrets live exclusively in <see cref="ISecretStore"/>.
/// </summary>
public sealed class ExternalImStore
{
    private const int MaxSeenKeys = 2000;
    private const int MaxOutboundRoutes = 500;
    private const int MaxDeliveredOutboundKeys = 2000;

    private static readonly JsonSerializerOptions JsonOpts = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    private readonly string _filePath;
    private readonly ISecretStore _secretStore;
    private readonly object _gate = new();
    private ExternalImStoreDocument _doc;

    public ExternalImStore(StoragePaths paths, ISecretStore secretStore)
        : this(Path.Combine(paths.Root, "external-im", "connections.json"), secretStore)
    {
    }

    public ExternalImStore(string filePath, ISecretStore secretStore)
    {
        _filePath = filePath;
        _secretStore = secretStore ?? throw new ArgumentNullException(nameof(secretStore));
        _doc = Load(filePath);
    }

    private static string SecretRef(string connectionId, string key) =>
        $"external-im.{connectionId}.{key.Trim().ToLowerInvariant()}";

    public async Task SaveSecretsAsync(string connectionId, IReadOnlyDictionary<string, string> secrets, CancellationToken ct = default)
    {
        foreach (var (k, v) in secrets)
        {
            if (string.IsNullOrWhiteSpace(k) || string.IsNullOrWhiteSpace(v))
                continue;
            await _secretStore.PutAsync(SecretRef(connectionId, k), v.Trim(), ct).ConfigureAwait(false);
        }
    }

    public async Task<Dictionary<string, string>> LoadSecretsAsync(ExternalImConnectionRecord rec, CancellationToken ct = default)
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var key in rec.SecretKeys)
        {
            var val = await _secretStore.GetAsync(SecretRef(rec.Id, key), ct).ConfigureAwait(false);
            if (!string.IsNullOrEmpty(val))
                map[key] = val;
        }
        return map;
    }

    public async Task DeleteSecretsAsync(ExternalImConnectionRecord rec, CancellationToken ct = default)
    {
        foreach (var key in rec.SecretKeys)
        {
            try { await _secretStore.DeleteAsync(SecretRef(rec.Id, key), ct).ConfigureAwait(false); }
            catch { /* best effort cleanup */ }
        }
    }

    public IReadOnlyList<ExternalImConnectionRecord> ListConnections(Guid tenantId)
    {
        lock (_gate)
        {
            return _doc.Connections
                .Where(c => c.TenantId == tenantId)
                .Select(CloneConnection)
                .ToList();
        }
    }

    public IReadOnlyList<ExternalImConnectionRecord> ListAllConnections()
    {
        lock (_gate)
        {
            return _doc.Connections.Select(CloneConnection).ToList();
        }
    }

    public ExternalImConnectionRecord? GetConnection(Guid tenantId, string id)
    {
        lock (_gate)
        {
            var found = _doc.Connections.FirstOrDefault(c =>
                c.TenantId == tenantId && string.Equals(c.Id, id, StringComparison.OrdinalIgnoreCase));
            return found is null ? null : CloneConnection(found);
        }
    }

    public ExternalImConnectionRecord UpsertConnection(ExternalImConnectionRecord rec)
    {
        lock (_gate)
        {
            var idx = _doc.Connections.FindIndex(c => string.Equals(c.Id, rec.Id, StringComparison.OrdinalIgnoreCase));
            var copy = CloneConnection(rec);
            copy.UpdatedAt = DateTimeOffset.UtcNow;
            if (idx >= 0) _doc.Connections[idx] = copy;
            else _doc.Connections.Add(copy);
            PersistLocked();
            return CloneConnection(copy);
        }
    }

    public ExternalImConnectionRecord? RemoveConnection(Guid tenantId, string id)
    {
        lock (_gate)
        {
            var idx = _doc.Connections.FindIndex(c =>
                c.TenantId == tenantId && string.Equals(c.Id, id, StringComparison.OrdinalIgnoreCase));
            if (idx < 0) return null;
            var removed = _doc.Connections[idx];
            _doc.Connections.RemoveAt(idx);
            _doc.PairingRequests.RemoveAll(p => string.Equals(p.ConnectionId, id, StringComparison.OrdinalIgnoreCase));
            PersistLocked();
            return CloneConnection(removed);
        }
    }

    public void UpdateCursor(string connectionId, string cursor)
    {
        lock (_gate)
        {
            var found = _doc.Connections.FirstOrDefault(c => string.Equals(c.Id, connectionId, StringComparison.OrdinalIgnoreCase));
            if (found is null) return;
            found.LastCursor = cursor;
            found.UpdatedAt = DateTimeOffset.UtcNow;
            PersistLocked();
        }
    }

    public bool TryMarkInboundSeen(string connectionId, string externalMsgId)
    {
        if (string.IsNullOrWhiteSpace(externalMsgId)) return true;
        var key = $"{connectionId}:{externalMsgId}";
        lock (_gate)
        {
            if (!_doc.SeenInboundKeys.Add(key))
                return false;
            if (_doc.SeenInboundKeys.Count > MaxSeenKeys)
            {
                var overflow = _doc.SeenInboundKeys.Count - MaxSeenKeys;
                foreach (var old in _doc.SeenInboundKeys.Take(overflow).ToList())
                    _doc.SeenInboundKeys.Remove(old);
            }
            PersistLocked();
            return true;
        }
    }

    public void SaveOutboundRoute(ExternalImOutboundRouteRecord route)
    {
        if (string.IsNullOrWhiteSpace(route.RouteKey)) return;
        lock (_gate)
        {
            _doc.OutboundRoutes.RemoveAll(r => string.Equals(r.RouteKey, route.RouteKey, StringComparison.Ordinal));
            _doc.OutboundRoutes.Add(CloneOutboundRoute(route));
            // Drop expired (>24h) or excess routes so disk state stays bounded.
            var cutoff = DateTimeOffset.UtcNow.AddHours(-24);
            _doc.OutboundRoutes.RemoveAll(r => r.CreatedAt < cutoff);
            if (_doc.OutboundRoutes.Count > MaxOutboundRoutes)
            {
                _doc.OutboundRoutes.RemoveRange(0, _doc.OutboundRoutes.Count - MaxOutboundRoutes);
            }
            PersistLocked();
        }
    }

    public ExternalImOutboundRouteRecord? GetOutboundRoute(string routeKey)
    {
        if (string.IsNullOrWhiteSpace(routeKey)) return null;
        lock (_gate)
        {
            var found = _doc.OutboundRoutes.FirstOrDefault(r => string.Equals(r.RouteKey, routeKey, StringComparison.Ordinal));
            return found is null ? null : CloneOutboundRoute(found);
        }
    }

    public IReadOnlyList<ExternalImOutboundRouteRecord> ListOutboundRoutes(string? prefix = null)
    {
        lock (_gate)
        {
            return _doc.OutboundRoutes
                .Where(r => string.IsNullOrWhiteSpace(prefix) || r.RouteKey.StartsWith(prefix, StringComparison.Ordinal))
                .Select(CloneOutboundRoute)
                .ToList();
        }
    }

    public void RemoveOutboundRoute(string routeKey)
    {
        if (string.IsNullOrWhiteSpace(routeKey)) return;
        lock (_gate)
        {
            if (_doc.OutboundRoutes.RemoveAll(r => string.Equals(r.RouteKey, routeKey, StringComparison.Ordinal)) > 0)
            {
                PersistLocked();
            }
        }
    }

    public bool HasOutboundDelivered(string deliveryId)
    {
        if (string.IsNullOrWhiteSpace(deliveryId)) return false;
        lock (_gate)
        {
            return _doc.DeliveredOutboundKeys.Contains(deliveryId);
        }
    }

    public bool TryMarkOutboundDelivered(string deliveryId)
    {
        if (string.IsNullOrWhiteSpace(deliveryId)) return true;
        lock (_gate)
        {
            if (!_doc.DeliveredOutboundKeys.Add(deliveryId))
                return false;
            if (_doc.DeliveredOutboundKeys.Count > MaxDeliveredOutboundKeys)
            {
                var overflow = _doc.DeliveredOutboundKeys.Count - MaxDeliveredOutboundKeys;
                foreach (var old in _doc.DeliveredOutboundKeys.Take(overflow).ToList())
                    _doc.DeliveredOutboundKeys.Remove(old);
            }
            PersistLocked();
            return true;
        }
    }

    public ExternalImPairingRequestRecord CreateOrGetPendingPairing(
        Guid tenantId,
        string connectionId,
        string platform,
        string externalUserId,
        string externalDisplayName,
        string externalChatId)
    {
        lock (_gate)
        {
            var existing = _doc.PairingRequests.FirstOrDefault(p =>
                p.Status == "pending"
                && string.Equals(p.ConnectionId, connectionId, StringComparison.OrdinalIgnoreCase)
                && string.Equals(p.ExternalUserId, externalUserId, StringComparison.Ordinal));
            if (existing is not null)
                return ClonePairing(existing);

            var rec = new ExternalImPairingRequestRecord
            {
                TenantId = tenantId,
                ConnectionId = connectionId,
                Platform = platform,
                ExternalUserId = externalUserId,
                ExternalDisplayName = string.IsNullOrWhiteSpace(externalDisplayName) ? externalUserId : externalDisplayName,
                ExternalChatId = externalChatId,
                PairingCode = GeneratePairingCode(),
                Status = "pending",
                CreatedAt = DateTimeOffset.UtcNow
            };
            _doc.PairingRequests.Add(rec);
            PersistLocked();
            return ClonePairing(rec);
        }
    }

    public IReadOnlyList<ExternalImPairingRequestRecord> ListPairingRequests(Guid tenantId, string? status = null)
    {
        lock (_gate)
        {
            return _doc.PairingRequests
                .Where(p => p.TenantId == tenantId && (string.IsNullOrWhiteSpace(status) || string.Equals(p.Status, status, StringComparison.OrdinalIgnoreCase)))
                .OrderByDescending(p => p.CreatedAt)
                .Select(ClonePairing)
                .ToList();
        }
    }

    public int CountPendingPairings(string connectionId)
    {
        lock (_gate)
        {
            return _doc.PairingRequests.Count(p =>
                p.Status == "pending" && string.Equals(p.ConnectionId, connectionId, StringComparison.OrdinalIgnoreCase));
        }
    }

    public ExternalImPairingRequestRecord? DecidePairing(Guid tenantId, string requestId, bool approve)
    {
        lock (_gate)
        {
            var req = _doc.PairingRequests.FirstOrDefault(p =>
                p.TenantId == tenantId && string.Equals(p.Id, requestId, StringComparison.OrdinalIgnoreCase));
            if (req is null) return null;
            req.Status = approve ? "approved" : "rejected";
            req.DecidedAt = DateTimeOffset.UtcNow;
            if (approve)
            {
                var conn = _doc.Connections.FirstOrDefault(c => string.Equals(c.Id, req.ConnectionId, StringComparison.OrdinalIgnoreCase));
                if (conn is not null && !conn.AllowedUserIds.Contains(req.ExternalUserId, StringComparer.Ordinal))
                {
                    conn.AllowedUserIds.Add(req.ExternalUserId);
                    conn.UpdatedAt = DateTimeOffset.UtcNow;
                }
            }
            PersistLocked();
            return ClonePairing(req);
        }
    }

    private static string GeneratePairingCode()
    {
        const string alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        Span<byte> buf = stackalloc byte[6];
        RandomNumberGenerator.Fill(buf);
        var chars = new char[6];
        for (var i = 0; i < 6; i++)
            chars[i] = alphabet[buf[i] % alphabet.Length];
        return new string(chars);
    }

    private static ExternalImStoreDocument Load(string path)
    {
        try
        {
            if (!File.Exists(path))
                return new ExternalImStoreDocument();
            var json = File.ReadAllText(path);
            return JsonSerializer.Deserialize<ExternalImStoreDocument>(json, JsonOpts) ?? new ExternalImStoreDocument();
        }
        catch
        {
            return new ExternalImStoreDocument();
        }
    }

    private void PersistLocked()
    {
        var dir = Path.GetDirectoryName(_filePath);
        if (!string.IsNullOrEmpty(dir))
            Directory.CreateDirectory(dir);
        var tmp = _filePath + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(_doc, JsonOpts));
        File.Move(tmp, _filePath, overwrite: true);
    }

    private static ExternalImConnectionRecord CloneConnection(ExternalImConnectionRecord r) => new()
    {
        Id = r.Id,
        TenantId = r.TenantId,
        Platform = r.Platform,
        DisplayName = r.DisplayName,
        Enabled = r.Enabled,
        TargetKind = r.TargetKind,
        TargetId = r.TargetId,
        RequirePairing = r.RequirePairing,
        AllowedUserIds = [.. r.AllowedUserIds],
        Settings = new Dictionary<string, string>(r.Settings, StringComparer.OrdinalIgnoreCase),
        SecretKeys = [.. r.SecretKeys],
        LastCursor = r.LastCursor,
        CreatedAt = r.CreatedAt,
        UpdatedAt = r.UpdatedAt
    };

    private static ExternalImOutboundRouteRecord CloneOutboundRoute(ExternalImOutboundRouteRecord r) => new()
    {
        RouteKey = r.RouteKey,
        TenantId = r.TenantId,
        ConnectionId = r.ConnectionId,
        Platform = r.Platform,
        ExternalChatId = r.ExternalChatId,
        TargetKind = r.TargetKind,
        TargetId = r.TargetId,
        ThreadKey = r.ThreadKey,
        ReplyContextToken = r.ReplyContextToken,
        CreatedAt = r.CreatedAt
    };

    private static ExternalImPairingRequestRecord ClonePairing(ExternalImPairingRequestRecord r) => new()
    {
        Id = r.Id,
        TenantId = r.TenantId,
        ConnectionId = r.ConnectionId,
        Platform = r.Platform,
        ExternalUserId = r.ExternalUserId,
        ExternalDisplayName = r.ExternalDisplayName,
        ExternalChatId = r.ExternalChatId,
        PairingCode = r.PairingCode,
        Status = r.Status,
        CreatedAt = r.CreatedAt,
        DecidedAt = r.DecidedAt
    };
}
