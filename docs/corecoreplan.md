> **⚠️ 历史文档（不可作为事实源）**
> 本文档记录的是当时的计划/自述，**未随代码更新**。文中"已完成/已实现/✅"多为目标态，路由名、目录路径、测试命令、数量统计均可能已失效。以源码、测试与 `AGENTS.md` 的 M 段记录为准。归档核对时间：2026-09-07（commit 3e8ff30）。

# TinadecCore：Tinadec Harness 模块化骨架

> 本文记录最初的模块化骨架方案。TinadecCore 当前产品定位、四产品边界和 DmaEA 目标架构以 [TinadecCore 产品定义与 DmaEA 架构基线](tinadec-core-product-definition.zh-CN.md) 为准。

## 总结

- 在 `TinadecCore/` 下建立 .NET 11 modular monolith：八个业务模块均为独立类库，可按项目引用裁剪。
- Tinadec Harness 是独立的 .NET 11 运行时，MEAI 提供模型协议。
- C# 负责公共契约、Harness 运行时、DI、ASP.NET Core 和副作用；F# 负责上下文预算、提示词选择、记忆评分、防循环和状态转换等纯策略。
- 本轮只交付可构建骨架及 `health`、`harness/manifest`、`readiness`，不实现完整业务、SQLite schema 或 Gateway/Desktop 新功能。

## 目录与依赖结构

```text
TinadecCore/
├── AGENTS.md
├── README.md
├── Directory.Build.props
├── Directory.Packages.props
├── TinadecCore.slnx
├── DmaEA（双层智能体框架/混合智能涌现框架）                 # 核心多智能体协作模块
├── Models
├── Context
├── Prompts
├── Memory
├── Skills
├── LoopGuard
└── Lifecycle
└── tests/
    ├── TinadecCore.Architecture.Tests/
    ├── TinadecCore.Harness.Tests/
    └── TinadecCore.Api.Tests/
```

依赖固定为：

```text
Contracts
   ↑
Abstractions ← Strategies(F#)
   ↑
八个业务模块及可选 provider
   ↑
Runtime
   ↑
ASP.NET Core API
   ↑ HTTP/SSE
Gateway → Desktop
```

- 业务模块之间不直接引用具体实现，通过 `Abstractions` 中的端口协作。
- Core 模块和类型均不得依赖 Microsoft Agent Framework；Contracts 不引用 MEAI。
- 每个模块提供显式 `AddTinadec...()` 注册入口和 `ModuleDescriptor`，禁止反射扫描。
- `Runtime` 是默认全量组合；定制宿主可只引用需要的模块，实现编译期裁剪。

## 模块实现边界

- `DmaEA` 是模块之一，是整个框架的核心多智能体模块。它实现 Tinadec 自有的双层 Agent 模型、动态创建、任务分派、协作通信、调度与结果汇总。
- `Models`：以 provider-neutral `IChatClient` 为入口。Tinadec 实现 provider 实例、凭据引用、模型路由、能力、usage/错误归一化和 readiness，不重写模型 HTTP 客户端。
- `Context`：产生带证据、来源和 token 预算的 `ContextPack`；不组装最终 system prompt。
- `Prompts`：把片段、Agent 指令、Skill 贡献和 ContextPack 确定性组装到 `ChatOptions.Instructions`；完整提示词只允许出现在受控 preview 和调用内存中。
- `Memory`：维护持久化会话和聊天历史；Tinadec 管理作用域、保留策略和 provenance，本轮不选择向量数据库。
- `Skills`：采用 `SKILL.md` 和 SEP-2640，不定义 Tinadec 私有 Skill 格式；脚本执行以后接 TinadecTools，所有写操作仍由 Core 审批。
- `LoopGuard`：使用 Core 的迭代上限；F# 策略补充重复调用指纹、无进展、Agent 往返、连续错误及 token/time/tool-call budget 检测。
- `Lifecycle`：接收运行事件、会话检查点 和取消信号，维护 Core 自有的 run/task/agent/tool/approval 状态和审计事件。

F# 策略内核按领域文件拆分，但保持单一 `.fsproj`，避免项目数量膨胀。跨语言边界只使用 C# 定义的 records、enums、数组、`IReadOnlyList<T>`、`Task`/`ValueTask`；不暴露 F# DU、list、option、async 或 curried function。在需要f#时才按需使用

## Harness 版本与公共接口

独立 Tinadec Harness 运行于 .NET 11，MEAI 11.0.0、OpenAI 和 Anthropic.SDK 由中央版本文件锁定。

公共骨架类型：

- `ITinadecCoreBuilder` 与八个显式模块注册扩展。
- `ModuleDescriptor`/`ModuleDescriptorDto`：模块 id、版本、依赖、能力、语言、Harness primitives、注册状态。
- `HarnessManifestDto` 通过 `engine` 和 `modules[].harness_primitives` 描述引擎和模块。
- `EventEnvelope` 继续使用 v1.0 和 snake_case，不暴露 模型 SDK/F# 类型。

