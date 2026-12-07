# TinadecOffice 测试整理与场景基线

这份文档把测试的判断依据从“当前代码长什么样”移到“用户完成了什么事情”。它和现有测试并行使用，逐步替换只保护文件名、源码字符串或私有调用顺序的测试。

## 四类测试

| 类别 | 入口 | 可以断言 | 不应断言 |
| --- | --- | --- | --- |
| 规则（unit） | 纯函数、状态机、解析器 | 给定输入的稳定规则、边界和错误分类 | Vue 文件结构、私有 Map、调用次数 |
| 契约（contract） | HTTP/SSE/WebSocket 公共边界 | 方法、路径、查询、公开头、状态、ProblemDetails、事件帧 | 某个控制器或 composable 必须被调用 |
| 集成（integration） | 临时 Core、Gateway、Tools、数据库、工作区 | 多进程之间的真实请求、持久化和流生命周期 | 用 mock 代替正在验证的那一跳 |
| 场景（scenario） | 用户入口或公开客户端入口 | 一条用户旅程的最终状态和关键跨边界事实 | 组件文件名、源码字符串、内部实现顺序 |

单元测试可以随着模块移动而调整；契约和场景测试是重构的保护网。实现替换不应使场景测试失效，用户可观察行为或公开协议改变必须使它失败。

## 已完成的第一批清理

- `apps/desktop/src/components/ComposerBar.test.ts` 不再解析 `ComposerBar.vue` 和 `styles.css` 的源码，保留挂载后的 Hero Composer 行为。
- Board 和 Spatial 测试不再读取组件源码检查 CSS、删除文件或 `.agent/` 字符串。
- `notificationUnification.test.ts` 不再扫描 `App.vue`、`NotificationIslandHost.vue` 或检查旧组件文件是否存在，保留通知、恢复和卸载行为。
- Board 规则（排序、过滤、分组、泳道）移到独立的 `apps/desktop/src/lib/projectBoardRules.test.ts`，避免和页面集成场景混在一个大文件中。
- Gateway Agent Pack 代理测试移到 `TinadecGateway/src/runtimeProxy.agentPacks.test.ts`；主 runtime 测试只保留运行时、工具和治理代理场景。
- UIE 布局历史数据迁移测试移到 `apps/TinadecUI/src/engine/repair.migrations.test.ts` 和 `spatialDocument.migrations.test.ts`；当前布局修复规则留在 `repair.test.ts` / `spatialDocument.test.ts`。
- Gateway Peer 测试按 TLS/帧传输、策略、透明代理、Relay、DevServer 隧道拆开；临时 Core 和 Relay 只在 `*Harness.ts` 中定义。
- Gateway Board 路由拆成 `projectBoardContracts.test.ts`、`projectBoardScenarios.test.ts` 和 `projectBoardOpenApi.test.ts`，分别保护公开传输、Phase 3 用户路径和 OpenAPI 漂移。
- Gateway runtime 代理按 session/stream/workspace/governance/tools/approval/memory/tool-execution 分组；Desktop Board、Trajectory 也按场景职责拆分，fixture 单独复用。
- 删除提交进仓库的历史测试输出文件；测试输出不再作为源码证据保存。
- Gateway 的测试脚本现在同时发现 `src/` 和 `tests/peers/`，Peer 协议、策略和场景测试不会因为目录不在脚本参数里而被静默跳过。
- 新增 `bun run e2e:client` 黑盒入口：测试自启临时 Core、Gateway 和本地确定性模型 fixture，只通过 Gateway 公开端口访问；同一场景分别运行直接 HTTP 客户端和生成契约客户端适配器。

## 当前测试地图

这些是第一批需要继续治理的候选。它们不是自动删除清单，修改前要确认对应公开行为仍有场景覆盖。

| 候选 | 当前问题 | 处理方式 |
| --- | --- | --- |
| `apps/desktop/src/api.test.ts` | DTO、旧字段和事件兼容断言集中在一个大文件，部分测试只验证对象透传 | 保留公开 DTO/事件契约；把过时兼容字段迁到 `contract` 子文件 |
| `apps/desktop/src/lib/endpointScope.test.ts` | 纯路径规则与 Peer 用户旅程混在一起 | 保留规则测试；新增场景测试验证发送、SSE、写操作使用同一 endpoint |
| `apps/desktop/src/lib/runStream.test.ts` | 主要是假的 `fetch` 和流解析 | 保留帧解析规则；增加真实 HTTP/SSE 集成夹具 |
| `apps/desktop/src/components/board/__tests__/projectBoard*.test.ts` | 页面、路由、Board 数据和 UIE 场景曾集中在一个大文件 | 已按 Board 数据、导航、任务抽屉、UIE、Detached 和恢复场景拆分 |
| `apps/desktop/src/lib/trajectory*.test.ts` | Trajectory 规则、诊断、组件和评测面板曾集中在一个大文件 | 已按上下文/轨迹规则、诊断报告、组件和评测面板拆分 |
| `TinadecGateway/src/projectBoard*.test.ts` | 多个路径族集中在一份 mock 代理文件 | 已分离 REST/SSE 契约、Phase 3 场景和 OpenAPI 漂移 |
| `TinadecGateway/tests/peers/*` | Peer 传输测试很大，协议、策略和端到端转发混在一起 | 已分成 TLS/帧、策略、透明代理、Relay、DevServer 隧道职责 |
| `apps/desktop/src/composables/useAgentActivity.test.ts` | 事件过滤、刷新调度和渲染数据混在一起 | 把事件归属做规则测试，把“运行中收到事件后界面更新”做场景测试 |

