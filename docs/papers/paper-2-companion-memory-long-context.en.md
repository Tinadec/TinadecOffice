# Meta-Agent Companions: Unifying Long-Horizon Conversations, Four-Layer Reversible Memory, and Event-Driven Work Delegation

**Target Track:** Agent Architecture / Human-AI Interaction (arXiv `cs.AI` / `cs.HC`)  
**Reference Implementation:** `TinadecCore` (`Companion`, `Memory`, `Context`, `Strategies`) & `TinadecOffice` (`v0.6.7`)

---

## Abstract

Contemporary coding agents (e.g., Codex, Claude Code) remain *ephemeral, single-task CLI tools*: users juggle isolated terminal sessions while long-term memory degrades into flat instruction files (`AGENTS.md` / `CLAUDE.md`) or opaque vector stores. Conversely, conversational companions lack the governance and orchestration structures required for production engineering.

We present the **Meta-Agent Companion Architecture** of `TinadecOffice` (`TinadecCore.Companion`, `Memory`, `Context`), uniting character-consistent dialogue continuity (cf. Bilibili `Index-1.9B-Character`) and attention-economical coordination (cf. DeepSeek `dsh-superagent`, MiniMax Code) via three mechanisms: (1) a **governed Super-Agent control plane** (`CompanionToolCatalog`, stripped of direct workspace write tools, with server-verified `CompanionAutonomyService` ticks); (2) **event-driven work backflow** (`CompanionSessionBackflowService` SSE wakes) and non-polluting `topic` branching (`CompanionTopicAggregator`); and (3) **four-layer reversible memory** (`MemoryDocumentProjectionService` ledger-to-Markdown projection with write sovereignty) paired with **KV-cache-preserving micro-compaction** (`ContextStrategyService`).

<!--FIGURE:p2-hero-fig1-->

---

## 1. Introduction: The Ephemeral CLI Paradox and the "Super Agent" Gap

Modern developer workflows in the post-Codex / Claude Code era suffer from a paradoxical cognitive burden: as individual coding agents become more autonomous, **the human user becomes a fragmented dispatcher** juggling multiple terminal tabs, background worktrees, pending approval prompts, and forgotten session context.

Two dominant design patterns fail to resolve this tension:
* **Ephemeral Task Harnesses:** Each coding run starts nearly cold, reading static project rules (`AGENTS.md` / `CLAUDE.md`). Once a session exceeds its context window or finishes, intermediate reasoning is summarized away or discarded. There is no persistent, cross-project partner tracking ongoing schedules, priorities, or user preferences over weeks.
* **Unbounded Autonomous Loops & Opaque RAG:** Naïve "24/7 autonomous agents" given direct shell access and unrestricted memory writes frequently drift into circular agent-to-agent chatter, budget exhaustion, or irreversible corruption of project facts when conversational speculation leaks into engineering memory.

Our thesis is that a persistent **Super Agent (Companion)** should operate **above** execution harnesses as a *governed meta-agent*, while long conversations and long-term memory must be engineered as *versioned, cache-friendly, sovereignty-bounded data structures* rather than raw prompt concatenation.

---

## 2. Companion as a Governed Meta-Agent Control Plane

### 2.1 Strict Domain Separation (`CompanionDbContext` vs. Work Domain)

In `TinadecCore.Companion`, Companions are modeled as an isolated application domain (`companion_agents`, `companion_memories`, `companion_conversations`, `companion_schedules`, `companion_plans`, `companion_todos`, `companion_mandates`, `companion_recruitments`). None of these tables share foreign-key joins with work-domain execution tables; isolation is enforced by tenant predicates and explicit gateway ports (`ICompanionWorkGateway`).

