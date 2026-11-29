# TinadecCore

TinadecCore is the open, MIT-licensed agent-governance and collaboration runtime behind
[TinadecOffice](https://github.com/Tinadec/TinadecOffice). Its independent .NET 11 engine, Tinadec Harness, is designed for building production-grade multi-agent systems: durable runs that pause,
resume, cancel and recover, permission-scoped tools, auditable approvals, and
provider-neutral model routing.

**Status:** `0.1.0-preview.1`. The public API is pre-1.0 and may change between previews.

## Requirements

- .NET 11 (`net11.0`)
- SQLite works out of the box; PostgreSQL is optional

## Install

```bash
dotnet add package TinadecCore.Runtime --version 0.1.0-preview.1
dotnet add package TinadecCore.AspNetCore --version 0.1.0-preview.1
```

`TinadecCore.Contracts` and `TinadecCore.Abstractions` are pulled in transitively.
Reference them directly only when you implement a port or consume the DTOs.

## Quick start

```csharp
using TinadecCore.AspNetCore;
using TinadecCore.Persistence;
using TinadecCore.Runtime;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddTinadecPersistence(
    builder.Configuration, builder.Environment.ContentRootPath);
builder.Services.AddTinadecCore();
builder.Services.AddTinadecCoreHttp();

var app = builder.Build();
app.UseTinadecCoreExceptionHandler();
app.MapTinadecCore();
app.Run();
```

The host owns authentication, tenancy and configuration. `TinadecCore.AspNetCore`
adds the Core HTTP surface; mount it behind your own gateway and identity adapter.

Configuration lives under `TinadecPersistence`, `TinadecStorage`, `TinadecApproval`
and `TinadecTools`. The default SQLite database is `data/tinadec.db` under the
content root.

## Packages

| Package | Role |
| --- | --- |
| `TinadecCore.Contracts` | HTTP DTOs, event envelopes, provider-neutral data types |
| `TinadecCore.Abstractions` | Ports and module-registration abstractions |
| `TinadecCore.Runtime` | Full composition root (`AddTinadecCore()`) |
| `TinadecCore.AspNetCore` | Mountable ASP.NET Core HTTP layer |

`TinadecCore.Runtime` depends on implementation packages (`TinadecCore.DmaEA`,
`TinadecCore.Persistence`, `TinadecCore.Models`, and others). They are published to
the same feed so the dependency graph restores, but they are implementation details
rather than a stable API and are unlisted from search. Reference them only through
`TinadecCore.Runtime`.

## Documentation

- [Source repository](https://github.com/Tinadec/TinadecCore)
- [Packaging and standalone deployment (zh-CN)](https://github.com/Tinadec/TinadecCore/blob/main/docs/tinadec-core-packaging.zh-CN.md)
- [License (MIT)](https://github.com/Tinadec/TinadecCore/blob/main/LICENSE)

## License

MIT. Copyright (c) 2026 Lincube.
