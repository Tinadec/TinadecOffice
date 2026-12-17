using System.Security.Cryptography;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Peers;

namespace TinadecCore.Api.Tests;

/// <summary>
/// Track B unit tests for Peers Trust-First policy upgrade (<see cref="PeerTrustPolicyEvaluator"/>),
/// non-overridable security invariants, and preserved P2P/mTLS data-plane helpers (<see cref="PeerP2pDataPlaneHelper"/>).
/// </summary>
public sealed class PeersTrustPolicyAndP2pTests
{
    [Fact]
    public void PeerTrustPolicyEvaluator_SupportsDefaultLowFriction_AndOptInStrict_WhileEnforcingHardInvariants()
    {
        var root = ApiTestStorage.CreateRoot("trust-policy-ws");
        Directory.CreateDirectory(root);
        try
        {
            var safeFile = Path.Combine(root, "src", "app.cs");

            // 1. Owner + DefaultLowFriction => smooth allow with auto-approve & full-access enabled
            var ownerLow = PeerTrustPolicyEvaluator.Evaluate(
                hasValidToken: true,
                authorizedWorkspaceRoot: root,
                requestedPath: safeFile,
                principal: TrustPrincipalKind.OwnerSelfDevice,
                requestedPosture: TrustPermissionPosture.DefaultLowFriction,
                preset: NodeOnboardingPreset.PersonalPeer);
            Assert.True(ownerLow.Allowed);
            Assert.Equal(TrustPermissionPostureValues.DefaultLowFriction, ownerLow.EffectivePolicy.Posture);
            Assert.True(ownerLow.EffectivePolicy.AllowRoutineWorkspaceOps);
            Assert.True(ownerLow.EffectivePolicy.AllowAutoApprove);
            Assert.True(ownerLow.EffectivePolicy.AllowFullAccess);
            Assert.True(ownerLow.EffectivePolicy.RequireTokenAuth);
            Assert.True(ownerLow.EffectivePolicy.EnforcePathTraversalGuard);
            Assert.True(ownerLow.EffectivePolicy.EnforceGuestZeroVisibility);

            // 2. Owner + OptInStrict => high-risk approval required, auto-approve disabled
            var ownerStrict = PeerTrustPolicyEvaluator.Evaluate(
                hasValidToken: true,
                authorizedWorkspaceRoot: root,
                requestedPath: safeFile,
                principal: TrustPrincipalKind.OwnerSelfDevice,
                requestedPosture: TrustPermissionPosture.OptInStrict);
            Assert.True(ownerStrict.Allowed);
            Assert.Equal(TrustPermissionPostureValues.OptInStrict, ownerStrict.EffectivePolicy.Posture);
            Assert.False(ownerStrict.EffectivePolicy.AllowAutoApprove);
            Assert.True(ownerStrict.EffectivePolicy.RequireOwnerApprovalForHighRisk);

            // 3. NON-OVERRIDABLE INVARIANT #1: Missing token MUST fail closed even for Owner + DefaultLowFriction
            var noToken = PeerTrustPolicyEvaluator.Evaluate(
                hasValidToken: false,
                authorizedWorkspaceRoot: root,
                requestedPath: safeFile,
                principal: TrustPrincipalKind.OwnerSelfDevice,
                requestedPosture: TrustPermissionPosture.DefaultLowFriction);
            Assert.False(noToken.Allowed);
            Assert.Equal(TrustSecurityDenialCodes.TokenAuthenticationRequired, noToken.DenialCode);

            // 4. NON-OVERRIDABLE INVARIANT #2: Path traversal MUST fail closed even for Owner + DefaultLowFriction
            var traversal = PeerTrustPolicyEvaluator.Evaluate(
                hasValidToken: true,
                authorizedWorkspaceRoot: root,
                requestedPath: Path.Combine(root, "..", "outside-secret.txt"),
                principal: TrustPrincipalKind.OwnerSelfDevice,
                requestedPosture: TrustPermissionPosture.DefaultLowFriction);
            Assert.False(traversal.Allowed);
            Assert.Equal(TrustSecurityDenialCodes.PathTraversalRejected, traversal.DenialCode);

            // 5. NON-OVERRIDABLE INVARIANT #3: External guest without explicit grant MUST fail closed and stay OptInStrict
            var guestDenied = PeerTrustPolicyEvaluator.Evaluate(
                hasValidToken: true,
                authorizedWorkspaceRoot: root,
                requestedPath: safeFile,
                principal: TrustPrincipalKind.ExternalGuest,
                requestedPosture: TrustPermissionPosture.DefaultLowFriction,
                hasExplicitGuestGrant: false);
            Assert.False(guestDenied.Allowed);
            Assert.Equal(TrustSecurityDenialCodes.GuestZeroVisibilityDenied, guestDenied.DenialCode);
            Assert.Equal(TrustPermissionPostureValues.OptInStrict, guestDenied.EffectivePolicy.Posture);
            Assert.False(guestDenied.EffectivePolicy.AllowAutoApprove);
        }
        finally
        {
            try { Directory.Delete(root, true); } catch { }
        }
    }

