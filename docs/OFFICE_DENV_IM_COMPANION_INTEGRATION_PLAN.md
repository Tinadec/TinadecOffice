# TinadecOffice ↔ Denv 统一网络 / 外部 IM / 伙伴全面打通计划

> 状态：权威执行规范（紧接 `TinadecDenv` 全 Go 与轻 Web 重构之后执行）
> 适用仓库：`TinadecOffice`（与 `TinadecDenv` / `TinadecDenv-Official` 联调）
> 技术边界：`TinadecOffice` 按需保留 `.NET 11`（`TinadecCore` / `TinadecCore.ExternalIm`）、TypeScript（`TinadecGateway` / `apps/desktop` / `apps/web`）与 Go（`apps/mobile` MyGo）；与 `TinadecDenv` 严格通过标准 HTTP / WebSocket / Relay v2 协议解耦互通，零源码级耦合。

---

## 1. 现状审计结论（已核实的真实缺口）

基于 `TinadecOffice@8e818588`（`v0.6.8`）的逐文件调用链审计，现有实现分为「已接通」与「仅写库/单测、差最后一公里主链路接线」两类：

| 链路 | 当前状态 | 真实缺口 |
| --- | --- | --- |
| Denv 伙伴/频道桥接（`denvBridgeRoutes` + `CompanionDenvBridgePanel`） | ✅ 主链路已接通 | 需与重构后的 `TinadecDenv` 新版 `client_kind`/协议与线上端点做端到端回归联调 |
| 8 平台外部 IM Bot 入站（`TinadecCore.ExternalIm` + `ExternalImBotsPanel`） | ⚠️ 半闭环（入站已接，出站回推缺失） | `CompanionIngressRuntimeAdapter` 目前仅同步回执 `"已交由伙伴处理（运行 N 个任务）。"`，伙伴 `CompanionRun` 完成后的最终 AI 回复尚未自动异步回推至对应外部 IM 聊天窗口；工作会话执行结果回推亦需闭环 |
| Denv 零信任中继 v2 — 桌面网关（`TinadecGateway`） | ❌ 仅写库+单测，0 业务调用 | `peerRelayV2Client.ts` 与 `peerWebE2ee.ts` 尚未接入 `peerTlsServer.ts` / `peerTransport.ts`，桌面端启动时未自动向 `denv.lincube.top` 注册设备，也未长连 `relay.lincube.top/v2/inbox` 接听来电 |
| Denv 零信任中继 v2 — 移动端（`apps/mobile` Go） | ❌ 差自动取票串联 | `peer/client.go` 已调用 `DialRelayV2(..., opts.RelayTicket, ...)`，但 `apps/mobile` 业务层未调用 `auth.FetchUnifiedDevices` / `auth.RequestRelayTicket` 给 `opts.RelayTicket` 填票，实连必报 `relay_ticket_rejected` |
| Denv 零信任中继 v2 — Office Web 端（`apps/web`） | ❌ 仅写库，0 业务调用 | `webRelayE2eeTransport.ts` 尚未接入 `webShim.ts` 的实际远程网关传输入口 |

---

## 2. 目标架构：四方全链路打通

```mermaid
flowchart LR
    subgraph ExternalIM["8 平台外部 IM"]
        IM["飞书 / 企微 / 钉钉 / QQ<br/>个人微信 iLink / Telegram / Discord / Slack"]
    end

    subgraph DenvNet["Denv 统一网络（全 Go）"]
        Ctrl["denv.lincube.top<br/>控制面 / 设备目录 / Ed25519 票据 / 频道 IM"]
        Relay["us-cap.relay.lincube.top & relay.lincube.top<br/>denv-relayd v2 零信任盲转发"]
    end

    subgraph OfficeDesktop["TinadecOffice 桌面端"]
        Core["TinadecCore (.NET 11)<br/>Companion 引擎 + ExternalIm + DenvBridge"]
        GW["TinadecGateway (TS)<br/>PeerTlsServer + RelayV2 Responder + Web E2EE"]
        UI["Desktop Vue UI<br/>渠道与网络三标签工作台"]
        Core <--> GW <--> UI
    end

    subgraph RemoteClients["远程控制端"]
        Mobile["Office Mobile (MyGo/Go)<br/>Logto PKCE + 自动取票 + WSS mTLS"]
        Web["Office Web/PWA (TS)<br/>tinadec-peer-e2ee-web/1"]
    end

    IM <-->|双向消息 + AI 回复回推| Core
    Core <-->|频道/伙伴桥接 + 设备状态| Ctrl
    GW <-->|自动注册 + /v2/inbox 长连| Ctrl
    GW <-->|v2 盲转发隧道| Relay
    Mobile <-->|FetchUnifiedDevices + RequestRelayTicket| Ctrl
    Mobile <-->|WSS mTLS over Relay v2| Relay
    Web <-->|E2EE over Relay v2| Relay
```

---

## 3. 分轨详细改造方案

### Track 1：Denv 零信任中继 v2 三端主链路接线（让手机/Web 真正连上桌面）

