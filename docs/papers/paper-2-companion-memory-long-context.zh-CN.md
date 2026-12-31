# 元智能体伙伴：统一长对话、四层可逆长记忆与事件驱动工作流委派

**目标轨道：** Agent Architecture / Human-AI Interaction（arXiv `cs.AI` / `cs.HC`）  
**参考实现：** `TinadecCore`（`Companion`、`Memory`、`Context`、`Strategies`）与 `TinadecOffice v0.6.7`

---

## 摘要

当代编码智能体（如 Codex、Claude Code）虽擅长有界任务回合，本质上仍是*用完即走的单任务 CLI 工具*：用户不得不在多个终端标签页间手工调度并重述上下文，长期记忆也退化为无版本的静态规则文件（`AGENTS.md` / `CLAUDE.md`）或黑盒向量库。另一方面，纯对话伴侣与桌宠则缺乏接入严肃工程工作流所需的治理、规划与双向回流能力。

本文提出 `TinadecOffice` 的**元智能体伙伴架构**（`TinadecCore.Companion`、`Memory`、`Context`），在保持角色连续性（对标 Bilibili `Index-1.9B-Character`）与注意力经济协调（对标 DeepSeek `dsh-superagent`、MiniMax Code）之间架起桥梁：（1）**受治理的 Super Agent 控制面**（`CompanionToolCatalog` 剥离直接写工作区工具，并由 `CompanionAutonomyService` 在服务端硬核验自主决策）；（2）**事件驱动回流与话题分叉**（`CompanionSessionBackflowService` SSE 零轮询唤醒 + `CompanionTopicAggregator` 支线隔离）；（3）**四层可逆长记忆**（`MemoryDocumentProjectionService` 账本↔Markdown 双向投影与写主权隔离）配合 **KV-Cache 友好微压缩**（`ContextStrategyService`）。

<!--FIGURE:p2-hero-fig1-zh-->

---

## 1. 引言：用完即走的 CLI 悖论与 “Super Agent” 缺口

后 Codex / Claude Code 时代的开发者面临一种悖论式认知负担：个体编码智能体越自主，**人类越容易沦为碎片化的“人肉调度员”**——反复在多个终端窗口、后台 Worktree、待批弹窗与遗失的会话上下文之间切换。

两类既有范式都难以彻底化解这一矛盾：
* **一次性任务 Harness**：每次运行几乎从冷启动开始，读取静态项目规则（`AGENTS.md` / `CLAUDE.md`）；一旦超窗或结束，中间推理即被摘要丢弃，缺少跨越数周追踪日程、优先级与偏好的连续在场伙伴。
* **无边界自治循环与黑盒 RAG**：赋予直接 Shell 权限与自由写记忆权的“全天候自治智能体”，极易陷入机器人互聊风暴、预算耗尽，或在伴侣闲聊推测写入工程记忆时造成不可逆污染。

我们的核心命题是：**持久化的 Super Agent（伙伴）应位于执行 Harness 之上的“受治理元智能体层”**；而长对话与长记忆必须被设计为**版本化、缓存友好、主权隔离的数据结构**，而非粗暴的 Prompt 拼接。

---

## 2. 作为受治理元智能体控制面的 Companion

### 2.1 严格的域隔离（`CompanionDbContext` vs. 工作域）

在 `TinadecCore.Companion` 中，伙伴作为完全独立的应用域建模（`companion_agents`、`companion_memories`、`companion_conversations`、`companion_schedules`、`companion_plans`、`companion_todos`、`companion_mandates`、`companion_recruitments`），不与工作域执行表建立外键联结，仅通过租户谓词与显式端口（`ICompanionWorkGateway`）交互。

