<p align="center">
  <img src="docs/images/poster.webp" alt="TinadecOffice — 当 Agent 开始协同工作 · Agent Teamwork" width="100%" />
</p>

<h1 align="center">TinadecOffice</h1>

<p align="center">
  <b>一款基于严格前后端分离与双层智能体运行时（DmaEA）的 AI 智能体工作台。</b><br/>
  An AI-agent workbench built on a strict frontend/backend split and a dual-layer agent runtime.
</p>

<p align="center">
  <a href="README.md"><img alt="English" src="https://img.shields.io/badge/English-README.md-2ea44f"></a>
  <a href="README.zh-CN.md"><img alt="中文" src="https://img.shields.io/badge/简体中文-当前版本-d9d9d9"></a>
</p>

<p align="center">
  <a href="https://github.com/Tinadec/TinadecOffice/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Tinadec/TinadecOffice?include_prereleases&logo=github&color=4c1"></a>
  <a href="#许可证"><img alt="License" src="https://img.shields.io/badge/License-GPL--3.0%20%2B%20MIT%20%2B%20AGPL--3.0-blue"></a>
  <img alt=".NET" src="https://img.shields.io/badge/.NET-11-512BD4?logo=dotnet">
  <img alt="Vue" src="https://img.shields.io/badge/Vue-3.6-4FC08D?logo=vuedotjs&logoColor=white">
  <img alt="Gateway" src="https://img.shields.io/badge/Gateway-Elysia%20%2B%20Bun-000000?logo=bun&logoColor=white">
  <img alt="Platforms" src="https://img.shields.io/badge/Platforms-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-2ea44f">
</p>

<p align="center">
  <a href="https://github.com/Tinadec/TinadecOffice/commits"><img alt="Commits last month" src="https://img.shields.io/github/commit-activity/m/Tinadec/TinadecOffice?labelColor=32b583&color=12b76a"></a>
  <a href="https://github.com/Tinadec/TinadecOffice/commits"><img alt="Last commit" src="https://img.shields.io/github/last-commit/Tinadec/TinadecOffice"></a>
  <a href="https://github.com/Tinadec/TinadecOffice/graphs/contributors"><img alt="Contributors" src="https://img.shields.io/github/contributors/Tinadec/TinadecOffice"></a>
</p>

<p align="center">
  <a href="https://discord.gg/EcKYQfbG72"><img alt="Discord" src="https://img.shields.io/badge/Discord-加入社区-5865F2?logo=discord&logoColor=white"></a>
  <a href="#社区"><img alt="QQ Group" src="https://img.shields.io/badge/QQ群-370780878-EB1923?logo=tencentqq&logoColor=white"></a>
  <a href="https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=7a3k9813-07f8-4e13-b00c-d9d1c07d539b"><img alt="Feishu" src="https://img.shields.io/badge/飞书群-点击加入-3370FF?logo=feishu&logoColor=white"></a>
  <a href="https://x.com/tinadecoffice"><img alt="X (Twitter)" src="https://img.shields.io/badge/X-%40tinadecoffice-000000?logo=x&logoColor=white"></a>
</p>

---

## TinadecOffice 是什么？

TinadecOffice 是面向**多智能体协作**的产品族：桌面客户端、无状态网关、治理运行时、受治理的工具宿主——每一个都**独立部署、独立替换**。前端永不保存业务状态，后端永不感知界面。权限、审批、检查点、工具副作用的全部权威状态只存在于一个地方：**TinadecCore**。

**v0.2.0 已发布** —— Windows / Linux / macOS 三平台安装器。所有 HTTP / OpenAPI / SSE / WebSocket 公共契约**永久固定**在 `/api/v1`：没有 v2，没有 legacy 别名，永远不会有。

**它能做什么**