最小 API：

- `GET /api/v1/health`：保持旧 `{name,status,version,time}` 兼容结构。
- `GET /api/v1/harness/manifest`：返回双层 Agent、引擎标识及实际注册的模块。
- `GET /api/v1/readiness`：返回存储、模型、工具等实际探针的 readiness receipt。
- Gateway 无需修改，继续透明代理这三个端点；本轮不新增 Memory、Skills、LoopGuard 或 Lifecycle CRUD API。

同步更新根解决方案和 `package.json` 的 Core 项目路径；旧 Core/Contracts 测试保留为需求证据，但从活动解决方案移除。更新根及 Core `AGENTS.md`、架构文档和启动说明。

## 测试与验收

- 构建每个模块、Core 子解决方案和根 `TinadecOffice.slnx`，确认 .NET 11/C#/F# 混合引用无循环。
- 架构测试强制：
  - Contracts 不依赖 MEAI、ASP.NET、F# 或 UI。
  - 只有 API 项目使用 Web SDK。
  - 模块之间无具体实现引用。
  - Gateway/Desktop/TinadecTools 不进入 Core 领域模块。
  - 所有 Core 程序集和类型均不依赖 Microsoft Agent Framework。
- Harness 测试通过假 `IChatClient` 验证治理回合与模块组合，不访问外部模型。
- F# interop test 从 C# 调用策略内核，并验证公共签名不泄漏 FSharp 类型。
- API 测试验证三个端点返回 200、snake_case、八个模块和正确的 `not_configured` readiness。
- 裁剪测试使用只注册 Agents、Models、Lifecycle 的最小 DI 容器，证明 Memory/Skills 等模块不是运行时必需依赖。
- 运行 Gateway、Desktop 现有测试及 `npm run ai:ponytail:validate`；不需要模型密钥或网络调用。
- 实施前初始化并同步本地 CodeGraph，完成后对 Runtime/API 和模块注册入口执行影响检查，不提交索引产物。

## 已锁定假设

- “可裁剪”指程序集与显式注册级裁剪，本轮不要求 IL trimming 或 NativeAOT。
- 允许正式版和 RC 包，但不允许 preview、alpha 或跟随 `main`。
- Core 始终是状态、审批、路由、事件和审计权威，检查点保存执行状态。

## 阶段一垂直闭环落地（2026-08-20，Core 95/Gateway 36/Desktop 262 green）

- Core 内部 OpenAPI 事实源 `/openapi/core.json`（`Microsoft.AspNetCore.OpenApi 10.0.11` pin），全局 `snake_case` + RFC9457 `ProblemDetails`（`code` + `trace_id`），10 态 `planning→understanding→executing→replanning→awaiting_approval→paused→reviewing→completed/failed/cancelled`（`planning` 可写初态，`StateTransition.fs` 同步，`finalizing` 已移除）。
- `RunStatus` 枚举、F# 状态机、`LifecycleDbContext` 默认值、`StorageLifecycleService` 状态表、`FullDuplexRunEngine` 均对齐 10 态；`ConfigureHttpJsonOptions SnakeCaseLower` + `AddProblemDetails` + `UseExceptionHandler` 映射 `invalid_request/context_conflict/model_not_configured/run_not_found/forbidden/conflict`。
- `GET /runs/{id}/orchestration` 透出 `run:{mode_id,agent_profile_id,config_version,config_hash,context_revision}` + `frozen:{baseline_hash,application_mode,agent_mode,permission_mode,config_hash,tool_manifest_hash}`；多协议全阻塞 `openai-chat/openai-responses/anthropic-messages`（`Anthropic.SDK 5.10.0`，缺任一 route/key → `run.failed` 不伪成功）。
- Gateway 外部 OpenAPI `/docs`（`@elysiajs/swagger@1.3.1`）+ `src/mappers/*` 12 显式 `CoreDto→ExternalDto` + `headers.ts` 统一 `X-Request-Id/X-Tinadec-Principal:dev@local` + `proxySseWithCursor`（`Last-Event-ID/?cursor→after_seq`，8 kinds `ack/delta/done/error/heartbeat/task_node_update/supervision_update/context_version_update`，`id=seq`）。
- Desktop `src/generated/client.ts` typed fetch + `src/transport/` WS 占位 + `useRunStream`（`run_id+seq` 去重/heartbeat/指数退避）+ Pinia `project/session/run/workbench` + `WorkbenchPage.vue`（任务图 `pending/ready/running/completed/failed/blocked`、agent/worker、监督、上下文版本、`cancel/pause/resume`）。
- 测试：`TinadecCore 95`（Architecture 10 + AgentFramework 32 + Api 53）、Gateway 36、Desktop 262（vitest 253 + electron 9）；`vite build ✓`，`bun build` 通过。
