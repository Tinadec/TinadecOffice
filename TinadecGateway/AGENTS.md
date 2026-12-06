# GATEWAY KNOWLEDGE

## 2026-10-29 跨伙伴会话列表进入契约

`companionRoutes.ts` 增加 `GET /api/v1/companion-conversations`（跨伙伴会话索引，`companion_id / kind / origin / limit`），路由表变成 **21 路径 / 32 操作**，`companionRoutes.test.ts` 的规模 pin 与用例表同步更新。`CompanionConversation` schema 新增 **`origin`（user|companion）** 与 **`can_open`**，两者都是 required：客户端据此分「我建的群」与「伙伴自建的群」，也据此判断能不能打开，而不是自行假设。`runtime_status` 仍是 `unsupported | unknown`——没有探测就没有「在线」，改 schema 之前不要先在 UI 里写死。

## 2026-10-28 Companion 契约代理

`src/companionRoutes.ts` 的 `registerCompanionRoutes` 按 Core 的 `CompanionEndpoints.cs` / `CompanionConversationEndpoints.cs` 逐条挂载 **20 路径 / 31 操作**，注册顺序固定为静态路由在前（`/api/v1/companions/activity` 必须先于 `/api/v1/companions/:companionId`；Elysia 先注册者生效，否则 `activity` 会被当成伙伴 id）。每条都用 `proxyRaw` 原样转发路径、查询串、JSON 正文、状态码与 ProblemDetails；`If-Match` / `ETag` / `Idempotency-Key` 经 `forwardHeaders` 透传，`DELETE` 的 204 空体不补正文。Gateway 不缓存、不重算、不生成第二真相源：伙伴身份、可见性、revision、预算与拒绝全部归 Core。外部契约新增 `Companion*` schemas 与 `Companions` tag，快照随测试再生成；`errorMapper` 保留 `companion_*` 拒绝码，不降级成 `conflict`。

**验证**：`bun test src` **115/115**（18 文件），其中 `companionRoutes.test.ts` 6 例逐条转发路径 / 查询 / 正文 / 状态、头透传、拒绝码、静态路由与 20/31 契约钉死。**未验证**：真实 Core + Gateway 联调（本轮上游全部是 mock，不据此声称 Core 数据库或拒绝语义已在真机成立）。

## 2026-10-25 Request timing, model-center snapshot, shared run→session lookup

`src/timing.ts` puts `Server-Timing` on **every** response. Only `total` is unconditional — segments appear where a route measures itself (`snapshot.<part>` on the model-center snapshot, `task-nodes.*` / `context-versions.*` on the two run-scoped routes). The header must be emitted from three places, not one: `onRequest` (OPTIONS 204, 401), `onError` (thrown and unmatched requests, which never reach `onAfterHandle`) and `onAfterHandle`. `finalizeRequestTiming` is single-shot because `onError` and `onAfterHandle` are not on the same path.

**`server-timing` must stay in `access-control-expose-headers`.** The renderer is a different origin from this gateway (`app://bundle` packaged, `127.0.0.1:5173` in dev), and a browser hides any response header not on that list — so dropping it makes the desktop read timing silently blank in the real app while every Node test still passes, because Node does not enforce CORS. `storageProxy.test.ts` pins the entry.

**`TINADEC_GATEWAY_PERF_SAMPLE`** (default `0`) is a hard switch for the timing *log* only; the header is always sent. Measuring must not become the cost it measures, so the default writes nothing. `<= 0` or non-finite clamps to 0, `>= 1` to 1. The log line carries method, bounded pathname, status and segment durations — never a body, query string or credential field.

**`GET /api/v1/model-center/snapshot`** reads the seven independent settings projections in one round trip. Each part carries its own `ok`/`status`/`data`/`error`, so one failing upstream degrades only its own section; only "every part failed" is a 502. A mapping throw is reported as `GATEWAY_MAPPING_FAILED` rather than disguised as an unreachable Core. The per-endpoint routes stay the default path — this is an optional fast path, and the desktop falls back to them when the shape is unusable.

**`src/runSessionLookup.ts`** shares the run→session orchestration query between `task-nodes` and `context-versions` (2 s TTL, 256 entries, delete-before-set so a re-read does not pin an entry to the eviction head). Both routes 404 first on a run-scoped read, then pay the same orchestration round trip; without sharing, one panel refresh pays it twice. Failures normalize to `null` — the caller is already walking a fallback chain.

Boundary: SSE and byte proxies (`proxySse`, `proxyRaw` and the attachment/download paths) return their own `Response`. **`set.headers` does merge into it** — Elysia 1.4.29 runs `mergeHeaders` over the returned response (`dist/adapter/utils.js:274-277`); only an empty `set.headers` takes the `mapCompactResponse` fast path (`adapter/utils.js:140`, `compose.js:350`). The earlier note here claimed the opposite, which is wrong and matters: it is why a browser can read a cross-origin `/auth/begin` body. `/auth/*` now gets no CORS headers at all (per path, not by narrowing `ALLOWED_ORIGINS`, which the renderer still needs). `Server-Timing` on those proxies is still not emitted. Evidence and readings: `.tinadec_dev/reports/2026-10-25-settings-cold-start.zh-CN.md`.

## 2026-10-13 Tool execution preview proxy (APP-HOME-108 P0)

