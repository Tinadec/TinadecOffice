# TinadecCore 打包与独立部署

本文记录 Core 的 NuGet 交付面、版本与发布流程，以及独立 API 服务和容器切片。独立 Tinadec Harness 面向 .NET 11，默认包版本为 `0.1.0-preview.1`。

## NuGet 包

稳定公共包是 4 个：

| 包 | 职责 |
|----|------|
| `TinadecCore.Contracts` | HTTP DTO、事件 envelope 和 provider-neutral 数据类型；不引用模型 SDK、ASP.NET 或 F# |
| `TinadecCore.Abstractions` | Core 端口和模块注册抽象；不暴露模型提供方的实现类型 |
| `TinadecCore.Runtime` | 独立 Tinadec Harness 组合入口；通过 Microsoft.Extensions.AI 对接模型 |
| `TinadecCore.AspNetCore` | 可挂载的 ASP.NET Core HTTP 层（`AddTinadecCoreHttp()`、`UseTinadecCoreExceptionHandler()`、`MapTinadecCore()`） |

`TinadecCore.Runtime` 的组合根还依赖 22 个实现包：`TinadecCore.AgentConfiguration`、`TinadecCore.AgentGraph`、`TinadecCore.Companion`、`TinadecCore.Exploration`、`TinadecCore.Peers`、`TinadecCore.Context`、`TinadecCore.DmaEA`、`TinadecCore.Governance`、`TinadecCore.Lifecycle`、`TinadecCore.LoopGuard`、`TinadecCore.Memory`、`TinadecCore.Models`、`TinadecCore.Persistence`、`TinadecCore.Prompts`、`TinadecCore.Skills`、`TinadecCore.Storage.Migrations.PostgreSql`、`TinadecCore.Storage.Migrations.Sqlite`、`TinadecCore.Strategies`、`TinadecCore.Tenancy`、`TinadecCore.TinaChat`、`TinadecCore.Tools`、`TinadecCore.VectorStore`。它们与 4 个公开包**同版本、同 feed** 发布，目的是让 Runtime 的依赖图可还原；它们不是稳定 API，发布后从 nuget.org 搜索中 unlist。unlisted 包仍可作为依赖精确还原，消费者不需要、也不应该单独引用它们。

另有 `TinadecCore.AcpServer`（ACP 标准输入输出宿主），不在 Runtime 依赖图内。所有包均为 MIT（`PackageLicenseExpression=MIT`）。包内 README 是 `docs/NUGET.md`；仓库、SourceLink 和项目主页统一指向 `https://github.com/Tinadec/TinadecCore`。

### 本地打包

```powershell
bun scripts/dotnet.mjs restore TinadecCore.slnx
bun scripts/dotnet.mjs build TinadecCore.slnx -c Release --no-restore
bun scripts/dotnet.mjs pack TinadecCore.slnx -c Release --no-build -p:Version=0.1.0-preview.1
```

产物在 `artifacts/packages/`：27 个 `.nupkg` + 27 个 `.snupkg`。版本只有一个来源：`Directory.Build.props` 的 `<Version>`。CI 和 tag 构建用 `-p:Version=<tag 去掉 v>` 覆盖它；不要再单独设置 `PackageVersion`，否则 tag 版本不会进入包。

`scripts/verify-packages.ps1` 会检查包数量、4 个公开包及其符号包，并在临时消费者项目里安装 `TinadecCore.AspNetCore`、按 README 快速开始编译、启动后要求 `GET /api/v1/health` 返回 200：只还原成功但组合不起来的包会被判失败。

```powershell
pwsh -NoProfile -File ./scripts/verify-packages.ps1 -PackageVersion 0.1.0-preview.1
```

`DmaEA/Configuration/default-agent-runtime.toml` 同时作为 `contentFiles` 和嵌入资源打包。NuGet 不会把**传递**依赖的 contentFiles 复制到消费者输出，只引用 Runtime/AspNetCore 的宿主拿不到该文件，所以基线由 `AgentRuntimeBaseline.Read()` 读取：磁盘上有可编辑副本就用它，否则用内嵌副本。不要把这条回退扩展到显式配置的 `TinadecAgent:ProfileConfigPath` 或已建立的作用域 `runtime.toml`——那两处缺失必须报错。

### 发布到 nuget.org（Trusted Publishing）

