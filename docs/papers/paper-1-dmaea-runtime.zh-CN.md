# 超越 Prompt 治理的智能体团队：基于写域租约与全双工恢复的治理—执行分离架构

**目标轨道：** Systems / Software Engineering / Multi-Agent Systems（arXiv `cs.SE` / `cs.MA`）  
**参考实现：** `TinadecCore`（`DmaEA`、`AgentGraph`、`Governance`、`TinaChat`、`Tools`）与 `TinadecOffice v0.6.7`（`GraphSeedPack v4.1.0`）

---

## 摘要

以 OpenAI Codex、Anthropic Claude Code、OpenCode 与 DeepSeek Harness 为代表的自主编码运行时，已将工具增强的终端循环确立为单兵软件工程的事实标准。然而，当单循环 Harness 扩展至高并发多智能体团队时，四类系统级失效模式集中暴露：（1）对话、规划、执行与审查混同的*权威耦合*；（2）子智能体继承父目录且缺乏运行时写锁的*口头防冲突*；（3）首轮全量注入数十个工具引发的*Schema 膨胀与粗糙中断语义*；（4）*长程运行不可恢复*。

本文提出 **DmaEA**（*Dual-layer multi-agent Evolution Architecture*，双层多智能体演化架构），作为 `TinadecCore`（`.NET 11`，MIT）的核心运行时设计。借鉴 MiniMax Code 与 DeepSeek `dsh-superagent` 所探索的前缀缓存保护、工具延迟加载与低注意力税协调思想，DmaEA 将安全与并发保证从提示词迁入确定性运行时：物理分离声明式**治理层**（`operation`）与受限**执行层**（`execution`），拆解为三个正交授权状态机，并基于单调递增 `context_revision` 的 12 态全双工引擎推进运行。系统引入血缘感知的 Git Worktree 租约保留（`ITaskLineageLookup` + `ResourceLeaseService`）、审批前越界写入拒绝（`TaskWriteScopeRefusal`）、意图驱动的工具延迟加载（`DeferredToolGroups`）、可组合的 `SpaceRunOptions` 开关及评测门禁晋升（`AgentEvaluationService`）。

<!--FIGURE:p1-hero-fig1-zh-->

---

## 1. 引言：后 Codex 时代 Agent Harness 的四类失效模式

截至 2026 年底，编码智能体已跨越单轮补全阶段，进入具备 Shell 执行、多文件补丁、Git 操作与子智能体派生的自主 Harness 阶段。然而，通过对当代主流 Harness（Codex `codex-rs`、Claude Code Subagents / Agent Teams、DeepSeek Harness）的一手源码与架构调研可见一个共性局限：**编排安全性仍被视作提示词工程问题，而非运行时系统问题**。

具体表现为四类反复出现的失效模式：

1. **隐式权限继承与权威耦合**：扁平子智能体模型默认继承父级工作目录与工具权限，同一根循环同时与用户协商、改写文件并自我判定完工。当编排者持有直接写工具，或审查者与执行者共享可变状态时，既无职责分离，也无可审计归因。
2. **仅靠 Prompt 的并发控制**：缺乏内核或运行时写锁的并行 worker 极易相互覆盖。即便引入 Git Worktree，多轮唤醒（wake）、嵌套子任务以及只读审查者检视未合并工作树时，仍会出现虚假冲突或静默跨根目录写入。
3. **回合绑定的临时执行与粗糙 Steer**：主流 CLI 在运行中插话（steer）时，大多只截断输出流并等待已启动工具完成，或将消息排到回合末尾，缺乏乐观版本控制；进程重启或瞬时崩溃也会丢失细粒度执行租约。
4. **工具面膨胀与无边界自演化**：在首轮就注入 40–50+ 工具（文件、Shell、Git、浏览器 CDP、MCP 透传、自配置）会抬高 Token 开销并增加误调用风险；而允许智能体无评测门禁地直接改写系统提示词或长期记忆，则会引入静默退化。

