# 参与 TinadecOffice 贡献指南

感谢您对 **TinadecOffice** 的关注与贡献！

在提交 Pull Request 之前，请先阅读[贡献者许可协议（CLA）](CLA.zh-CN.md)
（[English](CLA.md)）——**任何带来新贡献的 Pull Request 都会在其作者签署 CLA
之前被阻止合并。**

## 目录

- [行为准则](#行为准则)
- [许可证与所有权](#许可证与所有权)
- [贡献者许可协议（CLA）](#贡献者许可协议cla)
- [如何贡献](#如何贡献)
  - [缺陷与功能请求](#缺陷与功能请求)
  - [Pull Request](#pull-request)
  - [签署 CLA](#签署-cla)
- [开发工作流](#开发工作流)
  - [环境要求](#环境要求)
  - [工作区初始化](#工作区初始化)
  - [构建与测试](#构建与测试)
  - [Dev container](#dev-container)
- [项目约定](#项目约定)
- [法律](#法律)

## 行为准则

请保持友善与建设性。任何项目空间中均不容忍骚扰与人身攻击。

## 许可证与所有权

TinadecOffice 是一个**多许可证仓库**。各许可证的精确范围见
[README](README.zh-CN.md#许可证) 与 [`NOTICE`](NOTICE)：

| 范围 | 许可证 |
|------|--------|
| TinadecOffice 整体（apps、docs、scripts） | `GPL-3.0-or-later` |
| `TinadecCore` | `MIT` |
| `TinadecGateway` | `AGPL-3.0-or-later` |
| `TinadecTools`（含 Generators） | `AGPL-3.0-or-later` |

**请注意：** 向本项目贡献**并非**所有权的转移。您的贡献仍归您所有；签署 CLA
后，您向项目方授予**永久、不可撤销、全球范围内**的权利，使其可以在其选择的
任何许可条款下使用、修改、再许可、分许可并分发您的贡献——包括商业或闭源
条款，也包括在本项目（或其任何部分）于开源与闭源之间切换时继续使用您的贡献。
作为交换，您保留 CLA 中描述的自身权利。

## 贡献者许可协议（CLA）

每位贡献者都必须在**其 Pull Request 被合并之前**签署 CLA。CLA 赋予项目方：

- **接受、修改、返工与删除**贡献的权利；
- **再许可、分许可或双重许可**贡献的权利，包括在本项目于开源与闭源之间切换
  时继续使用贡献；
- 来自每位贡献者的**著作权与专利权许可**，且为永久、全球、非独占、免费、
  不可撤销；
- 确认贡献为**原创**、且贡献者有权提交的保证。

完整文本： [CLA.zh-CN.md](CLA.zh-CN.md) · [CLA.md](CLA.md)。

若您代表雇主贡献，请确保您已获得相应授权。

## 如何贡献

### 缺陷与功能请求

请创建[Issue](https://github.com/Tinadec/TinadecOffice/issues)，给出清晰的
标题与描述，包含复现步骤、预期行为与实际行为；缺陷请注明所用版本。

### Pull Request

1. **Fork** 本仓库，并创建描述性分支名（`feat/…`、`fix/…`、`docs/…`）。
2. **保持 Pull Request 小且聚焦**，一个逻辑变更对应一个 PR。
3. **遵循项目约定**（见[项目约定](#项目约定)）。
4. 推送前**在本地运行相关检查**（见[构建与测试](#构建与测试)）。
5. 通过 CLA Assistant **签署 CLA**（见[签署 CLA](#签署-cla)）。

### 签署 CLA

请先阅读 [CLA.zh-CN.md](CLA.zh-CN.md) 或 [CLA.md](CLA.md)，再按 Pull Request
上 CLA Assistant 提供的签署链接完成签署，并在合并前确认 PR 的 CLA 状态。

签署与检查由 CLA Assistant 处理，不再通过仓库 GitHub Actions 执行。
旧 Discussion 和 PR 评论签署流程已退役；[历史签名记录](signatures/README.md)
保留用于审计。

## 开发工作流

### 环境要求

- **Node.js 24.x** —— CI 基线；Electron 运行时与 `node --test` 脚本
- **Bun 1.3.14+** —— 全仓唯一的 JS 包管理器与脚本运行器，包含 `TinadecGateway`
- **.NET SDK 11.0.100+** —— 由 `global.json` 固定；Core 与 Tools 目标框架为 `net11.0`
- **Git**
- **仅 Linux：** 沙箱后端需要 `bubblewrap`（`bun run setup:bwrap`，依赖
  `build-essential pkg-config meson ninja-build libcap-dev`）；运行 Electron
  桌面窗口还需要 Electron 运行库（Ubuntu 24.04 下为 `xvfb`、`libnss3`、
  `libgtk-3-0t64`、`libatk1.0-0t64`、`libatk-bridge2.0-0t64`、`libcups2t64`、
  `libdrm2`、`libgbm1`、`libasound2t64`、`libxkbcommon0`、`libxcomposite1`、
  `libxdamage1`、`libxfixes3`、`libxrandr2`）
- ripgrep 由 `scripts/setup-ripgrep.mjs` 自动暂存（`bun run dev` 期间或
  `bun run setup:rg`）

### 工作区初始化

```bash
bun install --frozen-lockfile   # 全部 workspace（apps/* 与 TinadecGateway）
bun run ai:workspace:setup      # 可选：链接本地 plan/wiki/skill 目录
```

`package-lock.json` 已删除；`bun.lock` 是唯一锁文件，不再使用 `npm`。

### 构建与测试

```bash
bun run build                             # 构建工作区、Gateway 打包与 .NET 解决方案
bun run test                              # 运行脚本、工作区（含 Gateway）与 .NET 测试
bun run --cwd apps/desktop check:drift    # 重新生成桌面 OpenAPI 客户端，有差异即失败
```

请使用 `bun run test` 而不是 `bun test`：后者会启动 Bun 内置测试运行器，不会执行
`test` 脚本。`check:drift` 位于 desktop workspace，根目录没有 `check:drift` 脚本。

### Dev container

[`.devcontainer/`](.devcontainer/) 会准备带 Node.js 24、Bun 1.3.14、.NET SDK 11.0.100、
bubblewrap 构建依赖与 Electron 运行库的 Ubuntu 24.04 环境。容器内没有显示器，请运行
`bun run dev:core`、`bun run dev:gateway` 与 `bun run dev:web`
（http://127.0.0.1:5174）；Electron 桌面窗口（`bun run dev:desktop`）通常在宿主
运行，或通过 X 转发显示。

改动 `TinadecCore/`、`TinadecTools/`、`TinadecGateway/src/` 或生成的客户端的
Pull Request，应通过 `main` 分支上相应的 CI 工作流——`CI — Core & Tools (.NET 11)`、
`CI — App Layer`、`CI — Gateway & Contracts` 与 `CI — Unified Gates (Core & Office UI)`。
契约漂移是 Gateway & Contracts / Unified Gates 内的一个步骤，并非独立工作流。
独立的 CLA Assistant 检查同样必须通过。

## 项目约定

- 遵循各区域的 `AGENTS.md` 指引（`apps/desktop`、`apps/TinadecUI`、
  `TinadecCore`、`TinadecGateway` 等）。
- 保持 API 契约稳定：改动路由或 DTO 时重新生成 OpenAPI 快照与
  `schema.d.ts`（`bun run --cwd apps/desktop check:drift`）。
- 未经 PR 讨论，不引入新依赖。

## 法律

提交贡献即表示您同意受[贡献者许可协议](CLA.zh-CN.md)的约束。如有疑问，请在本
仓库创建标题为「CLA」的 Issue。
