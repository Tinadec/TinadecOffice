# Beyond Prompt-Governed Agent Teams: Separating Governance from Execution with Lease-Enforced Workspaces and Full-Duplex Recovery

**Target Track:** Systems / Software Engineering / Multi-Agent Systems (arXiv `cs.SE` / `cs.MA`)  
**Reference Implementation:** `TinadecCore` (`DmaEA`, `AgentGraph`, `Governance`, `TinaChat`, `Tools`) & `TinadecOffice` (`v0.6.7`, `GraphSeedPack v4.1.0`)

---

## Abstract

Autonomous coding harnesses such as OpenAI Codex, Anthropic Claude Code, OpenCode, and DeepSeek Harness have established tool-augmented terminal loops as the standard paradigm for single-developer software engineering. However, scaling these single-loop harnesses to concurrent multi-agent teams exposes four systemic failures: (1) *authority conflation* between dialogue, planning, and execution; (2) *prompt-only workspace contention*, where concurrent sub-agents inherit parent directories without runtime write leases; (3) *schema bloat and brittle interruption*, where early tool injection saturates budgets and steering merely truncates or queues turns; and (4) *non-recoverable long-horizon runs*.

We present **DmaEA** (*Dual-layer multi-agent Evolution Architecture*), the core runtime of `TinadecCore` (`.NET 11`, MIT). Drawing on prefix-cache preservation, tool deferral, and attention-minimizing coordination explored in MiniMax Code and DeepSeek `dsh-superagent`, DmaEA physically separates declarative **governance** (`operation`) from scoped **execution** (`execution`), enforces three orthogonal authorization state machines, and runs on a 12-state full-duplex engine with monotonic `context_revision` arbitration. To make concurrency safe by construction, DmaEA introduces lineage-aware Git worktree leases (`ITaskLineageLookup` + `ResourceLeaseService`), pre-approval out-of-scope write refusal (`TaskWriteScopeRefusal`), intent-triggered `DeferredToolGroups`, composable `SpaceRunOptions` modes, and evaluation-gated profile promotion (`AgentEvaluationService`).

<!--FIGURE:p1-hero-fig1-->

---

## 1. Introduction: Failure Modes of Post-Codex Agent Harnesses

By late 2026, coding agents have moved beyond single-turn IDE autocomplete to autonomous harnesses capable of shell execution, multi-file patching, Git operations, and sub-agent spawning. Yet architectural inspection of contemporary harnesses—including Codex (`codex-rs`), Claude Code (Subagents & Agent Teams), and DeepSeek Harness—reveals a shared structural limitation: **orchestration safety is treated as a prompt-engineering problem rather than a runtime systems problem**.

Specifically, four failure modes recur across single-loop and flat sub-agent harnesses:

1. **Implicit Privilege Inheritance and Authority Conflation.** In flat sub-agent models, spawned workers inherit the parent's working directory and tool privileges, while the same root loop negotiates with the user, modifies files, and judges completion. When an orchestrator possesses direct mutating tools or when a reviewer shares mutable state with a worker, neither strict separation of duties nor auditable attribution holds.
2. **Prompt-Only Concurrency Control.** Parallel workers modifying a shared repository without kernel/runtime write locks frequently collide. Even when Git worktrees are supported (e.g., via manual flags or isolation directives), repeated wake cycles, nested child tasks, and read-only reviewers inspecting unmerged worktrees suffer from false conflicts or silent cross-root writes.
3. **Ephemeral Turn-Bound Execution and Coarse Steering.** Mid-flight user interventions (`steer`) in prevailing CLI harnesses either abort the current output stream while waiting for active tool calls or enqueue messages until turn end without optimistic state versioning. Process restarts or transient crashes discard fine-grained execution leases.
4. **Tool-Surface Bloat and Unbounded Self-Evolution.** Exposing 40–50+ tools (filesystem, shell, git, browser CDP automation, MCP pass-through, self-configuration) on turn 1 inflates prompt token overhead and increases accidental invocation of high-risk tools. Conversely, letting agents directly rewrite system prompts or persistent memory without evaluation gates risks silent behavioral regression.

