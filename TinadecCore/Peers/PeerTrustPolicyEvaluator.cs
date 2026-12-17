using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Peers;

/// <summary>
/// Deprecation metadata for retired standalone non-Denv peer control-plane endpoints
/// (04-tinadecterminal-and-network §二). Cross-device control plane now routes through
/// TinadecDenv Unified Node Bus, while local <see cref="PeerPolicyService"/> and
/// <see cref="PeerP2pDataPlaneHelper"/> remain active.
/// </summary>
public static class PeerControlPlaneDeprecation
{
    public const string DeprecationHeaderName = "Deprecation";
    public const string NoticeHeaderName = "X-Tinadec-ControlPlane-Notice";
    public const string LegacyControlPlaneNotice =
        "Standalone non-Denv peer control-plane pairing and delegation are deprecated. " +
        "Use TinadecDenv Unified Node Bus for cross-device control; local PeerAccessPolicy and mTLS P2P data-plane helpers remain active.";
}

/// <summary>
/// Result of evaluating an inbound peer/bus request against non-overridable security invariants
/// and the trust-first permission posture (<see cref="TrustPermissionPosture.DefaultLowFriction"/>
/// vs <see cref="TrustPermissionPosture.OptInStrict"/>).
/// </summary>
public sealed record PeerTrustEvaluationResult(
    bool Allowed,
    TrustPermissionPolicyDto EffectivePolicy,
    string? DenialCode = null,
    string? DenialMessage = null);

/// <summary>
/// Upgrades <see cref="PeerAccessPolicyDto"/> evaluation with <see cref="TrustFirstPermissionPolicy"/>
/// while hard-welding token authentication, path-traversal prevention, and external-guest zero-visibility.
/// </summary>
public static class PeerTrustPolicyEvaluator
{
    /// <summary>
    /// Maps a legacy <see cref="PeerAccessPolicyDto.Role"/> (<c>owner</c>, <c>operator</c>, <c>observer</c>)
    /// to a canonical <see cref="TrustPrincipalKind"/>. Unknown roles fail closed to <see cref="TrustPrincipalKind.ExternalGuest"/>.
    /// </summary>
    public static TrustPrincipalKind MapRoleToPrincipal(string? peerRole) =>
        (peerRole ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            "owner" => TrustPrincipalKind.OwnerSelfDevice,
            "operator" => TrustPrincipalKind.TrustedChannelMember,
            "observer" => TrustPrincipalKind.ExternalGuest,
            _ => TrustPrincipalKind.ExternalGuest
        };

    /// <summary>
    /// Evaluates an inbound request fail-closed against <see cref="NonOverridableSecurityInvariants"/>
    /// first, then resolves the trust-first <see cref="TrustPermissionPolicyDto"/>.
    /// </summary>
    public static PeerTrustEvaluationResult Evaluate(
        bool hasValidToken,
        string? authorizedWorkspaceRoot,
        string? requestedPath,
        TrustPrincipalKind principal,
        TrustPermissionPosture? requestedPosture = null,
        NodeOnboardingPreset? preset = null,
        bool hasExplicitGuestGrant = false)
    {
        var pathWithinRoot = string.IsNullOrWhiteSpace(requestedPath)
            ? true
            : !string.IsNullOrWhiteSpace(authorizedWorkspaceRoot)
              && IsPathWithinAuthorizedRoot(authorizedWorkspaceRoot!, requestedPath!);

        var effectivePolicy = TrustFirstPermissionPolicy.Resolve(principal, requestedPosture, preset);
        var boundary = NonOverridableSecurityInvariants.EvaluateHardBoundary(
            hasValidToken: hasValidToken,
            pathWithinAuthorizedRoot: pathWithinRoot,
            principal: principal,
            hasExplicitGuestGrant: hasExplicitGuestGrant);

        if (!boundary.Allowed)
        {
            return new PeerTrustEvaluationResult(
                Allowed: false,
                EffectivePolicy: effectivePolicy,
                DenialCode: boundary.DenialCode,
                DenialMessage: boundary.Message);
        }

        return new PeerTrustEvaluationResult(
            Allowed: true,
            EffectivePolicy: effectivePolicy);
    }