更为关键的是，`CompanionToolCatalog` 强制划定了能力边界：**伙伴永远不直接执行用户工作区内的代码、Shell、Git 变更或文件写入**。其受治理工具面包含四族元控制原语：
1. **跨项目感知与派发**：`companion_list_workspaces`、`companion_list_sessions`、`companion_create_session`、`companion_dispatch`（绑定正式 `mode_version_id` 与可选隔离 Git `worktree`）、`companion_steer_run`、`companion_cancel_run`、`companion_list_approvals`，以及严格只读、不打断运行循环的 `companion_side_question`。
2. **时间规划与自治**：`Schedules`（`CompanionPlanningService`，支持 5 字段 UTC Cron 与一次性日程）、`Plans` 与 `Todos`。
3. **伙伴间协同**：受 `max_bot_hop_depth` 治理的 `companion_relay`，以及 `pull_companion` 与 `recruit_companion`（`CompanionRecruitmentService`）。
4. **作用域记忆操作**：`companion_memory_remember`、`companion_memory_search`、`companion_project_note`。

### 2.2 保守唤醒与有界自主性（Bounded Autonomy）

无约束的多机器人群聊会迅速失控。`CompanionConversationService` 强制执行保守唤醒不变量：*仅用户消息可创建运行；仅显式收件人或精确 `@name` 提及会被唤醒；伙伴的回复绝不自动级联触发新运行*。

面向主动巡检（核查日程、汇总待办、在授权群组提示），`CompanionAutonomyService.TickAsync` 实现**有界自主性**：
1. **前置服务端门控**：调用任何 LLM 前先检查全局/会话暂停开关、时间间隔、连续失败指数退避（上限 `MaxFailureBackoff = 60 min`）与每日预算。
2. **单决策模型契约**：每轮 tick 仅向模型请求*一个*结构化决策（工具轮数上限 `MaxAutonomyToolRounds = 4`）。
3. **服务端权威校验**：模型从不持有数据库 ID、成员资格或暂停开关。所有目标 ID 与成员声明均在服务端核验 `CompanionDbContext`；无法自证或越权的动作一律记为 `autonomy_skipped` 而非执行；关闭或暂停开关不留任何噪音行（仅 `daily_budget_exhausted` 保留可观测记录）。

### 2.3 事件驱动的工作会话回流

为避免轮询所有活跃编码会话，`CompanionSessionBackflowService`（`ICompanionSessionBackflow`）维护有界跟踪表（`MaxTrackedEntries = 2048`），将已派发的 `(tenant_id, session_id)` 与 `(tenant_id, run_id)` 映射回指挥伙伴与对应对话。一旦 DmaEA 工作会话跃迁至 `awaiting_approval`、`browser_handoff`、`completed` 或 `failed`（10 秒指纹窗口去重），回流桥立即通过 `ICompanionStreamBroker` 推送 `companion.work_session` SSE 帧并唤醒该伙伴，在聊天流中直接呈现在线审批或汇总卡片。

---

## 3. 四层可逆长记忆

为防止对话噪音腐蚀代码库不变量，同时维持人类可审计性，`MemoryDocumentProjectionService`（`TinadecCore.Memory`）将长期记忆划分为具有**非对称写主权**的四层结构：

| 层级 | 作用域归属 | 规范分区 / 记忆类型 | 伙伴默认写策略 |
| :--- | :--- | :--- | :--- |
| **1. Session** | 单次工作运行 / 会话 | 临时轮次、工作摘要、会话回溯 | 限于当前活跃对话 |
| **2. Project** | 代码仓库 / 工作区 | `Architecture & Decisions`（`decision`）、`Conventions & Pitfalls`（`failure_pattern`）、`Build & Operations`（`fact`） | **默认只读**（`CompanionCanWriteProjectMemory = false`） |
| **3. Principal** | 跨项目人类用户 | `Preferences & Style`（`preference`）、`Workflow & Toolchain`（`fact`） | 受策略治理更新 |
| **4. Companion** | 持久伙伴身份 | `Persona & Bond`（`bond`）、`Episodic Highlights`（`episode`）、`Operational Focus`（`task_template`）、`Cross-Project Notes`（`fact`） | 伙伴自有域 |