DmaEA addresses these gaps by moving governance, resource leases, configuration freezing, and run lifecycle out of prompts and model callbacks into a deterministic `.NET 11` runtime (`TinadecCore`) that treats language models strictly as bounded proposers (`Microsoft.Extensions.AI.IChatClient`).

---

## 2. Contemporary Baseline Comparison (2026 Harnesses)

To situate DmaEA precisely against current practice, Table 1 summarizes observed architectural properties across leading 2026 coding harnesses (grounded in our workspace survey `shell-steer-survey-2026-09-28` and codebase analysis).

| Dimension | OpenAI Codex (`codex-rs`) | Claude Code (Subagents / Teams) | DeepSeek (`dsh-superagent` / Harness) | MiniMax Code (`minimax-code`) | **TinadecCore (DmaEA)** |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Layering & Output Authority** | Flat agent + child config inheritance | Main agent + subagents / teams | Router/Main Session + isolated Ticket Executors | Coordinator + Flash worker asymmetric pairing | **Dual-layer (`operation` vs `execution`); `meeting`-only user output** |
| **Concurrent Write Isolation** | Prompt convention ("disjoint write sets"); `apply_patch` exclusive; optional `--worktree` | Shared directory or explicit `isolation: worktree`; file-lock task claiming | Directory per Ticket + `FS_STALE_VERSION` check (bash bypasses file lock) | Shared persistent project state + non-blocking turn-boundary batching | **Serializable `ResourceLeaseService` + lineage Worktree + pre-approval `TaskWriteScopeRefusal`** |
| **Mid-Flight Steering** | Truncates output stream; active tools finish | Queued until tool calls complete; Ctrl+Enter immediate | Appends next step / Ticket subscription fan-out | Non-blocking queue + turn-boundary intake | **Full-duplex `context_revision` CAS arbitration + 12-state recovery** |
| **Tool-Surface Scaling** | Static tool manifest per session | Dynamic MCP + hooks | Static `isConcurrencySafe` flag | Tool Search (deferred MCP) + PTC (`run_code`) | **`FrozenToolManifestCatalog` $\cap$ `DeferredToolGroups` (`enable_tool_group`)** |
| **Agent/Memory Evolution** | Manual config / `AGENTS.md` | Manual `CLAUDE.md` / hooks | Session fork (divergent copy) | Skills + Plugins + Mini Apps leverage flywheel | **Candidate-to-profile promotion gated by `AgentEvaluationService`** |

---

## 3. System Model and Formal Invariants

Let a workspace session operate over an authoritative Core state $\mathcal{S} = (\mathcal{R}, \mathcal{C}, \mathcal{L}, \mathcal{M}, \mathcal{A})$, where $\mathcal{R}$ is the durable run ledger, $\mathcal{C}$ is the versioned context state indexed by monotonic `context_revision` $r \in \mathbb{N}$, $\mathcal{L}$ is the serializable resource lease ledger, $\mathcal{M}$ is the immutable frozen manifest & configuration snapshot, and $\mathcal{A}$ is the approval/supervision audit log.

DmaEA enforces six non-negotiable runtime invariants:

1. **Invariant I1 (Zero Direct Execution in Governance):** Agents assigned to `operation` may declare tool schemas to guide reasoning, but possess no direct execution handle. Every tool call is routed through Core's `ToolDispatcher`, which enforces frozen scopes. Only `meeting` emits user-facing final answers.
2. **Invariant I2 (Orthogonal Authorization State Machines):** *Permission Grant* (capability scope), *Action Approval* (single-use nonce + pre-write workspace snapshot), and *Quality Supervision* (deliverable review) are three distinct state machines. A supervising agent can never approve outside a pre-delegated user envelope or escalate its parent's authority.
3. **Invariant I3 (Immutable Run Freezing):** At run admission, `AgentVersion`, `ModeVersion`, `PromptVersion`, `SpaceRunOptions`, and `FrozenToolManifestCatalog` are cryptographically hashed (RFC 8785 / JCS SHA-256 for Packs) and frozen. Configuration edits never mutate in-flight runs.
4. **Invariant I4 (Effective Worker Tool Surface):** For any execution worker $w$ in run $\rho$, its callable tool set $\mathcal{T}(w, \rho)$ satisfies:
   $$\mathcal{T}(w, \rho) = \text{Scope}(w) \cap \text{FrozenManifest}(\rho) \setminus \text{DeferredHidden}(\rho, \text{goal}, \text{unlocked})$$