DmaEA 将治理、资源租约、配置冻结与生命周期迁出 Prompt，收归基于 `Microsoft.Extensions.AI.IChatClient` 构建的确定性 `.NET 11` 运行时，仅将大模型视为有界提案者。

---

## 2. 当代基线对比（2026 主流 Harness）

为精准定位 DmaEA 的系统贡献，表 1 基于仓库一手调研（`shell-steer-survey-2026-09-28`）与源码分析，汇总了 2026 年五类代表性 Harness 的关键架构维度。

| 维度 | OpenAI Codex（`codex-rs`） | Claude Code（Subagents / Teams） | DeepSeek（`dsh-superagent` / Harness） | MiniMax Code（`minimax-code`） | **TinadecCore（DmaEA）** |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **分层与输出权威** | 扁平智能体 + 子配置继承 | 主智能体 + 子智能体 / 团队 | Router / 主 Session + 隔离 Ticket 执行器 | Coordinator + Flash worker 非对称配对 | **双层分离（`operation` vs `execution`）；仅 `meeting` 面向用户输出** |
| **并发写隔离** | Prompt 约定写入不相交；`apply_patch` 独占；可选 `--worktree` | 共享目录或显式 `isolation: worktree`；任务认领文件锁 | 每 Ticket 独立目录 + `FS_STALE_VERSION`（bash 可绕过文件锁） | 共享持久化项目态 + 非阻塞回合边界批处理 | **可串行化 `ResourceLeaseService` + 血缘 Worktree + 审批前 `TaskWriteScopeRefusal`** |
| **运行中 Steer** | 截断输出流，已启动工具跑完 | 排队至当前工具结束；Ctrl+Enter 即刻送达 | 追加为下一步 / Ticket 订阅扇出 | 非阻塞队列 + 回合边界摄入 | **全双工 `context_revision` CAS 仲裁 + 12 态持久化恢复** |
| **工具面缩放** | 会话级静态清单 | 动态 MCP + Hooks | 静态 `isConcurrencySafe` 标记 | Tool Search（延迟 MCP）+ PTC（`run_code`） | **`FrozenToolManifestCatalog` $\cap$ `DeferredToolGroups`（`enable_tool_group`）** |
| **智能体/记忆演化** | 手工维护配置 / `AGENTS.md` | 手工维护 `CLAUDE.md` / Hooks | 会话分叉（分道扬镳副本） | Skills + Plugins + Mini Apps 杠杆飞轮 | **`AgentEvaluationService` 评测门禁驱动候选晋升** |

---

## 3. 系统模型与形式化不变量

设工作区会话运行于权威 Core 状态 $\mathcal{S} = (\mathcal{R}, \mathcal{C}, \mathcal{L}, \mathcal{M}, \mathcal{A})$ 之上，其中 $\mathcal{R}$ 为持久化运行账本，$\mathcal{C}$ 为由单调递增 `context_revision` $r \in \mathbb{N}$ 索引的版本化上下文状态，$\mathcal{L}$ 为可串行化资源租约账本，$\mathcal{M}$ 为不可变冻结清单与配置快照，$\mathcal{A}$ 为审批与监督审计日志。

DmaEA 强制保持六条不可违背的运行时不变量：

1. **不变量 I1（治理层零直接执行）**：`operation` 层智能体可声明工具 Schema 以辅助推理，但不持有直接执行句柄。所有调用统一经由 Core `ToolDispatcher` 仲裁；仅 `meeting` 可输出面向用户的最终答复。
2. **不变量 I2（三正交授权状态机）**：*权限授予（Permission Grant）*、*动作审批（Action Approval，一次性 nonce + 写前快照）* 与 *质量监督（Quality Supervision）* 是三个相互独立的状态机。监督者绝不能突破用户预委托包络或扩大父级权限。
3. **不变量 I3（运行期不可变冻结）**：准入瞬间即对 `AgentVersion`、`ModeVersion`、`PromptVersion`、`SpaceRunOptions` 与 `FrozenToolManifestCatalog` 执行哈希冻结（Pack 采用 RFC 8785 / JCS SHA-256）。配置修改永不影响运行中任务。
4. **不变量 I4（有效工具面公式）**：对运行 $\rho$ 中任意执行 worker $w$，其可调用工具集 $\mathcal{T}(w, \rho)$ 满足：
   $$\mathcal{T}(w, \rho) = \text{Scope}(w) \cap \text{FrozenManifest}(\rho) \setminus \text{DeferredHidden}(\rho, \text{goal}, \text{unlocked})$$
