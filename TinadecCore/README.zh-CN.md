<h1 align="center">TinadecCore</h1>

<p align="center">
  <b>Tinadec 产品族的智能体运行时——让多个智能体在可管、可停、可恢复的环境里协作。</b><br/>
  The agent runtime of the Tinadec product family — orchestrating agents in a governable, pausable, recoverable environment.
</p>

<p align="center">
  <a href="README.md"><img alt="English" src="https://img.shields.io/badge/English-README.md-2ea44f"></a>
  <a href="README.zh-CN.md"><img alt="中文" src="https://img.shields.io/badge/简体中文-当前版本-d9d9d9"></a>
</p>

<p align="center">
  <img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-green">
  <img alt=".NET" src="https://img.shields.io/badge/.NET-11-512BD4?logo=dotnet">
  <img alt="Storage" src="https://img.shields.io/badge/Storage-SQLite%20%2B%20PostgreSQL-336791">
  <img alt="Platforms" src="https://img.shields.io/badge/Platforms-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-2ea44f">
</p>

<p align="center">
  <a href="https://github.com/Tinadec/TinadecCore/commits"><img alt="Commits last month" src="https://img.shields.io/github/commit-activity/m/Tinadec/TinadecCore?labelColor=32b583&color=12b76a"></a>
  <a href="https://discord.gg/EcKYQfbG72"><img alt="Discord" src="https://img.shields.io/badge/Discord-社区-5865F2?logo=discord&logoColor=white"></a>
  <a href="https://x.com/tinadecoffice"><img alt="X" src="https://img.shields.io/badge/X-%40tinadecoffice-000000?logo=x&logoColor=white"></a>
</p>

---