5. **Invariant I5 (Optimistic Context Concurrency):** Any context patch, user steering input, or worker-proposed `CONTEXT_PATCH` specifies a base revision $r_{\text{base}}$. Writes with $r_{\text{base}} < r_{\text{current}}$ cannot silently overwrite newer user constraints; they are rejected, safely merged, or trigger task replanning.
6. **Invariant I6 (Candidate Isolation):** Runtime-synthesized agent or memory proposals enter a `candidate` state excluded from production dispatch and cross-session retrieval until passing deterministic evaluation and human promotion.

---

## 4. DmaEA Dual-Layer Architecture

### 4.1 Governance (`operation`) vs. Execution (`execution`)

* **Governance Layer (`operation`)**: Comprises the `meeting` coordinator (intent intake, full-duplex steering, final synthesis) and four trigger-activated operational specialists (`DmaEA/Operations/OperationalTriggers.cs`): `context_compressor` (ToolCallAware compaction patches), `skill_recommender` (capability advice feeding replanning), `evolution` (post-run candidate curation), and `git_steward` (advisory review when `git_*` tools ran). Operational triggers execute as isolated bypass governance calls at four engine anchors (task graph creation, task completion, capability miss, run finalization): they never enter the execution task graph, emit no direct user messages, and fail softly (`operation.dispatch.failed`).
* **Execution Layer (`execution`)**: Comprises `task_planner`, `supervisor`, and scoped specialists (`search`, `programming`, `testing`, `worker.browser`, `worker.git`, etc.). Execution workers cannot emit `direct_user_output`, mutate formal long-term memory, or self-promote profiles.

### 4.2 12-State Full-Duplex Lifecycle (`RunStatusMachine`)

Unlike HTTP-bound request-response loops, runs persist independently of client SSE connections under a single authoritative vocabulary (`Abstractions/RunStatus/RunStatusMachine.cs`):
* **Active & Coordinating:** `planning`, `understanding`, `executing`, `replanning`, `reviewing`
* **Parked / Controlled:** `awaiting_approval`, `awaiting_delegate`, `awaiting_user`, `paused`
* **Terminal:** `completed`, `failed`, `cancelled`

All C# lifecycle services and F# strategy modules (`TinadecCore.Strategies`) delegate transition legality to `RunStatusMachine.CanTransition(from, to)`. Crashed hosts recover via leased checkpoints and idempotent admission keys.

### 4.3 Multi-Agent Intent Isolation via `TinaChat`

When multiple autonomous agents collaborate in persistent rooms (`TinaChat`), raw human messages (`receive_human_messages = false` by default) are separated from structured intent briefs (`goal`, `constraints`, `blocking_questions`, `acceptance_criteria`) via `allow_derived_sharing`. Adopted briefs execute inside isolated sessions pinned to `ask` permission mode (`TinaChatIntegration`), ensuring unverified chat chatter cannot silently hijack execution tools.

---

## 5. Lease-Enforced Parallel Workspaces and Deferred Tool Loading

<!--FIGURE:p1-leases-fig2-->

### 5.1 Serializable Resource Leases and Lineage-Aware Worktrees

`AgentGraph/ResourceLeaseService.cs` acts as the cluster-safe source of truth for file and worktree claims using `IsolationLevel.Serializable` database transactions over normalized hierarchical keys (checking ancestor and descendant overlaps, never scanning full tables).