### 3.1 不可变账本 $\leftrightarrow$ Token 封顶 Markdown 双向投影

Tinadec 不在“黑盒数据库”与“纯手工 Markdown”之间二选一，而是维持**双层投影**：
* **权威账本**：每条记忆以不可变版本记录落盘并由 `IContentStore` 存储正文，携带来源（`SourceKind`）与 TOML 策略乐观锁（`expected_content_hash`）。
* **锚点 Markdown 视图**：`GetDocumentAsync` 将活跃条目按 `CoreMarkdownMaxTokens` 上限投影为结构化 Markdown，并在每条末尾附着确定性 HTML 注释锚点 `<!-- mem:<uuid> v<version> src:<source> -->`，超限条目显式写入 `<!-- overflow:... -->`。
* **直接编辑与一键回退**：人类（或经授权智能体经 `UpdateDocumentAsync`）可直接修订 Markdown，变更按锚点 ID 与账本对账；一旦发现错误记忆，可通过 `RevertItemAsync` 与 `RevokeItemAsync` 一键回滚或撤销。

### 3.2 有意识的历史回溯与检索打分

跨会话回溯（`RecallConversationHistoryAsync`）受 `ContextStrategyProfile` 显式开关（`HistoryRecallEnabled`、`CrossSessionRecallEnabled`）与三档保真度（`summary_only`、`balanced`、`verbatim_first`）治理。当前候选记忆的相关度排序由纯 F# 模块 `TinadecCore.Strategies.MemoryScoring` 计算（归一化词项重叠比与 `topEntries`），同时预留 `IVectorStore`（`sqlite-vec` / `pgvector`）端口以待配置 Embedding 路由后接入混合语义检索。

---

## 4. 长对话上下文工程

让 50–200+ 轮长对话与重工具子工作流保持连贯，必须将上下文窗口视为分级存储体系而非无限追加缓冲区。

<!--FIGURE:p2-context-fig2-zh-->

`ContextStrategyService` 与 `CompanionTopicAggregator` 通过四项机制协同运作：

1. **三档上下文策略（`direct`、`managed`、`deep_curator`）**：按模式决定是否启用异步压缩、探索摘要、跨会话回溯与主动记忆演化，压缩触发阈值 `CompactionTriggerRatio` $\in [0.40, 0.95]$ 可配。
2. **KV-Cache 友好的只追加热窗**：三档策略均默认开启 `AlwaysOnKvCacheAppendWindow = true`，保持连续轮次的前缀稳定性，避免每次发消息都击穿推理端 Prompt Cache。
3. **确定性微压缩与大载荷卸载（`MicroCompactMessages`）**：
   * 保留最近 **`hotTailCount = 6` 轮热尾** 原文不动；
   * 倒数第二轮之前的工具消息若超过 `offloadThresholdBytes = 16,384` 字节（16 KiB），确定性卸载为 `artifact://tool-output/<sha256[..16]>` 指针，仅保留 200 字符单行预览（`PreviewChars = 200`）；
   * 热尾之前超过 `StaleToolOutputFoldChars = 360` 字符的过期工具输出原地折叠为 200 字符摘要，按需再经证据 ID 原文回取。
4. **无污染话题子会话分叉（`CompanionTopicAggregator`）**：长对话中任意消息（`RootMessageId`）均可分叉出 `kind == "topic"` 子线程，深聊细节留在支线内，主时间线仅广播紧凑的 `CompanionTopicSummary`（`ReplyCount`、`ParticipantCompanions` 与 80 字符 `LastReplyPreview`），让主对话数周不臃肿。

---

## 5. 多模态具身化与交互降维

