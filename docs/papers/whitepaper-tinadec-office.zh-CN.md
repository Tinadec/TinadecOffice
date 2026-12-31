# TinadecOffice 技术白皮书：超越单循环 Coding Harness 的可治理多智能体工作台

> 版本：v1.0（对应 `TinadecOffice v0.6.7` · `TinadecCore` .NET 11 · `GraphSeedPack v4.1.0`）  
> 发布日期：2026-12-29

---

## 执行摘要

截至 2026 年底，以 **OpenAI Codex**、**Anthropic Claude Code**、**DeepSeek Harness / dsh-superagent** 与 **MiniMax Code** 为代表的自主编程智能体与 Harness 工程已经将研究前沿从“模型能否写出一行好代码”推进到 **“多智能体组织如何以最低人类注意力税与 Token 税稳定交付”**。然而，当工作流从单仓库终端会话演进为高并发多智能体团队、跨越数周的长程伴侣式协作，以及跨桌面/手机/浏览器的多端互控时，现有范式仍面临三重结构性缺口：

1. **治理与执行混同**：规划、对话、文件写入与审查运行在同一权限上下文中；多智能体并发写往往依赖 Prompt 软约定而非系统级写域租约。
2. **注意力碎片化与记忆不可逆**：无头 CLI 会话用完即走，人沦为多个终端窗口的调度员；而自由记忆要么停留在无版本静态 Markdown，要么容易让伴侣闲聊污染严肃工程决策。
3. **跨端协同被迫交出本地主权**：云端沙箱路线将源码、密钥与运行状态托管至云容器，纯本地 CLI 则被锁在桌面终端内。

**TinadecOffice** 围绕 **TinadecCore**（MIT 开源 `.NET 11` 运行时，唯一权威）、**DmaEA 双层治理引擎**、**Companion 元智能体控制面 + 四层可逆长记忆** 与 **Peers 本地权威零信任盲转发**，给出了一套面向生产级多智能体工作台的完整系统工程解答。

<!--FIGURE:wp-hero-fig1-->

---

## 1. 背景：后 Codex / Claude Code / MiniMax 时代的系统瓶颈

正如 MiniMax Code 对“机器 Token、人类注意力、可复用杠杆”三类稀缺资源的建模，以及 DeepSeek `dsh-superagent` 对“最小化人类注意力消耗”的阐释，2026 年一线 Agent Harness 的竞争焦点已经转向**系统治理、上下文经济性与跨端主权**：

| 维度 | 2026 主流 Harness（Codex / Claude Code / DeepSeek / MiniMax） | 生产环境尚未彻底解决的缺口 | TinadecOffice 架构回应 |
| :--- | :--- | :--- | :--- |
| **治理与并发写隔离** | 子智能体常继承父级 cwd；靠 Prompt 约定写入不相交，或手工/单任务切 worktree | 跨唤醒复用 worktree 易自冲突；缺少审批前硬写域拦截与三正交授权状态机 | **DmaEA 双层分离 + `ResourceLeaseService` + `TaskWriteScopeRefusal`** |
| **长程运行与 Steer** | 多数面向单回合或 Source→Ticket 异步派工；steer 常仅截断输出流或等回合结束 | 中断恢复粒度粗；高并发下过期结果容易覆盖用户新目标 | **12 态 `RunStatusMachine` + `context_revision` 乐观并发 + 租约恢复** |
| **长对话与长记忆** | Prefix Freeze、Compaction、静态 `AGENTS.md` / `CLAUDE.md` 或角色记忆 | 缺少“不可变账本 ↔ Markdown”双向可逆投影与伴侣/项目写主权隔离 | **4 层记忆账本↔Markdown 投影 + KV-Cache 热窗/微压缩 + Topic 分叉** |
| **跨设备与人机交互** | 任务上云沙箱，或锁在终端/IM 文本卡片流中 | 要么交出源码与密钥主权，要么移动端难以低风险审批与接管 | **Local Core 权威 + `Peers` mTLS / PWA E2EE 盲转发 + `OpenUI Lang`** |

---

## 2. 系统总体架构：四产品解耦与唯一状态权威