5. **不变量 I5（乐观上下文并发）**：任何上下文补丁、用户 Steer 或 worker 提交的 `CONTEXT_PATCH` 均携带基准版本 $r_{\text{base}}$。当 $r_{\text{base}} < r_{\text{current}}$ 时，禁止静默覆盖用户新约束，必须拒绝、安全合并或触发重规划。
6. **不变量 I6（候选资产隔离）**：运行期生成的智能体或记忆提案默认进入 `candidate` 状态，在通过确定性评测并经人工晋升前，不得进入正式派发或跨会话检索。

---

## 4. DmaEA 双层架构

### 4.1 治理层（`operation`）与执行层（`execution`）

* **治理层（`operation`）**：由 `meeting` 协调者（意图受理、全双工引导、终态汇总）与四个由触发链旁路激活的专员（`DmaEA/Operations/OperationalTriggers.cs`）组成：`context_compressor`（ToolCallAware 压缩补丁）、`skill_recommender`（能力建议回灌重规划）、`evolution`（运行收尾候选策展）与 `git_steward`（触碰 `git_*` 时给建议）。它们在任务图创建、任务完成、能力缺失、运行终态四个锚点旁路触发，不进入执行任务图、不直接对用户发言，失败软隔离为 `operation.dispatch.failed`。
* **执行层（`execution`）**：包含 `task_planner`、`supervisor` 及受限专才（`search`、`programming`、`testing`、`worker.browser`、`worker.git` 等）。执行层无权直接对用户输出、改写正式长期记忆或自我晋升配置。

### 4.2 12 态全双工生命周期（`RunStatusMachine`）

不同于绑定单次 HTTP 生命周期的循环，运行在客户端断开后仍可在统一词表（`Abstractions/RunStatus/RunStatusMachine.cs`）下持久化演进：
* **活跃与协调态**：`planning`、`understanding`、`executing`、`replanning`、`reviewing`
* **停泊与受控态**：`awaiting_approval`、`awaiting_delegate`、`awaiting_user`、`paused`
* **终态**：`completed`、`failed`、`cancelled`

C# 生命周期服务与 F# 策略模块（`TinadecCore.Strategies`）统一委托 `RunStatusMachine.CanTransition(from, to)` 校验转移合法性，宿主崩溃后基于租约检查点与幂等准入键恢复。

### 4.3 `TinaChat` 多智能体意图隔离

当多个自主智能体在持久房间（`TinaChat`）协作时，人类原话（默认 `receive_human_messages = false`）与结构化意图简报（`goal`、`constraints`、`blocking_questions`、`acceptance_criteria`）通过 `allow_derived_sharing` 严格隔离；被采纳的简报在固定为 `ask` 权限模式的隔离会话（`TinaChatIntegration`）中执行，避免闲聊内容静默劫持执行工具。

---

## 5. 租约强制隔离的并行工作空间与延迟工具加载

<!--FIGURE:p1-leases-fig2-zh-->

### 5.1 可串行化资源租约与血缘感知 Worktree

`AgentGraph/ResourceLeaseService.cs` 通过 `IsolationLevel.Serializable` 数据库事务与规范化层级键索引（校验祖先/后代重叠，不做全表扫描），充当跨宿主共享的权威资源账本。