- **独立 `.NET 11` Tinadec Harness 运行时**——零第三方智能体框架绑定，基于 `Microsoft.Extensions.AI` 抽象层、原生 OpenTelemetry 与原子工具组压缩自建治理与执行循环，代码以 `MIT` 协议同步分发至 [Tinadec/TinadecCore](https://github.com/Tinadec/TinadecCore)。
- **编排一支智能体团队，而不是一个聊天机器人**——治理层负责规划、派发、评审；执行层的 worker 按需生成、权限收窄，交付证据。你随时可以批准、拒绝、委托、暂停、恢复、取消。
- **每一次写操作都关在门后**——文件、shell、git 的写入都要过审批门；每个 run 的工具清单与配置在启动时哈希冻结、不可变。
- **接入工具、外部 Harness 与多端设备**——受治理的文件 / shell / git 工具、MCP 透传、ACP 标准输入输出（`TinadecCore.AcpServer`）、`opencode serve` / Headless CLI / ConPTY 终端传输，以及跨设备 Peer 委托（`TinadecCore.Peers`）。
- **按你的方式调度模型**——模型与智能体中心：路由、provider（OpenAI Chat/Responses、Anthropic Messages 等）、逐智能体策略、不可变版本发布。
- **在一个真正的工作台里干活**——可分离面板窗口、智能体终端、run 时间线、TinaChat 频道与桌面发现/深链唤起（`tinadec-office://`）。

## 界面预览

<sub>以下截图由真实 TinadecOffice 桌面端界面配合示例模板数据采集（深色主题，1920px WebP）。</sub>

### OpenUI 智能交互卡片

智能体可直接在对话流中流式输出 **OpenUI Lang**（` ```openui `），原生渲染状态指标看板、对比矩阵、实时 Mermaid 流程图、语法高亮 Diff、可展开空间节点与交互审批/表单控件。

<p align="center">
  <img src="docs/images/screenshots/zh-openui-dashboard.webp" alt="TinadecOffice OpenUI Lang 看板：StatusCard 指标卡、对比矩阵、Mermaid 流程图与语法高亮代码差异" width="100%" />
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>内联 Diff、空间节点与操作按钮</b></p>
      <img src="docs/images/screenshots/zh-openui-spatial.webp" alt="OpenUI 代码差异、可展开 SpatialSlice 迷你节点图与 ActionGroup 操作按钮" width="100%" />
      <p align="center"><sub>语法高亮 <code>CodeDiffBlock</code>、可展开 <code>SpatialSlice</code> 迷你节点图（支持一键 Accept / Dismiss 与展开画布）以及 <code>ActionGroup</code> 操作栏。</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>高风险审批门、表单、滑块与清单</b></p>
      <img src="docs/images/screenshots/zh-openui-controls.webp" alt="OpenUI ApprovalConfirm 审批卡片、Form 表单、Selector 多选、Slider 滑块与 ScheduleTodoCard 清单" width="100%" />
      <p align="center"><sub>内置 <code>ApprovalConfirm</code> 高风险审批门、发布参数 <code>Form</code>、策略多选 <code>Selector</code>、并发 <code>Slider</code> 与可勾选 <code>ScheduleTodoCard</code>。</sub></p>
    </td>
  </tr>
</table>

### 多智能体协作与全局任务看板

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>团队协作工作台</b></p>
      <img src="docs/images/screenshots/zh-workbench.webp" alt="TinadecOffice 团队协作工作台：并行子智能体汇总、变更对比表、计划进度与右侧工具面板" width="100%" />
      <p align="center"><sub>并行 DmaEA 子智能体汇总（<code>search#1</code>、<code>engineering#1</code>）、结构化变更对比表、计划进度（<code>3/3</code>）与右侧开发快捷面板。</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>跨项目全局任务看板</b></p>
      <img src="docs/images/screenshots/zh-board.webp" alt="TinadecOffice 跨项目全局任务看板：待规划、就绪待领、进行中、待验收四列视图" width="100%" />
      <p align="center"><sub>覆盖待规划 / 就绪待领 / 进行中 / 待验收队列，汇总标签、子任务清单与实时运行状态。</sub></p>
    </td>
  </tr>
</table>

### 桌面宠物与伙伴工作台

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>统一伙伴形象库（精灵图 + Live2D）</b></p>
      <img src="docs/images/screenshots/zh-pets-library.webp" alt="TinadecOffice 伙伴形象库：内置 deepseek酱 与 GPT-Geptia 姬佩缇雅 动态宠物、四位置独立尺寸滑块与 Live2D Cubism Core 导入" width="100%" />
      <p align="center"><sub>内置动态宠物（<code>deepseek酱</code>、<code>GPT-Geptia 姬佩缇雅</code>），支持输入框 / 舞台 / 侧栏 / 悬浮球四处独立尺寸调节与自备 Live2D Cubism Core SDK 导入。</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>伙伴工作台（Partner Desk）</b></p>
      <img src="docs/images/screenshots/zh-partner-desk.webp" alt="TinadecOffice 伙伴工作台：Tina 与 Nova 伙伴对话及工作会话派发入口" width="100%" />
      <p align="center"><sub>独立的伴侣协作空间，支持日常沟通、定时巡检、频道与 Denv 连接以及一键派发项目会话。</sub></p>
    </td>
  </tr>
</table>

<details>
<summary><b>更多截图 —— 欢迎页启动台（Welcome Launchpad）</b></summary>

<p align="center">
  <img src="docs/images/screenshots/zh-welcome.webp" alt="TinadecOffice 欢迎页启动台：项目/伙伴切换、输入框桌宠与右侧快捷入口" width="100%" />
</p>

</details>

## 架构

### 前后端，严格分离

UI 只看得到 Gateway。业务状态只活在 Core 里。工具层是唯一触碰外界的东西——而且它会沿同一条线路把外界状态报回来。

<p align="center">
  <img src="docs/diagrams/out/boundary.svg" alt="前后端分离：UI、网关、Core、工具层与外部世界" />
</p>

### 一个运行时，两层智能体

DmaEA（双层模块化智能体架构）把**治理团队的智能体**和**干活的智能体**分开——团队编排能力就来自这个分层：

<p align="center">
  <img src="docs/diagrams/out/dual-layer.svg" alt="双层 DmaEA：治理层编排执行层，每一次写调用都过审批门" />
</p>

- 治理层**只编排、不落地**——它规划、派发、评审。它可以*声明*工具，但调用一律经由 Core 的派发器执行，可调用实现绝不会握在治理智能体自己手里。
- 工具权限从不隐式授予：来自包的显式 `tool_scope` 和 envelope 的显式写授权，每一次写操作仍要过**审批门**——人工或委托审查。
- 每个 worker 的工具面 = 实例授权 ∩ **run 冻结工具清单**（哈希钉死、不可变）。
- run 是持久化的：可暂停、可恢复、可取消，重启后仍能接着跑。

## 我们进行到哪一步

<p align="center">
  <img src="docs/diagrams/out/roadmap.svg" alt="路线图：已发布、正在构建、接下来" />
</p>

## 编译与安装

一个 Bun workspace 覆盖 `apps/*` 与 `TinadecGateway`：`bun install` 一次装完所有 JS 依赖，`bun.lock` 是唯一锁文件；.NET 仍由 `dotnet` 还原，仓库里不再有 npm 步骤。

**环境要求**

| 依赖 | 版本 | 用途 |
|------|------|------|
| [Bun](https://bun.sh) | ≥ 1.2 | 唯一的 JS 包管理器与脚本调度器；`npm install` 装不到 Gateway workspace |
| .NET SDK | 11.0.100+ | 由 `global.json` 固定；Core 与 Tools 目标框架为 `net11.0` |
| Node.js | 20.19+ / 22.12+ | Electron 运行时与 `node --test` 脚本 |
| Git | 任意 | 获取源码与受治理的 git 工具 |
| bubblewrap | 仅 Linux | 沙箱后端，由 `bun run setup:bwrap` 安装 |

**安装与启动**

```bash
bun install     # 全部 workspace，一份锁文件
bun run dev     # Core + Gateway + Desktop 一起启动
```

`predev` 会先编译 TinadecTools、投放固定版本的 ripgrep，并回收本仓遗留的 48730 / 48731 / 5173 端口（9222 是 Electron 调试口，只探测不清理），再启动整套服务。

| 服务 | 地址 |
|------|------|
| Desktop (Vite) | http://127.0.0.1:5173 |
| Gateway API / Docs | http://127.0.0.1:48730/docs |
| Core | http://127.0.0.1:48731 |

更细的启动与排障见 [docs/startup.md](docs/startup.md)。

<details>
<summary><b>常用开发命令</b></summary>

```bash
bun run dev              # 同时启动 Core + Gateway + Desktop
bun run dev:core         # 仅 Core（48731）
bun run dev:gateway      # 仅 Gateway（48730）
bun run dev:desktop      # 仅 Desktop（5173）
bun run build            # 工作区 + Gateway 打包 + .NET 解决方案
bun test                 # 脚本 → 工作区 → Gateway → 解决方案
```

`bun run build` 自带还原。只跑 Core 时用 `scripts/dotnet.mjs`，它在两种 shell 下都能用，并会自动清掉破坏 MSBuild 版本解析的 `Version` / `Ice-Version`：

```bash
bun scripts/dotnet.mjs restore TinadecCore/TinadecCore.slnx
bun scripts/dotnet.mjs build   TinadecCore/TinadecCore.slnx --no-restore
bun scripts/dotnet.mjs test    TinadecCore/TinadecCore.slnx --no-build
```

桌面安装包在 desktop workspace 内构建：`package:win`、`package:linux`、`package:mac`、`dist:win`、`verify:package`。

</details>

## 项目结构

```
TinadecOffice/
├── TinadecCore/              # 独立 Tinadec Harness / DmaEA 智能体治理运行时（.NET 11，同步至 Tinadec/TinadecCore）
├── TinadecGateway/           # 可选 Elysia API 门面 / 协议适配 / Peer TLS 与中继服务
├── apps/                     # TinadecApp 客户端（desktop / web / TinadecUI）
├── TinadecTools/             # TinadecTool：受治理的文件 / shell / git / MCP 工具
├── TinadecTools.Generators/  # [ToolFunction] 静态注册表源生成器
├── tests/                    # TinadecTools 测试（Core 测试位于 TinadecCore/tests/）
├── docs/                     # 产品模型、架构、安全、启动手册
└── TinadecOffice.slnx        # 根解决方案
```

## 文档

| 文档 | 用途 |
|------|------|
| [TinadecCore 产品定义与 DmaEA 架构基线](docs/tinadec-core-product-definition.zh-CN.md) | Core 定位、DmaEA、权限、配置、演化与路线图（权威基线） |
| [Harness 集成模型](docs/agent-harness-product-model.zh-CN.md) | 当前集成部署职责（[English](docs/agent-harness-product-model.en.md)） |
| [架构](docs/architecture.md) | 技术架构、端口、事件形态 |
| [启动手册](docs/startup.md) | 本地启动与故障排查 |
| [安全](docs/security.md) | 安全边界与约束 |
| [测试整理与场景基线](docs/testing-strategy.zh-CN.md) | 测试分类、清理规则与真实用户旅程 |
| [TinadecCore 打包与独立部署](docs/tinadec-core-packaging.zh-CN.md) | NuGet 包、API 发布目录与独立交付边界 |

## 社区

- **QQ 群** —— `370780878`
- **飞书群** —— [点击加入](https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=7a3k9813-07f8-4e13-b00c-d9d1c07d539b)
- **Discord** —— [discord.gg/EcKYQfbG72](https://discord.gg/EcKYQfbG72)
- **X (Twitter)** —— [@tinadecoffice](https://x.com/tinadecoffice)

## 贡献与 CLA

欢迎贡献！提交 Pull Request 之前，请先阅读[贡献指南](CONTRIBUTING.zh-CN.md)
并签署我们的[贡献者许可协议（CLA）](CLA.zh-CN.md)（[English](CLA.md)）。

签署 CLA 即向项目方授予**永久、不可撤销、全球范围内**的权利，可对您的贡献
进行使用、修改、再许可与商业化开发——包括在本项目于开源与闭源之间切换时
继续使用。签署与检查由 CLA Assistant 处理，请按 Pull Request 上 CLA Assistant
提供的签署链接完成操作；仓库 GitHub Actions 不再收集签名或执行 CLA 检查。

## 团队

Tinadec 团队 —— 日常建设 TinadecOffice 的人。

<table>
  <tr>
    <td align="center" width="140">
      <a href="https://github.com/wwiinnddyy"><img src="https://github.com/wwiinnddyy.png?size=160" width="96" height="96" alt="lincube" /></a><br />
      <sub><b>lincube</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/wwiinnddyy">@wwiinnddyy</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/chenjintang-shrimp"><img src="https://github.com/chenjintang-shrimp.png?size=160" width="96" height="96" alt="陈晋瑭" /></a><br />
      <sub><b>陈晋瑭</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/chenjintang-shrimp">@chenjintang-shrimp</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/XMZO"><img src="https://github.com/XMZO.png?size=160" width="96" height="96" alt="XMZO" /></a><br />
      <sub><b>XMZO</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/XMZO">@XMZO</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/Programmer-MrWang"><img src="https://github.com/Programmer-MrWang.png?size=160" width="96" height="96" alt="Wang Haoyu" /></a><br />
      <sub><b>Wang Haoyu</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/Programmer-MrWang">@Programmer-MrWang</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/WSXYT"><img src="https://github.com/WSXYT.png?size=160" width="96" height="96" alt="ws xyt" /></a><br />
      <sub><b>ws xyt</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/WSXYT">@WSXYT</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/Qziky"><img src="https://github.com/Qziky.png?size=160" width="96" height="96" alt="Qziky" /></a><br />
      <sub><b>Qziky</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/Qziky">@Qziky</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/Ink-dark"><img src="https://github.com/Ink-dark.png?size=160" width="96" height="96" alt="Ink-dark" /></a><br />
      <sub><b>Ink-dark</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/Ink-dark">@Ink-dark</a></sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="140">
      <a href="https://github.com/adminlby"><img src="https://github.com/adminlby.png?size=160" width="96" height="96" alt="admin" /></a><br />
      <sub><b>admin</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/adminlby">@adminlby</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/doudou0720"><img src="https://github.com/doudou0720.png?size=160" width="96" height="96" alt="doudou0720" /></a><br />
      <sub><b>doudou0720</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/doudou0720">@doudou0720</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/fhzit"><img src="https://github.com/fhzit.png?size=160" width="96" height="96" alt="HelloFHZ" /></a><br />
      <sub><b>HelloFHZ</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/fhzit">@fhzit</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/HelloCHLdev"><img src="https://github.com/HelloCHLdev.png?size=160" width="96" height="96" alt="HelloCHLdev" /></a><br />
      <sub><b>HelloCHLdev</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/HelloCHLdev">@HelloCHLdev</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/MKStoler1024"><img src="https://github.com/MKStoler1024.png?size=160" width="96" height="96" alt="MKStoler1024" /></a><br />
      <sub><b>MKStoler1024</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/MKStoler1024">@MKStoler1024</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/Morieity"><img src="https://github.com/Morieity.png?size=160" width="96" height="96" alt="Morieity" /></a><br />
      <sub><b>Morieity</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/Morieity">@Morieity</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/yuanbenxin"><img src="https://github.com/yuanbenxin.png?size=160" width="96" height="96" alt="本新同学" /></a><br />
      <sub><b>本新同学</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/yuanbenxin">@yuanbenxin</a></sub>
    </td>
  </tr>
</table>

## 贡献者

上表[团队](#团队)之外的贡献者。本表由 [all-contributors](https://allcontributors.org) 依据 [`.all-contributorsrc`](.all-contributorsrc) 生成 —— 不手工编辑 —— 且刻意不收录团队成员。

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/hzeyu3958-cloud"><img src="https://avatars.githubusercontent.com/u/258392117?v=4?s=80" width="80px;" alt="yangyang"/><br /><sub><b>yangyang</b></sub></a><br /><a href="https://github.com/Tinadec/TinadecOffice/commits?author=hzeyu3958-cloud" title="Code">💻</a> <a href="#security-hzeyu3958-cloud" title="Security">🛡️</a> <a href="#ideas-hzeyu3958-cloud" title="Ideas, Planning, & Feedback">🤔</a> <a href="https://github.com/Tinadec/TinadecOffice/issues?q=author%3Ahzeyu3958-cloud" title="Bug reports">🐛</a></td>
    </tr>
  </tbody>
  <tfoot>
    <tr>
      <td align="center" size="13px" colspan="7">
        <img src="https://raw.githubusercontent.com/all-contributors/all-contributors-cli/1b8533af435da9854653492b1327a23a4dbd0a10/assets/logo-small.svg">
          <a href="https://all-contributors.js.org/docs/en/bot/usage">Add your contributions</a>
        </img>
      </td>
    </tr>
  </tfoot>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

完整提交记录见 [GitHub 贡献者图谱](https://github.com/Tinadec/TinadecOffice/graphs/contributors)。提交元数据中的自动化与 AI 身份不计入贡献者。

## Star 历史

<a href="https://star-history.com/#Tinadec/TinadecOffice&Date">
  <img src="https://api.star-history.com/svg?repos=Tinadec/TinadecOffice&type=Date" alt="Star History Chart" />
</a>

## 许可证

Copyright (c) 2026 Lincube

| 范围 | 许可证 | 位置 |
|------|--------|------|
| TinadecOffice 整体（含 `apps/desktop`、`apps/web`、`apps/TinadecUI`、`docs`、`scripts`） | `GPL-3.0-or-later` | [`LICENSE`](LICENSE) |
| `TinadecCore`（`TinadecCore/` 下全部 27 个 MIT 模块与 NuGet 包，主公开入口为 `Contracts`/`Abstractions`/`Runtime`/`AspNetCore`） | `MIT` | [`TinadecCore/LICENSE`](TinadecCore/LICENSE) |
| `TinadecGateway`（`TinadecGateway/`） | `AGPL-3.0-or-later` | [`TinadecGateway/LICENSE`](TinadecGateway/LICENSE) |
| `TinadecTools`（`TinadecTools/` 与 `TinadecTools.Generators/`） | `AGPL-3.0-or-later` | [`TinadecTools/LICENSE`](TinadecTools/LICENSE) |

第三方归属见 [`NOTICE`](NOTICE)。`TinadecTools.Generators` 继承 `TinadecTools/LICENSE`，不单独提供 LICENSE 文件。组合分发需满足最严格组件的义务（Gateway/Tools 的 AGPL-3.0 第13条网络服务条款）。