    /// <summary>
    /// Resolves the effective trust-first policy for a persisted <see cref="PeerAccessPolicyDto"/>.
    /// </summary>
    public static TrustPermissionPolicyDto ResolveForPeerPolicy(
        PeerAccessPolicyDto? policy,
        TrustPermissionPosture? requestedPosture = null,
        NodeOnboardingPreset? preset = null)
    {
        var principal = policy is null
            ? TrustPrincipalKind.ExternalGuest
            : MapRoleToPrincipal(policy.Role);
        return TrustFirstPermissionPolicy.Resolve(principal, requestedPosture, preset);
    }

    /// <summary>
    /// Non-overridable path containment guard rejecting null bytes, <c>..</c> escapes,
    /// root/drive escapes, and symlinks/reparse points that resolve outside <paramref name="authorizedRoot"/>.
    /// </summary>
    public static bool IsPathWithinAuthorizedRoot(string authorizedRoot, string candidatePath)
    {
        if (string.IsNullOrWhiteSpace(authorizedRoot) || string.IsNullOrWhiteSpace(candidatePath))
            return false;
        if (authorizedRoot.Contains('\0', StringComparison.Ordinal) || candidatePath.Contains('\0', StringComparison.Ordinal))
            return false;

        try
        {
            var fullRoot = Path.GetFullPath(authorizedRoot.Trim())
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            var combined = Path.IsPathRooted(candidatePath.Trim())
                ? candidatePath.Trim()
                : Path.Combine(fullRoot, candidatePath.Trim());
            var fullCandidate = Path.GetFullPath(combined)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

            var comparison = OperatingSystem.IsWindows()
                ? StringComparison.OrdinalIgnoreCase
                : StringComparison.Ordinal;

            if (!IsSameOrChildPath(fullRoot, fullCandidate, comparison))
                return false;

            // Check existing symlink / reparse point targets along the candidate path to prevent symlink escape.
            var cursor = fullCandidate;
            while (cursor.Length >= fullRoot.Length && IsSameOrChildPath(fullRoot, cursor, comparison))
            {
                if (File.Exists(cursor))
                {
                    var fi = new FileInfo(cursor);
                    if (fi.LinkTarget is not null)
                    {
                        var resolvedTarget = fi.ResolveLinkTarget(returnFinalTarget: true)?.FullName;
                        if (string.IsNullOrWhiteSpace(resolvedTarget)
                            || !IsSameOrChildPath(fullRoot, Path.GetFullPath(resolvedTarget), comparison))
                            return false;
                    }
                }
                else if (Directory.Exists(cursor))
                {
                    var di = new DirectoryInfo(cursor);
                    if (di.LinkTarget is not null)
                    {
                        var resolvedTarget = di.ResolveLinkTarget(returnFinalTarget: true)?.FullName;
                        if (string.IsNullOrWhiteSpace(resolvedTarget)
                            || !IsSameOrChildPath(fullRoot, Path.GetFullPath(resolvedTarget), comparison))
                            return false;
                    }
                }

                if (string.Equals(cursor, fullRoot, comparison))
                    break;
                var parent = Path.GetDirectoryName(cursor);
                if (string.IsNullOrWhiteSpace(parent) || string.Equals(parent, cursor, comparison))
                    break;
                cursor = parent;
            }

            return true;
        }
        catch (Exception ex) when (ex is ArgumentException or NotSupportedException or PathTooLongException or UnauthorizedAccessException or IOException)
        {
            return false;
        }
    }

    private static bool IsSameOrChildPath(string fullRoot, string fullCandidate, StringComparison comparison)
    {
        if (string.Equals(fullCandidate, fullRoot, comparison))
            return true;
        var rootWithSep = fullRoot + Path.DirectorySeparatorChar;
        return fullCandidate.StartsWith(rootWithSep, comparison);
    }
}
