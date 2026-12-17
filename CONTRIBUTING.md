# Contributing to TinadecOffice

Thanks for your interest in contributing to **TinadecOffice**!

Please read the [Contributor License Agreement (CLA)](CLA.md)
([中文版](CLA.zh-CN.md)) before opening a pull request — **every pull request
that introduces a new contribution is blocked until its authors sign the CLA.**

## Table of contents

- [Code of conduct](#code-of-conduct)
- [License & ownership](#license--ownership)
- [Contributor License Agreement (CLA)](#contributor-license-agreement-cla)
- [How to contribute](#how-to-contribute)
  - [Bugs and feature requests](#bugs-and-feature-requests)
  - [Pull requests](#pull-requests)
  - [Signing the CLA](#signing-the-cla)
- [Development workflow](#development-workflow)
  - [Prerequisites](#prerequisites)
  - [Workspace setup](#workspace-setup)
  - [Build & test](#build--test)
  - [Dev container](#dev-container)
- [Project conventions](#project-conventions)
- [Legal](#legal)

## Code of conduct

Be respectful and constructive. Harassment and personal attacks are not
tolerated in any project space.

## License & ownership

TinadecOffice is a **multi-license repository**. See the
[README](README.md#license) and [`NOTICE`](NOTICE) for the exact scope of each
license:

| Scope | License |
|-------|---------|
| TinadecOffice overall (apps, docs, scripts) | `GPL-3.0-or-later` |
| `TinadecCore` | `MIT` |
| `TinadecGateway` | `AGPL-3.0-or-later` |
| `TinadecTools` (+ Generators) | `AGPL-3.0-or-later` |

**Important:** contributing to this project is *not* a transfer of ownership.
Your contribution remains yours; by signing the CLA you grant the project owner
the perpetual, irrevocable, worldwide right to use, modify, relicense,
sublicense and distribute your contribution under any license the project owner
chooses — including commercial or closed-source terms, and including a
transition of the project (or any part of it) between open-source and
closed-source licensing. In exchange you keep the rights described in the
CLA itself.

## Contributor License Agreement (CLA)

Every contributor must sign the CLA **before their pull request can be
merged**. The CLA gives the project owner:

- the right to **accept, modify, rework and remove** contributions;
- the right to **relicense, sublicense or dual-license** contributions,
  including moving the project between open-source and closed-source;
- **copyright and patent licenses** from each contributor, on a
  perpetual, worldwide, non-exclusive, royalty-free, irrevocable basis;
- confirmation that contributions are **original** and that the contributor
  has the authority to submit them.

Read the full text: [CLA.md](CLA.md) · [CLA.zh-CN.md](CLA.zh-CN.md).

If you are contributing on behalf of an employer, make sure you have the
authority to do so.

## How to contribute

### Bugs and feature requests

Open an [issue](https://github.com/Tinadec/TinadecOffice/issues) with a clear
title and description. Include steps to reproduce, expected behavior, and
observed behavior. For bugs, include the version you are using.

### Pull requests

1. **Fork** the repository and create a branch with a descriptive name
   (`feat/…`, `fix/…`, `docs/…`).
2. **Keep pull requests small and focused.** One logical change per PR.
3. **Match the project's conventions** (see [Project conventions](#project-conventions)).
4. **Run the relevant checks locally** before pushing (see
   [Build & test](#build--test)).
5. **Sign the CLA** through CLA Assistant (see [Signing the CLA](#signing-the-cla)).

### Signing the CLA

Read [CLA.md](CLA.md) or [CLA.zh-CN.md](CLA.zh-CN.md), then follow the signing
link provided by CLA Assistant on your pull request. Complete signing there
and check the CLA status on your pull request before merging.

Signing and checks are handled by CLA Assistant, not repository GitHub Actions.
The former Discussion and pull-request comment signing flows are retired;
[historical signature records](signatures/README.md) are preserved for audit.

## Development workflow

### Prerequisites

- **Node.js 24.x** — the CI baseline; Electron's runtime and the `node --test` scripts
- **Bun 1.3.14+** — the only JS package manager and script runner for every workspace, `TinadecGateway` included
- **.NET SDK 11.0.100+** — pinned by `global.json`; Core and Tools target `net11.0`
- **Git**
- **Linux only:** `bubblewrap` for the sandbox backend (`bun run setup:bwrap`, which needs
  `build-essential pkg-config meson ninja-build libcap-dev`); running the Electron
  desktop window also needs the Electron runtime libraries (`xvfb`, `libnss3`,
  `libgtk-3-0t64`, `libatk1.0-0t64`, `libatk-bridge2.0-0t64`, `libcups2t64`, `libdrm2`,
  `libgbm1`, `libasound2t64`, `libxkbcommon0`, `libxcomposite1`, `libxdamage1`,
  `libxfixes3`, `libxrandr2` on Ubuntu 24.04)
- ripgrep is staged automatically by `scripts/setup-ripgrep.mjs` (during `bun run dev`
  or via `bun run setup:rg`)

### Workspace setup

```bash
bun install --frozen-lockfile   # every workspace (apps/* and TinadecGateway)
bun run ai:workspace:setup      # optional: link native plan/wiki/skill dirs
```

`package-lock.json` is gone; `bun.lock` is the only lockfile and `npm` is not used.

### Build & test

```bash
bun run build                             # workspaces, gateway bundle and the .NET solution
bun run test                              # scripts, workspaces (Gateway included) and the .NET tests
bun run --cwd apps/desktop check:drift    # regenerates the desktop OpenAPI client; fails on diff
```

Use `bun run test`, not `bun test`: the latter starts Bun's built-in test runner and
never executes the `test` script. `check:drift` lives in the desktop workspace — there
is no root `check:drift` script.

### Dev container

[`.devcontainer/`](.devcontainer/) provisions Ubuntu 24.04 with Node.js 24, Bun 1.3.14,
.NET SDK 11.0.100, the bubblewrap build dependencies and the Electron runtime
libraries. The container has no display, so run `bun run dev:core`,
`bun run dev:gateway` and `bun run dev:web` (http://127.0.0.1:5174) inside it; the
Electron desktop window (`bun run dev:desktop`) normally runs on the host or under X
forwarding.

A pull request that changes `TinadecCore/`, `TinadecTools/`,
`TinadecGateway/src/` or the generated client should pass the relevant CI workflows on
the `main` branch — `CI — Core & Tools (.NET 11)`, `CI — App Layer`,
`CI — Gateway & Contracts` and `CI — Unified Gates (Core & Office UI)`. Contract drift
is a step inside Gateway & Contracts / Unified Gates rather than a separate workflow.
The separate CLA Assistant check must pass as well.

## Project conventions

- Follow the per-project `AGENTS.md` guidance in each area (`apps/desktop`,
  `apps/TinadecUI`, `TinadecCore`, `TinadecGateway`, …).
- Keep API contracts stable: regenerate the OpenAPI snapshots and
  `schema.d.ts` when you change routes or DTOs
  (`bun run --cwd apps/desktop check:drift`).
- Do not introduce new dependencies without discussing them in the PR.

## Legal

By submitting a contribution you agree to be bound by the
[Contributor License Agreement](CLA.md). If you have questions, open an issue
titled "CLA" in the repository.
