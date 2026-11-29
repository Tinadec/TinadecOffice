<h1 align="center">TinadecCore</h1>

<p align="center">
  <b>The agent runtime of the Tinadec product family — orchestrating agents in a governable, pausable, recoverable environment.</b><br/>
  Tinadec 产品族的智能体运行时——让多个智能体在可管、可停、可恢复的环境里协作。
</p>

<p align="center">
  <a href="README.md"><img alt="English" src="https://img.shields.io/badge/English-current-2ea44f"></a>
  <a href="README.zh-CN.md"><img alt="中文" src="https://img.shields.io/badge/简体中文-README.zh--CN.md-d9d9d9"></a>
</p>

<p align="center">
  <img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-green">
  <img alt=".NET" src="https://img.shields.io/badge/.NET-11-512BD4?logo=dotnet">
  <img alt="Storage" src="https://img.shields.io/badge/Storage-SQLite%20%2B%20PostgreSQL-336791">
  <img alt="Platforms" src="https://img.shields.io/badge/Platforms-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-2ea44f">
</p>

<p align="center">
  <a href="https://github.com/Tinadec/TinadecCore/commits"><img alt="Commits last month" src="https://img.shields.io/github/commit-activity/m/Tinadec/TinadecCore?labelColor=32b583&color=12b76a"></a>
  <a href="https://discord.gg/EcKYQfbG72"><img alt="Discord" src="https://img.shields.io/badge/Discord-Community-5865F2?logo=discord&logoColor=white"></a>
  <a href="https://x.com/tinadecoffice"><img alt="X" src="https://img.shields.io/badge/X-%40tinadecoffice-000000?logo=x&logoColor=white"></a>
</p>

---

