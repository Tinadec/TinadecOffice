using System.Text.Json.Serialization;

namespace TinadecCore.Contracts.Dtos;

/// <summary>
/// Trust-first default permission posture (01-architecture-and-boundaries §四).
/// </summary>
/// <remarks>
/// Neither posture may ever weaken the non-overridable system security invariants:
/// token authentication, workspace path-traversal guards, and external guest zero-visibility.
/// </remarks>
public enum TrustPermissionPosture
{
    /// <summary>
    /// Low-friction default for the machine owner / self-owned devices and trusted channel members:
    /// routine workspace read/write/build/test flows pass through smoothly without constant approval popups.
    /// </summary>
    DefaultLowFriction = 0,

    /// <summary>
    /// Opt-in strict governance: routes mutating/high-risk operations through explicit approval trees
    /// or owner sign-off.
    /// </summary>
    OptInStrict = 1,
}

/// <summary>
/// Inbound principal category evaluated after non-overridable system boundaries pass.
/// </summary>
public enum TrustPrincipalKind
{
    /// <summary>Machine owner or self-owned paired device.</summary>
    OwnerSelfDevice = 0,

    /// <summary>Trusted workspace/channel member collaborating in Denv.</summary>
    TrustedChannelMember = 1,

    /// <summary>External guest subject to strict zero-visibility isolation.</summary>
    ExternalGuest = 2,
}

/// <summary>
/// Onboarding 3-in-1 node enrollment preset (01-architecture-and-boundaries §四 &amp; 04-tinadecterminal-and-network).
/// </summary>
public enum NodeOnboardingPreset
{
    /// <summary><c>self-hand</c>: owner's own test/build hand device (low friction, tools-hand focused).</summary>
    SelfHand = 0,

    /// <summary><c>personal-peer</c>: owner's personal secondary device (low friction, ProviderProxy enabled).</summary>
    PersonalPeer = 1,

    /// <summary><c>team-shared</c>: team-shared machine (smooth collaboration with high-risk owner review opt-in).</summary>
    TeamShared = 2,
}

public static class TrustPermissionPostureValues
{
    public const string DefaultLowFriction = "default_low_friction";
    public const string OptInStrict = "opt_in_strict";
}

public static class TrustPrincipalKindValues
{
    public const string OwnerSelfDevice = "owner_self_device";
    public const string TrustedChannelMember = "trusted_channel_member";
    public const string ExternalGuest = "external_guest";
}

public static class NodeOnboardingPresetValues
{
    public const string SelfHand = "self-hand";
    public const string PersonalPeer = "personal-peer";
    public const string TeamShared = "team-shared";
}

/// <summary>
/// Serializable effective permission policy snapshot carrying both trust-first posture knobs
/// and the three non-overridable security invariants.
/// </summary>
public sealed class TrustPermissionPolicyDto
{
    [JsonPropertyName("posture")]
    public string Posture { get; init; } = TrustPermissionPostureValues.DefaultLowFriction;

    [JsonPropertyName("principal_kind")]
    public string PrincipalKind { get; init; } = TrustPrincipalKindValues.OwnerSelfDevice;

    [JsonPropertyName("preset")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Preset { get; init; }

    [JsonPropertyName("allow_routine_workspace_ops")]
    public bool AllowRoutineWorkspaceOps { get; init; } = true;

    [JsonPropertyName("allow_auto_approve")]
    public bool AllowAutoApprove { get; init; } = true;

    [JsonPropertyName("allow_full_access")]
    public bool AllowFullAccess { get; init; } = true;

    [JsonPropertyName("require_owner_approval_for_high_risk")]
    public bool RequireOwnerApprovalForHighRisk { get; init; }

    /// <summary>Non-overridable invariant: every inbound request must pass token authentication.</summary>
    [JsonPropertyName("require_token_auth")]
    public bool RequireTokenAuth => true;

    /// <summary>Non-overridable invariant: every file/tool path must stay inside authorized workspace roots.</summary>
    [JsonPropertyName("enforce_path_traversal_guard")]
    public bool EnforcePathTraversalGuard => true;

    /// <summary>Non-overridable invariant: external guests have zero default visibility outside explicit grants.</summary>
    [JsonPropertyName("enforce_guest_zero_visibility")]
    public bool EnforceGuestZeroVisibility => true;
}
