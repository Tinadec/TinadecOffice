# Local-Authority Cross-Device Agent Collaboration over Zero-Trust Blind Relays

**Target Track:** Distributed Systems / Security (arXiv `cs.CR` / `cs.DC`)  
**Reference Implementation:** `TinadecCore.Peers`, `TinadecGateway/src/peers/*`, `apps/mobile`, `apps/web`, and `denv-relayd` v2 Alignment

---

## Abstract

To support mobile and web-based interaction with coding and office agents, contemporary platforms largely choose one of two extremes: *cloud-hosted sandboxes* (e.g., Codex Cloud Tasks), which replicate repositories, credentials, and execution loops onto remote cloud containers, or *single-host CLI harnesses*, which preserve local data sovereignty at the cost of trapping multi-agent workflows inside a desktop terminal.

We present the **Local-Authority Cross-Device Peer Architecture** of `TinadecOffice`. Instead of migrating repositories or agent state to the cloud, the user's local desktop `TinadecCore` remains the **sole authoritative state and approval engine** (`Local-Authority`). Remote devices—native Go mobile clients (`apps/mobile`) and browser PWAs (`apps/web`)—connect as cryptographically authenticated peers governed by explicit `peer_grants`, workspace-scoped `peer_access_policies`, and default-off inbound posture. Controllers receive read-only **shadow projections** (`PeerShadowService`) and issue **controlled delegation** (`PeerDelegationService`) over multiplexed streams with `after_seq` resumption, while all mutating tool executions still traverse the host machine's pre-write snapshots and approval gates. To traverse symmetric NATs without trusting relay operators, clients race an **L1 (LAN) $\rightarrow$ L2 (self-hosted tunnel) $\rightarrow$ L3 (`denv-relayd` v2 blind relay)** connectivity ladder using dual-stack end-to-end encryption: TLS 1.3 mTLS over a `WsNetConn` WebSocket adapter for native mobile clients, and `tinadec-peer-e2ee-web/1` (non-extractable WebCrypto ECDSA P-256 + ephemeral ECDH + monotonic-nonce AES-256-GCM) for browser PWAs.

<!--FIGURE:p3-hero-fig1-->

---

## 1. Introduction: The Cloud-Sandbox vs. Local-Sovereignty Dilemma

In 2026, developers increasingly expect to supervise long-running agent teams from a phone or browser—checking progress, answering clarification prompts, or approving risky edits away from their desk. Existing solutions split across an awkward divide:

1. **Cloud-Hosted Execution Sandboxes:** Pushing work onto cloud VMs (such as cloud task runners) simplifies mobile reachability, but forces users to surrender repository state, environment secrets, local toolchains, and local hardware/LAN access to remote infrastructure.
2. **Ad-Hoc SSH / Terminal Mirroring:** Exposing raw terminal streams or SSH tunnels directly grants excessive host-level authority, struggles with browser PWA constraints (no raw TCP/TLS mTLS sockets), and breaks down across mobile IP roaming and symmetric NATs.

We argue that **remote agent collaboration should decouple *transport reachability* from *execution and authorization authority***. In `TinadecOffice`, the desktop Core never delegates authorization truth to the cloud, the relay, or the mobile UI: a mobile tap or browser click is merely an authenticated remote request that must still satisfy local workspace policies, resource leases, and approval gates.

---

## 2. System Model and Threat Assumptions

### 2.1 Entities and Trust Boundaries

* **Host Device (`TinadecCore` + `TinadecGateway`):** Holds the user's repositories, `TinadecTools` sandboxes, SQLite/PostgreSQL run ledgers, and `ISecretStore`-backed private keys. Inbound peer listening is **disabled by default** (`PeerMigrations.EnsureInboundSettingsDefaultAsync`) until explicitly enabled by the user.
* **Controller Device (Native Mobile `apps/mobile` or Web/PWA `apps/web`):** Authenticated remote client holding a non-exportable or OS-protected device keypair and pinned host certificate fingerprint.
* **Control-Plane Discovery & Ticket Issuer:** Coordinates authenticated device registration (`device_id`, `cert_fingerprint256`, candidate addresses) and issues short-lived Ed25519-signed relay tickets (`purpose = inbox | link`).
* **Blind Relay (`denv-relayd` v2):** Untrusted or semi-trusted forwarding infrastructure spanning `official`, `space`, `personal`, and `community` node pools.

### 2.2 Threat Model

We assume an active network adversary and potentially compromised or malicious `community` / third-party relay nodes capable of:
* Inspecting, replaying, reordering, or modifying arbitrary bytes forwarded through `/v2/inbox` or `/v2/links/{link_id}`;
* Impersonating a host device with a substituted certificate (MITM);
* Retaining historical traffic after a controller device is revoked;
* Attempting cross-workspace lateral access from a controller paired only for a subset of projects.

