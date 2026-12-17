using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Abstractions.Ports;

/// <summary>
/// Canonical denial error codes for the three non-overridable system security invariants.
/// </summary>
public static class TrustSecurityDenialCodes
{
    public const string TokenAuthenticationRequired = "token_auth_required";
    public const string PathTraversalRejected = "path_traversal_rejected";
    public const string GuestZeroVisibilityDenied = "guest_zero_visibility_denied";
}

/// <summary>
/// Outcome of evaluating the non-overridable hard security boundary before trust-first posture rules run.
/// </summary>
public sealed record TrustSecurityBoundaryDecision(
    bool Allowed,
    string? DenialCode = null,
    string? Message = null)
{
    public static TrustSecurityBoundaryDecision Permit { get; } = new(true);

    public static TrustSecurityBoundaryDecision Deny(string code, string message) =>
        new(false, code, message);
}

/// <summary>
/// Non-overridable system security invariants (01-architecture-and-boundaries §四).
/// No permission posture, onboarding preset, or runtime configuration may disable these checks.
/// </summary>
public static class NonOverridableSecurityInvariants
{
    public const bool RequireTokenAuth = true;
    public const bool EnforcePathTraversalGuard = true;
    public const bool EnforceGuestZeroVisibility = true;

    /// <summary>
    /// Fail-closed hard-boundary gate executed on every inbound request prior to evaluating
    /// <see cref="TrustPermissionPosture"/>.
    /// </summary>
    public static TrustSecurityBoundaryDecision EvaluateHardBoundary(
        bool hasValidToken,
        bool pathWithinAuthorizedRoot,
        TrustPrincipalKind principal,
        bool hasExplicitGuestGrant = false)
    {
        if (!hasValidToken)
        {
            return TrustSecurityBoundaryDecision.Deny(
                TrustSecurityDenialCodes.TokenAuthenticationRequired,
                "Inbound request failed mandatory token authentication.");
        }

        if (!pathWithinAuthorizedRoot)
        {
            return TrustSecurityBoundaryDecision.Deny(
                TrustSecurityDenialCodes.PathTraversalRejected,
                "Requested path escapes the authorized workspace root.");
        }

        if (principal == TrustPrincipalKind.ExternalGuest && !hasExplicitGuestGrant)
        {
            return TrustSecurityBoundaryDecision.Deny(
                TrustSecurityDenialCodes.GuestZeroVisibilityDenied,
                "External guests have zero default visibility outside explicitly granted sessions and cards.");
        }

        return TrustSecurityBoundaryDecision.Permit;
    }
}

/// <summary>
/// Trust-first default permission policy contract helpers (<see cref="TrustPermissionPosture.DefaultLowFriction"/>
/// vs <see cref="TrustPermissionPosture.OptInStrict"/>) preserving non-overridable token auth, path traversal,
/// and guest zero-visibility boundaries.
/// </summary>
public static class TrustFirstPermissionPolicy
{
    public static string ToWire(TrustPermissionPosture posture) => posture switch
    {
        TrustPermissionPosture.OptInStrict => TrustPermissionPostureValues.OptInStrict,
        _ => TrustPermissionPostureValues.DefaultLowFriction,
    };

    public static bool TryParsePosture(string? value, out TrustPermissionPosture posture)
    {
        switch (value?.Trim().ToLowerInvariant())
        {
            case TrustPermissionPostureValues.DefaultLowFriction:
            case "low_friction":
            case "low-friction":
            case "default":
                posture = TrustPermissionPosture.DefaultLowFriction;
                return true;
            case TrustPermissionPostureValues.OptInStrict:
            case "strict":
                posture = TrustPermissionPosture.OptInStrict;
                return true;
            default:
                posture = TrustPermissionPosture.DefaultLowFriction;
                return false;
        }
    }

    public static string ToWire(TrustPrincipalKind principal) => principal switch
    {
        TrustPrincipalKind.OwnerSelfDevice => TrustPrincipalKindValues.OwnerSelfDevice,
        TrustPrincipalKind.TrustedChannelMember => TrustPrincipalKindValues.TrustedChannelMember,
        TrustPrincipalKind.ExternalGuest => TrustPrincipalKindValues.ExternalGuest,
        _ => TrustPrincipalKindValues.ExternalGuest,
    };

    public static bool TryParsePrincipal(string? value, out TrustPrincipalKind principal)
    {
        switch (value?.Trim().ToLowerInvariant())
        {
            case TrustPrincipalKindValues.OwnerSelfDevice:
            case "owner":
            case "self":
                principal = TrustPrincipalKind.OwnerSelfDevice;
                return true;
            case TrustPrincipalKindValues.TrustedChannelMember:
            case "member":
            case "trusted_member":
                principal = TrustPrincipalKind.TrustedChannelMember;
                return true;
            case TrustPrincipalKindValues.ExternalGuest:
            case "guest":
                principal = TrustPrincipalKind.ExternalGuest;
                return true;
            default:
                principal = TrustPrincipalKind.ExternalGuest;
                return false;
        }
    }

