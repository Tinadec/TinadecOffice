<p align="center">
  <img src="docs/images/poster.webp" alt="TinadecOffice — 当 Agent 开始协同工作 · Agent Teamwork" width="100%" />
</p>

<h1 align="center">TinadecOffice</h1>

<p align="center">
  <b>An AI-agent workbench built on a strict frontend/backend split and a dual-layer agent runtime.</b><br/>
  一款基于严格前后端分离与双层智能体运行时（DmaEA）的 AI 智能体工作台。
</p>

<p align="center">
  <a href="README.md"><img alt="English" src="https://img.shields.io/badge/English-current-2ea44f"></a>
  <a href="README.zh-CN.md"><img alt="中文" src="https://img.shields.io/badge/简体中文-README.zh--CN.md-d9d9d9"></a>
</p>

<p align="center">
  <a href="https://github.com/Tinadec/TinadecOffice/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Tinadec/TinadecOffice?include_prereleases&logo=github&color=4c1"></a>
  <a href="#license"><img alt="License" src="https://img.shields.io/badge/License-GPL--3.0%20%2B%20MIT%20%2B%20AGPL--3.0-blue"></a>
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
  <a href="https://discord.gg/EcKYQfbG72"><img alt="Discord" src="https://img.shields.io/badge/Discord-Join%20the%20community-5865F2?logo=discord&logoColor=white"></a>
  <a href="#community"><img alt="QQ Group" src="https://img.shields.io/badge/QQ%20Group-370780878-EB1923?logo=tencentqq&logoColor=white"></a>
  <a href="https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=7a3k9813-07f8-4e13-b00c-d9d1c07d539b"><img alt="Feishu" src="https://img.shields.io/badge/Feishu-Join%20the%20group-3370FF?logo=feishu&logoColor=white"></a>
  <a href="https://x.com/tinadecoffice"><img alt="X (Twitter)" src="https://img.shields.io/badge/X-%40tinadecoffice-000000?logo=x&logoColor=white"></a>
</p>

---

## What is TinadecOffice?

TinadecOffice is a **product family for multi-agent collaboration**: every piece — the desktop app, the stateless gateway, the governance runtime, and the governed tool host — ships and can be replaced **independently**. The frontend never holds business state; the backend never knows about pixels. All authority over permissions, approvals, checkpoints, and tool side effects lives in exactly one place: **TinadecCore**.

**v0.2.0 is live** — signed installers for Windows, Linux and macOS. All public HTTP / OpenAPI / SSE / WebSocket contracts are permanently fixed at `/api/v1`: no v2, no legacy aliases, ever.

**What it can do**