TinadecCore provides **Tinadec Harness**, an independent **.NET 11** runtime for agent orchestration, durable state, and multi-protocol execution—free of any external agent-framework fork and built directly on `Microsoft.Extensions.AI` 11. Every core capability of [TinadecOffice](https://github.com/Tinadec/TinadecOffice) — dual-layer orchestration (DmaEA), the durable run engine, permission and approval machinery, peer delegation, ACP tooling, and tool-provider contracts — lives here. Office is the UI; Core is the runtime.

We publish it under the MIT license so you can embed it, modify it, and build your own agent system on top of it without asking permission.

## When to use

- You are building an agent system for production, not a chat demo
- You want a two-layer architecture with separation between governance and execution
- You need runs that pause, resume, cancel, and recover across process restarts
- You care about governance: permissions as data, per-run frozen tool manifests, auditable approvals
- You want provider choice (OpenAI-compatible, Anthropic, CLI harnesses) to be swappable
- You prefer a mountable ASP.NET Core HTTP layer over adopting a monolith

## Key features

- **DmaEA dual-layer orchestration** — an *operation* layer (meeting / planner / supervisor) orchestrates a permission-scoped *execution* layer of spawned workers. Governance agents declare tools but never execute them; Core owns dispatch
- **Durable full-duplex runs** — idempotent admission, context revisions, task graphs, spawn budgets, pause / resume / cancel, restart recovery via leased checkpoints
- **Governance as permission data** — capability grants, resource-envelope boundaries, per-call approval gates (human, delegated reviewer gates, or pre-authorized leases), all audited
- **Governed tool plane** — a versioned tool-provider contract; [TinadecTools](https://github.com/Tinadec/TinadecOffice/tree/main/TinadecTools) (files / shell / git) and MCP servers behind one manifest, hash-frozen per run
- **Independent Tinadec Harness & multi-protocol transports** — unified execution loop (`HarnessRuntimeAdapter`) over `Microsoft.Extensions.AI` 11 supporting OpenAI / OpenAI Responses, Anthropic Messages, ACP stdio, `opencode serve`, headless CLI agents, and ConPTY TUI sessions
- **Model & agent center** — provider instances, routes, per-agent model policies, pinned at run admission
- **AcpServer (`TinadecCore.AcpServer`)** — Agent Client Protocol server over stdio (`initialize`, `session/new`, `session/prompt`, `session/cancel`, `session/update`)
- **Cross-device peer delegation (`TinadecCore.Peers`)** — TLS/relay peer discovery, remote capability routing, and federated execution across nodes
- **Immutable versioning everywhere** — Agent/Mode/Prompt versions, ETag revisions, immutable published configuration
- **Companion domain** — companion identity, profile, memory, skill/connection bindings, conversations, runs, and autonomous activity
- **Exploration domain** — exploration graph, asset coverage, summaries, plan ledger, context summaries
- **Image attachment multimodal** — HTTP provider explicitly configured, ACP reads capability snapshot; default single image 20 MiB, max 8 per turn, hard cap 32 MiB per image
- **Multi-directory workspace with per-file authorization** — single-file permissions do not extend to parent directories
- **Candidate promotion evaluation gate** — paired evaluation, weighted pass rate, regression cap; promotion requires a passing `eval_run_id`
- **Storage abstraction** — EF Core LINQ surface; SQLite out of the box, PostgreSQL when you need it; vectors via sqlite-vec or pgvector
- **Embeddable HTTP layer** — mount Core routes into your own host: `AddTinadecCoreHttp()` + `MapTinadecCore()`. Public contracts are provider-neutral

## Architecture overview

Core splits cleanly into public API layers (`Contracts`, `Abstractions`, `AspNetCore`, `Runtime`), runtime domains (`Governance`, `AgentLoop`, `Engine`, `Execution`, `Runtime/Context`), protocol & transport adapters (`Providers`, `CliAgents`, `Acp`, `AcpServer`, `Tui`, `OpenCode`), and extensible modules (`Memory`, `Permissions`, `Tools`, `Mcp`, `Skills`, `Companion`, `Exploration`, `Peers`, `TinaChat`, `Gateway`, `Hosting`).

<p align="center">
  <img src="docs/assets/dual-layer.svg" alt="Dual-layer DmaEA: the operation layer orchestrates the execution layer, with an approval gate on every write" width="100%" />
</p>

## Packages

The public surface consists of four discoverable NuGet packages (`0.1.0-preview.1` on `.NET 11`):

| Package | Role |
|---------|------|
| `TinadecCore.Contracts` | HTTP DTOs, event envelopes, provider-neutral data types |
| `TinadecCore.Abstractions` | Core ports and module-registration abstractions |
| `TinadecCore.Runtime` | The full composition root |
| `TinadecCore.AspNetCore` | Mountable ASP.NET Core HTTP layer (`AddTinadecCoreHttp()` / `MapTinadecCore()`) for any host |

```bash
dotnet add package TinadecCore.Runtime --version 0.1.0-preview.1
dotnet add package TinadecCore.AspNetCore --version 0.1.0-preview.1
```

All **27** Core modules set `IsPackable=true` under MIT: besides the 4 discoverable public packages above, the other 23 implementation packages (22 `TinadecCore.Runtime` dependency packages plus `TinadecCore.AcpServer`) are restored from the same feed, unlisted from search, and not part of the stable public API.

To build, test, pack, and verify from source (standalone `TinadecCore` root on `.NET 11`):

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

If you work inside the parent `TinadecOffice` monorepo, you can run equivalent commands via `bun scripts/dotnet.mjs ... TinadecCore/TinadecCore.slnx` (or inside `TinadecCore/`), and build the standalone API container with `docker build -f Api/Dockerfile .`.

Release flow, package boundaries, CI automation (`.github/workflows/core-pack.yml`), and standalone API deployment are documented in the [packaging guide](docs/tinadec-core-packaging.zh-CN.md) and [NuGet matrix](docs/NUGET.md).

## Why this repository exists

- **We MIT-licensed the foundation deliberately.** You can embed TinadecCore in a commercial product, an internal platform, or another open-source project — no strings, no copyleft on the Core. (The products built *on* it have their own licenses; see the [TinadecOffice LICENSE table](https://github.com/Tinadec/TinadecOffice#license).)
- **One authoritative source, unified mirror.** Changes originate in `TinadecOffice/TinadecCore/` and sync cleanly into `Tinadec/TinadecCore` (`Office` and `main` branches) so standalone CI, NuGet publishing, and source consumers stay identical.
- **Your project can do the same thing.** If you build on TinadecCore, you'll eventually need to change it — a new tool authorizer, a storage backend, an orchestration rule. Fork it, make it fit, and when your change would help others, **send it back as a PR to this repository**. Core stays product-neutral and portable; the stuff that's specific to your product stays in your repo.
- **The loop is the product.** Office feeds Core; external users feed Core; Core ships back improved frameworks for everyone. That loop is why the repo exists.

> [!TIP]
> The bar for a Core PR is: *would this help some agent system that isn't TinadecOffice?* If yes, it belongs here. If no, keep it in your product layer — that's what the package boundary is for.

## Thanks

- **Everyone who sends a PR** — including the ones we end up not merging. A rejected PR is still time you spent making this better.

## Community

- **Discord** — [discord.gg/EcKYQfbG72](https://discord.gg/EcKYQfbG72)
- **QQ 群** — `370780878`
- **飞书群** — [点击加入](https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=7a3k9813-07f8-4e13-b00c-d9d1c07d539b)
- **X (Twitter)** — [@tinadecoffice](https://x.com/tinadecoffice)
- Issues and PRs: [Tinadec/TinadecCore](https://github.com/Tinadec/TinadecCore) (`Office` / `main`) and [Tinadec/TinadecOffice](https://github.com/Tinadec/TinadecOffice) — report standalone Core packaging or runtime issues on `Tinadec/TinadecCore`.

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 Lincube.

*Embedding note for vendor checkers: TinadecCore carries MIT for every module under this directory (`PackageLicenseExpression=MIT` is set centrally in `Directory.Build.props`).*