    [Fact]
    public void PeerP2pDataPlaneHelper_RanksTransports_VerifiesPinnedFingerprint_Tickets_AndQuarantine()
    {
        // Strict ranking: lan > tailscale > ice > relay
        Assert.True(PeerP2pDataPlaneHelper.RankTransportHint(DenvP2pTransportHints.Lan) < PeerP2pDataPlaneHelper.RankTransportHint(DenvP2pTransportHints.Tailscale));
        Assert.True(PeerP2pDataPlaneHelper.RankTransportHint(DenvP2pTransportHints.Tailscale) < PeerP2pDataPlaneHelper.RankTransportHint(DenvP2pTransportHints.Ice));
        Assert.True(PeerP2pDataPlaneHelper.RankTransportHint(DenvP2pTransportHints.Ice) < PeerP2pDataPlaneHelper.RankTransportHint(DenvP2pTransportHints.Relay));

        var best = PeerP2pDataPlaneHelper.SelectBestCandidate(
        [
            new PeerP2pEndpointCandidate(DenvP2pTransportHints.Relay, "relay.tinadec.dev:443", 3),
            new PeerP2pEndpointCandidate(DenvP2pTransportHints.Tailscale, "100.64.2.5:48731", 1),
            new PeerP2pEndpointCandidate(DenvP2pTransportHints.Lan, "192.168.1.42:48731", 0)
        ]);
        Assert.NotNull(best);
        Assert.Equal(DenvP2pTransportHints.Lan, best!.TransportHint);
        Assert.Equal("192.168.1.42:48731", best.Endpoint);

        // mTLS fingerprint verification & short-lived ticket round-trip
        var fp = PeerIdentityService.ComputeDerSha256Hex("sample-cert-der"u8);
        Assert.True(PeerP2pDataPlaneHelper.VerifyPinnedFingerprint(fp, fp.ToUpperInvariant()));
        Assert.False(PeerP2pDataPlaneHelper.VerifyPinnedFingerprint(fp, new string('0', 64)));

        var helper = new PeerP2pDataPlaneHelper();
        var key = RandomNumberGenerator.GetBytes(32);
        var ticket = helper.MintShortLivedTicket(key, "p2p_sess_9", "node_hand_2", fp, TimeSpan.FromMinutes(2));
        Assert.True(helper.VerifyShortLivedTicket(key, ticket, "p2p_sess_9", "node_hand_2", fp));
        Assert.False(helper.VerifyShortLivedTicket(key, ticket, "wrong_sess", "node_hand_2", fp));
        Assert.False(helper.VerifyShortLivedTicket(key, ticket + "x", "p2p_sess_9", "node_hand_2", fp));

        // Quarantined staging path prevents path traversal
        var stagingRoot = ApiTestStorage.CreateRoot("p2p-quarantine");
        var safePath = PeerP2pDataPlaneHelper.ResolveQuarantinedArtifactPath(stagingRoot, "../sess", "../../evil.sh");
        Assert.True(PeerTrustPolicyEvaluator.IsPathWithinAuthorizedRoot(stagingRoot, safePath));
        Assert.Contains("p2p-quarantine", safePath, StringComparison.Ordinal);
    }
}