`GET /api/v1/sessions/:sessionId/tool-executions` forwarded `run_id` as `runId`, which Core never read; it now forwards `run_id` and `limit` under their own names (Core still accepts `runId`). New pure passthrough `GET /api/v1/tool-executions/:executionId/preview` forwards only `max_bytes`, sets `cache-control: no-store` on success and failure, and maps errors through `mapCoreErrorToExternal` (Core's `tool_execution_not_found` survives). Scoping, redaction and the byte budget are Core's; Gateway never reshapes or caches the body. Documentation DTOs `ToolExecutionPreview/ToolResultPreview/ToolPreviewLine/ToolPreviewEntry` live in `externalDtoOpenApi.ts`; external snapshot and Desktop `schema.d.ts` regenerated together.

## 2026-10-10 Interface regression and public error contract

Gateway now preserves normalized lower snake case Core refusal codes without a per-code whitelist; legacy uppercase constants keep their documented mapping. Invalid/missing codes fall back by HTTP status (5xx `internal_error`, otherwise `invalid_request`). Only public category/retryable/actions/trace_id and narrow diagnostics are projected; arbitrary upstream extensions are not spread. Project availability errors retain recovery fields, and an unreadable project has `lifecycle_status: null` rather than an invented active state. Raw scope roster carries nullable workspace and per-row availability, so one bad registration does not erase ready rows.

All eight AgentPack route families forward ETag before projecting error responses, including failure ETags when Core actually supplies them. Scope/workspace nullable contracts use an explicit `anyOf` union; OpenAPI snapshots and Desktop generated types move together. Gateway owns neither storage selection nor host directory authority. APP-HOME-107 owns this cross-module regression; see `.tinadec_dev/reports/2026-10-10-interface-regression.zh-CN.md` and `.tinadec_dev/evidence/2026-10-10-interface-regression/`. Gateway final full suite103/103 (including caller cancellation) and targeted32/32 pass; TypeScript still reports20 pre-existing test mock assertions about Bun fetch.preconnect, with no product-source diagnostics. Real Core/GraphSeed/Electron evidence is recorded separately and is not inferred from mocked upstream app.handle tests. The isolated component run now passes400→explicit Retry201 with exactly two PUTs, diagnostics/recovery fields/trace, unchanged failing TOML bytes, no partial installation, renderer reload, Core restart inventory and unchanged nine real-user TOML hashes. Current Core returns no ETag on the observed400/412 refusals; never invent one. See `graphseed-real/VALIDATION.md`; production main/preload and full App styling/installer remain separate acceptance.

## 2026-10-10 Multi-folder workspace proxies

Workspace preview/read/conditional edit remain raw storage proxies. Project DTOs carry roots/primary/icon/color/content hash; If-Match, ETag, fixed scope and diagnostics are preserved. Core and external OpenAPI snapshots plus Desktop generated schema are updated together. Gateway owns neither root authorization nor a second configuration source. APP-HOME-107 and `.tinadec_dev/reports/2026-10-10-sidebar-workspaces.zh-CN.md` hold the shared evidence and boundaries.

## 2026-10-09 GraphSeedPack configuration diagnostics

The root-owned isolated acceptance additionally used real Core/Gateway and Electron43.3.0 latest component source: configuration_invalid400 diagnostics/trace reach the dialog, ordinary reconnect adds no preview/PUT, explicit retry yields201, and reload restores pack inventory. Exactly two install PUTs are recorded. Configurations are copied to owned temp; this is a component/HTTP acceptance, not a packaged App/installer or general database/product certification.

`errorMapper` preserves the explicit `configuration_*` refusal codes instead of rewriting validation failures to `conflict`. ProblemDetails keeps only the public diagnostic projection (`code/message/severity`, optional positive integer `line/column`) and string `trace_id`; arbitrary upstream extensions are not spread into responses. Both agent-pack preview and PUT are covered through real `app.handle` routes. OpenAPI documents diagnostics without Elysia numeric-string coercion, and the external snapshot/Desktop schema are regenerated together. Verification and initial intentional snapshot drift are retained in `.tinadec_dev/evidence/2026-10-09-graphseed-fix/`; mock upstream route tests do not establish Core/database correctness or real-user-root safety.

## 2026-10-09 Storage/configuration proxies

当前作用域与 TOML 代理见 `STORAGE.md`、`src/storageRoutes.ts`。业务 HTTP/SSE 保留 X-Tinadec-Storage-Id，Project/Session mapper 保留聚合来源 storage_id；CAS/清理/宿主写策略均由 Core 执行，Gateway 不写业务磁盘。X-Tinadec-Host-Control 仅不透明转发，token 不在 renderer 暴露。OpenAPI 新增 storage/config schemas 后同步再生 snapshot/schema。

scope-enabled Core所有业务API需要privatehost凭据，health/challenge为公开例外；Gateway不得从本身env为匿名loopback签发。JSON/raw/cursor SSE都必须保留请求已有hostheader，403 host_authorization_required需保留诊断code。Gateway自身host-challenge仅返回nonce/角色绑定HMAC，不发送key或业务facts；无key503，nonce限定单43字符base64url。OpenAPI全局私有security scheme与两个公开例外同步描述。

**Last Updated:** 2026-10-28
**Last Updated By:** Companion 契约代理：20 路径/31 操作、静态路由先注册、If-Match/Idempotency-Key 透传与 Companion* schemas。
**Last Verified Commit:** 607b7406（本轮五组代码提交）+ 文档工作树；Windows证据与未验收边界见 .tinadec_dev/reports/2026-10-10-interface-regression.zh-CN.md。
**Branch:** main

## 2026-10-08 Tools settings proxy

`src/toolsSettingsRoutes.ts` proxies `/api/v1/tools/settings/*`, `/tools/mcp/servers*` and `/tools/skills*` to Core, including relative package-file preview and governed Skill DELETE receipts. Preserve If-Match, ETag, HTTP 428/412 and ProblemDetails without a second configuration store or invented status. Projects scope resource visibility, Agents use persistent definition IDs. Market proposals expose shared/project scope, stable resource ID, package files and availability; API/schema snapshots and generated Desktop types move together. Verification lives in `.tinadec_dev/reports/2026-10-09-skills-management.zh-CN.md`.
GET capabilities and effective resource diagnostics are Core receipts, including host-unavailable and exact missing UUIDs. MCP/Skills create returns200; resource delete returns204. Shared Skills DELETE has an explicit revision guard; project removal remains governed file work.

## 2026-10-08 上游失败必须报 502

外部 issue #30 称 catch-all onError 不赋值 set.status 会让"暂存 201 后出错"的请求以 HTTP 201 + 错误体返回假成功。**在本仓依赖（elysia 1.4.29）上不成立**：`dist/compose.js:917` 的 `if(!set.status||set.status<300)set.status=error?.status||500` 已经把暂存的 2xx/3xx 钳成 500，4xx/5xx 才保留；实测三条路径（普通 Error、`s[429]`、附件路由暂存 201 后 `response.json()` 解析失败）全部 500。原先那行 `typeof set.status === 'number' ? set.status : 500` 只是**侥幸**等价于"只继承 4xx/5xx"，现已写成明示契约并注明 Elysia 版本行为。

真正修掉的是**裸 fetch 缺兜底**：`coreClient.proxySse` / `proxySseWithCursor` / `proxyStream`、`streaming.proxyStream`、`toolRuntimeClient.proxyToolRuntimeSse` / `proxyToolRuntimeStream` 此前直接返回 fetch 的 promise，上游不可达时异常逃逸进 catch-all，客户端收到 **500** 而非 **502**，`serviceDiscovery` 那类探针分不出"网关坏了"与"上游没起来"。新增 `src/upstreamFailure.ts` 统一构造 502；历史上它不走 `toProblemDetails`，因为当时 `normalizeCode` 会把未知 code 重写成 `conflict`。2026-10-10 规范错误码投影已经修正，此处仍保留独立上游失败构造与502语义。`config.requestTimeoutMs`（`TINADEC_GATEWAY_TIMEOUT_MS`）**仍是死配置**并在代码里标注：给所有上游 fetch 加 AbortSignal 必须放行 SSE/流式，那是行为变更不是缺陷修复，留作独立项。

CORS：`ALLOWED_ORIGINS` 里的 `'file://'` 是**死条目**（file:// 文档发出的 `Origin` 字面量是 `null`，与字符串全等和正则都不匹配），已删除；打包态桌面改用 `app://bundle` 标准 scheme 承载 dist，故放行 `app://bundle`。渲染层若再引入其它 origin，必须同步更新这里。证据：[修复报告](../.tinadec_dev/reports/2026-10-08-issue30-33-34-fixes.zh-CN.md)。

## 2026-10-08 输入框设置契约

Session投影含permission_mode、space_options、settings_revision；Create/PATCH/Interactions透传空间选项、明确恢复默认和expected_settings_revision，不存设置也不计算组合。PATCH与列表共用会话映射；外部OpenAPI显式记录请求字段，Desktop生成类型随改动重生成。Core负责创建和配置验证，Gateway不以不完整的body schema裁掉新字段。新增session/space/spec拒绝码进入白名单，避免降级成无意义conflict。实施报告：[命令面板](../.tinadec_dev/reports/2026-10-08-command-panel.zh-CN.md)。

## 2026-10-06 会话类型传输

Session mapper保留Core的view_mode（flat/space），旧响应默认flat；POST附加字段透明转发，Gateway不保存分类。Session外部schema与Desktop生成类型同步更新；创建/列表HTTP转发覆盖，全量78/78。报告：[会话隔离](../.tinadec_dev/reports/2026-10-06-session-view-isolation.zh-CN.md)。


## 2026-10-05 Gateway 长连接稳定性

`proxySse`/`proxyStream` 以前没有把入站 `request.signal` 传给 Core/Tool Runtime 的 `fetch`。浏览器关闭 run/event/log/attachment 流后，上游响应体继续持有，Windows Bun 1.3.14 的 abort/ReadableStream 原生缺陷会在长时间或大量中断后以 `Internal assertion failure` 退出。`coreClient.ts` 与 `streaming.ts` 现在接受并传递 `AbortSignal`；run SSE、events、日志和附件路由都传 `request.signal`，TinaChat/organization 透明代理也传递。回归实测：隔离 Core 模拟器中断 SSE 200 次，修复前上游关闭 0/200，修复后 200/200；1000 次 events 中断后 Gateway 仍存活；Gateway `bun test` **77/77**。真实 Core + 克隆已配置模型数据库链路：启动期 503→ready、项目/会话读取、真实 interaction 201、run 首帧、100 次 events 中断均完成。详见 `docs/gateway-stability-2026-10-05.zh-CN.md`。修复后每次预期取消仍可能打印 Bun `AbortError`，不要全局吞掉未知异常；Bun 原生缺陷仍需升级/版本门禁。

## 2026-10-05 模型参数薄代理

提供方写入/读取的 `model_parameters` 与 If-Match 原样透传；`invalid_model_parameters` 纳入 `errorMapper` 白名单，400 不得变成 conflict。未加入 Gateway 配置状态、参数合并或推理策略。新增双向透传用例；“运行时绑定路由存在”用例显式模拟上游，避免本机 Core 对虚构 agent 返回 404 而误报代理路由缺失。本轮 bun 全量 76/76；Desktop 生成客户端零漂移。Core 的 provider 动态 JSON 响应仍不含 OpenAPI 结构化字段 schema，字段由传输/HTTP/客户端测试覆盖。

## OVERVIEW
独立 Bun 包，薄代理 BFF/API 层。使用 Bun 运行时，拥有独立的 `bun.lock`、启动、测试和部署流程，脱离 Electron 与根 npm workspace。

Gateway 自身不执行文件、Git、Shell、PTY 或 MCP 操作，只负责：
- **鉴权**：云端模式支持 API Key / JWT / 租户上下文
- **配置代理**：Model/Agent Center 由 Desktop 组合版本化 Core 响应
- **协议转换**：HTTP/JSON、SSE、WebSocket、流式 HTTP
- **流式转发**：代理到 Core 和 Tool Runtime

## ARCHITECTURE

### STREAMING OUTPUT（2026-09-23）

Core run stream 新增 `answer.started/delta/failed` 可替换预览，会话事件新增 `model.output.*` 公开推理投影；网关不解析、不合并、不缓冲任何帧。`runtimeProxy.streaming.test.ts` 用尚未关闭的上游流断言首个 `answer.delta` 已能读取。HTTP 路径和 OpenAPI 字段形状不变；运行 `bun test` 会同时覆盖 `src/` 和 `tests/peers.test.ts`。


### 协议分层
| 协议 | 用途 | 实现位置 |
|------|------|----------|
| HTTP/JSON | 普通命令与查询 | `index.ts` 路由 + `coreClient.ts` / `toolRuntimeClient.ts` |
| SSE | 统一事件流 | `index.ts` SSE 路由 + `proxySse()` |
| WebSocket | 终端、调试、协作的路由桩 | `index.ts` `.ws()` 当前只有 Bun pub/sub，尚未连接上游；`websocket.ts` 代理辅助未接线 |
| 流式 HTTP | 大文件与日志 | `index.ts` 流式路由 + `streaming.ts` |

### 部署模式
| 模式 | 监听地址 | 认证 | 租户 | 反向代理 | 横向扩展 |
|------|----------|------|------|----------|----------|
| 本地（默认） | `127.0.0.1` | 无 | 无 | 无 | 单实例 |
| 云端 | `0.0.0.0` | API Key / JWT | 支持 | 信任 X-Forwarded-* | 无状态代理 |

### 连接拓扑
```
Desktop/Web ──HTTP/JSON/SSE/流式HTTP──> Gateway ──HTTP──> Core
                                                      Core ──stdio──> TinadecTools（本机子进程）
Gateway ──HTTP──> 独立 Tool Runtime（显式配置后的 health/manifest/tools 读代理）
Desktop ──IPC──> Electron terminalManager ──node-pty──> 用户 Shell
```

Gateway 是北向无状态门面。用户 Code 工具执行入口代理 Core `/api/v1/tools/{toolId}/execute`，治理写操作走 `/api/v1/user/tool-actions`；智能体执行走 Core 的 run-scoped 工具路径。Gateway 不计算参数哈希、不选择工具、不保存治理状态。WS 三个端点尚未连接上游（见下文“WS 代理现状”）。`/api/v1` 是当前唯一公开 HTTP API 前缀；没有 `/v2`、legacy 或兼容别名，破坏性变更直接更新 v1 并同步文档。

## WHERE TO LOOK
| Task | Location | Notes |
|------|----------|-------|
| 运行配置 | `src/config.ts` | 部署模式、端口、Core/Tool Runtime URL、认证、CORS |
| 服务器路由 | `src/index.ts` | Elysia app，CORS，认证中间件，`/api/v1/*`，WebSocket，流式 |
| Core 代理 | `src/coreClient.ts` | `coreUrl()`，JSON 代理，SSE 代理，流式代理 |
| TinaChat 代理 | `src/tinaChatRoutes.ts`, `src/contracts/tina-chat.openapi.json` | 17 路径/24 操作来自 Core 生成契约；包含 observer 管理员读取，保留 Cache-Control/正文/query/header/状态，不计算通信权限 |
| 组织 / 拓扑 / 证据 / 委托审批门代理 | `src/organizationRoutes.ts`, `src/contracts/organization.openapi.json` | 7 路径/8 操作来自 Core 生成契约（`/sessions/{sessionId}/organization*`、`/sessions/{sessionId}/topology`、`/sessions/{sessionId}/evidence`、`/approvals/{approvalId}/gates`）；`proxyRaw` 透传，Core 决定全部可见性与写规则 |
| Tool Runtime 代理 | `src/toolRuntimeClient.ts` | `toolRuntimeUrl()`，JSON 代理，SSE 代理，流式代理 |
| 认证中间件 | `src/auth.ts` | API Key / JWT HS256 验签（WebCrypto），租户上下文，反向代理头 |
| 请求上下文 | `src/headers.ts`, `src/auth.ts` | 只处理请求 id、认证和租户头；授权事实由 Core 或 Tool Provider 产生 |
| WebSocket 路由桩 | `src/index.ts`, `src/websocket.ts` | 路由表与目标 URL 构建存在，当前端点只做本地 pub/sub；辅助代理未被调用 |
| 流式 HTTP 代理 | `src/streaming.ts` | 大文件/日志流式透传 |
| Model/Agent 配置代理 | `src/index.ts` | 版本化 provider/route/Agent/Mode/Prompt/default 路径；旧 overview 路由已删除，`PUT /api/v1/agents/:id/runtime-binding` 仍是当前代理（`src/index.ts:1523` → Core `AspNetCore/Endpoints/AgentConfigurationEndpoints.cs:21`）。 |
| Agent Pack 代理 | `src/index.ts`, `src/runtimeProxy.test.ts`, `tests/__snapshots__/openapi.external.json` | 四条显式薄代理；保留 ETag、`If-Match`、`Idempotency-Key` 和 Core ProblemDetails code。 |
| Code tools 传输 | `src/index.ts`, `src/coreClient.ts` | Desktop 目录与工具读执行代理 Core；治理写操作代理 Core 的 user/tool-actions，Core 调用 Tool Provider |
| MCP 读代理 | `src/index.ts` | 只有 Core 实现的两条 GET；`source` 字段逐字透传，网关不判断"连不连得上"（历史上这里还有 5 条 Core 从不存在的路由，见 `DELETED FILES`） |
| 市场读代理 | `src/index.ts`, `src/marketProxy.test.ts` | 六条 `/api/v1/market/*`（sources GET/POST/PATCH/DELETE、refresh、catalog 两条）纯透传，五类信封带 `detail.responses` 类型。**目录查询参数名按 Core 的拼写转发**（`q`/`source_id`/`limit`/`offset`）：这里曾发 `query` 与 `sourceId`，Core 从来没读过这两个名字，所以搜索框在真机上什么都不会筛而每个 mock 过测试的调用方都是绿的 |
| 测试 | `src/coreClient.test.ts`, `src/modelAgentCenter.test.ts`, `src/runtimeProxy.test.ts` | Bun test |

## CONVENTIONS

### 包管理
- 使用 **Bun** 作为运行时和包管理器，拥有独立的 `bun.lock`
- 从根 npm workspace 移除，不再通过 `npm -w` 调用
- TypeScript 使用 `bundler` 模块解析，`@types/bun` 类型
- `"type": "module"` ESM

### 环境变量
| 变量 | 默认值 | 说明 |
|------|--------|------|
| `TINADEC_GATEWAY_MODE` | `local` | 部署模式：`local` 或 `cloud` |
| `TINADEC_GATEWAY_PORT` | `48730` | 监听端口 |
| `TINADEC_CORE_URL` | `http://127.0.0.1:48731` | Core 服务 URL |
| `TINADEC_TOOL_RUNTIME_URL` | 空字符串（未配置） | 外部 Tool Runtime 转发地址需显式配置；未配置时 health/tools 读路由回落 Core，manifest 返回 501（`src/config.ts`、`src/index.ts`）。本机工具宿主由 Core 按 `TinadecTools:ExecutablePath` 自动探测（content root → `TinadecTools/bin/{Debug\|Release}/net10.0/`）拉起的子进程承载，没有固定 HTTP 端口 |
| `TINADEC_GATEWAY_AUTH_REQUIRED` | `true`（云端） | 是否必须认证 |
| `TINADEC_GATEWAY_JWT_SECRET` | — | JWT 验证密钥 |
| `TINADEC_GATEWAY_API_KEY` | — | API Key |
| `TINADEC_GATEWAY_CORS_ORIGINS` | — | 额外 CORS 来源（逗号分隔） |
| `TINADEC_GATEWAY_TIMEOUT_MS` | `120000` | 请求超时 |
| `TINADEC_GATEWAY_PERF_SAMPLE` | `0` | 按请求耗时日志的采样率；`0` = 只出 `Server-Timing` 响应头、不写日志，`1` = 全采。越界与非有限值会被钳到 `[0,1]` |

### Gateway 薄代理原则
- Gateway 不存储任何业务状态
- Gateway 不执行文件、Git、Shell、PTY 或 MCP 操作
- Gateway 只代理请求，不实现业务逻辑
- Gateway 不产出界面文案：自己的报错只给 `code`（措辞在 `apps/desktop/src/locales` 的 `errors.code.*`）；转发时不改写 Core 的 code、原因码和事实字段（`reason_code`、`*_data` 等）
- 当前 v1 工具执行请求代理到 Core，由 Core 调用 Tool Provider（本机为 TinadecTools 子进程）
- MCP 连接管理由 Tool Provider 负责

### 全双工运行期代理
- **组织与委托审批门（2026-09-29）**：`registerOrganizationRoutes` 按 `src/contracts/organization.openapi.json` 逐条挂载并 `proxyRaw` 透传（与 TinaChat 同形）。契约由 `scripts/sync-organization-contract.mjs` 从 Core 快照投影（`bun run generate:organization-contract` / `check:organization-contract`），包含组织、拓扑、证据检索（`GET …/evidence`）与 `GET /api/v1/approvals/{approvalId}/gates`；自有 schema 前缀 `Organization*`/`SessionTopology*`/`ApprovalGate*`/`Evidence*` 原名保留，其余加 `Organization` 前缀。**不要在 index.ts 里再手写这些路径**：Elysia 先注册者生效，曾有一套手写重复路由把 `GET …/organization` 的查询串吞掉，已删；`src/organizationRoutes.test.ts` 按契约逐条校验路径、查询串、正文与 Core 拒绝码透传，并钉住 7/8。
- **TinaChat（2026-09-18）**：`registerTinaChatRoutes` 挂载 `/api/v1/tina-chat`，参与现有认证与转发头路径，使用 `proxyRaw` 保留 Core JSON/ProblemDetails/204/ETag。OpenAPI `detail` 只用于文档，不新增响应裁剪或本地业务验证。`scripts/sync-tina-chat-contract.mjs` 从 Core snapshot 提取相应路径及递归 schema，生成投影随 Gateway 提交以支持独立构建；`bun run generate:tina-chat-contract` 生成、`bun run check:tina-chat-contract` 验证漂移，外部快照后在根目录执行 `npm run generate:client -w @tinadec/desktop`。普通 session interaction 也可能返回 TinaChat 隔离拒绝；通用 `errorMapper` 必须保留公开 `tina_chat_input_locked`，不能降级为 `conflict`。TinaChat 自身没有群消息 SSE/WS 推送，收件箱为游标拉取；执行输出复用 Core run stream。智能体侧的唤醒与结果回群发生在 Core（`tina_chat_wakes` + Core 调度循环），不经过 Gateway，Gateway 不排空、不定时、不持任何通信状态。`src/tinaChatRoutes.test.ts` 现按契约枚举每一条操作逐条验证透传，并把路径数与操作数钉成 17/24——投影缩水会直接失败，不再只检查下限。
- **市场读面（2026-09-23，#36 / M1）**：`/api/v1/market/*` 从"代理到 Core 桩"变成代理到真实现
  （Core 侧记录见 `TinadecCore/AGENTS.md` 的 THE MARKET PANEL WAS POINTING AT A SURFACE THAT WAS NEVER BUILT 段）。
  网关只做三件事：改路径参数名（`{sourceId}`/`{catalogId}`）、按 Core 的拼写转发查询串、把六个 200 钉上类型。
  **本批顺手修掉一条自己的缺陷**：catalog 代理曾把 `query` 与 `sourceId` 发给 Core，而 Core 读的是
  `q` 与 `source_id`——两个名字都不报错，都只是没人读，所以搜索与按源筛选穿过网关时静默失效。
  现在 `marketProxy.test.ts` 断转发串里必须出现 `q=`/`source_id=`，并**断 `query=` 与 `sourceId` 不出现**。
  `errorMapper` 的 `ALLOWED_CODES` 补六个市场码（`market_source_not_found`/`market_entry_not_found`/
  `market_source_exists`/`market_source_disabled`/`unsupported_market_source_kind`/`invalid_market_source`）：
  漏在白名单外会被压成 `conflict`，把"这个 kind 没有 adapter"说成"稍后重试"。
  `DELETE /market/sources/{id}` 成功回 204 无体，因此它是六条里唯一没有响应 schema 的一条。
  契约：`tests/__snapshots__/openapi.external.json` 已再生成；`apps/desktop/src/generated/schema.d.ts` 同一提交内重生成。
- **市场安装面（2026-09-23，#37 / M2）**：同一批里 `/api/v1/market/*` 长出四条**写**路由——
  `POST catalog/{catalogId}/install-preview`、`POST installations/{installationId}/uninstall-preview`、
  `POST install-proposals/{proposalId}/apply`、`GET installations`。网关仍然只做透传：改路径参数名、贴类型、保留状态码与机器码，
  **不在网关侧生成或修改提案**（提案的字节由 Core 冻结，任何在这里重写 payload 的写法都会让"批准的就是落盘的"这句话失效）。
  `ALLOWED_CODES` 同批补上安装族的码（`market_install_not_expressible`/`market_install_target_unresolved`/
  `market_install_proposal_stale`/`market_install_proposal_not_found`/`market_installation_not_found`/
  `market_install_project_not_found`/`market_source_in_use`）——白名单外会被压成 `conflict`，
  而 **412 `..._proposal_stale` 被压成就错了**：客户端唯一的正确后续动作是"重新预览"，说成"稍后重试同一请求"是把用户引回同一次失败。
  新增两例断言这件事（`marketProxy.test.ts`：412 保码、409 带原因原文穿过），并把"契约里 market 路径集合"从五条深比较扩成九条——
  该用例刻意用深等于而不是下限，因为 M1 之前的教训正是契约里活着五条 Core 从不实现的幽灵路由。
  仍**没有**代理的路由：`/api/v1/extensions/*` 七条（Core 那侧一直回 501，M2 之后桌面也不再打它们；技能安装属 M3）。
- **终端会话路由 (2026-08-31)**：`GET /api/v1/terminals`、`POST /api/v1/terminals/:terminalSessionId/stdin`、`POST /api/v1/terminals/:terminalSessionId/kill` 是 Core 的纯透传（Tags: Terminal）。终端实时输出走既有 `GET /api/v1/runs/:runId/stream` SSE 代理，不需要单独的 WS 通道；`/ws/terminal` 无效桩仍未启用。openapi.external.json 快照已随新路由再生成（快照测试已修复为「先写后断言」，漂移会重新生成文件并由 `git diff --exit-code` 把关）。
- `POST /api/v1/sessions/{sessionId}/invoke-stream` **已退役**（`src/index.ts:540` 起不再注册，返回 404）；当前入口是 `POST /api/v1/sessions/{sessionId}/interactions`（`interactionsMapper` 只做薄枚举校验），运行输出经 `GET /api/v1/runs/{runId}/stream` 读取。
- `POST /api/v1/sessions/{sessionId}/interactions` 同样原样透传；`interactionsMapper` 只做薄枚举校验（`dispatch_mode`、可选 `agent_mode` = plan|spec|ask|vibe|auto|agent），解析与持久化属于 Core；硬插入的 `interrupt`（布尔，仅 insert，2026-09-30）同样只声明、原样转发，校验在 Core。环境登记 `/api/v1/environments`（GET/POST，`/{environmentId}` PATCH，2026-09-30）并入组织契约投影（`sync-organization-contract.mjs` 路径正则与 `Environment*` schema 前缀；`organizationRoutes.ts` 现在也注册 PATCH），原样透传。`sessionMapper` 必须保留 Core 拥有的会话绑定字段：`mode_version_id`、`meeting_model_override`（结构化 `{provider_instance_id, model}`，Desktop 依赖它们感知当前模式；旧自由文本模型字段与分散 provider 字段已于 2026-08-27 重构删除）。
- **自由对话与会话迁移 (2026-09-10)**：Core 支持无 `project_id` 的自由对话会话（合成 manifest 只含 Core 自有 `create_workspace` 虚拟工具）；`POST /api/v1/sessions/:sessionId/migrate` 是对应的薄代理（`target_project_id` 或 `project_name`+`project_path`，Core 端 find-or-create 项目并原子迁移会话），openapi.external.json 快照与 Desktop generated client 已同步再生成。
- **自由对话契约细节（修复 2026-09-10）**：`POST /api/v1/sessions` 的 body schema 是 `project_id: t.Optional(t.String())` —— 曾为必填 `t.String()`，无项目的自由对话请求会在到达 Core 前被网关 400 拒绝；客户端省略该键而不是发送 `null`。`sessionMapper` 对无项目会话返回 `project_id: null`（**不再**强转 `''`：空串能满足真值判断，却会让 `=== projectId` 之类的严格比较失配，Desktop 曾因此重复建会话）；对应地 `externalDtoOpenApi.ts` 的 `Session.project_id` 声明为 `nullable: true`，openapi.external.json 与 `apps/desktop/src/generated/schema.d.ts` 均已重生成。`composerModeProxy.test.ts` 钉住无项目返回 `null` 的映射。
- `GET /api/v1/agent-modes?application_mode=` 直接读取 Core 的可用模式；`im`/`hub` 是当前内置别名，解析属于 Core。旧 `GET /api/v1/application-modes` TOML 投影与 `PUT /api/v1/agents/:agentId/mode` 代理已删除（2026-08-27 模型与智能体控制面重构）。
- Run 控制与运行期投影均为纯 Core 代理：`POST /api/v1/runs/{runId}/control`、`GET /api/v1/runs/{runId}/orchestration`、`GET /api/v1/runs/{runId}/agent-lineage`、`GET /api/v1/sessions/{sessionId}/context-versions`。
- `GET /api/v1/model-providers/cli/discover` 与 `POST /api/v1/model-providers/cli/connect` 为纯 Core 代理（CLI 运行时发现与连接，见 Core `ControlPlaneService`）。
- `POST /api/v1/model-providers/:providerInstanceId/models/refresh` 为纯 Core 代理（模型发现，canonical 路径；Core 从 provider 配置读取 base_url/api_key 拉取远端 `/models`，OpenAI 兼容走 Bearer、Anthropic 走 x-api-key）。
- `GET /api/v1/health` 降级契约（2026-08-28 服务自发现）：Core 网络不可达（`CORE_UNREACHABLE`）时返回 503 + `{ gateway: 'ok', core_status: 'unreachable', mode, core_url, tool_runtime_url }`（Gateway 自身健康、上游离线），Desktop 主进程据此把"可达但 Core 离线"的 Gateway 列入发现清单；Core 正常时返回 200 并携带 `core_status: 'ready'`，其余错误仍走 ProblemDetails 映射。
- `GET /api/v1/agent-packs`、`GET /api/v1/agent-packs/:packId`、`POST /api/v1/agent-packs/install-preview`、`PUT /api/v1/agent-packs/:packId` 是纯 Core 代理。Gateway 不解析 manifest、不重算 hash、不保存 preview/receipt；PUT 必须透传 `If-Match` 与 `Idempotency-Key`，读/preview/apply 必须保留 ETag。
- 记忆和智能体候选的读取、晋升与拒绝同样直接代理 Core：`/api/v1/memory-candidates` 与 `/api/v1/agent-candidates`。Gateway 不审核候选、不生成 profile，也不修改记忆状态。
- `src/index.ts` 导出未监听的 `app` 供 `runtimeProxy.test.ts` 验证代理契约；仅直接作为 Bun 入口运行时才监听端口。

### 工具传输与治理边界
1. Core 是 agent/run 工具治理、权限状态、动作审批、会话归属和审计的权威；Gateway 不信任或解释客户端 `approved`、`source`、参数哈希或工具风险字段。
2. `/api/v1/runs/{runId}/tools/{toolId}/execute` 是智能体的 Core-owned 工具执行路径，Core 负责冻结配置、PDP、租约、ActionApproval 和 Tool Provider 调用。
3. `/api/v1/code/tools/{toolId}/execute` 与 `/api/v1/tool-runtime/tools/{toolId}/execute` 是 Desktop 用户工具的当前 v1 传输入口，均代理 Core `/api/v1/tools/{toolId}/execute`；治理写操作使用 `/api/v1/user/tool-actions`。Gateway 原样转发请求、状态码和响应，不在本地审批或过滤。
4. Tool Runtime/Tool Provider 必须继续执行自己的沙箱与协议校验；需要 Core 治理事实的用户动作应由 Core 提供对应的直接工具 API，Gateway 不得自行补做一套授权状态机。

### Code Tool 规格
- `/api/v1/code/tools` 是 Core `/api/v1/tools` 的薄代理；目录由 Core/当前 Tool Provider 生成，Gateway 不维护风险、审批或工具状态事实。
- Gateway 不再包含本地 `codeTools.ts` catalog 或 `approval.ts` 风险/审批辅助；路由层只代理实时清单和执行传输。
- `/api/v1/code/tools/:toolId/execute` 与 `/api/v1/tool-runtime/tools/:toolId/execute` 均代理 Core `/api/v1/tools/:toolId/execute`，不受独立 Tool Runtime URL 配置影响；治理写操作走 Core user/tool-actions，工具请求不得在 Gateway 形成授权事实。
- 这两组入口不是兼容路由：它们是 Desktop/用户显式使用工具的当前传输面。Gateway 必须保留请求体、Tool Provider 状态码、响应体和必要响应头；不要把 provider 错误转换成 Core ProblemDetails，也不要把用户请求改写成 run-scoped agent 调用。
- 智能体执行必须使用 `/api/v1/runs/{runId}/tools/{toolId}/execute`，不要从用户直操作入口绕过 Core。

### User Tool Actions and Governance
- `/api/v1/user/tool-actions`（list/create/detail/resume/snapshot-override）是 Core-owned durable action state 的无状态北向代理；Gateway 不生成 nonce、参数哈希、审批决定、租约或 PDP 结果。
- `/api/v1/governance/permission-requests` 及其 detail/decision、grant/delegation/lease 控制路由全部直接代理 Core；Gateway 不持有治理状态或内部 nonce。

### 外部 DTO 文档面 (2026-08-29)
- `src/externalDtoOpenApi.ts` 为 generated client 消费面（health/projects/sessions/messages/runs/orchestration/task-nodes/supervision-findings/context-versions）提供响应 schema：以 `detail.responses` + swagger `components.schemas` 注册，**不装** Elysia `response:` 运行时校验——Gateway 保持透传，runtimeProxy 测试的 proxied mock 依赖这一点。给新路由补响应 schema 时沿用同一模式，不要用会触发运行时校验的 `response:` 键。
- `apps/desktop/src/generated/client.ts` 的响应 DTO 是这些组件的 type 别名（`Schemas['Project']` 等）；`AgentPackEnvelopeDto` 保持请求侧宽松手写（App 用打包 manifest 字面量构造）。改外部 DTO 形状时：先改 mapper → 补/改 `externalDtoOpenApi.ts` → `bun test` 重写快照 → `npm run generate:client` → 同一提交入库。

### 会话附件代理（2026-09-21）
- `GET /api/v1/files/:sessionId/*` **已删除**：它代理到 Core 里从未存在过的路径，所以每个请求都是 Core 回来的 404，而在这个文件里看起来像一个能用的功能。取而代之的是五条 `attachments` 路由（上传 / 列表 / 元数据 / 取字节 / 丢弃），Core 侧真身见 `TinadecCore/AspNetCore/Endpoints/AttachmentEndpoints.cs`。
- **上传不缓冲、不改码**：`body: request.body` 直接把字节流转给 Core（`proxyStream` 的 `duplex:'half'`）。一旦 Gateway 先 `arrayBuffer()` 缓冲，Core 那个 per-request 32 MiB 上限就变成"先收完再说"，上限的意义没了。文件名与 media type 走 query 参数，不是 multipart：代理要解开的编码越多，与客户端悄悄不一致的地方越多。
- **安全判定必须穿过代理**：`setStreamHeaders` 只复制 `content-type`，所以下载路由**另外**转发了 `content-disposition`。Core 判定"这类字节不能内联（html/svg 能带脚本，而它们从渲染器信任的同一 origin 发出）"，如果这一句在代理里被丢掉，边界就只存在于源码里而不在客户端实际走的路上。别把它删掉当噪音。
- 新 DTO `MessageAttachment` / `MessageAttachmentList` 按 `### 外部 DTO 文档面` 那一条的既有流程入库；`apps/desktop` 侧 `MessageAttachmentDto` 是 `Schemas['MessageAttachment']` 别名，不再手写第二份。
- **绑定与上下文注入已接上**（2026-09-21，阶段 2g）：`/interactions` 现在接受 `attachment_ids`，网关只转发不校验——数组/uuid/每条消息上限 8 个/`dispatch_mode: insert` 拒收，这些判定属于 Core，一个替 Core 重判形状的代理只会漂移，并把"用户读得懂的 400"换成"静默少带一个文件"。外部契约新增 `MessageAttachmentSummary`（Core 嵌在消息里的那份窄投影，刻意没有 `session_id`/`message_id`：父行已经带了，重复就是把同一件事变成两处可说不一致的）并挂到 `Message.attachments`；`openapi.external.json` 由 `bun test` 重生成（+46/-1），`src/openapi.snapshot.test.ts` 钉住嵌套键集与"任何一层都不出现 `content_reference`"。仍未做：模型侧读取非文本附件（`read_attachment`）。`.qoder/repowiki/**` 里关于旧 files 路由的描述是自动生成的文档，未随本次删除更新。

### Model/Agent Center
- 旧 `GET /api/v1/model-center/overview`、`GET /api/v1/agent-center/overview` 与 model-center refresh alias 已删除并返回 404；`PUT /api/v1/agents/:id/runtime-binding` 是**当前有效**代理（`src/index.ts:1523`），不是 404 幽灵路由；模型发现的 canonical 转发路由是 `POST /api/v1/model-providers/:providerInstanceId/models/refresh`（Desktop `api.refreshProviderModels` 调用，快照 `tests/__snapshots__/openapi.external.json` 由 `bun test` 再生成）。
- Desktop 通过 Gateway 的版本化 provider/route/agent/mode/prompt/default/pack 路径自行组合视图；Gateway 不持久化或推导第二真相源。
- 任何仍保留的 BFF/代理响应都必须递归剥离 API Key 和其他密钥字段。

### JWT 认证（云端模式）
- `authenticate()` 是 **async**，`index.ts` 的 `onRequest` 中间件必须 `await` 它
- 使用 Bun 原生 WebCrypto 做 HMAC-SHA256 验签，**不引入 JWT 库依赖**
- 强制 `alg === 'HS256'`；`alg: none` 与其他算法一律拒绝（算法混淆防护）
- **Fail-closed**：云端模式下未配置 `jwtSecret` 时，Bearer token 一律拒绝，
  绝不退化为「仅解码不验签」。这条是安全边界，不要为了开发便利放宽
- base64url 解码必须补齐 padding，并用 `Uint8Array` + `TextDecoder` 而非裸 `atob`
- 本地模式（`authConfig === undefined`）完全跳过认证，不得因云端逻辑变更而回归
- 不加 JWKS、密钥轮换、token 缓存：Gateway 是无状态薄代理

### WS 代理现状（已知缺陷）
`index.ts` 的三个 WS 路由（`/ws/terminal`、`/ws/debug`、`/ws/collaboration`）目前都是无效桩：
它们订阅 Bun pub/sub topic 却从不连接目标服务。`websocket.ts` 的 `createWsProxyHandlers`
实现了真正的双向代理但无人调用。启用任何 WS 功能前必须先修这里。

## DELETED FILES
以下文件已删除，功能已迁移：
- `src/toolLayerBridge.ts` — TinadecTools 进程管理（迁移到 Tool Runtime）
- `src/debugProxy.ts` — 调试代理（合并到 `coreClient.ts` 和 `websocket.ts`）
- `src/mcp/McpConnectionManager.ts` — MCP 连接管理（迁移到 Tool Runtime）
- `src/mcp/McpClient.ts` — MCP 客户端（迁移到 Tool Runtime）
- `src/mcp/mcpRoutes.ts`（2026-09-22）— 曾经代理 `connect`/`disconnect`/`status`/`tools/{toolName}/call` 四条 **Core 从未注册**的路由，所以这四面只能 404；其中 `tools/{toolName}/call` 若真通了就是一条绕过审批门直达 MCP 工具的口子。表格旧行写的"纯代理到 Tool Runtime"也是错的：它代理的是 Core。改由 `src/mcpProxy.test.ts` 钉住"契约里只剩两条读路由 + 幻影不再被代理"。

## ANTI-PATTERNS
- 不要在 Gateway 中添加持久状态
- 不要让 Code tool 执行绕过 Core 审批语义
- 不要在 Gateway 中直接执行文件、Git、Shell、PTY 或 MCP 操作
- 不要在 Gateway 中管理 MCP 连接生命周期
- 不要绕过 Core 合约转发 `/api/v1/*` 形状
- 不要移除本地开发/Electron 允许的 CORS 来源

## COMMANDS
```bash
# 开发
cd TinadecGateway && bun run dev

# 构建
cd TinadecGateway && bun run build

# 测试
cd TinadecGateway && bun test

# 单个测试文件
cd TinadecGateway && bun test src/coreClient.test.ts
```