1. **桌面端 `TinadecGateway` 接线（`peerTlsServer.ts` + `peerTransport.ts` + `index.ts`）**：
   - 在 `PeerTlsServer` 开启入站（`inbound_enabled === true`）且持有有效 Lincube/Denv 账号 Token 时：
     - 自动实例化 `DenvUnifiedNetworkClient`，向 `POST /api/v1/network/devices/register` 上报本机 `device_id`、`cert_fingerprint256`、`web_e2ee_pubkey_jwk`、LAN/Tailscale/Relay 候选地址，并定期续约心跳；
     - 启动 `RelayV2Responder`（维持到首选健康中继节点 `/v2/inbox` 的长连接，断线指数退避重连，收到 `link_offer` 后按 `proto` 分别拉起：
       - `tls_mtls`：将中继 WebSocket 双向流喂给 `PeerTlsServer` 现有 mTLS 握手与多路复用管线；
       - `e2ee_web_v1`：通过 `peerWebE2ee.ts` 完成 X25519 + HKDF + AES-256-GCM 握手并桥接到 `PeerFrameConnection`）；
     - 遇到指纹不匹配或密文篡改时自动断链并调用 `reportIncident()` 上报控制面。
   - 在 `PeerInboundRuntimeStatus` 中如实暴露 `relayConnected`、`relayNodeId`、`relayAddress`、`relayMode: 'v2'`，让 `DenvUnifiedNodeStatusCard.vue` 展示真实实时状态。

2. **移动端 `apps/mobile`（MyGo / Go）自动发现与取票接线**：
   - 在 `internal/store/app_state.go`（Lincube 账号已登录态下）：
     - 接入 `auth.FetchUnifiedDevices(ctx, denvURL, accessToken, allowCommunity)`，将账号下真实在线的桌面电脑与优选节点写入设备列表（保留演示模式仅作为显式 Demo 入口，不覆盖真实账号设备）；
     - 发起连接走 `relay+https://...` 候选时，先调用 `auth.RequestRelayTicket(...)` 实时签发短时 Ed25519 v2 票据，写入 `peer.ConnectOptions.RelayTicket`，再交给 `peer.Connect()` → `DialRelayV2()` + TLS 1.3 mTLS 指纹钉扎校验；
     - 票据过期或网络切换时自动重签一次并无缝重连。

3. **Office Web 端 `apps/web` E2EE 传输接线**：
   - 将 `apps/web/src/platform/webRelayE2eeTransport.ts` 接入 `apps/web/src/platform/webShim.ts`：
     - 支持通过 Lincube Token 拉取桌面设备列表、请求 `proto: 'e2ee_web_v1'` 票据、打开 `denv-relayd` v2 链路、完成 `tinadec-peer-e2ee-web/1` 握手并透明承载 HTTP/SSE/WS 请求。

---

### Track 2：外部 IM（8 平台）↔ 伙伴（Companion）双向完整闭环

1. **补齐伙伴回复出站回推（`TinadecCore.Abstractions` + `TinadecCore.ExternalIm` + `TinadecCore.Runtime`）**：
   - 现状问题：`CompanionIngressRuntimeAdapter.HandleMessageAsync` 把消息投进 `ICompanionChannel.OnInboundMessageAsync` 后只返回一句“已交由伙伴处理”，伙伴真正跑完生成的回复没有送回外部 IM。
   - 改造方案：
     - 在 `TinadecCore.Abstractions/Ports/IExternalImPorts.cs` 增补轻量出站投递契约（或由 `ExternalImManager` 订阅伙伴完成事件）：维护 `runId / conversationId → (connectionId, externalChatId, threadKey, replyToMessageId)` 的关联上下文（持久化在 `ExternalImStore`，重启不丢）；
     - 在 `TinadecCore.Runtime/ExternalIm/` 挂载伙伴消息/运行完成监听器（监听 `ICompanionChannel` / `CompanionRun` 终态消息输出，或 `WorkSession` 终态回复），将伙伴生成的最终回复文本（超长自动分片、按需附带 Denv 深链）通过对应 `IExternalImAdapter.SendReplyAsync(...)` 推回原平台会话；
     - 加入发送失败指数退避重试与幂等去重（同一 `messageId` 不重复回推），保持 `TinadecCore.Architecture.Tests` 12/12 架构边界测试全绿（`ExternalIm` 绝不反向依赖 `Companion` / `DmaEA`）。
2. **工作会话（`/steer` / `/stop` / 进度回传）闭环**：
   - 外部 IM 绑定到项目工作会话时，除接受 `/steer`、`/stop` 指令外，在任务完成、需要人工审批或异常中止时主动回推结构化摘要卡片（含一键跳转 Denv / Office 的深链）。

---

### Track 3：伙伴 ↔ Denv 频道桥接 ↔ 外部 IM 三角统一联动