在 `TinadecOffice v0.6.7` 中，Super Agent 层横跨桌面端与 MyGo 移动端（共享 20 套内置矢量伴侣头像，桌面端另支持精灵图 / Live2D 载体）。对话流内借助 `OpenUI Lang` 原生渲染状态看板、`CodeDiffBlock`、可展开 `SpatialSlice` 迷你图、`ApprovalConfirm` 审批门及 `ModeLaunchCards`（一键定位 `Swarm`、`Orchestration`、`LiveDigest` 与顾问 `SideChat` 切签），将高并发编排遥测压缩为低摩擦的人类决策面。

---

## 6. 评测协议与实验设计

> **状态说明**：第 2–4 节所述伙伴、记忆、上下文与回流子系统均已在 `TinadecCore` 实现并通过核心测试套件。以下多轮定量实验与混合检索消融定义可复现评测协议，具体数值保留为 `[Pending Execution]`。

### 6.1 长程记忆与上下文实验

1. **基准任务**：构建 100 轮开发—伙伴交错对话（日常日程、多项目派发 `companion_dispatch`、跨会话偏好变更），在第 25、50、75、100 轮设置延迟召回探针。
2. **基线对照**：
   * *扁平静态规则（`CLAUDE.md` / `AGENTS.md` 形态）*：单文件追加 + 朴素截断；
   * *标准滚动摘要*：定期改写前缀的全历史摘要；
   * *Tinadec 混合方案*：账本↔Markdown + KV-Cache 热窗 + `MicroCompactMessages` + Topic 分叉。
3. **核心指标**：Provider 上报的 Prompt Cache 命中率与百轮总 Token/延迟；真实偏好/决策召回准确率 vs. 闲聊推测污染 `project` 记忆的误晋升率（开关 `CompanionCanWriteProjectMemory` 消融）；以及 `MemoryScoring.fs` 词项重叠 vs. `IVectorStore` 语义检索的改写查询召回对照。

### 6.2 Super Agent 调度与回流研究

* **受控任务**：同时监管 3 个并行项目会话（含注入审批门与故障恢复），对比（a）多标签页原生 CLI 会话 vs.（b）Partner Desk（`CompanionSessionBackflowService` + `companion_side_question`）。
* **核心指标**：阻塞审批发现延迟、对活跃 worker 的非预期中断次数，以及长周期自主 tick 中 `autonomy_skipped` 的安全拦截分布。

---

## 7. 相关工作

* **Super Agent 协调器与注意力经济学**：DeepSeek `dsh-superagent`（`000-philosophy.md`）以“最小化人类注意力消耗”为核心原则，围绕 GitHub/Feishu 来源建立 Router-Worker 分离与 Ticket 订阅扇出；MiniMax Code 则量化了 Coordinator-Worker *Attention Minutes* 与前缀缓存收益。Tinadec 将这一理念从单仓库事件路由器扩展为**多工作区元智能体控制面**，引入持久化日程/计划/待办、非中断 `companion_side_question` 与事件驱动 `CompanionSessionBackflowService` 卡片。
* **角色与情景记忆系统**：Bilibili `Index-1.9B-Character` 等模型级角色对话工作及 MemGPT / Letta 等分层记忆框架证明了人格连续性与情景回溯的价值。Tinadec 的差异化在于：（i）**带锚点与 Token 封顶的账本↔Markdown 双向可逆投影**；（ii）**非对称写主权**（默认禁止伙伴写 `project` 决策）；以及（iii）**保前缀缓存的微压缩与话题分叉耦合设计**。

---

## 8. 局限与结论

当前开放边界包括：（1）`MemoryScoring.fs` 在接入 Embedding 路由前仍采用词项重叠打分；（2）百轮 KV-Cache 基准与用户可用性实验尚待执行；（3）跨租户联邦伙伴共享不在单租户隔离模型范围内。

通过将**无直接写权限的 Super Agent 控制面**与执行 worker 物理分离，把长期记忆绑定到**四层账本↔Markdown 双向投影**，并将 **KV-Cache 热窗、微压缩与话题分叉**融为一体，`TinadecOffice` 给出了兼顾数月对话连贯性与工程安全边界的完整系统蓝图。