TinadecOffice 不是单一单体应用，而是由四个可独立部署、可替换的组件构成的产品族，其所有公共 HTTP/OpenAPI/SSE/WebSocket 契约永久固定在 `/api/v1`。前端（Desktop / Web / MyGo Mobile）永不保存业务真相；`TinadecGateway` 仅作无状态 `/api/v1` 门面与传输适配；权限、审批、租约、配置版本与演化状态唯一归属于 `TinadecCore`。

### 2.1 四大核心不变量

1. **前端永不保存业务真相**：UI（包括 Desktop、Web 和移动端）只保留窗口布局、主题与本地体验偏好；会话、run 状态、审批结论、策略版本与模型路由全部由 `TinadecCore` 持久化。
2. **Gateway 永不做授权计算**：`TinadecGateway` 代理 `/api/v1/*` 并维护可信宿主与外部 OpenAPI 契约（含 `check:drift` 门禁），但不计算风险等级、不持有审批决策、不颁发或消费治理 nonce。
3. **一切运行时配置发布后不可变**：`AgentVersion`、`ModeVersion`、`PromptVersion`、`Agent Pack`（RFC 8785 / JCS SHA-256 摘要）和运行期工具清单在 run 准入时一次性冻结；版本升级绝不静默篡改运行中或历史会话。
4. **Core 对模型 SDK 与外部 Harness 中立**：`TinadecCore` 直接基于 `Microsoft.Extensions.AI`（`IChatClient`）实现独立 Harness（`HarnessRuntimeAdapter`），同时通过 `TinadecCore.AcpServer`、ACP stdio、`opencode serve`、Headless CLI 与 ConPTY 接入异构外部智能体，不绑定单一模型厂商或第三方框架。

---

## 3. Agent 能力底座：DmaEA 双层运行时与多模式协同

### 3.1 治理层（`operation`）与执行层（`execution`）物理分离

传统的多智能体设计往往让一个主对话 Agent 直接持有编辑和命令执行工具，导致“嘴上说先调研、手已经改了文件”，或子智能体与审查者共用同一套模糊上下文。DmaEA 将运行时严格划分为两层：

* **治理层（`operation`）**：包含唯一面向用户输出的 `meeting` 智能体，以及由触发链（`OperationalTriggers`）在引擎锚点旁路唤醒的 `context_compressor`、`skill_recommender`、`evolution` 与 `git_steward`。治理层**只声明工具、绝不亲手执行**；任何工具调用必须通过 Core 派发器仲裁。
* **执行层（`execution`）**：由任务规划者与各类专才 worker（代码、文档、浏览器、Git 等）构成，只能在显式分配的任务节点、资源租约与预算上限内工作并交付证据，无权直接向用户输出或晋升长期记忆。

### 3.2 三正交状态机与全双工运行

TinadecCore 明确禁止用一次大模型判断替代安全边界，而是把治理拆成三个独立状态机：
1. **能力授权（Permission Grant）**：主体或运行期在工作区/目录/单文件粒度上的能力边界。
2. **动作审批（Action Approval）**：针对高风险写操作（文件修改、`shell`、`git` 变更、浏览交互等）的逐次一次性检查点，配合作业前工作区快照（`WorkspaceSnapshot`）。
3. **质量监督（Supervision）**：独立审查节点（如 `strict_review_gate`）对任务证据与修改产物的复核，且审查者无法替人类扩大写权限。

所有执行承载于统一的 12 态持久化状态机（`planning`、`understanding`、`executing`、`replanning`、`awaiting_approval`、`awaiting_delegate`、`awaiting_user`、`paused`、`reviewing`、`completed`、`failed`、`cancelled`），并通过单调递增的 `context_revision` 处理全双工插话（Steer）与异步重规划。

### 3.3 能力原语化与高并发安全隔离

在 `GraphSeedPack v4.1.0` 中，模式不再是写死的代码分支，而是由 9 项运行配置开关（`SpaceRunOptions`）组合而成的预设：
* **Assistant（顾问）**：主执行体在关键决策时通过零副作用工具 `consult_advisor` 咨询高阶顾问模型。
* **Orchestrator（指挥）**：只读协调者结合多层委派深度（`hierarchical_delegation`）与独立终审门禁（`strict_review_gate`）。
* **Swarm（蜂群）**：开放共享任务板（`swarm_board` / `depends_on`）与最高 16 路并行 worker 自领协作。
* **Persistent（持久）**：提升工具与修订预算、默认启用 `deep_curator` 上下文整理与自动续跑（`[PERSISTENT_RUN AUTO-CONTINUE]` + 停滞守卫）。
* **Correction（纠偏）**：强制“先复现失败、后修改验证”的结构化排障轨迹。

