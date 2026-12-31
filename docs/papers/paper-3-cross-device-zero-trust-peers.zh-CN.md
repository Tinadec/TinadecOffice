# 基于零信任盲转发的本地权威跨设备多智能体协同

**目标轨道：** Distributed Systems / Security（arXiv `cs.CR` / `cs.DC`）  
**参考实现：** `TinadecCore.Peers`、`TinadecGateway/src/peers/*`、`apps/mobile`、`apps/web` 与 `denv-relayd` v2 对齐规范

---

## 摘要

为实现手机与网页端对编程和办公智能体的远程监管，当前平台大多落入两个极端：*云端托管沙箱*（如 Codex Cloud Tasks）将仓库、密钥与执行循环复制到远程云容器；而*单机 CLI Harness* 虽保住本地数据主权，却将多智能体工作流锁死在桌面终端内。

本文提出 `TinadecOffice` 的**本地权威跨设备对等架构（Local-Authority Peer Architecture）**。系统不将代码库或运行状态迁往云端，而是由用户本地桌面端的 `TinadecCore` 持续担任**唯一权威状态与审批引擎**。远端设备——Go 原生移动端（`apps/mobile`）与浏览器 PWA（`apps/web`）——作为经密码学认证的对等端接入，受显式 `peer_grants`、工作区粒度 `peer_access_policies` 及默认关闭的入站姿态约束。主控端获取只读**影子投影**（`PeerShadowService`）并经 `after_seq` 续传多路流发起**受控接管**（`PeerDelegationService`），一切有副作用工具调用仍须穿过宿主机的写前快照与审批门。为在不信任中继运营商的前提下穿越对称 NAT，客户端按 **L1（局域网）$\rightarrow$ L2（自建隧道）$\rightarrow$ L3（`denv-relayd` v2 盲转发）** 阶梯竞速，并采用双栈端到端加密：原生移动端通过 `WsNetConn` 复用 TLS 1.3 mTLS，浏览器 PWA 通过 `tinadec-peer-e2ee-web/1`（WebCrypto 不可导出 P-256 + 临时 ECDH + 单调 `seq` nonce AES-256-GCM）。

<!--FIGURE:p3-hero-fig1-zh-->

---

## 1. 引言：云端沙箱与本地主权的二难抉择

2026 年，开发者越来越希望在离开工位时通过手机或浏览器监管长程智能体团队——查看进度、回答阻塞问题或批准高风险修改。既有方案分化为两条路线：

1. **云端托管执行沙箱**：将任务搬到云虚拟机固然简化了移动端可达性，却迫使用户交出源码仓库、环境变量密钥、本地工具链及局域网/硬件工具访问能力。
2. **临时 SSH / 终端镜像**：直接暴露终端流或 SSH 隧道会授予过宽的宿主机权限，难以兼容浏览器 PWA（缺少原生 TCP/mTLS 套接字），也在移动网络切换与对称 NAT 下脆弱不堪。

我们的核心观点是：**远程智能体协同必须将“传输可达性”与“执行和授权权威”解耦**。在 `TinadecOffice` 中，桌面 Core 永不向云端、中继或手机 UI 让渡授权真相：任何移动端或浏览器点击都只是一次经认证的远程请求，必须继续满足本地策略、资源租约与审批门。

---

## 2. 系统模型与威胁假设

### 2.1 实体与信任边界

* **宿主机（`TinadecCore` + `TinadecGateway`）**：持有源码仓库、`TinadecTools` 沙箱、SQLite/PostgreSQL 账本及 `ISecretStore` 保护的私钥。入站监听**默认关闭**（`PeerMigrations.EnsureInboundSettingsDefaultAsync`），需用户显式开启。
* **主控端（原生移动端 `apps/mobile` 或 Web/PWA `apps/web`）**：持有不可导出或受系统保护的设备密钥对，并钉扎宿主机证书指纹。
* **控制面目录与票据签发者**：协调已认证设备注册（`device_id`、`cert_fingerprint256`、候选地址），签发短时 Ed25519 中继票据（`purpose = inbox | link`）。
* **盲转发中继（`denv-relayd` v2）**：覆盖 `official`、`space`、`personal` 与 `community` 节点池的不可信或半可信转发基础设施。

### 2.2 威胁模型

假设存在主动网络攻击者及可能被攻陷的 `community` / 第三方中继节点，其能够：
* 嗅探、重放、乱序或篡改经 `/v2/inbox` 或 `/v2/links/{link_id}` 转发的任意字节；
* 伪造证书实施中间人攻击（MITM）；
* 在主控端被吊销后保留历史流量；
* 尝试从仅授权部分工作区的主控端横向越权访问其他项目。

