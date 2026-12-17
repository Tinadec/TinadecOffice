using System.Net;
using System.Security.Cryptography;
using System.Text;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Peers;

/// <summary>
/// Classified local network candidate advertised during Denv-brokered P2P data-plane negotiation.
/// </summary>
public sealed record PeerP2pEndpointCandidate(
    string TransportHint,
    string Endpoint,
    int Priority);

/// <summary>
/// Preserved mTLS / LAN / P2P encrypted direct data-plane helper (04-tinadecterminal-and-network §二).
/// Standalone peer control-plane pairing is retired in favor of Denv Unified Node Bus, while this helper
/// keeps direct encrypted peer transport capabilities available for bandwidth savings on high-frequency
/// <c>tool.remote_invoke</c> and large artifact transfers.
/// </summary>
public sealed class PeerP2pDataPlaneHelper
{
    private readonly IPeerIdentityService? _identityService;
    private readonly TimeProvider _timeProvider;

    public PeerP2pDataPlaneHelper(IPeerIdentityService? identityService = null, TimeProvider? timeProvider = null)
    {
        _identityService = identityService;
        _timeProvider = timeProvider ?? TimeProvider.System;
    }

    /// <summary>
    /// Strict transport preference ranking: <c>lan (0) &gt; tailscale (1) &gt; ice (2) &gt; relay (3)</c>.
    /// </summary>
    public static int RankTransportHint(string? transportHint) =>
        (transportHint ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            DenvP2pTransportHints.Lan => 0,
            DenvP2pTransportHints.Tailscale => 1,
            DenvP2pTransportHints.Ice => 2,
            DenvP2pTransportHints.Relay => 3,
            _ => 99
        };

    /// <summary>
    /// Selects the highest-priority endpoint candidate according to <c>lan &gt; tailscale &gt; ice &gt; relay</c>.
    /// </summary>
    public static PeerP2pEndpointCandidate? SelectBestCandidate(IEnumerable<PeerP2pEndpointCandidate> candidates) =>
        candidates
            .Where(c => !string.IsNullOrWhiteSpace(c.Endpoint))
            .OrderBy(c => RankTransportHint(c.TransportHint))
            .ThenBy(c => c.Priority)
            .ThenBy(c => c.Endpoint, StringComparer.Ordinal)
            .FirstOrDefault();

    /// <summary>
    /// Discovers local reachable direct data-plane endpoints and classifies RFC 1918 LAN vs
    /// Tailscale/WireGuard CGNAT (<c>100.64.0.0/10</c>) vs general candidates.
    /// </summary>
    public static IReadOnlyList<PeerP2pEndpointCandidate> DiscoverLocalCandidates(int listenPort)
    {
        var rawAddresses = PeerIdentityService.DiscoverReachableAddresses(listenPort);
        var list = new List<PeerP2pEndpointCandidate>(rawAddresses.Count);
        foreach (var endpoint in rawAddresses)
        {
            var host = endpoint.Split(':')[0];
            var hint = ClassifyHostTransportHint(host);
            list.Add(new PeerP2pEndpointCandidate(hint, endpoint, RankTransportHint(hint)));
        }
        return list.OrderBy(c => c.Priority).ThenBy(c => c.Endpoint, StringComparer.Ordinal).ToList();
    }

