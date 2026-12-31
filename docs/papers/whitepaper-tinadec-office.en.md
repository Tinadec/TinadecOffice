# TinadecOffice Technical Whitepaper: A Governable Multi-Agent Workbench Beyond Single-Loop Coding Harnesses

> Version: v1.0 (Baseline: `TinadecOffice v0.6.7` · `TinadecCore` .NET 11 · `GraphSeedPack v4.1.0`)  
> Date: December 29, 2026

---

## Abstract

By late 2026, autonomous coding agents and harness engineering—exemplified by **OpenAI Codex**, **Anthropic Claude Code**, **DeepSeek Harness / `dsh-superagent`**, and **MiniMax Code**—have shifted the frontier from *"can a model write a good line of code?"* to **"how can multi-agent organizations deliver reliably with minimal human attention tax and token tax?"** Yet as workflows evolve from single-repository terminal sessions into concurrent agent teams, multi-week companion collaboration, and cross-device supervision spanning desktop, mobile, and browser clients, existing paradigms still confront three structural gaps:

1. **Governance–Execution Conflation:** Planning, dialogue, file edits, and review run inside the same privilege context; concurrent multi-agent edits rely on prompt-level conventions rather than runtime-enforced write-scope leases.
2. **Attention Fragmentation and Irreversible Memory:** Ephemeral CLI sessions terminate after each task, turning the human into a manual dispatcher across terminal tabs; meanwhile, unconstrained memory degrades into unversioned static Markdown or risks polluting engineering decisions with casual chat.
3. **Cloud Sovereignty Trade-offs Across Devices:** Cloud-hosted sandbox runners copy source code, secrets, and execution state to cloud VMs, while pure local CLIs remain trapped inside desktop terminals.

**TinadecOffice** addresses all three gaps through **TinadecCore** (an MIT-licensed `.NET 11` runtime acting as the sole authority), the **DmaEA dual-layer governance engine**, the **Companion meta-agent control plane with four-layer reversible memory**, and **Peers local-authority zero-trust blind relays**.

<!--FIGURE:wp-hero-fig1-en-->

---

## 1. Background: System Bottlenecks After Codex, Claude Code, and MiniMax

As articulated by MiniMax Code's modeling of three scarce resources (*machine tokens*, *human attention*, and *reusable leverage*) and DeepSeek `dsh-superagent`'s attention-minimization principle, frontier agent engineering in 2026 centers on **system governance, context economics, and cross-device sovereignty**:

| Dimension | 2026 Mainstream Harnesses (Codex / Claude Code / DeepSeek / MiniMax) | Remaining Production Gaps | TinadecOffice Architectural Response |
| :--- | :--- | :--- | :--- |
| **Governance & Concurrent Writes** | Sub-agents commonly inherit parent CWD; disjoint edits rely on prompts or manual/per-task worktrees | Cross-wake worktree self-conflicts; lack of pre-approval write-scope refusal and orthogonal authorization state machines | **DmaEA dual-layer split + `ResourceLeaseService` + `TaskWriteScopeRefusal`** |
| **Long-Horizon Runs & Steer** | Largely turn-bound or Source→Ticket async dispatch; steer often truncates streams or waits for turn end | Coarse crash recovery; stale parallel results risk overwriting newer user constraints | **12-state `RunStatusMachine` + `context_revision` optimistic concurrency + lease recovery** |
| **Long Conversations & Memory** | Prefix Freeze, Compaction, static `AGENTS.md` / `CLAUDE.md`, or persona memory | Lack of bidirectional ledger↔Markdown revertible projection and companion/project write sovereignty | **4-layer ledger↔Markdown projection + KV-cache hot window / micro-compaction + topic branching** |
| **Cross-Device & HCI** | Cloud-hosted sandboxes or terminal/IM text card streams | Either surrenders code and key sovereignty or lacks low-risk mobile approval and handoff | **Local Core authority + `Peers` mTLS / PWA E2EE blind relays + `OpenUI Lang`** |

---

## 2. System Architecture: Four-Product Separation and Single Authority

TinadecOffice is not a monolith but a family of four independently deployable, replaceable products whose public HTTP/OpenAPI/SSE/WebSocket contracts are permanently fixed at `/api/v1`. Clients (`Desktop`, `Web`, `MyGo Mobile`) never store business truth; `TinadecGateway` acts solely as a stateless `/api/v1` BFF and transport boundary; permissions, approvals, leases, configuration versions, and evolution state belong exclusively to `TinadecCore`.

### 2.1 Four Core Invariants

1. **Zero Business Truth in Clients:** UI surfaces retain only window layout, theme, and local preferences; sessions, run state, approval decisions, policy revisions, and model routes are persisted solely by `TinadecCore`.
2. **Zero Authorization Logic in Gateway:** `TinadecGateway` proxies `/api/v1/*` and enforces trusted-host and OpenAPI drift checks (`check:drift`), but never computes risk, holds approval decisions, or issues/consumes governance nonces.
3. **Immutable Published Runtime Configurations:** `AgentVersion`, `ModeVersion`, `PromptVersion`, `Agent Pack` (RFC 8785 / JCS SHA-256 digest), and tool manifests freeze upon run admission; upgrades never mutate in-flight or historical sessions.
4. **SDK- and Harness-Neutral Core:** `TinadecCore` builds an independent harness (`HarnessRuntimeAdapter`) directly over `Microsoft.Extensions.AI` (`IChatClient`) while integrating heterogeneous external agents via `TinadecCore.AcpServer`, ACP stdio, `opencode serve`, headless CLIs, and ConPTY—with zero lock-in to a single model vendor or framework.