Parallel multi-agent execution introduces two subtle failure modes observed during end-to-end testing in `TinadecOffice v0.6.6`:
1. **Cross-Wake Self-Conflict:** A persistent teammate woken across turns (`wake #1..N`) retains its assigned isolated Git worktree (`tinadec/task-{run8}-{task12}`) until run completion. Naive lease checks treated a resumed task as conflicting with its own prior wake assignment. DmaEA resolves this by injecting `ITaskLineageLookup` (`CheckpointTaskLineageLookup`) into `ResourceLeaseService`: conflicts on `Worktree` + `Assignment` leases held by ancestor tasks within the same run and teammate lineage are exempted, eliminating `resource_conflict` false positives while preserving isolation against sibling tasks.
2. **Pre-Approval Write-Scope Refusal (`TaskWriteScopeRefusal`):** Rather than letting an out-of-bounds `write_file`, `replace_lines`, `insert_line`, or `delete_line` reach the human approval dialog—where a distracted user might approve a cross-worktree corruption—`FullDuplexRunEngine` intercepts out-of-scope paths *before* approval creation. Conversely, independent read-only reviewers automatically receive `ReadRoots` access to active unmerged worktree paths via `ToolInvocationScopeResolver` so verification never forces premature merging.

### 5.2 Intent-Aware Deferred Tool Loading (`DeferredToolGroups`)

Injecting all browser CDP tools (`browser_*`, 22 descriptors in current builds) and workspace self-configuration mutations (`tinadec_*`) into every coding turn degrades instruction adherence and wastes context tokens. `DmaEA/DeferredToolGroups.cs` solves this deterministically:
* By default, `browser_*` and mutating `tinadec_*` (excluding read-only `tinadec_inspect`) are withheld behind a single compact virtual tool, `enable_tool_group(groups: ["browser" | "tinadec_config"])`.
* If the run's `UserGoal` matches compiled intent regexes (e.g., URLs, UI/screenshot keywords, mode/MCP configuration terms), the corresponding group unlocks immediately at turn 0; otherwise, the worker calls `enable_tool_group` on demand, mutating the run checkpoint's `EnabledToolGroups` so unlocked tools appear deterministically on the next turn.
* Additionally, unavailable `mcp_*` and `read_attachment` descriptors are pruned when no MCP servers or message attachments exist in scope.

---

## 6. Composable Capability Switches and Candidate Evolution

Instead of maintaining divergent codepaths per agent archetype, `GraphSeedPack v4.1.0` compiles high-level modes from nine orthogonal `SpaceRunOptions` parameters persisted and frozen per run:
* `advisor_enabled` & `advisor_model`: Enables zero-side-effect consultation (`consult_advisor` virtual tool) to escalate reasoning to a stronger model without relinquishing execution control.
* `hierarchical_delegation`: Relaxes spawn depth (`MaxDepth >= 2`), grants mid-tier `team_spawn`/`team_wait`/`team_message`, and blocks root workspace writes.
* `swarm_board`: Elevates per-run worker cap up to 16 and exposes shared dependency-aware task boards (`team_tasks` with `depends_on`).
* `strict_review_gate`: Mandates final verification via `SupervisionAgent` even if no explicit supervisor node is wired.
* `persistent_run`, `max_parallel_workers` (1–16), `max_worker_turns` (8–120): Expands budgets (`MaxToolRounds >= 64`, `MaxRevisionRounds >= 6`), selects `deep_curator` context curation, and issues `[PERSISTENT_RUN AUTO-CONTINUE]` drives guarded against stagnation.

For system evolution, `DmaEA/AgentEvaluationService.cs` evaluates synthesized agent candidates against immutable content-hashed suites (`agent-eval-suite`); promotion to a formal `AgentVersion` requires a passing `eval_run_id` meeting weighted pass-rate and regression ceilings.

---

## 7. Evaluation Protocol and Ablation Design