本架构针对上述威胁严格保障**机密性、完整性、设备级认证与工作区最小权限**；宿主机操作系统本身的物理失陷不在防御范围内。

---

## 3. 身份钉扎、持久授权与工作区策略治理

### 3.1 系统隔离私钥与证书指纹钉扎

`TinadecCore.Peers` 将**身份机密**与**关系授权表**彻底分离：
* `PeerIdentityService` 在运行期生成自签 X.509 证书并计算 SHA-256 指纹（`LocalFingerprint` / `fingerprint256`）。私钥材料（`PrivateKeyPem`）仅存于 `ISecretStore`（DPAPI / 系统安全存储），绝不落入业务 SQLite 表。
* 设备唯一性按 `(transport, remote_device_id)` 键控而非易变 IP 地址，杜绝 DHCP 或蜂窝网络切换时的身份漂移。

### 3.2 持久授权表（`peer_grants`）与工作区策略（`peer_access_policies`）

`PeerPolicyService` 通过两套持久化结构实施治理：
1. **持久授权（`peer_grants`）**：记录 `ControllerDeviceId`、传输模式（`lan`、`relay`、`denv`）、钉扎指纹与吊销时间（`RevokedAt`）。不同于短时配对码（`PeerPairingService`，6 位 CSPRNG，限时限次），`peer_grants` 是跨重启存活的权威授权根；一旦吊销，活跃流即刻切断且影子失效。
2. **工作区访问策略（`peer_access_policies`）**：约束已配对主控端可观察或操控哪些工作区（`workspace_mode = all | selected` + 显式 `workspace_ids`，由单调 `_revisionSequence` 版本化），由 `PeerTrustPolicyEvaluator` 与网关 `peerPolicyGuard.ts` 强制执行，绝不依赖前端隐藏过滤。

---

## 4. 影子投影与受控接管

<!--FIGURE:p3-sequence-fig2-zh-->

### 4.1 只读影子投影（`PeerShadowService`）

主控端上，`PeerShadowService` 维护本地 `peer_shadow_*` SQLite 投影（`ShadowWorkspaces`、`ShadowSessions`、轮次摘要），借助增量 SSE 游标（`after_seq` / `Last-Event-ID`）断线续传。清理或更新影子缓存严格局限于本地，**绝不删除远端宿主机状态或 `peer_devices` 配对记录**。

### 4.2 受控接管（`PeerDelegationService` 与 `HttpPeerTransportLoopbackClient`）

主控端发起引导消息、任务派发或审批决定时，请求经 `tinadec-peer-http/1` 隧道送达宿主机 `/api/v1/peers/{deviceId}/proxy/*` 边界，由宿主机 `TinadecCore` 在与桌面端完全相同的 12 态 DmaEA 引擎、`ResourceLeaseService` 与 `ActionApproval` nonce 下执行。对齐 RFC 9457 的明确错误词表（`unreachable`、`inboundDisabled`、`pairingCodeRejected`、`fingerprintMismatch`、`unauthorized`、`relay_ticket_rejected`、`relay_concurrency_limit`、`relay_node_unavailable`、`web_e2ee_handshake_failed`）确保默认失败关闭与可操作诊断。

---

## 5. L1/L2/L3 连接阶梯与双栈 E2EE

为兼顾局域网直连低延迟与跨公网 NAT 穿透，拨号侧并发竞速三层阶梯：
* **L1（局域网直连 / Tailscale）**：同一局域网或覆盖网内最低延迟的 TCP/TLS 直连。
* **L2（用户自建隧道）**：如通过设备候选地址自动发现的个人 Cloudflare Tunnel，天然绕开公共中继限速。
* **L3（`denv-relayd` v2 盲转发中继）**：基于无状态 Ed25519 票据认证的 WebSocket 中继（监听侧 `/v2/inbox`；拨号侧 `POST /v2/links/open` + `WS /v2/links/{link_id}`）。

### 5.1 Go 原生移动端（`WsNetConn` + TLS 1.3 mTLS）

在 `apps/mobile`（Go）中，原生 TCP 在 L3 中继后无法直通。无需复制整套 HTTP/SSE 栈，轻薄适配器 `WsNetConn`（`relay_ws_conn.go`）将 `/v2/links/{link_id}` 二进制 WebSocket 包装为标准 Go `net.Conn`，使 `apps/mobile/internal/peer/client.go` 可零侵入复用 `tls.Client(..., tls.VersionTLS13)` 双向认证、严格指纹 Pinning 与 `tinadec-peer-http/1` 多路复用。