在 `TinadecOffice v0.6.6` 真实端到端测试中，并行多智能体暴露出两类隐蔽缺陷并已在架构层根治：
1. **跨唤醒自冲突**：持久队友跨轮唤醒（`wake #1..N`）会保留专属隔离 Git Worktree（`tinadec/task-{run8}-{task12}`）直至整次运行结束。朴素租约检查会把新一轮唤醒误判为与其前序唤醒冲突。DmaEA 通过向 `ResourceLeaseService` 注入 `ITaskLineageLookup`（`CheckpointTaskLineageLookup`），豁免同一运行内同血缘祖先任务持有的 `Worktree + Assignment` 租约，在消除 `resource_conflict` 误报的同时保持对兄弟任务的严格隔离。
2. **审批前写域拒绝（`TaskWriteScopeRefusal`）**：避免越界 `write_file`、`replace_lines`、`insert_line` 或 `delete_line` 进入人工审批弹窗（防止用户误批跨工作树污染），`FullDuplexRunEngine` 在生成审批请求*之前*即确定性拦截越界路径。同时，`ToolInvocationScopeResolver` 将当前运行活跃的未合并 Worktree 自动加入独立只读审查者的 `ReadRoots`，使验证无需强行提前合并。

### 5.2 意图感知的工具延迟加载（`DeferredToolGroups`）

每轮编码都注入全部浏览器 CDP 工具（`browser_*`，当前构建 22 个描述符）与工作台自配置写工具（`tinadec_*`）会干扰指令遵循并浪费上下文。`DmaEA/DeferredToolGroups.cs` 将二者（保留只读 `tinadec_inspect`）折叠至单个紧凑虚拟工具 `enable_tool_group(groups: ["browser" | "tinadec_config"])`：
* 若用户目标命中预编译意图正则（URL、截图/网页、模式/MCP 配置等），对应工具组在首轮即刻解锁；否则由 worker 按需调用 `enable_tool_group` 并持久化至检查点 `EnabledToolGroups`，下一轮确定性可见。
* 当作用域内无启用 MCP 服务或消息附件时，不可用的 `mcp_*` 与 `read_attachment` 描述符同步裁剪。

---

## 6. 可组合能力开关与候选演化门禁

`GraphSeedPack v4.1.0` 不为每种模式硬编码分叉，而是通过 9 项持久化并随运行冻结的 `SpaceRunOptions` 参数组合高阶行为：
* `advisor_enabled` & `advisor_model`：启用零副作用 `consult_advisor` 工具，向更强模型咨询而不交出执行控制权。
* `hierarchical_delegation`：放宽委派深度（`MaxDepth >= 2`），赋予中层 `team_spawn`/`team_wait`/`team_message`，并阻止根协调者直接改写工作区。
* `swarm_board`：将单运行上限提升至 16 路 worker 并开放带 `depends_on` 依赖的共享任务板（`team_tasks`）。
* `strict_review_gate`：即便图谱未显式配置审查节点，也强制经 `SupervisionAgent` 终审。
* `persistent_run`、`max_parallel_workers`（1–16）、`max_worker_turns`（8–120）：扩展预算（`MaxToolRounds >= 64`，`MaxRevisionRounds >= 6`），默认选用 `deep_curator` 并驱动带停滞守卫的 `[PERSISTENT_RUN AUTO-CONTINUE]`。

演化层面，`DmaEA/AgentEvaluationService.cs` 在不可变哈希套件（`agent-eval-suite`）上评测候选提案；晋升为正式 `AgentVersion` 必须携带满足加权通过率与回归上限的 `eval_run_id`。

---

## 7. 评测协议与消融实验设计