## 用户场景基线

以下场景是产品完成度的判断依据。每个场景最终应有至少一条真实集成或场景测试；mock 测试只能补充定位能力。

| 编号 | 用户旅程 | 关键事实 | 当前状态 |
| --- | --- | --- | --- |
| S1 | 本地冷启动并发送消息 | 宿主身份通过；创建会话；interaction 落 Core；run SSE 收到 delta 和 done，或公开返回 awaiting_user 并保留用户决策事实 | 已有 client-port admission 场景；完整最终答案仍需治理决策场景 |
| S2 | 选择 Peer 工作区并发送消息 | interaction、run SSE、重命名/归档都属于同一 Peer；本机不收到业务请求 | 有端点规则测试，缺完整场景 |
| S3 | 发送后立即切回本机 | 已开始的 Peer run 不漂移；切换只影响后续请求 | 缺场景 |
| S4 | Peer 空间协作 | WebSocket、操作提交、快照、评论都到 Worker | 有拆开的客户端/策略测试，缺完整场景 |
| S5 | Peer 远端终端 | 终端 WebSocket 走 Peer 隧道；输入、输出、关闭闭环 | 有隧道协议测试，缺桌面旅程 |
| S6 | Gateway/Core 短暂断线恢复 | 读流安全重连；写请求不自动重放；界面状态可恢复 | 分散在连接和流单测 |
| S7 | 模型未配置 | readiness 的模型原因显示为模型配置问题，不伪装成网络断线 | 有 readiness/通知单测，缺真实启动场景 |
| S8 | Web 登录后使用同源 Gateway | 登录、普通读写、SSE、WebSocket 都使用同源和正确 Cookie | 有 WebAuth/Gateway mock 测试 |
| S9 | 高风险工具审批 | 工具执行停在审批门；批准后只执行一次；结果和审计可见 | Core 有较多集成测试，缺桌面旅程 |
| S10 | 附件发送 | 上传、消息绑定、模型送达状态和失败提示一致 | 有附件模块测试，缺真实 Core/Gateway/模型链路 |

## 场景测试的稳定边界

场景夹具应提供用户语义，而不是暴露当前模块结构。例如：

```ts
await scenario.user.selectPeerWorkspace('worker-1', workspace)
await scenario.user.sendMessage('检查这个项目')
await scenario.expect.peer.receivedInteraction()
await scenario.expect.peer.receivedRunStream(['delta', 'done'])
await scenario.expect.local.receivedNoBusinessRequest()
await scenario.expect.screen.answerContains('检查结果')
```

夹具内部可以从 `HomeController` 换成新的客户端，也可以把 Gateway 替换成真实进程；场景接口不随文件重构改变。场景必须记录每一跳的公开事实：目标 endpoint、storage scope、请求方法和路径、SSE/WebSocket 帧、最终业务状态。

## 测试变更规则

测试失败时先判断原因：

1. 只是实现移动或模块拆分：调整规则测试夹具，保留契约和场景测试。
2. 公开 HTTP/SSE/WebSocket 契约改变：更新契约、场景和文档，并说明迁移原因。
3. 用户行为改变：先修改场景描述，再修改场景断言；不能只改 mock 的预期。
4. 发现测试只扫描源码、文件名、CSS 字符串或私有调用次数：删除或改成公开行为断言。
5. 新功能没有对应用户旅程：先补场景条目，再决定需要哪些单元和契约测试。

测试数量和覆盖率不能单独证明功能完成。没有真实链路、真实持久化或真实流生命周期的部分必须明确标为未验收。`e2e:client` 当前覆盖临时 Core/Gateway/model fixture、真实 storage scope、host-control、workspace/session、interaction receipt、run 状态和双客户端入口；Peer、审批继续、附件和断线恢复仍按场景逐步接入。