Critically, `CompanionToolCatalog` enforces a hard capability boundary: **a Companion never executes code, shell commands, Git mutations, or workspace file edits directly**. Its governed tool surface comprises four meta-control families:
1. **Cross-Project Perception & Dispatch:** `companion_list_workspaces`, `companion_list_sessions`, `companion_create_session`, `companion_dispatch` (targeting a formal `mode_version_id` and optional isolated Git `worktree`), `companion_steer_run`, `companion_cancel_run`, `companion_list_approvals`, and strictly read-only `companion_side_question` (inspecting live status, plan progress, and recent turns without interrupting the running execution loop).
2. **Temporal Planning & Autonomy:** `Schedules` (`CompanionPlanningService`, supporting 5-field UTC cron and one-shot schedules), `Plans`, and `Todos`.
3. **Inter-Companion Coordination:** `companion_relay` (bounded by `max_bot_hop_depth`), `pull_companion`, and `recruit_companion` (`CompanionRecruitmentService`).
4. **Scoped Memory Operations:** `companion_memory_remember`, `companion_memory_search`, `companion_project_note`.

### 2.2 Conservative Conversation Wakes and Bounded Autonomy

Unconstrained multi-bot rooms rapidly devolve into runaway reply storms. `CompanionConversationService` enforces conservative wake invariants: *only user messages generate runs; only explicit addressees or exact `@name` mentions wake; and a companion reply never cascades automatically*.

For proactive background behavior (checking schedules, summarizing pending work, greeting or nudging across authorized rooms), `CompanionAutonomyService.TickAsync` implements **Bounded Autonomy**:
1. **Pre-Flight Server Gates:** Before invoking any LLM, the runtime checks global/per-conversation pause flags, tick interval eligibility, consecutive-failure exponential backoff (capped at `MaxFailureBackoff = 60 min`), and daily budget limits.
2. **Single-Decision Model Contract:** The model is asked for *exactly one* structured decision per tick (bounded to `MaxAutonomyToolRounds = 4`).
3. **Server-Authoritative Validation:** The model never owns a database ID, room membership, or pause switch. Every proposed target ID and membership claim is re-verified server-side against `CompanionDbContext`; any ungrounded or unauthorized decision is recorded as `autonomy_skipped` rather than executed, while closed/paused switches leave zero activity rows (except `daily_budget_exhausted` for observability).

### 2.3 Event-Driven Work Session Backflow

Rather than polling every active coding session, `CompanionSessionBackflowService` (`ICompanionSessionBackflow`) maintains bounded trackers (`MaxTrackedEntries = 2048`) mapping commanded `(tenant_id, session_id)` and `(tenant_id, run_id)` pairs back to the originating Companion and conversation. When a DmaEA work session transitions to `awaiting_approval`, `browser_handoff`, `completed`, or `failed` (deduplicated within a 10-second fingerprint window), the backflow bridge immediately emits a `companion.work_session` SSE frame via `ICompanionStreamBroker` and wakes the commanding Companion to surface inline approval or summary cards directly inside the Companion chat.

---

## 3. Four-Layer Reversible Long-Term Memory

To prevent conversational noise from corrupting codebase invariants while keeping memory human-auditable, `MemoryDocumentProjectionService` (`TinadecCore.Memory`) structures long-term memory into **four hierarchical layers** with asymmetric write sovereignty:

| Layer | Scope Owner | Canonical Sections / Kinds | Default Companion Write Policy |
| :--- | :--- | :--- | :--- |
| **1. Session** | Single work run / chat | Ephemeral turns, working summaries, session recall | Scoped to active conversation |
| **2. Project** | Repository / Workspace | `Architecture & Decisions` (`decision`), `Conventions & Pitfalls` (`failure_pattern`), `Build & Operations` (`fact`) | **Read-only by default** (`CompanionCanWriteProjectMemory = false`) |
| **3. Principal** | Human user across projects | `Preferences & Style` (`preference`), `Workflow & Toolchain` (`fact`) | Governed policy update |
| **4. Companion** | Persistent partner identity | `Persona & Bond` (`bond`), `Episodic Highlights` (`episode`), `Operational Focus` (`task_template`), `Cross-Project Notes` (`fact`) | Companion-owned |

### 3.1 Immutable Ledger $\leftrightarrow$ Token-Capped Markdown Dual Projection

Rather than choosing between an opaque database and raw Markdown files, Tinadec maintains a **dual-layer projection**:
* **Authoritative Ledger:** Every memory entry is stored as an immutable versioned record backed by `IContentStore` with provenance (`SourceKind`), confidence/status, and TOML-persisted policy (`UpdatePolicyAsync` protected by `expected_content_hash` optimistic locking).
* **Anchored Markdown View:** `GetDocumentAsync` projects active items up to `CoreMarkdownMaxTokens` into structured Markdown annotated with deterministic HTML comment anchors:
  `<!-- mem:<uuid> v<version> src:<source> -->`
  plus an explicit truncation marker `<!-- overflow:... -->` when items exceed the token cap.
