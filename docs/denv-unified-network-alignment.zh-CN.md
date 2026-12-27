# TinadecOffice 接入 Denv 统一网络与零信任中继对齐规范

> **状态**：架构对齐规范 v1.0
> **关联总协议**：`TinadecDenv/docs/UNIFIED_NETWORK_PROTOCOL.md`
> **前序计划书**：[gap-remote-multi-device-plan.zh-CN.md](file:///C:/git/agent/TinadecOffice/docs/gap-remote-multi-device-plan.zh-CN.md)

---

## 1. 背景与收口目标

在 `TinadecOffice` 代码库中，远程互控与 Denv 桥接的基础能力已基本成型，但目前仍存在四处与 Denv 统一网络尚未收口的断层：

1. **占位域名未收口**：
   - `apps/mobile/internal/auth/account.go` 中 `DefaultOfficialAuthURL = "https://office.tinadec.dev"`，需统一切换到 Lincube Logto OIDC（`https://auth.lincube.top`）与 Denv 统一控制面（`https://denv.lincube.top`）。
   - `apps/mobile/internal/peer/ladder.go` 中 `DefaultOfficialRelayURL = "relay+https://relay.tinadec.dev"`，需统一切换到 `relay+https://relay.lincube.top` 并优先由控制面动态下发节点列表。
2. **中继服务端从参考脚本升级为 `denv-relayd` v2**：
   - 现有 `scripts/peer-relay-server.mjs` 作为本地单测与 E2E 参考服务端保留；线上生产统一对接 Go 单二进制 `denv-relayd` 的 `/v2/*` 无状态 Ed25519 Ticket 协议（强绑定 Lincube 账号，禁匿名）。
3. **Go Mobile 客户端尚未完成 WSS Relay 承载适配**：
   - `apps/mobile/internal/peer/client.go` 的 `Dial()` 与 `Probe()` 目前仅通过 `net.Dialer.DialContext("tcp", addr)` 直连，需补充 `WsNetConn` 将 `/v2/links/{link_id}` 二进制 WebSocket 适配为 `net.Conn`，从而零侵入复用现有的 `tls.Client` (TLS 1.3 mTLS) 与 `tinadec-peer-http/1` 多路复用 `http.RoundTripper`。
4. **Web / 手机浏览器 PWA 远控缺少零信任 E2EE 加密层**：
   - 为使手机浏览器也能安全穿越 `official` / `space` / `personal` / `community` 四级节点池，需在 Gateway 与 `apps/web` 两侧共同实现 `tinadec-peer-e2ee-web/1`。

---

## 2. 三端统一接入改造清单

### 2.1 TinadecOffice Desktop (`TinadecGateway` + `TinadecCore`)

| 模块 | 现状文件 | 对齐改动 |
| :--- | :--- | :--- |
| 统一网络目录与设备注册 | `TinadecCore/Companion/DenvBridge/`、`TinadecGateway/src/denvBridgeRoutes.ts` | 登录后向 `POST https://denv.lincube.top/api/v1/network/devices/register` 上报本机 `device_id`、`cert_fingerprint256`、`capabilities` 与 `candidates`（LAN / Tailscale / 自建 Tunnel / 活跃 Relay 节点） |
| 盲转发传输层 v2 | `TinadecGateway/src/peers/peerTransport.ts`（`BlindRelayTransport`） | 1. 监听侧通过 `POST /api/v1/network/relay-ticket` (`purpose=inbox`) 自动申请并续期 Ticket，连接 `WS /v2/inbox`<br/>2. 拨号侧按 L1→L2→L3 阶梯竞速；走 L3 时申请 `purpose=link` Ticket，携带 `ticket` 调用 `POST /v2/links/open` 与 `WS /v2/links/{link_id}`<br/>3. 保留 `scripts/peer-relay-server.mjs` 仅用于本地测试套件 |
| 浏览器 PWA E2EE 服务端 | `TinadecGateway/src/peers/peerTlsServer.ts`（新增 `peerWebE2eeSession.ts`） | 当收到的 `link.offer` 标记 `proto = "e2ee_web_v1"` 时，不走原生 `tls.TLSSocket`，改由 WebCrypto/Node `crypto` 处理器完成 `tinadec-peer-e2ee-web/1` 握手（复用同一套 `peer_grants` 授权表与 `peer_access_policies` 工作区权限治理） |
| 异常节点上报 | `TinadecGateway/src/peers/peerClientPool.ts` | 当通过中继连接发生 `fingerprint_mismatch` 或 E2EE 验签失败时，立即断链并向控制面上报异常 `node_id` 供自动熔断 |

### 2.2 TinadecOffice Mobile Go 客户端 (`apps/mobile`)

| 模块 | 现状文件 | 对齐改动 |
| :--- | :--- | :--- |
| 统一身份登录 | `apps/mobile/internal/auth/account.go` | 将 `BuildAuthorizeURL` 改为标准 Logto Native OIDC PKCE 流程（授权端 `https://auth.lincube.top`，API Resource `https://denv.lincube.top/api`，回调 `tinadec://auth/callback`，移除 `office.tinadec.dev` 占位地址） |
| 统一设备发现 | `apps/mobile/internal/auth/account.go` | 通过 `GET https://denv.lincube.top/api/v1/network/devices` 拉取同账号/同 Space 下的全部桌面端与候选地址（含用户自建的 Cloudflare Tunnel 与 Personal/Space/Official/Community 中继偏好） |
| WSS Relay 承载适配 | `apps/mobile/internal/peer/client.go` & `ladder.go` | 1. 默认官方地址更新为 `relay+https://relay.lincube.top`<br/>2. 新增 `relay_ws_conn.go` 实现 `net.Conn` 包装器，在 `Dial()` 遇到 `relay+https://` 地址时先向控制面换取 `link` Ticket、建立 `/v2/links/{link_id}` 二进制 WS，再直接交给现有 `tls.Client(..., tls.VersionTLS13)` 完成 mTLS + 指纹 Pinning |
| 节点策略开关 | `apps/mobile/internal/uiapp/settings_pages.go` | 增加“节点路由策略”设置项（默认优先本人/团队/官方节点，提供开关控制是否启用 `community` 社区加速池） |

### 2.3 Web / 手机浏览器 PWA 远控 (`apps/web`)

1. **身份与目录**：通过 Lincube Logto SPA OIDC 登录获取 Access Token，拉取 `GET /api/v1/network/devices` 展示名下在线桌面端。
2. **浏览器身份密钥与配对**：
   - 使用 WebCrypto `subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])` 生成非导出设备密钥对并存入 IndexedDB。
   - 首次连接某台 Office 桌面端时，通过桌面端显式配对确认，将桌面端 `cert_fingerprint256` 钉扎在本地并写入桌面端 `peer_grants`。
3. **`tinadec-peer-e2ee-web/1` 加密通道**：
   - 通过 `denv.lincube.top` 申请 `proto = "e2ee_web_v1"` 的短时 Ticket，连入目标桌面端所挂载的中继节点（`official` / `space` / `personal` / `community` 均可）。
   - 执行临时 ECDH P-256 + 双方身份签名防 MITM 握手（严格校验桌面端 `SHA-256(server_cert_der) == pinned_fingerprint256`）。
   - 握手通过后以 AES-256-GCM（单调递增 seq nonce）封装原有的 HTTP/SSE 多路复用帧，复用既有 `after_seq` 断线续传与桌面端审批治理语义。

---

## 3. 错误词表扩展（对齐 RFC 9457）

在既有 `peerProtocol.ts` 的 `PEER_ERROR_CODES` 基础上，建议增量扩展以下中继与 E2EE 明确错误码（向后兼容）：

- `relay_ticket_rejected` (`401/403`)：中继票据缺失、过期或签名无效。
- `relay_concurrency_limit` (`429`)：超出当前套餐的官方并发隧道上限（UI 引导关闭闲置连接、升级套餐或挂载自建/Cloudflare 节点）。
- `relay_node_unavailable` (`503`)：目标中继节点离线或被熔断，触发阶梯自动切换下一候选节点。
- `web_e2ee_handshake_failed` (`403`)：PWA 端 `tinadec-peer-e2ee-web/1` 签名或指纹校验失败（立即断链并上报疑似篡改节点）。

---

## 4. 验收门禁（Live 双端验证）

1. **跨公网原生远控**：手机端（4G/5G 对称 NAT）登录 `auth.lincube.top` → 自动拉取家里 Office Desktop → L1 不可达自动回退 L3 `relay.lincube.top` → 完成 TLS 1.3 mTLS 指纹校验 → 影子查看会话与受控接管（本机审批链路正常触发）。
2. **跨公网 PWA 远控**：手机浏览器打开 PWA → 登录 Lincube → 走 `tinadec-peer-e2ee-web/1` 经由非官方/社区中继连上桌面端 → 确认中继抓包仅见不可解密密文；变异测试篡改任意字节即刻触发断链报错。
3. **自建 Cloudflare 节点无缝优先**：桌面端绑定个人免费 Cloudflare Tunnel 节点并注册到 Lincube 账号后，手机端无需任何手工配置即可自动优先走该自建节点，不受官方免费 2 Mbps 限速约束。