    public static string ClassifyHostTransportHint(string? hostOrIp)
    {
        if (string.IsNullOrWhiteSpace(hostOrIp)) return DenvP2pTransportHints.Relay;
        if (IPAddress.TryParse(hostOrIp.Trim(), out var ip) && ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            if (b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168))
                return DenvP2pTransportHints.Lan;
            if (b[0] == 100 && b[1] >= 64 && b[1] <= 127)
                return DenvP2pTransportHints.Tailscale;
        }
        return DenvP2pTransportHints.Ice;
    }

    /// <summary>
    /// Retrieves local P-256 mTLS certificate material (fingerprint + PEM) for direct encrypted P2P channels.
    /// </summary>
    public async Task<PeerLocalTlsMaterialDto?> TryGetLocalMtlsMaterialAsync(CancellationToken cancellationToken = default)
    {
        if (_identityService is null) return null;
        return await _identityService.GetLocalTlsMaterialAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Constant-time SHA-256 certificate fingerprint verification for pinned mTLS data-plane connections.
    /// </summary>
    public static bool VerifyPinnedFingerprint(string? observedSha256Hex, string? expectedSha256Hex)
    {
        if (string.IsNullOrWhiteSpace(observedSha256Hex) || string.IsNullOrWhiteSpace(expectedSha256Hex))
            return false;
        var a = Encoding.UTF8.GetBytes(observedSha256Hex.Trim().ToLowerInvariant());
        var b = Encoding.UTF8.GetBytes(expectedSha256Hex.Trim().ToLowerInvariant());
        if (a.Length != 64 || b.Length != 64) return false;
        return CryptographicOperations.FixedTimeEquals(a, b);
    }

    /// <summary>
    /// Mints a short-lived HMAC-SHA256 P2P session ticket binding session id, target node id,
    /// mTLS fingerprint, and expiration timestamp.
    /// </summary>
    public string MintShortLivedTicket(
        byte[] signingKey,
        string sessionId,
        string targetNodeId,
        string localFingerprint,
        TimeSpan? ttl = null)
    {
        ArgumentNullException.ThrowIfNull(signingKey);
        if (signingKey.Length < 16)
            throw new ArgumentException("P2P ticket signing key must be at least 16 bytes.", nameof(signingKey));

        var expiresAt = _timeProvider.GetUtcNow().Add(ttl ?? TimeSpan.FromMinutes(2)).ToUnixTimeSeconds();
        var payload = $"{sessionId.Trim()}|{targetNodeId.Trim()}|{localFingerprint.Trim().ToLowerInvariant()}|{expiresAt}";
        var mac = HMACSHA256.HashData(signingKey, Encoding.UTF8.GetBytes(payload));
        var payloadB64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(payload));
        var macHex = Convert.ToHexString(mac).ToLowerInvariant();
        return $"{payloadB64}.{macHex}";
    }

    /// <summary>
    /// Verifies a short-lived HMAC-SHA256 P2P session ticket against expected session/node/fingerprint and clock.
    /// </summary>
    public bool VerifyShortLivedTicket(
        byte[] signingKey,
        string? ticket,
        string expectedSessionId,
        string expectedNodeId,
        string? expectedFingerprint = null)
    {
        if (signingKey is null || signingKey.Length < 16 || string.IsNullOrWhiteSpace(ticket))
            return false;

        var parts = ticket.Trim().Split('.');
        if (parts.Length != 2) return false;

        string payload;
        try
        {
            payload = Encoding.UTF8.GetString(Convert.FromBase64String(parts[0]));
        }
        catch (FormatException)
        {
            return false;
        }

        var expectedMacHex = Convert.ToHexString(HMACSHA256.HashData(signingKey, Encoding.UTF8.GetBytes(payload))).ToLowerInvariant();
        if (!CryptographicOperations.FixedTimeEquals(
                Encoding.UTF8.GetBytes(expectedMacHex),
                Encoding.UTF8.GetBytes(parts[1].ToLowerInvariant())))
        {
            return false;
        }

        var fields = payload.Split('|');
        if (fields.Length != 4) return false;
        if (!string.Equals(fields[0], expectedSessionId.Trim(), StringComparison.Ordinal)) return false;
        if (!string.Equals(fields[1], expectedNodeId.Trim(), StringComparison.Ordinal)) return false;
        if (!string.IsNullOrWhiteSpace(expectedFingerprint)
            && !VerifyPinnedFingerprint(fields[2], expectedFingerprint))
            return false;
        if (!long.TryParse(fields[3], out var expiresAt)) return false;

        return _timeProvider.GetUtcNow().ToUnixTimeSeconds() <= expiresAt;
    }

    /// <summary>
    /// Resolves a quarantined, non-executable staging path for P2P-transferred artifacts
    /// (01-architecture-and-boundaries §三: arrived P2P transfers NEVER auto-execute).
    /// </summary>
    public static string ResolveQuarantinedArtifactPath(string stagingRoot, string sessionId, string fileName)
    {
        if (string.IsNullOrWhiteSpace(stagingRoot))
            throw new ArgumentException("stagingRoot is required.", nameof(stagingRoot));

        var safeSession = SanitizeSegment(sessionId, "session");
        var safeFile = SanitizeSegment(Path.GetFileName(fileName ?? string.Empty), "artifact.bin");
        var targetDir = Path.Combine(Path.GetFullPath(stagingRoot), "p2p-quarantine", safeSession);
        var fullPath = Path.Combine(targetDir, safeFile);

        if (!PeerTrustPolicyEvaluator.IsPathWithinAuthorizedRoot(stagingRoot, fullPath))
            throw new UnauthorizedAccessException("P2P staging path escaped quarantine root.");

        return fullPath;
    }

    private static string SanitizeSegment(string raw, string fallback)
    {
        if (string.IsNullOrWhiteSpace(raw)) return fallback;
        var cleaned = new string(raw.Trim().Select(c => char.IsLetterOrDigit(c) || c is '.' or '-' or '_' ? c : '_').ToArray());
        if (string.IsNullOrWhiteSpace(cleaned) || cleaned is "." or ".." || cleaned.Contains("..", StringComparison.Ordinal))
            return fallback;
        return cleaned.Length <= 128 ? cleaned : cleaned[..128];
    }
}