The architecture explicitly defends **confidentiality, integrity, device-level authentication, and workspace least privilege** against such relays, while treating physical compromise of the host OS itself as out of scope.

---

## 3. Identity Pinning, Grants, and Workspace Policy Governance

### 3.1 Hardware/OS-Isolated Keys and Fingerprint Pinning

`TinadecCore.Peers` separates **identity secrets** from **relational authorization tables**:
* `PeerIdentityService` generates a runtime self-signed X.509 certificate and computes its SHA-256 fingerprint (`LocalFingerprint` / `fingerprint256`). Private key material (`PrivateKeyPem`) is persisted exclusively via `ISecretStore` (OS secure storage / DPAPI), never in SQLite business tables.
* Device uniqueness is keyed by `(transport, remote_device_id)` rather than volatile IP addresses, preventing session drift across DHCP or cellular handoffs.

### 3.2 Persistent Grants (`peer_grants`) and Workspace Policies (`peer_access_policies`)

`PeerPolicyService` governs access through two durable structures:
1. **Grants (`peer_grants`):** Records authorized `ControllerDeviceId`, transport mode (`lan`, `relay`, `denv`), pinned fingerprint, and revocation timestamp (`RevokedAt`). Unlike ephemeral pairing codes (`PeerPairingService`, 6-digit CSPRNG with bounded TTL and attempt limits), `peer_grants` is the durable authorization root surviving restarts on both sides; revoking a grant immediately terminates active streams and invalidates shadow access.
2. **Workspace Access Policies (`peer_access_policies`):** Enforces *which* workspaces a paired controller may observe or steer (`workspace_mode = all | selected` + explicit `workspace_ids` list, versioned by monotonic `_revisionSequence`), enforced by `PeerTrustPolicyEvaluator` and Gateway's `peerPolicyGuard.ts`—never by client UI filtering.

---

## 4. Shadow Projection and Controlled Delegation

<!--FIGURE:p3-sequence-fig2-->

### 4.1 Read-Only Shadow Projection (`PeerShadowService`)

On a controller device, `PeerShadowService` maintains local `peer_shadow_*` SQLite projections (`ShadowWorkspaces`, `ShadowSessions`, turn digests) synchronized via incremental SSE resumption (`after_seq` / `Last-Event-ID`). Crucially, clearing or updating shadow state is strictly local: it **never deletes remote host sessions or `peer_devices` pairing records**.

### 4.2 Controlled Delegation (`PeerDelegationService` & `HttpPeerTransportLoopbackClient`)

When a controller issues a steering message, task dispatch, or approval decision, requests tunnel over `tinadec-peer-http/1` to the host's `/api/v1/peers/{deviceId}/proxy/*` boundary. The host `TinadecCore` executes the request under the same 12-state DmaEA engine, `ResourceLeaseService`, and `ActionApproval` nonces as local desktop input. An explicit refusal taxonomy aligned with RFC 9457 (`unreachable`, `inboundDisabled`, `pairingCodeRejected`, `fingerprintMismatch`, `unauthorized`, `relay_ticket_rejected`, `relay_concurrency_limit`, `relay_node_unavailable`, `web_e2ee_handshake_failed`) ensures fail-closed behavior with machine-actionable diagnostics.

---

## 5. L1/L2/L3 Connectivity Ladder and Dual-Stack E2EE

To combine direct-LAN speed with universal NAT traversal across heterogeneous clients, dialing races a three-tier ladder:
* **L1 (Direct LAN / Tailscale):** Lowest-latency direct TCP/TLS connection when peers share a local or overlay network.
* **L2 (User Self-Hosted Tunnel):** E.g., personal Cloudflare Tunnel advertised via device registration candidates, bypassing public relay bandwidth limits automatically.
* **L3 (`denv-relayd` v2 Blind Relay):** Stateless ticket-authenticated WebSocket relay (`/v2/inbox` on host listener; `POST /v2/links/open` + `WS /v2/links/{link_id}` on dialer).

### 5.1 Native Mobile Client (`WsNetConn` + TLS 1.3 mTLS)

In `apps/mobile` (Go), raw TCP sockets fail behind L3 relays. Rather than duplicating HTTP/SSE transport stacks, a thin adapter `WsNetConn` (`relay_ws_conn.go`) wraps the binary `/v2/links/{link_id}` WebSocket stream as a standard Go `net.Conn`. This allows `apps/mobile/internal/peer/client.go` to run unmodified `tls.Client(..., tls.VersionTLS13)` mutual TLS with strict certificate fingerprint pinning and multiplexed `tinadec-peer-http/1` round-tripping.