---

## 3. Agent Capability Foundation: DmaEA Dual-Layer Runtime

### 3.1 Physical Separation of Governance (`operation`) and Execution (`execution`)

Single-loop orchestrators frequently let the conversational agent hold direct edit and shell tools, blurring intent discovery with side effects. DmaEA enforces a strict split:

* **Governance Layer (`operation`):** Contains `meeting` (the sole user-facing answer emitter) plus four bypass trigger specialists (`OperationalTriggers`): `context_compressor`, `skill_recommender`, `evolution`, and `git_steward`. Governance agents *declare* tools only and never execute them directly; all dispatches arbitrate through Core.
* **Execution Layer (`execution`):** Comprises `task_planner` and specialized workers (code, document, browser, Git, etc.) operating strictly inside assigned task nodes, resource leases, and token budgets—with no `direct_user_output` or formal-memory promotion privileges.

### 3.2 Three Orthogonal State Machines and Full-Duplex Runs

TinadecCore prohibits collapsing governance into a single LLM call, separating safety into three state machines:
1. **Permission Grant:** Workspace, directory, and exact single-file capability envelopes.
2. **Action Approval:** Single-use nonce checkpoints for mutating operations (`write_file`, `shell`, `git`, browser actions), paired with pre-write `WorkspaceSnapshot`.
3. **Quality Supervision:** Independent review gates (`strict_review_gate`) inspecting deliverables without authority to expand write scopes.

All execution runs on a unified 12-state durable lifecycle (`planning`, `understanding`, `executing`, `replanning`, `awaiting_approval`, `awaiting_delegate`, `awaiting_user`, `paused`, `reviewing`, `completed`, `failed`, `cancelled`) with monotonic `context_revision` optimistic concurrency for full-duplex steering.

### 3.3 Composable Primitives and Concurrency Guardrails

In `GraphSeedPack v4.1.0`, high-level modes compile from nine persisted `SpaceRunOptions` switches:
* **Assistant:** Zero-side-effect consultation with a stronger model via `consult_advisor`.
* **Orchestrator:** Read-only coordinator with `hierarchical_delegation` and mandatory `strict_review_gate`.
* **Swarm:** Shared dependency-aware task board (`swarm_board` / `depends_on`) with up to 16 parallel workers.
* **Persistent:** Expanded turn/revision budgets, `deep_curator` curation, and stagnation-guarded auto-continue.
* **Correction:** Enforces reproduce-fail-then-verify-pass structured debugging traces.

Two runtime guardrails keep concurrency safe and lean:
1. **Lineage-Aware Worktree Leases & `TaskWriteScopeRefusal`:** Persistent teammates reuse their assigned Git worktree across wakes (`ITaskLineageLookup`) without self-conflict, while out-of-scope mutations are refused *before* reaching human approval dialogs.
2. **Intent-Aware Deferred Tool Loading (`DeferredToolGroups`):** Folds `browser_*` and mutating `tinadec_*` behind a compact `enable_tool_group` virtual tool on ordinary coding turns (auto-unlocking on intent regex match), slashing early-turn schema overhead.

---

## 4. Super-Agent Companion Mode, Long Conversations, and Four-Layer Memory

Where DmaEA ensures work is executed safely, **Companion + `TinaChat` + Four-Layer Memory + Context Curation** address how a human collaborates effortlessly with multiple agent teams across weeks without babysitting ephemeral terminal tabs.

<!--FIGURE:wp-companion-fig2-en-->

### 4.1 Companion as a Governed Meta-Agent (Super Agent)

`TinadecCore.Companion` is physically isolated from work-domain tables and tools:
* **Zero Direct Workspace Mutation:** Companions hold only meta-control tools (`CompanionToolCatalog`): cross-workspace perception, session creation/dispatch (`companion_dispatch`), non-interrupting read-only inspection (`companion_side_question`), mid-flight steering (`companion_steer_run`), approval aggregation (`companion_list_approvals`), durable planning (`Schedules` / `Plans` / `Todos`), and bounded inter-companion coordination (`companion_relay`, `recruit_companion`).
* **Bounded Autonomy:** `CompanionAutonomyService` checks pause switches, intervals, exponential backoff, and daily budgets before asking the model for *one* structured decision. Every target ID and membership is re-verified server-side; invalid actions are recorded as `autonomy_skipped`.
* **Event-Driven Backflow (`CompanionSessionBackflowService`):** Dispatched work sessions immediately push `companion.work_session` SSE transitions (`awaiting_approval`, `browser_handoff`, `completed`, `failed`) back into the Companion stream, turning Partner Desk into a zero-polling multi-project command surface.

