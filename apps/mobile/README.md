# TinadecOffice Mobile (`apps/mobile`)

基于 [MyGo](https://github.com/egoist/mygo) 的 TinadecOffice 手机客户端，参考 Orca Mobile 的信息架构，把 **伙伴模式（Companion Mode）** 提升为移动端核心体验，并保留完整的 **5 个底部导航 Tab**：

1. **动态 (`Feed`)**：待审批授权/招募与伙伴置顶（最多 3 行 + 查看全部），下方接活跃会话、已配对电脑、最近动态。
2. **伙伴 (`Bots`)**：跨主机聚合单聊伙伴与群聊（头像栈），待你处理的排在最前；支持搜索、筛选、`+` 新建伙伴/群聊；点进全屏聊天（流式 Markdown、内联 Mandate/Recruitment 审批卡片、上下文隔离 Topic 分支、私有记忆/技能/计划/待办详情与 `emote` 触感反馈）。
3. **会话 (`Agents`)**：跨主机工作区 Agent 会话列表、主机筛选、搜索与影子详情视图。
4. **用量 (`Usage`)**：跨主机汇总指标与各模型提供商配额窗口进度条。
5. **自动化 (`Automations`)**：伙伴定时任务启停开关与手动立即触发。

## 目录结构

- `internal/peer/`：严格对齐 [peerProtocol.ts](../../TinadecGateway/src/peers/peerProtocol.ts) 与 [peerHandshake.ts](../../TinadecGateway/src/peers/peerHandshake.ts) 的 `tinadec-peer-http/1` mTLS 协议、DER SHA-256 指纹 pin、4 步握手、`http.RoundTripper` 多路复用、`tinadec://pair` 配对码解析与协议版本门禁。
- `internal/api/`：镜像 [companionOpenApi.ts](../../TinadecGateway/src/companionOpenApi.ts) 的 DTO、`after_seq` / `Last-Event-ID` 可续传 SSE 订阅器与 REST 客户端。
- `internal/mock/`：内置独立 mTLS mock 桌面主机（可离线联调全部伙伴/群聊/话题/审批/调度流程）。
- `internal/store/`：`mygo.Secrets`（iOS Keychain / Android Keystore）凭据与主机列表持久化，以及跨主机响应式状态。
- `internal/uiapp/`：5 Tab MyGo 原生界面（iOS/Android 自动使用系统 `mygo.NewTabs`，桌面端以 430×900 手机比例预览）。

## 本地开发与验证

```bash
cd apps/mobile

# 1. 运行协议、mock mTLS 端到端与 UI 交互测试
go test -v ./...

# 2. 启动桌面端手机比例预览（可在首页一键启动本地演示主机体验完整流程）
go run .

# 3. 单独启动 mTLS mock 桌面主机（输出 tinadec://pair 配对 URI）
go run ./cmd/mockserver
```

## 构建移动端安装包

- **环境检查**：`go tool mygo doctor`
- **Android**（Windows/macOS/Linux，需配置 `ANDROID_HOME`、NDK 与 JDK 17+）：
  ```bash
  go tool mygo dev -platform android
  go tool mygo build -platform android
  ```
- **iOS**（需 macOS + Xcode）：
  ```bash
  go tool mygo dev -platform ios
  go tool mygo build -platform ios
  ```

## GitHub Actions 自动化打包与发布

- **PR / 变更检查**：`.github/workflows/ci-mobile.yml` — 运行 `go vet`、`go test -race` 与三端交叉编译校验。
- **跟随桌面端统一发版（默认）**：`.github/workflows/desktop-release.yml` 调用复用工作流 `.github/workflows/_mobile-build.yml`，每次发布桌面端 `vX.Y.Z` 版本时，自动以**相同版本号**并行构建 Android（`.apk` + `.aab`）与 iOS（`.ipa`），与 Windows/Linux/macOS 安装包一起汇总 `SHA256SUMS` 并附在同一 GitHub Release 中。
- **独立试验性发版**：`.github/workflows/mobile-release.yml`（`workflow_dispatch`）— 默认读取 `apps/desktop/package.json` 的版本号，支持手动单跑构建或发布 `v<version>-mobile` 试验性预发布（Prerelease，不影响桌面端 `latest` 正式版）。
- **零密钥开箱可用**：未配置签名密钥时，Android 默认输出可侧载的 debug 签名 `.apk`/`.aab`，iOS 默认输出 `unsigned` arm64 `.ipa`（可用 AltStore / SideStore / TrollStore 自签安装）。
- **可选正式签名 Secrets**（在仓库 Settings → Secrets and variables → Actions 中按需配置）：

| Secret | 平台 | 用途 |
| --- | --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Android | Base64 编码的 `.jks` / `.keystore` 文件 |
| `MYGO_ANDROID_KEYSTORE_PASSWORD` | Android | Keystore 密码 |
| `ANDROID_KEY_ALIAS` | Android | 签名密钥别名（默认 `tinadec`） |
| `MYGO_ANDROID_KEY_PASSWORD` | Android | Key 密码（若与 keystore 密码不同） |
| `IOS_CERTIFICATE_P12_BASE64` | iOS | Base64 编码的 Apple Distribution `.p12` 证书 |
| `IOS_CERTIFICATE_PASSWORD` | iOS | `.p12` 导出密码 |
| `IOS_PROVISIONING_PROFILE_BASE64` | iOS | Base64 编码的 `.mobileprovision` 描述文件 |