### 5.2 Browser PWA Client (`tinadec-peer-e2ee-web/1`)

Browsers cannot perform custom mTLS handshakes inside WebSockets. Instead, `apps/web` and `TinadecGateway/src/peers/peerWebE2ee.ts` implement `tinadec-peer-e2ee-web/1`:
1. **Non-Extractable Browser Identity:** The browser generates an ECDSA P-256 keypair via WebCrypto (`extractable: false`) persisted in IndexedDB.
2. **Authenticated Ephemeral Key Exchange:** Over the relay link (`proto = "e2ee_web_v1"`), peers perform ephemeral ECDH P-256 signed by both device identities, while the PWA verifies `SHA-256(server_cert_der) == pinned_fingerprint256`.
3. **Encrypted Multiplexing & Circuit Breaking:** Post-handshake HTTP/SSE frames are encrypted using AES-256-GCM with monotonically increasing `seq` nonces. Any `fingerprint_mismatch` or signature failure immediately severs the link and reports the anomalous `node_id` (`peerClientPool.ts`) for automatic relay circuit breaking.

---

## 6. Security Analysis and Evaluation Protocol

> **Status Note:** `TinadecCore.Peers`, `TinadecGateway` v2 relay/Web E2EE handlers (`peerDenvUnified.test.ts`), and `apps/mobile` Go tests are implemented in the repository. Live cross-WAN performance measurements below define the experimental protocol (`[Pending Execution]`).

### 6.1 Security Properties

| Property | Mechanism Enforcing It | Failure / Attack Response |
| :--- | :--- | :--- |
| **Relay Blindness (Confidentiality)** | TLS 1.3 mTLS (Native) / AES-256-GCM `e2ee_web_v1` (PWA) | Relay observes encrypted binary frames only; bit-flipping triggers GCM auth tag failure & disconnect |
| **MITM & Rogue Relay Resistance** | Pinned `SHA-256` host cert fingerprint + signed ECDH handshake | `fingerprintMismatch` / `web_e2ee_handshake_failed` (`403`) + anomaly report for `node_id` |
| **Replay & Reorder Protection** | Monotonic `seq` nonce in AES-GCM + idempotent `after_seq` SSE cursor | Out-of-order or replayed frames rejected at E2EE session boundary |
| **Instant Revocation & Least Privilege** | `peer_grants.RevokedAt` + `peer_access_policies` (`selected` workspace IDs) | Active streams terminate immediately; unauthorized workspace queries fail closed |

### 6.2 Empirical Benchmark Design

1. **Path Latency & Handshake Overhead:** Measure connection setup time and first-SSE-token latency across L1 (LAN), L2 (Cloudflare Tunnel), and L3 (`denv-relayd` v2 over 4G/5G symmetric NAT) for both Native (`WsNetConn` + TLS 1.3) and PWA (`tinadec-peer-e2ee-web/1`).
2. **Throughput & Crypto Cost:** Measure AES-256-GCM / WebCrypto framing overhead during high-rate `Swarm` event streaming (100+ SSE frames/sec).
3. **Fault & Mutation Testing:**
   * *Network Churn:* Mid-stream cellular/Wi-Fi switch verifying zero lost turn digests via `after_seq` replay.
   * *Adversarial Relay Mutation:* Automated byte-tampering proxy in the L3 path asserting 100% immediate disconnect and zero plaintext leakage.

---

## 7. Related Work

* **Cloud Coding Environments & Remote Runners:** Cloud-hosted task runners achieve multi-device access by centralizing source and execution in remote sandboxes, trading away local sovereignty and direct local environment access.
* **P2P Overlay Networks & Zero-Trust Mesh:** Tailscale/WireGuard provide IP-layer overlays, whereas `TinadecCore.Peers` operates at the *agent governance and browser-compatible application layer*, binding cryptographic device identity directly to workspace-scoped agent policies, shadow projections, and WebCrypto PWA E2EE without requiring OS VPN privileges on mobile browsers.

---

## 8. Limitations and Conclusion

Current limitations include: (1) full cross-WAN multi-carrier latency and throughput benchmarks remain to be captured at scale; (2) SSH-registered remote execution hosts (`R3` in `gap-remote-multi-device-plan`) remain deferred due to conflict with per-workspace `TinadecTools` process isolation; and (3) multi-user enterprise OIDC/multi-tenant cloud scheduling remains gated behind future extensions.

By keeping `TinadecCore` as the local authority and bridging NATs via dual-stack end-to-end encrypted blind relays, `TinadecOffice` demonstrates that mobile and browser agent supervision need not sacrifice source-code sovereignty or approval safety.