### 5.2 浏览器 PWA 端（`tinadec-peer-e2ee-web/1`）

浏览器无法在 WebSocket 内发起自定义 mTLS 握手。因此 `apps/web` 与 `TinadecGateway/src/peers/peerWebE2ee.ts` 共同实现 `tinadec-peer-e2ee-web/1`：
1. **不可导出浏览器身份密钥**：通过 WebCrypto 生成 `extractable: false` 的 ECDSA P-256 密钥对并存入 IndexedDB。
2. **认证临时密钥交换**：在中继链路（`proto = "e2ee_web_v1"`）上完成经双方身份签名的临时 ECDH P-256 协商，并校验 `SHA-256(server_cert_der) == pinned_fingerprint256`。
3. **加密多路复用与异常熔断**：握手后 HTTP/SSE 帧采用带单调递增 `seq` nonce 的 AES-256-GCM 封装；一旦出现 `fingerprint_mismatch` 或验签失败，立即断链并向控制面上报异常 `node_id`（`peerClientPool.ts`）以触发自动熔断。

---

## 6. 安全性分析与评测协议

> **状态说明**：`TinadecCore.Peers`、`TinadecGateway` v2 中继与 Web E2EE 处理器（`peerDenvUnified.test.ts`）及 `apps/mobile` Go 单测均已在仓库落地。以下跨公网实测基准定义评测协议（`[Pending Execution]`）。

### 6.1 核心安全属性

| 安全属性 | 强制保障机制 | 故障 / 攻击响应 |
| :--- | :--- | :--- |
| **中继盲性（机密性）** | TLS 1.3 mTLS（Native）/ AES-256-GCM `e2ee_web_v1`（PWA） | 中继仅见二进制密文帧；翻转任意比特立即触发 GCM 认证失败并断链 |
| **抗 MITM 与恶意中继** | 钉扎宿主机 `SHA-256` 证书指纹 + 签名 ECDH 握手 | 返回 `fingerprintMismatch` / `web_e2ee_handshake_failed`（`403`）并上报异常 `node_id` |
| **抗重放与乱序** | AES-GCM 单调 `seq` nonce + 幂等 `after_seq` SSE 游标 | 乱序或重放帧在 E2EE 会话边界被拒绝 |
| **即时吊销与最小权限** | `peer_grants.RevokedAt` + `peer_access_policies`（`selected` 工作区集合） | 活跃流即刻终止，未授权工作区查询默认失败关闭 |

### 6.2 实证基准设计

1. **路径延迟与握手开销**：在 L1（LAN）、L2（Cloudflare Tunnel）与 L3（4G/5G 对称 NAT 下 `denv-relayd` v2）实测 Native（`WsNetConn` + TLS 1.3）与 PWA（`tinadec-peer-e2ee-web/1`）的建连耗时与首条 SSE 延迟。
2. **吞吐与加解密开销**：在高频 `Swarm` 事件流（100+ SSE 帧/秒）下测量 AES-256-GCM / WebCrypto 帧封装开销。
3. **故障与变异注入测试**：
   * *网络抖动*：流传输途中切换 Wi-Fi / 蜂窝网络，验证经 `after_seq` 续传实现轮次摘要零丢失。
   * *恶意中继变异*：在 L3 路径植入自动字节篡改代理，断言 100% 即刻断链且零明文泄露。

---

## 7. 相关工作

* **云端编码环境与远程运行器**：云托管任务运行器通过把源码与执行集中至远程沙箱换取多端访问，但牺牲了本地主权与直接调用本地环境的能力。
* **P2P 覆盖网与零信任 Mesh**：Tailscale / WireGuard 在 IP 层提供覆盖网络；而 `TinadecCore.Peers` 工作于*智能体治理与浏览器兼容的应用层*，将密码学设备身份直接绑定至工作区策略、影子投影与 WebCrypto PWA E2EE，且无需在手机浏览器安装系统级 VPN。

---

## 8. 局限与结论

当前局限包括：（1）跨运营商大规模实网延迟与吞吐基准尚待采集；（2）SSH 注册远程执行宿主（`gap-remote-multi-device-plan` 中的 `R3`）因与按工作区隔离的 `TinadecTools` 进程模型冲突暂缓；（3）多用户企业 OIDC 与云端多租户调度仍属后续扩展。

通过让 `TinadecCore` 持续坐镇本地权威，并借助双栈端到端加密盲转发穿越 NAT，`TinadecOffice` 证明了移动端与浏览器端监管智能体团队完全不必以牺牲源码主权或审批安全性为代价。