为了避免高并发多智能体“互相踩踏”以及海量工具撑爆上下文，系统引入两道工程硬护栏：
1. **Worktree 血缘租约与审批前写域拦截（`TaskWriteScopeRefusal`）**：同一唤醒血缘（`ITaskLineageLookup`）跨轮次复用专属 Worktree 而不自冲突；任何越出任务声明范围或跨根目录的写工具调用，在进入人工审批弹窗之前就被确定性拦截。
2. **工具按需延迟加载（`DeferredToolGroups`）**：在常规编码回合自动折叠 `browser_*` 与修改类 `tinadec_*` 工具，仅暴露轻量级的 `enable_tool_group` 虚拟工具（或在命中意图正则时自动解锁），大幅压缩首轮 Prompt Schema 体积。

---

## 4. Super Agent 伙伴模式、长对话与四层长记忆

如果说 DmaEA 解决了“把事做对、做稳”，那么 **Companion（伙伴）+ TinaChat + 四层记忆 + 上下文策展** 解决的是 **“人如何在数周甚至数月的时间跨度里，自然地指挥多个 Agent 团队而不用每天从零开启一次性终端”**。

<!--FIGURE:wp-companion-fig2-->

### 4.1 伙伴即受治理的元智能体（Super Agent）

`TinadecCore.Companion` 在存储与能力边界上与工作域彻底隔离：
* **元数据与工作面隔离**：伙伴只持有元控制工具（`CompanionToolCatalog`），包括跨工作区感知、创建或派发工作会话（`companion_dispatch`）、不打断执行的只读旁路提问（`companion_side_question`）、运行中纠偏（`companion_steer_run`）、审批列表汇总（`companion_list_approvals`）、定时/计划/待办（`Schedules` / `Plans` / `Todos`）以及伙伴间协同（`companion_relay`、`recruit_companion`）。
* **有界自主性（Bounded Autonomy）**：`CompanionAutonomyService` 按调度周期检查开关、暂停态、失败退避与每日预算，向模型请求**单一结构化决策**；所有目标 ID、会话成员关系与权限均由服务端重新核验，模型无法自证或越权的动作一律拦截为 `autonomy_skipped`。
* **事件驱动工作流回流（`CompanionSessionBackflowService`）**：当伙伴派发的工作会话触发 `awaiting_approval`、`browser_handoff`、`completed` 或 `failed` 时，Core 立即通过 `companion.work_session` SSE 唤醒该伙伴，使日常对话窗口直接演化为统一的多项目控制中心（Partner Desk）。

### 4.2 四层记忆与“账本 ↔ Markdown”双向投影

针对“纯向量 RAG 不可审查”和“静态 Markdown 无版本易污染”的两难，`MemoryDocumentProjectionService` 实现了四层记忆架构（`session` / `project` / `principal` / `companion`）：
* **权限隔离**：默认禁止伙伴直接改写严谨的 `project` 工程记忆（`CompanionCanWriteProjectMemory = false`），保证日常闲聊不会污染代码库决策。
* **双向投影与版本回退**：底层是不可变数据库账本与 `ContentStore` 正文存储；上层按 `CoreMarkdownMaxTokens` 自动投影为可读 Markdown，并通过 `<!-- mem:<id> v<ver> src:<src> -->` 锚点精确映射每条记忆，同时支持单条记忆的一键回退（`RevertItemAsync`）与撤销（`RevokeItemAsync`）。

### 4.3 面向长对话的上下文工程