- **Independent `.NET 11` Tinadec Harness** — self-contained orchestration & governance runtime with zero third-party agent-framework dependency (`Microsoft.Extensions.AI` abstractions + OpenTelemetry + atomic tool-group compaction), mirrored to [Tinadec/TinadecCore](https://github.com/Tinadec/TinadecCore) under `MIT`.
- **Orchestrate agent teams, not one chatbot** — a governance layer plans, dispatches and reviews; an execution layer of scoped workers delivers evidence. You approve, reject, delegate, pause, resume or cancel at any point.
- **Keep every mutation behind a gate** — every write (file, shell, git) waits at an approval gate; each run freezes its tool manifest and configuration, hash-pinned and immutable.
- **Plug in tools, CLI harnesses & outside worlds** — governed file / shell / git tools plus MCP passthrough, ACP stdio (`TinadecCore.AcpServer`), `opencode serve`, headless CLI / ConPTY TUI transports, and cross-device peer delegation (`TinadecCore.Peers`).
- **Drive models your way** — a model & agent center with routes, providers (OpenAI Chat/Responses & Anthropic Messages), per-agent policies and immutable version publishing.
- **Work in a real workbench** — detachable panel windows, an agent terminal, run timelines, TinaChat rooms, and desktop discovery/deep-link integration (`tinadec-office://`).

## Screenshots

<sub>Captured from the live TinadecOffice desktop UI with sample template data (dark theme, 1920px WebP).</sub>

### OpenUI interactive responses

Agents stream **OpenUI Lang** (` ```openui `) directly inside chat replies — rendering native status dashboards, comparison matrices, live Mermaid flowcharts, syntax-highlighted diffs, expandable spatial slices, and interactive approval/config controls.

<p align="center">
  <img src="docs/images/screenshots/en-openui-dashboard.webp" alt="TinadecOffice OpenUI Lang dashboard with StatusCard grid, ComparisonTable, live Mermaid flowchart, and syntax-highlighted CodeDiffBlock" width="100%" />
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>Inline diff, SpatialSlice &amp; actions</b></p>
      <img src="docs/images/screenshots/en-openui-spatial.webp" alt="OpenUI inline code diff, expandable SpatialSlice mini node graph with Accept/Dismiss buttons, and ActionGroup" width="100%" />
      <p align="center"><sub>Syntax-highlighted <code>CodeDiffBlock</code>, expandable <code>SpatialSlice</code> mini-graph (with one-click Accept / Dismiss &amp; Expand Canvas), and <code>ActionGroup</code> buttons.</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>Interactive approvals, forms &amp; checklists</b></p>
      <img src="docs/images/screenshots/en-openui-controls.webp" alt="OpenUI ApprovalConfirm card, Form, multi-select Selector, Slider, and ScheduleTodoCard rendered inside chat" width="100%" />
      <p align="center"><sub>High-risk <code>ApprovalConfirm</code> gate, release parameter <code>Form</code>, multi-select <code>Selector</code>, concurrency <code>Slider</code>, and checkable <code>ScheduleTodoCard</code>.</sub></p>
    </td>
  </tr>
</table>

### Multi-agent workbench &amp; task board

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>Team workbench</b></p>
      <img src="docs/images/screenshots/en-workbench.webp" alt="TinadecOffice team workbench showing parallel sub-agent output, diff table, plan progress, and developer tool dock" width="100%" />
      <p align="center"><sub>Parallel DmaEA sub-agent summaries (<code>search#1</code>, <code>engineering#1</code>), diff table, plan progress (<code>3/3</code>), and quick-launch tool dock.</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>Global task board</b></p>
      <img src="docs/images/screenshots/en-board.webp" alt="TinadecOffice global task board across Backlog, Ready, In Progress, and In Review columns" width="100%" />
      <p align="center"><sub>Cross-project Backlog / Ready / In Progress / In Review queue with labels, checklists, and live run indicators.</sub></p>
    </td>
  </tr>
</table>

### Desktop pets &amp; Partner Desk

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><b>Unified Companion Avatar &amp; Pet Library</b></p>
      <img src="docs/images/screenshots/en-pets-library.webp" alt="TinadecOffice Unified Companion Avatar Library showing deepseek and GPT-Geptia chibi pets, live display size sliders, and BYO Live2D Cubism Core import" width="100%" />
      <p align="center"><sub>Built-in animated pixel/chibi pets (<code>deepseek酱</code>, <code>GPT-Geptia</code>), per-slot live size sliders (composer, stage, sidebar, capsule), and BYO Live2D Cubism Core SDK support.</sub></p>
    </td>
    <td width="50%" valign="top">
      <p align="center"><b>Partner Desk</b></p>
      <img src="docs/images/screenshots/en-partner-desk.webp" alt="TinadecOffice Partner Desk with Tina and Nova companion conversations" width="100%" />
      <p align="center"><sub>Dedicated companion workspace for daily check-ins, schedules, Denv channel bridges, and dispatching project sessions.</sub></p>
    </td>
  </tr>
</table>

<details>
<summary><b>More screenshots — Welcome Launchpad</b></summary>

<p align="center">
  <img src="docs/images/screenshots/en-welcome.webp" alt="TinadecOffice Welcome Launchpad with project/companion toggle, composer pet, and developer tool dock" width="100%" />
</p>

</details>

## Architecture

### Frontend and backend, strictly separated

The UI only ever sees the gateway. Business state lives in Core alone. The tool layer is the only thing that touches the outside world — and it reports state back up the same wires.

<p align="center">
  <img src="docs/diagrams/out/boundary.svg" alt="Frontend/backend separation: UI, gateway, core, tool layer and the outside world" />
</p>

### One runtime, two layers of agents

DmaEA (Dual-layer Modular Agent Architecture) separates **the agents that govern the team** from **the agents that do the work** — that separation is the team-orchestration capability:

<p align="center">
  <img src="docs/diagrams/out/dual-layer.svg" alt="Dual-layer DmaEA: the operation layer orchestrates the execution layer, with an approval gate on every write" />
</p>

- The operation layer **governs instead of executing** — it plans, dispatches and reviews. It may *declare* tools, but the calls only ever run through Core's dispatcher; nothing executes in a governance agent's own hands.
- Tool access is never implicit: it comes from an explicit pack `tool_scope` and an explicit write grant, and every mutation still passes the **approval gate** — human or delegated.
- Every worker's tool surface = its instance grant ∩ the **run-frozen tool manifest** (hash-pinned, immutable).
- Runs are durable: pause, resume, cancel — and recover across restarts.

## Where we are

<p align="center">
  <img src="docs/diagrams/out/roadmap.svg" alt="Roadmap: shipped, building now, and next up" />
</p>

## Build & install

One Bun workspace covers `apps/*` and `TinadecGateway`: a single `bun install` installs every JS dependency and `bun.lock` is the only lockfile. .NET still restores through `dotnet` — there is no npm step any more.

**Prerequisites**

| Requirement | Version | Why |
|------|------|------|
| [Bun](https://bun.sh) | ≥ 1.2 | The only JS package manager and script runner; `npm install` misses the Gateway workspace |
| .NET SDK | 11.0.100+ | Pinned by `global.json`; Core and Tools target `net11.0` |
| Node.js | 20.19+ / 22.12+ | Electron's runtime and the `node --test` scripts |
| Git | any | Source checkout and the governed git tools |
| bubblewrap | Linux only | Sandbox backend, installed by `bun run setup:bwrap` |

**Install and run**

```bash
bun install     # every workspace, one lockfile
bun run dev     # Core + Gateway + Desktop together
```

`predev` compiles TinadecTools, stages a pinned ripgrep, and reclaims ports 48730 / 48731 / 5173 from this repo's own leftovers (9222 is only probed, since it is Electron's DevTools port) before the stack starts.

| Service | Address |
|------|------|
| Desktop (Vite) | http://127.0.0.1:5173 |
| Gateway API / Docs | http://127.0.0.1:48730/docs |
| Core | http://127.0.0.1:48731 |

Startup details and troubleshooting live in [docs/startup.md](docs/startup.md).

<details>
<summary><b>Development commands</b></summary>

```bash
bun run dev              # Core + Gateway + Desktop together
bun run dev:core         # Core only (48731)
bun run dev:gateway      # Gateway only (48730)
bun run dev:desktop      # Desktop only (5173)
bun run build            # workspaces + Gateway bundle + .NET solution
bun test                 # scripts → workspaces → Gateway → solution
```

`bun run build` restores on its own. For a Core-only loop, `scripts/dotnet.mjs` wraps `dotnet` in both shells — it clears the `Version` / `Ice-Version` variables that break MSBuild version parsing:

```bash
bun scripts/dotnet.mjs restore TinadecCore/TinadecCore.slnx
bun scripts/dotnet.mjs build   TinadecCore/TinadecCore.slnx --no-restore
bun scripts/dotnet.mjs test    TinadecCore/TinadecCore.slnx --no-build
```

Desktop installers are built from the desktop workspace: `package:win`, `package:linux`, `package:mac`, `dist:win`, `verify:package`.

</details>

## Repository layout

```
TinadecOffice/
├── TinadecCore/              # Independent Tinadec Harness / DmaEA runtime (.NET 11, mirrored to Tinadec/TinadecCore)
├── TinadecGateway/           # optional Elysia API facade / protocol adapter + peer TLS/relay server
├── apps/                     # TinadecApp clients (desktop / web / TinadecUI)
├── TinadecTools/             # TinadecTool: governed file / shell / git / MCP tools
├── TinadecTools.Generators/  # [ToolFunction] static-registry source generator
├── tests/                    # TinadecTools tests (Core tests live under TinadecCore/tests/)
├── docs/                     # product model, architecture, security, startup guides
└── TinadecOffice.slnx        # root solution
```

## Documentation

| Document | Purpose |
|----------|---------|
| [Core product definition & DmaEA baseline](docs/tinadec-core-product-definition.zh-CN.md) | Authoritative: positioning, DmaEA, permissions, evolution, roadmap |
| [Harness integration model](docs/agent-harness-product-model.zh-CN.md) | Integration/deployment responsibilities ([English](docs/agent-harness-product-model.en.md)) |
| [Architecture](docs/architecture.md) | Technical architecture, ports, event shapes |
| [Startup guide](docs/startup.md) | Local startup & troubleshooting |
| [Security](docs/security.md) | Security boundaries and constraints |
| [Core packaging & standalone deployment](docs/tinadec-core-packaging.zh-CN.md) | NuGet packages, API publish directory, delivery boundary |

## Community

- **Discord** — [discord.gg/EcKYQfbG72](https://discord.gg/EcKYQfbG72)
- **QQ Group** — `370780878`
- **Feishu Group** — [join via link](https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=7a3k9813-07f8-4e13-b00c-d9d1c07d539b)
- **X (Twitter)** — [@tinadecoffice](https://x.com/tinadecoffice)

## Contributing & CLA

We welcome contributions! Before opening a pull request, please read the
[Contributing guide](CONTRIBUTING.md) and sign our
[Contributor License Agreement (CLA)](CLA.md)
([中文](CLA.zh-CN.md)).

Signing the CLA grants the project owner a perpetual, irrevocable, worldwide
right to use, modify, relicense and commercially exploit your contribution —
including moving the project between open-source and closed-source licensing.
Signing and checks are handled by CLA Assistant. Follow the signing link
provided by CLA Assistant on your pull request; repository GitHub Actions no
longer collect signatures or run CLA checks.

## Team

The Tinadec team — the people building TinadecOffice day to day.

<table>
  <tr>
    <td align="center" width="140">
      <a href="https://github.com/wwiinnddyy"><img src="https://github.com/wwiinnddyy.png?size=160" width="96" height="96" alt="lincube" /></a><br />
      <sub><b>lincube</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/wwiinnddyy">@wwiinnddyy</a></sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/chenjintang-shrimp"><img src="https://github.com/chenjintang-shrimp.png?size=160" width="96" height="96" alt="Chen Jintang" /></a><br />
      <sub><b>Chen Jintang</b></sub><br />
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
      <a href="https://github.com/yuanbenxin"><img src="https://github.com/yuanbenxin.png?size=160" width="96" height="96" alt="Yuan Benxin" /></a><br />
      <sub><b>Yuan Benxin</b></sub><br />
      <!-- role -->
      <sub><a href="https://github.com/yuanbenxin">@yuanbenxin</a></sub>
    </td>
  </tr>
</table>

## Contributors

Contributors outside the [team](#team) above. This list is generated by [all-contributors](https://allcontributors.org) from [`.all-contributorsrc`](.all-contributorsrc) — never edited by hand — and team members are deliberately kept out of it.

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

The full commit-based record is on the [GitHub contributors graph](https://github.com/Tinadec/TinadecOffice/graphs/contributors); automation and AI identities in commit metadata are not counted as contributors.

## Star history

<a href="https://star-history.com/#Tinadec/TinadecOffice&Date">
  <img src="https://api.star-history.com/svg?repos=Tinadec/TinadecOffice&type=Date" alt="Star History Chart" />
</a>

## License

Copyright (c) 2026 Lincube

| Scope | License | Location |
|-------|---------|----------|
| TinadecOffice overall (incl. `apps/desktop`, `apps/web`, `apps/TinadecUI`, `docs`, `scripts`) | `GPL-3.0-or-later` | [`LICENSE`](LICENSE) |
| `TinadecCore` (all 27 MIT modules/packages under `TinadecCore/`, led by `Contracts`/`Abstractions`/`Runtime`/`AspNetCore`) | `MIT` | [`TinadecCore/LICENSE`](TinadecCore/LICENSE) |
| `TinadecGateway` | `AGPL-3.0-or-later` | [`TinadecGateway/LICENSE`](TinadecGateway/LICENSE) |
| `TinadecTools` (incl. `TinadecTools.Generators`) | `AGPL-3.0-or-later` | [`TinadecTools/LICENSE`](TinadecTools/LICENSE) |

Third-party attributions live in [`NOTICE`](NOTICE). Combined distribution must satisfy the strictest component's obligations (AGPL-3.0 §13 network-service clause for Gateway/Tools).
