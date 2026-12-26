using Microsoft.Extensions.Options;
using TinadecCore.AcpServer;
using TinadecCore.AspNetCore;
using TinadecCore.AspNetCore.Auth;
using TinadecCore.AspNetCore.Endpoints;
using TinadecCore.Persistence;
using TinadecCore.Runtime;
using TinadecCore.Abstractions.Ports;

if (AcpCliOptions.ContainsAcpFlag(args))
{
    Environment.ExitCode = await AcpHostRunner.RunFromCliAsync(args);
    return;
}

var builder = WebApplication.CreateBuilder(args);
var scopesEnabled = builder.Configuration.GetValue<bool?>("TinadecStorage:Enabled") ?? !builder.Environment.IsEnvironment("Testing");
var initialConfiguration = scopesEnabled && !File.Exists(Path.Combine(StorageScopePaths.UserRoot(builder.Configuration["TinadecStorage:UserRoot"]), "config", "agents.toml"));
var userScope = scopesEnabled ? StorageHostBootstrap.Configure(builder.Configuration) : null;
if (userScope is not null) builder.Services.AddSingleton<IScopeStorageLocations>(userScope);

// Logging is a side channel. Console/Debug by default; the Windows Event Log
// provider is opt-in — without elevation its first Warning write throws when
// the event source does not exist, which must never influence run outcomes.
builder.Logging.ClearProviders();
builder.Logging.AddConsole();
builder.Logging.AddDebug();
if (string.IsNullOrWhiteSpace(builder.Configuration["Logging:LogLevel:Microsoft.AspNetCore"]))
    builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);
if (string.IsNullOrWhiteSpace(builder.Configuration["Logging:LogLevel:Microsoft.EntityFrameworkCore"]))
    builder.Logging.AddFilter("Microsoft.EntityFrameworkCore", LogLevel.Warning);
if (userScope is not null) builder.Logging.AddProvider(new ScopeDiagnosticLoggerProvider(userScope));
if (OperatingSystem.IsWindows() && builder.Configuration.GetValue<bool>("Logging:EventLog:Enabled"))
{
    builder.Logging.AddEventLog();
}

// Shared database abstraction (SQLite default; PostgreSQL optional) before business modules.
builder.Services.AddTinadecPersistence(builder.Configuration, builder.Environment.ContentRootPath);

// Register all TinadecCore modules, then the mountable HTTP layer.
if (scopesEnabled) builder.Services.AddHostedService<StorageHostShutdownService>();
builder.Services.AddTinadecCore();
builder.Services.AddTinadecCoreHttp();
builder.Services.AddTinadecOidc(builder.Configuration);
if (scopesEnabled)
{
    builder.Services.AddTinadecConfigurationFiles();
    builder.Services.AddTinadecStorageScopes();
    builder.Services.AddTinadecSessionTransfers();
    builder.Services.AddSingleton<UserStorageHostLease>();
    builder.Services.AddSingleton<IProtectedStorageRoots>(sp => new HostProtectedRoots(sp.GetRequiredService<IStorageScopeRegistry>(), "user"));
}

builder.Services.AddOpenApi();

var app = builder.Build();
if (scopesEnabled) _ = app.Services.GetRequiredService<UserStorageHostLease>();

// RFC 9457 + snake_case ProblemDetails with trace_id/code extension.
app.UseTinadecCoreExceptionHandler();
app.UseStatusCodePages();
app.UseWebSockets(new WebSocketOptions
{
    KeepAliveInterval = TimeSpan.FromSeconds(30)
});
if (scopesEnabled) app.UseTinadecStorageScopes();

// Core-internal OpenAPI is the source of truth; Gateway generates its own external OpenAPI.
app.MapOpenApi("/openapi/core.json").WithSummary("TinadecCore internal OpenAPI");

// SQLite migrates at local startup. PostgreSQL only does so when explicitly configured.
using (var scope = app.Services.CreateScope())
{
    var storageOptions = scope.ServiceProvider.GetRequiredService<IOptions<TinadecPersistenceOptions>>().Value;
    var connection = scope.ServiceProvider.GetRequiredService<IDatabaseConnectionInfo>();
    if (storageOptions.Enabled && connection.IsConfigured)
    {
        await scope.ServiceProvider.GetRequiredService<IStorageMigrationRunner>().RunAsync();
        await scope.ServiceProvider.GetRequiredService<TinadecCore.Lifecycle.StorageLifecycleService>().ReconcileAsync();
        if (scopesEnabled) await scope.ServiceProvider.GetRequiredService<ProjectSessionLifecycleService>().RecoverPendingPurgesAsync();
    }
}

// Install any configured bootstrap agent pack without seeding a fake keyless OpenAI chat route.
using (var seedScope = app.Services.CreateScope())
{
    if (!scopesEnabled || initialConfiguration)
        await TinadecCore.Runtime.BootstrapPack.InstallIfConfiguredAsync(seedScope.ServiceProvider, CancellationToken.None);
    if (scopesEnabled)
        await seedScope.ServiceProvider.GetRequiredService<IConfigurationProjectionCoordinator>().ReconcileAsync();
}

// Complete /api/v1 route surface lives in the packable TinadecCore.AspNetCore layer.
app.MapTinadecCore();

app.Run();

/// <summary>
/// Exposed for integration test hosting (WebApplicationFactory).
/// </summary>
public partial class Program;