### 4.2 Four-Layer Memory and Ledger $\leftrightarrow$ Markdown Dual Projection

Resolving the dilemma between opaque vector RAG and unversioned static Markdown, `MemoryDocumentProjectionService` separates `session`, `project`, `principal`, and `companion` layers:
* **Asymmetric Write Sovereignty:** Companions default to **read-only** access on `project` memory (`CompanionCanWriteProjectMemory = false`), preventing casual conversation from corrupting engineering decisions.
* **Dual-Layer Projection & Revert:** Authoritative entries live in an immutable DB ledger backed by `ContentStore`; up to `CoreMarkdownMaxTokens` project cleanly into anchored Markdown (`<!-- mem:<id> v<ver> src:<src> -->`), supporting direct editing and one-click rollback (`RevertItemAsync` / `RevokeItemAsync`).

### 4.3 Long-Horizon Context Engineering

Four mechanisms in `ContextStrategyService` and `CompanionTopicAggregator` sustain multi-week conversations:
1. **Append-Only KV-Cache Hot Window (`AlwaysOnKvCacheAppendWindow`):** Preserves prompt prefixes across turns to maximize inference cache hit rates.
2. **Micro-Compaction & Payload Offloading (`MicroCompactMessages`):** Retains a 6-turn hot tail; folds stale tool outputs >360 chars into 200-char previews, and offloads payloads ≥16 KiB prior to the last turn to deterministic `artifact://tool-output/<hash>` pointers.
3. **Topic Sub-Conversation Branching:** Forks `kind="topic"` threads from any `RootMessageId`, broadcasting only compact summaries back to the main timeline.
4. **Multi-Fidelity Cross-Session Recall:** Supports `summary_only`, `balanced`, and `verbatim_first` recall policies alongside `TinaChat` audience/brief isolation (`allow_derived_sharing`).

---

## 5. Local-Authority Cross-Device Multi-Agent Collaboration

Rejecting the forced choice between cloud-hosted sandboxes and desktop-bound CLIs, `TinadecCore.Peers` establishes a **Local-Authority zero-trust network** across Desktop, MyGo Mobile (Go), and Web/PWA clients:

1. **Host Core Remains Sole Authority:** Remote devices receive only policy-scoped read-only shadow projections (`PeerShadowService`) and controlled delegation (`PeerDelegationService`). Remote mutations still execute through the host Core's snapshot and approval state machines.
2. **Device Identity & Durable Grants:** Devices authenticate via self-signed X.509 certificates and pinned `SHA-256` fingerprints (`fingerprint256`), with private keys isolated in `ISecretStore` (DPAPI / OS secure storage) and durable grants stored in `peer_grants` (inbound disabled by default).
3. **L1/L2/L3 Connectivity Ladder & Dual-Stack E2EE:**
   * Clients race **L1 (LAN / Tailscale) → L2 (self-hosted tunnel) → L3 (blind relay pool)**.
   * **Native Mobile (Go):** `WsNetConn` adapts `/v2/links/{link_id}` binary WebSockets to `net.Conn`, reusing TLS 1.3 mTLS and fingerprint pinning unmodified.
   * **Web / PWA:** Implements `tinadec-peer-e2ee-web/1` (non-extractable WebCrypto ECDSA P-256 + ephemeral ECDH + monotonic-nonce AES-256-GCM) across stateless Ed25519-ticketed `denv-relayd` v2 relays—ensuring relays observe only ciphertext and tripping automatic circuit breaking on anomalies.

---

## 6. Interactive Dimensionality Reduction and Open Ecosystem

* **`OpenUI Lang` Streaming Surfaces:** Agents emit structured UI primitives inline (`StatusCard`, `CodeDiffBlock`, expandable `SpatialSlice` mini-graphs, `ApprovalConfirm` gates, and `ModeLaunchCards`), reducing high-concurrency multi-agent telemetry to scannable human decisions.
* **Open MIT Runtime Kernel:** `TinadecCore` ships as embeddable `.NET 11` NuGet packages (`Contracts`, `Abstractions`, `Runtime`, `AspNetCore`) supporting `AddTinadecCoreHttp()` + `MapTinadecCore()`, plus full MCP and `TinadecCore.AcpServer` interoperability.

---

## 7. Further Reading: Companion Academic Papers

Formal invariants, threat models, and reproducible experimental protocols are organized into three companion academic papers (available in both English and Chinese):
1. [Paper 1: DmaEA Dual-Layer Governance & Execution Runtime](paper-1-dmaea-runtime.en.md) ([中文](paper-1-dmaea-runtime.zh-CN.md))
2. [Paper 2: Meta-Agent Companions, Four-Layer Memory & Long-Horizon Context](paper-2-companion-memory-long-context.en.md) ([中文](paper-2-companion-memory-long-context.zh-CN.md))
3. [Paper 3: Local-Authority Cross-Device Collaboration over Zero-Trust Blind Relays](paper-3-cross-device-zero-trust-peers.en.md) ([中文](paper-3-cross-device-zero-trust-peers.zh-CN.md))