1. **统一「渠道与网络」诊断与健康面板**：
   - `CompanionDenvBridgePanel.vue` 三个切签（外部 IM Bot / Denv 统一网络与桥接 / 本地能力授权）全部展示真实实时状态：
     - Denv 桥接在线状态、已同步伙伴数、最近一次投递/回推时间与错误诊断；
     - Relay v2 节点 ID、延迟、连接态（直连 / 中继 v2 / 离线）；
     - 外部 IM 8 平台 Bot 连接态、待审批配对码队列、最近一次出站回复状态。
2. **Denv ↔ Office 伙伴桥接联调验证**：
   - 对齐 `TinadecDenv` 重构后的统一 `client_kind` 与 `/api/v1/office-bridge/*`、`/api/v1/network/*` 契约；
   - 验证在 Denv 频道发送消息 `@伙伴` → Office 伙伴执行 → 回复实时写回 Denv 频道，同时不与外部 IM 产生回环（通过 `ChannelKind` 与 `IdempotencyKey` 严格防环）。

---

## 4. 自主验收门禁（全部必须绿灯）

1. **.NET 后端与架构边界门禁（`TinadecCore`）**：
   - `dotnet test TinadecCore/tests/TinadecCore.Architecture.Tests/TinadecCore.Architecture.Tests.csproj` 全绿；
   - `dotnet test TinadecCore/tests/TinadecCore.Api.Tests/TinadecCore.Api.Tests.csproj --filter "ExternalIm|DenvBridge|Peers"` 全绿；
   - 新增「外部 IM 入站 → 伙伴执行完成 → 自动回推原外部 IM 会话（含防环与幂等去重）」端到端集成单测通过。
2. **Gateway & Desktop & Web 门禁**：
   - `TinadecGateway`：`PeerTlsServer` 自动注册 + `/v2/inbox` 接听 + `tls_mtls` & `e2ee_web_v1` 双向转发 + 密文/指纹篡改触发熔断上报单测全绿；
   - `apps/desktop`：`vitest` 与 `vue-tsc` / build 全绿（含 `CompanionDenvBridgePanel`、`ExternalImBotsPanel`、`DenvUnifiedNodeStatusCard`）；
   - `apps/web`：类型检查、构建与 `webRelayE2eeTransport` 接入 `webShim` 单测全绿。
3. **移动端（MyGo / Go）门禁**：
   - `cd apps/mobile && go test ./...` 全绿，包含「Lincube 账号拉取设备目录 → 自动调 `RequestRelayTicket` → `DialRelayV2` + mTLS 握手成功 → 票据过期自动重签」自动化闭环测试。
4. **真实线上中继 E2E 门禁**：
   - 使用测试票据实连线上 `https://us-cap.relay.lincube.top`（或 `relay.lincube.top`），验证 Go Initiator（Mobile 逻辑）↔ TS Responder（Gateway 逻辑）双向密文盲转发跑通，且无票/过期/篡改帧 100% 拒绝。
## 5. 收口后的最终 IM 边界与安全模型（Canonical vs Edge）

为避免「会话真源分裂、双倍回复、协议双端重复演进与零信任边界混淆」，自本计划收口起按以下铁律划分：

1. **主线中枢（Path B，唯一团队真源）**：`TinadecDenv` / `TinadecDenv-Official` 的 `internal/connectors/` + `internal/officebridge/` schema v5（`office_channel_bridges`、`office_channel_bridge_messages`、`office_dispatch_queue`、`office_companion_live2d_bundles`）。凡涉及**多成员共享 `@伙伴`、审批卡、24h 离线排队、单在线节点故障转移、统一历史与真实 Denv 深链**，一律只在此主线演进。
2. **边缘逃生舱（Path A，极简本机直连）**：`TinadecOffice` 的 `TinadecCore.ExternalIm`。定位严格收敛为 **个人微信 iLink 扫码（绝不上云）** 与 **零账号 / BYO Token 私有直连遥控本机**；不再在 C# 侧重复建设团队审批、话题同步等与 Denv 重叠的新能力。
3. **防假深链与防双倍回复规则**：
   - Path A 本机消息未写入 Denv 频道，`DenvDeepLinkRuntimeProvider` 统一返回 `null`，不再拼接指向错误页面的 `?focus=<localRunId>` 链接；
   - 两端配置界面均显式提醒：**同一个 Bot Token 请勿同时填入 Office 本机与 Denv 服务端**；
   - 多伙伴群聊并发产生多个 `CompanionRun` 时，通过 `RunOrSessionIds` 全量绑定出站路由并逐一回推。
4. **隐私与安全边界切分**：
   - **Relay v2（`denv-relayd`）**：100% 纯密文盲转发（TLS 1.3 mTLS / `tinadec-peer-e2ee-web/1`），服务器无法解密；桌面端通过宿主内部 `GET /api/v1/peers/internal/unified-network-token` 自动获取当前 Lincube Token 启用 `/v2/inbox` 接听，无需手动注入环境变量。
   - **Denv 服务端 IM Connectors 与 24h 离线队列**：属于工作区频道 IM 延伸，服务端必然处理明文，与 Relay v2 盲转发完全正交。