在 `ContextStrategyService` 与 `CompanionTopicAggregator` 中，长对话稳定性通过四层联动实现：
1. **KV-Cache 友好的只追加热窗（`AlwaysOnKvCacheAppendWindow`）**：维持前缀稳定性，避免每轮重写历史导致推理缓存失效。
2. **微压缩与大载荷卸载（`MicroCompactMessages`）**：保留最近 6 轮热尾；对于此前的过期工具输出，超过 360 字符的原地折叠为 200 字符单行摘要，超过 16 KiB 的大载荷在倒数第二轮前即卸载为确定性引用指针（`artifact://tool-output/<hash>`），必要时按证据 ID 原文直取。
3. **话题子会话分叉（Topic Sub-Conversations）**：在伙伴长对话中从任意消息 `RootMessageId` 分叉出独立 `topic` 线程深度讨论，仅将聚合摘要与参与者动态广播回主线。
4. **多保真历史回溯**：按 `summary_only` / `balanced` / `verbatim_first` 三档保真度跨会话召回历史，并配合 `TinaChat` 的受众控制、原文/简报隔离（`allow_derived_sharing`）与持久化唤醒队列实现多智能体有组织沟通。

---

## 5. Local-Authority 跨设备多智能体协同

面对“上云托管沙箱”与“锁死本地终端”的二选一困境，TinadecOffice 在 `TinadecCore.Peers`、桌面端、MyGo 移动端（Go 跨端客户端）与 Web/PWA 之间构建了 **Local-Authority 零信任互控网络**：

1. **本地 Core 永远是状态与审批权威**：远端设备（手机或浏览器）只获得工作区访问策略（`peer_access_policies`）授权范围内的只读影子投影（`PeerShadowService`）或受控接管入口（`PeerDelegationService`）。任何远端发起的写操作依然必须穿过本机 Core 的快照与审批状态机。
2. **硬件级设备身份与持久授权**：每台设备持有自签证书与 `SHA-256` 指纹（`fingerprint256`），配对授权持久化于 `peer_grants`（入站监听默认关闭），私钥仅入系统安全存储而不落普通业务库。
3. **L1/L2/L3 阶梯传输与双栈 E2EE**：
   * 拨号侧按 **L1（局域网直连）→ L2（用户自建 Tunnel）→ L3（中继节点池）** 自动竞速；
   * **Native 移动端**：通过 `WsNetConn` 将 `/v2/links/{link_id}` 二进制 WebSocket 适配为 `net.Conn`，零侵入复用 TLS 1.3 mTLS 与指纹 Pinning；
   * **Web / PWA 客户端**：通过 WebCrypto 不可导出 P-256 身份密钥 + 临时 ECDH + 单调 `seq` nonce 的 AES-256-GCM 协议（`tinadec-peer-e2ee-web/1`）穿越中继，中继服务器（`denv-relayd` v2，基于无状态 Ed25519 Ticket）仅做盲转发、永不见明文，遇异常指纹即刻断链熔断。

---

## 6. 交互降维与开放生态

* **OpenUI Lang 流式交互界面**：模型可在对话流中直接输出结构化 UI 原语（指标看板、`CodeDiffBlock`、`SpatialSlice` 迷你图、`ApprovalConfirm` 高风险审批门、模式快捷入口卡），把高并发多智能体状态转化为人类一眼可判断、可介入的可视化界面。
* **开放内核与生态集成**：`TinadecCore` 以 **MIT** 协议作为 `.NET 11` 可嵌入运行时与 NuGet 包发布（`Contracts`、`Abstractions`、`Runtime`、`AspNetCore`），既支持 `AddTinadecCoreHttp()` + `MapTinadecCore()` 嵌入任意宿主，也能通过 `TinadecCore.AcpServer` 与 MCP 双向融入整个 Agent 生态。

---

## 7. 深入阅读与专题论文

白皮书对应的系统形式化定义、安全分析与实验评测设计已拆分为三篇独立学术论文（中英双版）：
1. [Paper 1：DmaEA 双层治理运行时与多智能体隔离](paper-1-dmaea-runtime.zh-CN.md)（[English](paper-1-dmaea-runtime.en.md)）
2. [Paper 2：Super Agent 伙伴模式、四层长记忆与长对话上下文工程](paper-2-companion-memory-long-context.zh-CN.md)（[English](paper-2-companion-memory-long-context.en.md)）
3. [Paper 3：基于零信任盲转发的本地权威跨设备多智能体协同](paper-3-cross-device-zero-trust-peers.zh-CN.md)（[English](paper-3-cross-device-zero-trust-peers.en.md)）