* **Human Editability & One-Click Revert:** Humans (or authorized agents via `UpdateDocumentAsync`) can edit the projected Markdown directly; diffs reconcile back against anchored ledger IDs, while `RevertItemAsync` and `RevokeItemAsync` allow instant rollback of erroneous memories without manual git archaeology.

### 3.2 Conscious History Recall and Retrieval Scoring

Cross-session recall (`RecallConversationHistoryAsync`) is governed explicitly by `ContextStrategyProfile` flags (`HistoryRecallEnabled`, `CrossSessionRecallEnabled`) and three configurable fidelity modes: `summary_only`, `balanced`, and `verbatim_first`. Currently, relevance ranking over candidate `MemoryEntry` items is performed by a pure F# scoring module (`TinadecCore.Strategies.MemoryScoring`, computing normalized token-overlap ratios and `topEntries`), while `IVectorStore` (`sqlite-vec` / `pgvector` abstraction) provides the architectural port for hybrid semantic embedding retrieval once embedding routes are configured.

---

## 4. Long-Horizon Context Engineering

Sustaining coherent 50–200+ turn conversations alongside tool-heavy sub-workflows requires treating the context window as a tiered memory hierarchy rather than an append-forever buffer.

<!--FIGURE:p2-context-fig2-->

Four mechanisms in `ContextStrategyService` and `CompanionTopicAggregator` work in concert:

1. **Three-Tier Context Strategy Profiles (`direct`, `managed`, `deep_curator`):** Resolves per-mode whether asynchronous compaction, exploration digests, cross-session recall, and active memory evolution run, parameterized by `CompactionTriggerRatio` $\in [0.40, 0.95]$.
2. **KV-Cache-Friendly Append-Only Hot Window:** `AlwaysOnKvCacheAppendWindow = true` across all three tiers keeps prompt prefixes stable across consecutive turns so LLM inference providers retain prompt-cache hits instead of invalidating the entire KV prefix on every message.
3. **Deterministic Micro-Compaction & Artifact Offloading (`MicroCompactMessages`):**
   * Preserves a fresh **hot tail** (`hotTailCount = 6` turns) untouched for immediate reasoning.
   * For tool messages prior to the last turn whose payload exceeds `offloadThresholdBytes = 16,384` bytes (16 KiB), the payload is deterministically offloaded to an addressable pointer (`artifact://tool-output/<sha256[..16]>`) leaving a 200-character single-line preview (`PreviewChars = 200`).
   * For stale tool outputs prior to the hot tail exceeding `StaleToolOutputFoldChars = 360` characters, content is folded inline with a 200-character preview. Detailed retrieval remains available on demand via evidence IDs.
4. **Non-Polluting Topic Sub-Conversations (`CompanionTopicAggregator`):** Long Companion chats inevitably spawn deep tangents (debugging one incident, debating a schedule). Any message (`RootMessageId`) can fork a `kind == "topic"` sub-conversation under `ParentConversationId`. Replies stay scoped inside the topic thread while `CompanionTopicAggregator` broadcasts compact `CompanionTopicSummary` updates (`ReplyCount`, `ParticipantCompanions`, 80-char `LastReplyPreview`) back to the main timeline—keeping the primary context window lean across weeks of interaction.

---

## 5. Multi-Modal Embodiment and Interface Dimensionality Reduction

In `TinadecOffice` (`v0.6.7`), the Super Agent layer extends across Desktop and MyGo Mobile (sharing 20 built-in vector companion avatars plus desktop sprite/Live2D carriers). Inside the chat stream, `OpenUI Lang` renders structured status cards, `CodeDiffBlock`, expandable `SpatialSlice` mini-graphs, `ApprovalConfirm` gates, and one-click `ModeLaunchCards` (`Swarm`, `Orchestration`, `LiveDigest`, `SideChat` advisor tabs), compressing multi-agent telemetry into low-friction human decision surfaces.