发布由独立仓库负责，流水线已配置为仅依赖 `.NET 11.0.100` SDK（无需 Bun）与 PowerShell（`.github/workflows/core-pack.yml`）：

1. push 到 `main` / `Office` 或发起 PR：restore → build → 四个确定性测试套件（Architecture / Governance / Context / Harness）→ pack → `scripts/verify-packages.ps1` 消费者项目验收。非 tag 构建的版本是 `0.1.0-preview.1-ci.<run>`，只上传 artifact，不推送。
2. push `v*` tag：在 `release` environment 下用 `NuGet/login@v1` 把 GitHub OIDC 换成短期 API key，推送全部 `.nupkg` 和 `.snupkg`（`--skip-duplicate`）。

首次发布前需要完成的仓库/账号设置：

1. nuget.org 账号启用 2FA；首次推送后预留 `TinadecCore` 包前缀。
2. nuget.org → Trusted Publishing 新建策略：Repository Owner `Tinadec`、Repository `TinadecCore`、Workflow File `core-pack.yml`、Environment `release`。
3. GitHub 仓库 Secrets 添加 `NUGET_USER`（nuget.org profile 名，不是邮箱）；创建 `release` environment。如果策略里把 environment 留空，就从 workflow 删掉 `environment: release`。

首发：

```powershell
git tag v0.1.0-preview.1
git push origin v0.1.0-preview.1
```

发布后验收：

```powershell
dotnet add package TinadecCore.AspNetCore --version 0.1.0-preview.1
```

确认 4 个公开包可还原、包页 README/仓库链接/SourceLink 正确后，到 nuget.org 把 23 个非公共包 unlist。

### 版本规则

- 预发布用 `0.1.0-preview.N`，正式版用 `0.1.0`。nuget.org 的版本不能删除、只能 unlist，所以首发先用 preview。
- `AssemblyVersion` / `FileVersion` 保持 `0.1.0.0`，只有 ABI 破坏时才提升。
- 包版本只来自 `Version`；`PackageVersion` 不再单独设置。

## API 独立服务

API 是可执行交付物，不是稳定 Core 契约包：

```powershell
bun scripts/dotnet.mjs publish Api/TinadecCore.Api.csproj -c Release --no-restore -o artifacts/tinadec-core-api
bun scripts/dotnet.mjs artifacts/tinadec-core-api/TinadecCore.Api.dll --urls http://127.0.0.1:48731
```

SQLite 适合本地部署；自托管云部署通过配置 PostgreSQL、ContentStore 和外部身份适配器完成。

容器切片：`Api/Dockerfile` 以 sdk:11.0 构建、aspnet:11.0 运行，`/data` 卷统一承载 SQLite 数据库与 Core 文件存储（sessions/tasks/events/artifacts/vectors），监听 48731。镜像推送尚未接入容器仓库；当前只保证本地 `docker build`。

## 边界约束

- `TinadecTools.Generators` 继续是 TinadecTool 的 Analyzer/Source Generator，不参与 Core 打包，也不成为运行时依赖。
- Gateway 只代理 Core API；它不读取 Core 数据库，也不负责 Core 包或工具授权。
- `GraphSeedPack`（`tinadec.graph.seed-pack`）是 TinadecOffice/TinadecApp 的构建产物，不进入 Core NuGet 或 `TinadecCore.Api` publish 目录。Core 包只携带通用 Agent Pack 契约、安装服务、持久化迁移和无 App 专业知识的 TOML fallback。
- Desktop 与 Web 从同一 renderer 静态导入 `apps/desktop/src/agentPacks/GraphSeedPack/manifest.json`，生产构建必须包含 Pack ID 和固定 digest；不得在运行时依赖机器路径读取 manifest。旧 `OfficeAgentPack` 已退役并从桌面发布物删除；Core 测试不再读取桌面产物，改用自包含夹具 `TinadecCore/tests/TinadecCore.Api.Tests/Fixtures/agent-pack-lifecycle.manifest.json`（包生命周期）与内嵌 roster（工具链）。
- App 连接后把 bundled manifest 经公开 `/api/v1/agent-packs/*` 契约提交到当前工作区；不得通过复制文件到 Core 安装目录或直接写 Core 数据库完成“安装”。SQLite/PostgreSQL 的 Pack 表迁移属于 Core Runtime/API 交付物。
- `HarnessRuntimeAdapter` 用 MEAI 11 调用模型，Core 拥有派发、审批和检查点；Contracts 保持协议中立。