    public static string ToWire(NodeOnboardingPreset preset) => preset switch
    {
        NodeOnboardingPreset.SelfHand => NodeOnboardingPresetValues.SelfHand,
        NodeOnboardingPreset.PersonalPeer => NodeOnboardingPresetValues.PersonalPeer,
        NodeOnboardingPreset.TeamShared => NodeOnboardingPresetValues.TeamShared,
        _ => NodeOnboardingPresetValues.PersonalPeer,
    };

    public static bool TryParsePreset(string? value, out NodeOnboardingPreset preset)
    {
        switch (value?.Trim().ToLowerInvariant())
        {
            case NodeOnboardingPresetValues.SelfHand:
            case "self_hand":
                preset = NodeOnboardingPreset.SelfHand;
                return true;
            case NodeOnboardingPresetValues.PersonalPeer:
            case "personal_peer":
                preset = NodeOnboardingPreset.PersonalPeer;
                return true;
            case NodeOnboardingPresetValues.TeamShared:
            case "team_shared":
                preset = NodeOnboardingPreset.TeamShared;
                return true;
            default:
                preset = NodeOnboardingPreset.PersonalPeer;
                return false;
        }
    }

    /// <summary>
    /// Resolves the effective <see cref="TrustPermissionPolicyDto"/> for a principal and optional posture override.
    /// External guests are always clamped to <see cref="TrustPermissionPosture.OptInStrict"/> with zero-visibility
    /// enforcement regardless of requested posture.
    /// </summary>
    public static TrustPermissionPolicyDto Resolve(
        TrustPrincipalKind principal,
        TrustPermissionPosture? requestedPosture = null,
        NodeOnboardingPreset? preset = null)
    {
        if (principal == TrustPrincipalKind.ExternalGuest)
        {
            return new TrustPermissionPolicyDto
            {
                Posture = TrustPermissionPostureValues.OptInStrict,
                PrincipalKind = TrustPrincipalKindValues.ExternalGuest,
                Preset = preset is { } guestPreset ? ToWire(guestPreset) : null,
                AllowRoutineWorkspaceOps = false,
                AllowAutoApprove = false,
                AllowFullAccess = false,
                RequireOwnerApprovalForHighRisk = true,
            };
        }

        var effectivePosture = requestedPosture ?? TrustPermissionPosture.DefaultLowFriction;
        var isStrict = effectivePosture == TrustPermissionPosture.OptInStrict;
        var isOwner = principal == TrustPrincipalKind.OwnerSelfDevice;

        return new TrustPermissionPolicyDto
        {
            Posture = ToWire(effectivePosture),
            PrincipalKind = ToWire(principal),
            Preset = preset is { } p ? ToWire(p) : null,
            AllowRoutineWorkspaceOps = !isStrict,
            AllowAutoApprove = !isStrict,
            AllowFullAccess = isOwner && !isStrict,
            RequireOwnerApprovalForHighRisk = isStrict || (!isOwner && preset == NodeOnboardingPreset.TeamShared),
        };
    }

    /// <summary>
    /// Maps one of the 3-in-1 onboarding presets (<c>self-hand</c>, <c>personal-peer</c>, <c>team-shared</c>)
    /// to its default trust-first permission policy.
    /// </summary>
    public static TrustPermissionPolicyDto FromPreset(
        NodeOnboardingPreset preset,
        TrustPermissionPosture? postureOverride = null) =>
        preset switch
        {
            NodeOnboardingPreset.SelfHand => Resolve(
                TrustPrincipalKind.OwnerSelfDevice,
                postureOverride ?? TrustPermissionPosture.DefaultLowFriction,
                NodeOnboardingPreset.SelfHand),
            NodeOnboardingPreset.PersonalPeer => Resolve(
                TrustPrincipalKind.OwnerSelfDevice,
                postureOverride ?? TrustPermissionPosture.DefaultLowFriction,
                NodeOnboardingPreset.PersonalPeer),
            NodeOnboardingPreset.TeamShared => Resolve(
                TrustPrincipalKind.TrustedChannelMember,
                postureOverride ?? TrustPermissionPosture.DefaultLowFriction,
                NodeOnboardingPreset.TeamShared),
            _ => Resolve(TrustPrincipalKind.OwnerSelfDevice, postureOverride, preset),
        };
}