TinadecCore 提供完全独立的 **.NET 11** 智能体运行时 **Tinadec Harness**——不依赖任何外部 agent framework 分支，直接构建于 `Microsoft.Extensions.AI` 11 之上，负责智能体编排、持久化状态与多协议执行。[TinadecOffice](https://github.com/Tinadec/TinadecOffice) 的全部核心能力——双层编排（DmaEA）、持久化 run、权限与审批、跨设备 peer 委派、ACP 工具服务与工具提供者契约——均沉淀于此。Office 是界面；Core 是运行时。

我们以 MIT 协议发布它，让你可以嵌入、修改、在它之上搭建自己的智能体系统，无需申请许可。

## 适用场景

- 要上生产的智能体系统，不是聊天 demo
- 治理层与执行层分离的双层架构
- run 能暂停、恢复、取消，进程重启后接着跑
- 权限即数据、按 run 冻结工具清单、审批可审计
- 模型 provider 可插拔（OpenAI 兼容 / Anthropic / CLI harness）
- 可挂载的 ASP.NET Core HTTP 面，不强制接受整个单体

## 核心能力

- **DmaEA 双层编排** —— *治理层*（会议 / 规划 / 监督）编排按权限收窄的 *执行层* worker。治理智能体只声明工具、绝不亲手执行；派发权在 Core
- **持久化全双工 run** —— 幂等准入、上下文 revision、任务图、生成预算、暂停 / 恢复 / 取消、经租约检查点的重启恢复
- **权限即数据** —— 能力授权、资源包络边界、逐次审批门（人工、委托审查门、预授权租约），全程审计
- **受治理的工具面** —— 版本化工具提供者契约；[TinadecTools](https://github.com/Tinadec/TinadecOffice/tree/main/TinadecTools)（文件 / shell / git）和 MCP server 同走一清单，按 run 哈希冻结
- **独立 Tinadec Harness 与多协议传输** —— 基于 `Microsoft.Extensions.AI` 11 的统一执行环（`HarnessRuntimeAdapter`），原生支持 OpenAI / OpenAI Responses、Anthropic Messages、ACP stdio、`opencode serve`、无头 CLI 智能体与 ConPTY TUI 会话
- **模型与智能体中心** —— provider 实例、路由、逐智能体模型策略，准入时冻结
- **AcpServer（`TinadecCore.AcpServer`）** —— 基于 stdio 的 Agent Client Protocol 服务端（`initialize`、`session/new`、`session/prompt`、`session/cancel`、`session/update`）
- **跨设备 Peer 委派（`TinadecCore.Peers`）** —— 基于 TLS/Relay 的节点发现、远端能力路由与跨设备协同执行
- **一切皆不可变版本** —— Agent/Mode/Prompt 版本、ETag 修订、发布后不可变的配置
- **Companion 伙伴域** —— 伙伴身份、资料、记忆、技能/连接绑定、会话、运行与自主活动
- **Exploration 探索域** —— 探索图、资产覆盖、摘要、计划账本、上下文摘要
- **图片附件多模态** —— HTTP provider 显式配置，ACP 读能力快照；默认单图 20 MiB、每轮最多 8 张、单图上限 32 MiB
- **多目录工作区与单文件精确授权** —— 单文件权限不扩展到父目录
- **候选晋升评测门禁** —— 成对评测、加权通过率、回归上限，晋升必须携带通过的 `eval_run_id`
- **存储抽象** —— EF Core LINQ 面；默认 SQLite，需要时 PostgreSQL；向量走 sqlite-vec 或 pgvector
- **可嵌入的 HTTP 层** —— 把 Core 路由挂进你自己的宿主：`AddTinadecCoreHttp()` + `MapTinadecCore()`。公共契约对模型 provider 中立

## 架构概览

Core 按职责划分为：公共契约与接入层（`Contracts`、`Abstractions`、`AspNetCore`、`Runtime`）、运行时内核（`Governance`、`AgentLoop`、`Engine`、`Execution`、`Runtime/Context`）、协议与传输适配器（`Providers`、`CliAgents`、`Acp`、`AcpServer`、`Tui`、`OpenCode`）以及可扩展功能模块（`Memory`、`Permissions`、`Tools`、`Mcp`、`Skills`、`Companion`、`Exploration`、`Peers`、`TinaChat`、`Gateway`、`Hosting`）。

<p align="center">
  <img src="docs/assets/dual-layer.svg" alt="双层 DmaEA：治理层编排执行层，每一次写调用都过审批门" width="100%" />
</p>

## 包

公共可发现界面由四个 NuGet 包构成（基于 `.NET 11`，当前版本 `0.1.0-preview.1`）：

| 包 | 职责 |
|----|------|
| `TinadecCore.Contracts` | HTTP DTO、事件 envelope、provider 中立数据类型 |
| `TinadecCore.Abstractions` | Core 端口与模块注册抽象 |
| `TinadecCore.Runtime` | 完整组合根 |
| `TinadecCore.AspNetCore` | 可挂载的 ASP.NET Core HTTP 层（`AddTinadecCoreHttp()` / `MapTinadecCore()`），任意宿主可嵌 |

```bash
dotnet add package TinadecCore.Runtime --version 0.1.0-preview.1
dotnet add package TinadecCore.AspNetCore --version 0.1.0-preview.1
```

全部 **27** 个 Core 模块均设为 `IsPackable=true` 且采用 MIT 许可证：除上述 4 个公开可发现包外，其余 23 个实现包（22 个 `TinadecCore.Runtime` 依赖模块与 `TinadecCore.AcpServer`）在搜索中 unlist，从同一 feed 还原，且不作为稳定 API 承诺。

从源码构建、测试、打包与验收（独立 `TinadecCore` 仓库根目录，`.NET 11`）：

```powershell
dotnet restore TinadecCore.slnx
dotnet build TinadecCore.slnx --no-restore
dotnet test tests/TinadecCore.Architecture.Tests/TinadecCore.Architecture.Tests.csproj --no-build
dotnet test tests/TinadecCore.Governance.Tests/TinadecCore.Governance.Tests.csproj --no-build
dotnet test tests/TinadecCore.Context.Tests/TinadecCore.Context.Tests.csproj --no-build
dotnet test tests/TinadecCore.Harness.Tests/TinadecCore.Harness.Tests.csproj --no-build
dotnet pack TinadecCore.slnx -c Release --no-restore
pwsh scripts/verify-packages.ps1
```

若在父仓库 `TinadecOffice` 内协同开发，也可通过 `bun scripts/dotnet.mjs ... TinadecCore/TinadecCore.slnx`（或在 `TinadecCore/` 下执行）完成；独立 API 容器可使用 `docker build -f Api/Dockerfile .` 构建。

发布流程、包边界、自动化 CI（`.github/workflows/core-pack.yml`）与独立 API 部署见[打包与独立部署指南](docs/tinadec-core-packaging.zh-CN.md)及 [NuGet 矩阵](docs/NUGET.md)。

## 这个仓库为什么存在

- **MIT 开源是经过考虑的。** 你可以把 TinadecCore 嵌进商业产品、内部平台、或另一个开源项目——无附加条件，Core 上无 copyleft。建在它之上的产品各有自己的许可证（见 [TinadecOffice 的许可证表](https://github.com/Tinadec/TinadecOffice#license)）。
- **唯一权威源，统一镜像分发。** 修改集中在 `TinadecOffice/TinadecCore/`，并同步发布至独立仓库 [Tinadec/TinadecCore](https://github.com/Tinadec/TinadecCore) 的 `Office` 与 `main` 分支，使独立 CI、NuGet 发版与源码消费保持一致。
- **你的项目也可以做同样的事。** 你用起来之后迟早要改它——新的工具授权器、新的存储后端、某条编排规则。Fork 它、改到合手，当你的修改对别人也有用时，**以 PR 的形式送回这个仓库**。Core 保持产品中立、可移植；属于你自己产品的那部分，留在你的仓库里。
- **这个回路本身才是产品。** Office 反哺 Core，外部用户反哺 Core，Core 再把长好的框架还给所有人。仓库存在，就是为了这个回路。

> [!TIP]
> 一次 Core PR 的及格线就一句话：*这对"不是 TinadecOffice 的某个智能体系统"有用吗？* 有用，就该进这里。没用，就留在你的产品层——包边界就是为这个造的。

## 感谢

- **每一位发 PR 的人** —— 包括那些我们最后没合的。一个被拒的 PR，也是你花在了让它更好的时间。

## 社区

- **QQ 群** —— `370780878`
- **飞书群** —— [点击加入](https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=7a3k9813-07f8-4e13-b00c-d9d1c07d539b)
- **Discord** —— [discord.gg/EcKYQfbG72](https://discord.gg/EcKYQfbG72)
- **X (Twitter)** —— [@tinadecoffice](https://x.com/tinadecoffice)
- Issue 与 PR：[Tinadec/TinadecCore](https://github.com/Tinadec/TinadecCore)（`Office` / `main`）及 [Tinadec/TinadecOffice](https://github.com/Tinadec/TinadecOffice) —— 独立打包、CI 或运行时核心问题可直接提至 `Tinadec/TinadecCore`。

## 许可证

MIT —— 见 [LICENSE](LICENSE)。Copyright (c) 2026 Lincube。

*给合规审阅者的备注：本目录下所有模块均按 MIT 授权（`PackageLicenseExpression=MIT` 集中于 `Directory.Build.props`）。*