> **状态说明**：上述全部架构不变量与运行时护栏均已在 `TinadecCore` 实现并通过单元/API/集成测试。以下跨 Harness 定量基准定义了基于 [tinadec-bench](file:///c:/git/agent/tinadec-bench/README.md)（`meter_proxy.py`、`run_polyglot.py`）与多智能体场景的可复现实验协议；在同口径真实模型压测完成前，具体数值栏保留为 `[Pending Execution]`。

### 7.1 基线与基准集

1. **单文件与多文件编码基准**：Aider Polyglot Python 套件（34 题）+ 需要并行编辑实现与测试的多文件仓库重构任务。
2. **参评 Harness**：
   * `Codex`（CLI 多智能体配置）
   * `Claude Code`（Subagents + `isolation: worktree`）
   * `OpenCode`（`opencode run`，已接入 `tinadec-bench`）
   * `TinadecCore`（`Solo`、`Orchestrator`、`Swarm`、`Persistent`、`Correction` 模式）

   所有 Harness 统一经 `meter_proxy.py` 计费代理记录输入/输出/缓存 Token、工具 Schema 占比、请求轮数与端到端耗时。

### 7.2 受控消融实验

| 消融编号 | 自变量 | 测量指标 | 可证伪假设 |
| :--- | :--- | :--- | :--- |
| **A1（工具延迟）** | 开启 `DeferredToolGroups` vs. 全量清单注入 | 首轮 Schema Token 占比（%）、总输入 Token、误触浏览器/配置调用次数 | 延迟加载在不损害多域任务完成率的前提下显著压低首轮 Schema 开销 |
| **A2（租约与写域守卫）** | 开启 `ResourceLeaseService` + `TaskWriteScopeRefusal` vs. 纯 Prompt 约定不相交 | 并行写冲突率、跨 Worktree 污染数、无效人工审批弹窗率 | 运行时租约将静默覆盖冲突压向零，审批前拦截显著减少误报弹窗 |
| **A3（双层与终审门）** | `Orchestrator`（`strict_review_gate` 开启）vs. 单循环自审 | 缺陷逃逸率、多文件回归数、Token 开销 | 独立只读 Worktree 审查可捕获单循环自审遗漏的回归 |
| **A4（持久恢复）** | 注入进程强杀/瞬时超时下 `Persistent` 模式 vs. 回合绑定 CLI | 故障注入后任务完成率、重复工具副作用次数 | 租约检查点与幂等派发可在不重放写操作的前提下恢复完成 |

---

## 8. 相关工作

* **自主编码 Harness 与协调器架构**：OpenAI Codex、Anthropic Claude Code、OpenCode、Gemini CLI 与 DeepSeek Harness 开创了工具驱动编码循环、Worktree 隔离与子智能体派发；DeepSeek `dsh-superagent`（*Exploring Super-agent Design*）围绕 GitHub/Feishu 来源提出 Router-Worker 分离、Ticket 订阅与低注意力税面板；MiniMax Code（`arXiv:2506.13585` / `minimax-code`）以 Prefix Freeze、Tool Search 与非对称配对建模 Token、注意力与杠杆三层效率。DmaEA 与之互补，聚焦于可嵌入 `.NET 11` Core 中的**运行期双层权威分离、可串行化层级写租约、三正交状态机与 12 态可恢复执行**。
* **图与工作流编排器**：LangGraph 等框架提供有状态的 Pregel 式步进归约（`apply_writes`）与语义存储原语。DmaEA 的差异在于将图执行与写前文件系统快照、一次性审批 nonce、冻结工具清单与多智能体 Worktree 血缘深度耦合。

---

## 9. 局限与结论

当前局限包括：（1）四组消融实验的真实外部模型全量压测尚待执行；（2）部分宿主环境下交互式 `shell` 的 OS 级沙箱强度仍弱于 `command_run`；（3）候选晋升后的灰度激活阶段仍在后续规划中。

通过将治理与执行物理分离，并以可串行化租约、审批前写域拦截、延迟工具加载与不可变冻结替代口头 Prompt 信任，**DmaEA** 展示了一条让多智能体编码工作台在不牺牲可审计性与安全性的前提下突破单兵 CLI 循环边界的可行路径。