> **Status Note:** All architectural invariants and runtime guards described above are implemented and covered by unit/API/integration suites in `TinadecCore`. The cross-harness quantitative benchmarks below define the reproducible empirical protocol using [tinadec-bench](file:///c:/git/agent/tinadec-bench/README.md) (`meter_proxy.py`, `run_polyglot.py`) and multi-agent harness scenarios; numerical cells remain `[Pending Execution]` until full live-model runs complete under identical upstream API metering.

### 7.1 Baselines and Benchmarks

1. **Single-File & Multi-File Coding Baseline:** Aider Polyglot Python suite (34 tasks) + multi-file repository refactoring tasks requiring concurrent test/implementation edits.
2. **Harnesses Compared:**
   * `Codex` (CLI multi-agent configuration)
   * `Claude Code` (Subagents + `isolation: worktree`)
   * `OpenCode` (`opencode run`, already integrated in `tinadec-bench`)
   * `TinadecCore` (`Solo`, `Orchestrator`, `Swarm`, `Persistent`, `Correction` modes)

   All harnesses route LLM traffic through `meter_proxy.py` to normalize prompt tokens, completion tokens, cached tokens, tool-schema fraction, request counts, and wall-clock latency.

### 7.2 Controlled Ablations

| Ablation ID | Independent Variable | Measured Metrics | Expected / Falsifiable Hypothesis |
| :--- | :--- | :--- | :--- |
| **A1 (Tool Deferral)** | `DeferredToolGroups` ON vs. Full Manifest Injection | Turn-1 schema token share (%), total prompt tokens, unintended browser/config calls | Deferral significantly cuts Turn-1 schema overhead without hurting multi-domain task completion |
| **A2 (Lease & Scope Guard)** | `ResourceLeaseService` + `TaskWriteScopeRefusal` ON vs. Prompt-Only Disjoint Instructions | Parallel write collision rate, cross-worktree corruption count, human approval false-alarm rate | Runtime leases reduce silent overwrite collisions toward zero while pre-approval refusal cuts invalid approval prompts |
| **A3 (Dual-Layer & Review Gate)** | `Orchestrator` (`strict_review_gate` ON) vs. Flat Self-Review | Defect escape rate, regression count on multi-file tasks, token overhead | Independent read-only worktree review catches regressions missed by single-loop self-critique |
| **A4 (Persistent Recovery)** | `Persistent` mode under injected process kill / transient timeout vs. Turn-bound CLI | Task completion rate after fault injection, duplicate tool side effects | Lease checkpoints + idempotent tool dispatch resume without re-executing mutating actions |

---

## 8. Related Work

* **Autonomous Coding Harnesses & Coordinator Architectures:** OpenAI Codex, Anthropic Claude Code, OpenCode, Gemini CLI, and DeepSeek Harness established tool-using coding loops, worktree flags, and sub-agent spawning. DeepSeek `dsh-superagent` (`Exploring Super-agent Design`) introduced Router-Worker separation, Ticket Subscriptions, and attention-minimizing human interfaces around GitHub/Feishu sources; MiniMax Code (`arXiv:2506.13585` / `minimax-code`) formalized Token, Attention, and Leverage efficiency via Prefix Freeze, Tool Search, and asymmetric Coordinator-Worker pairing. DmaEA complements this line of research by contributing runtime-enforced dual-layer authority separation, serializable hierarchical write leases (`ResourceLeaseService` + `TaskWriteScopeRefusal`), orthogonal grant/approval/supervision state machines, and resumable 12-state execution inside an embeddable `.NET 11` Core.
* **Graph & Workflow Orchestrators:** Frameworks such as LangGraph provide stateful Pregel-style step reduction (`apply_writes`) and semantic store primitives. DmaEA differs by coupling graph execution natively with pre-write filesystem snapshots, single-use approval nonces, frozen per-run capability manifests, and multi-agent worktree lineage.

---

## 9. Limitations and Conclusion

Current limitations include: (1) real-world live-model multi-agent benchmarks across all four ablations are pending execution; (2) full OS-level sandboxing for interactive `shell` sessions lags `command_run` on some host configurations; and (3) canary rollout stages after candidate promotion remain future work.

By separating governance from execution and replacing prompt-level trust with serializable leases, pre-approval scope guards, deferred tool loading, and immutable run freezing, **DmaEA** demonstrates how multi-agent coding workbenches can scale beyond single-developer CLI loops without sacrificing auditability or safety.