---

## 6. Evaluation Protocol and Experimental Design

> **Status Note:** All Companion, Memory, Context, and Backflow subsystems described in §§2–4 are implemented and verified by Core API/unit suites (`Companion`, `Memory`, `Context`, `Strategies`). Quantitative multi-turn empirical runs comparing against external CLI baselines and hybrid vector retrieval are specified below as the reproducible evaluation protocol (`[Pending Execution]`).

### 6.1 Long-Horizon Memory & Context Experiments

1. **Benchmark Task:** Synthetic and recorded 100-turn developer-partner dialogues interleaving casual scheduling, multi-project bug triage (`companion_dispatch`), cross-session preference updates, and delayed recall probes at turns 25, 50, 75, and 100.
2. **Baselines:**
   * *Flat Static Rules (`CLAUDE.md` / `AGENTS.md` style)*: single append-only instruction file + naive full-history truncation.
   * *Standard Rolling Summary*: periodic whole-history summarization rewriting the prompt prefix.
   * *Tinadec Hybrid (`Ledger-Markdown` + `KV-Cache Hot Window` + `MicroCompactMessages` + `Topic Branching`)*.
3. **Metrics:**
   * **KV-Cache Hit Ratio & Token Cost:** Cached prompt-token percentage reported by provider metering, total input tokens over 100 turns, and cumulative latency.
   * **Memory Precision & Anti-Contamination Rate:** Recall accuracy on true user preferences/project decisions vs. false-promotion rate of speculative chat remarks into `project` memory (`CompanionCanWriteProjectMemory = false` vs. `true` ablation).
   * **Keyword vs. Hybrid Vector Recall Ablation:** Comparing current `MemoryScoring.fs` token-overlap scoring against `IVectorStore`-backed semantic embedding retrieval on paraphrased recall queries.

### 6.2 Super Agent Orchestration & Backflow Study

* **Controlled Task:** Supervising 3 concurrent project work sessions (including injected approval gates and failure recovery) via (a) raw multi-tab CLI sessions vs. (b) Partner Desk with `CompanionSessionBackflowService` and `companion_side_question`.
* **Metrics:** Time-to-detect blocked approval, unintended interruption count on active worker runs, and `autonomy_skipped` safety interception distribution across long-running ticks.

---

## 7. Related Work

* **Super-Agent Coordinators & Attention Economics:** DeepSeek `dsh-superagent` (`000-philosophy.md`) frames agent design around minimizing human attention ("take as little human attention as possible, and give as much value as possible") via Router-Worker separation and Ticket subscription fan-out for GitHub/Feishu sources; MiniMax Code models Coordinator-Worker *Attention Minutes* and Prefix-Cache efficiency across coding sessions. Tinadec extends these principles from single-repository event routers into a **multi-workspace Companion control plane** featuring persistent schedules/plans/todos, non-interrupting `companion_side_question` inspection, and `CompanionSessionBackflowService` inline cards.
* **Character & Episodic Memory Systems:** Model-level character/roleplay systems such as Bilibili's `Index-1.9B-Character` and hierarchical memory frameworks such as MemGPT/Letta highlight the importance of persona continuity and episodic recall. Tinadec contributes (i) **ledger-anchored, token-capped Markdown dual projection** with one-click revert, (ii) **asymmetric write sovereignty** (`CompanionCanWriteProjectMemory = false`) protecting codebase decisions from conversational partner drift, and (iii) **KV-cache-preserving micro-compaction** coupled with topic sub-conversations.

---

## 8. Limitations and Conclusion

Three boundaries remain open: (1) `MemoryScoring.fs` currently uses lexical overlap until embedding provider routes are wired into `IVectorStore`; (2) empirical 100-turn KV-cache benchmarks and human-subject usability trials remain to be executed; and (3) richer cross-tenant federated companion sharing is outside the single-tenant isolation model.

By separating a **non-mutating Super Agent control plane** (`Companion`) from execution workers, binding long-term memory to a **four-layer ledger-to-Markdown projection**, and pairing **KV-cache hot windows, micro-compaction, and topic branching**, TinadecOffice establishes a concrete architectural blueprint for AI partners that remain coherent over months while commanding high-stakes engineering workflows safely.
