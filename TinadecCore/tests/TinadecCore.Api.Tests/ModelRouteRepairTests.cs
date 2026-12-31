using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Models;
using TinadecCore.Runtime;
using Xunit;

namespace TinadecCore.Api.Tests;

[Collection("HostControlToken")]
public sealed class ModelRouteRepairTests : IAsyncLifetime
{
    private readonly string _root = ApiTestStorage.CreateRoot("model-route-repair");
    private readonly string _token = Guid.NewGuid().ToString("N");
    private string? _previousToken;
    private ManagedFactory? _factory;

    public Task InitializeAsync()
    {
        _previousToken = Environment.GetEnvironmentVariable("TINADEC_HOST_CONTROL_TOKEN");
        Environment.SetEnvironmentVariable("TINADEC_HOST_CONTROL_TOKEN", _token);
        _factory = new ManagedFactory(Path.Combine(_root, "user"), _token);
        return Task.CompletedTask;
    }

    public async Task DisposeAsync()
    {
        try
        {
            if (_factory is not null) await _factory.DisposeAsync();
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            if (Directory.Exists(_root)) Directory.Delete(_root, true);
        }
        finally
        {
            Environment.SetEnvironmentVariable("TINADEC_HOST_CONTROL_TOKEN", _previousToken);
        }
    }

    [Fact]
    public async Task ForceDeleteProvider_RemovesItsRouteCandidates_AndSoftDeletesOnlyEmptyRoutes_PersistedToToml()
    {
        using var client = _factory!.CreateClient();
        var (sharedId, sharedRev) = await CreateProviderAsync(client, "shared-provider");
        var (victimId, victimRev) = await CreateProviderAsync(client, "victim-provider");

        // chat names victim first and shared second -> victim removed, shared promoted, chat stays alive.
        await PutRouteAsync(client, "chat", new[] { (victimId, "victim-model"), (sharedId, "shared-model") });
        // advisor names only victim -> no remaining candidate, advisor is soft-deleted.
        await PutRouteAsync(client, "advisor", new[] { (victimId, "victim-model") });

        using var request = new HttpRequestMessage(HttpMethod.Delete, $"/api/v1/model-providers/{victimId}?force=true");
        request.Headers.TryAddWithoutValidation("If-Match", $"\"{victimRev}\"");
        using var response = await client.SendAsync(request);
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);

        var routes = await client.GetFromJsonAsync<JsonElement[]>("/api/v1/model-routes");
        var chat = Assert.Single(routes!, r => r.GetProperty("purpose").GetString() == "chat");
        Assert.DoesNotContain(routes!, r => r.GetProperty("purpose").GetString() == "advisor");
        var candidates = chat.GetProperty("candidates").EnumerateArray().ToArray();
        Assert.Single(candidates);
        Assert.Equal(sharedId, candidates[0].GetProperty("provider_instance_id").GetGuid());
        Assert.Equal("shared-model", candidates[0].GetProperty("model").GetString());

        // TOML must carry advisor's deleted_at and chat without victim (not resurrect on restart).
        var tomlPath = Path.Combine(_root, "user", "config", "models.toml");
        var toml = await File.ReadAllTextAsync(tomlPath);
        Assert.Matches("purpose = \"advisor\"[\\s\\S]*?deleted_at = ", toml);

        // Restarting the host from the same user root must keep victim deleted and routes intact.
        await _factory.DisposeAsync();
        _factory = new ManagedFactory(Path.Combine(_root, "user"), _token);
        using var restarted = _factory.CreateClient();
        var afterRestart = await restarted.GetFromJsonAsync<JsonElement[]>("/api/v1/model-routes");
        Assert.Single(afterRestart!, r => r.GetProperty("purpose").GetString() == "chat");
        Assert.DoesNotContain(afterRestart!, r => r.GetProperty("purpose").GetString() == "advisor");

        // Follow-up edit of chat no longer hits dangling-provider HTTP 400.
        await PutRouteAsync(restarted, "chat", new[] { (sharedId, "shared-model-2") });
        Assert.True(sharedRev > 0);
    }

    [Fact]
    public async Task DuplicateActiveRoutes_AreCollapsedAndSoftDeletedOnListAndSave()
    {
        using var client = _factory!.CreateClient();
        var (firstId, _) = await CreateProviderAsync(client, "first-provider");
        var (secondId, _) = await CreateProviderAsync(client, "second-provider");

        await PutRouteAsync(client, "chat", new[] { (firstId, "first-model") });
        await InsertDuplicateChatRouteDirectlyAsync(secondId, "second-model");

        // Runtime chat resolution must not throw on duplicates and must pick the canonical (oldest) row.
        var resolver = _factory.Services.GetRequiredService<IChatResolver>();
        var resolved = await resolver.ResolveChatAsync("chat");
        Assert.Equal("first-model", resolved.Model);

        var listed = await client.GetFromJsonAsync<JsonElement[]>("/api/v1/model-routes");
        Assert.Single(listed!, r => r.GetProperty("purpose").GetString() == "chat");

        // PUT with the canonical route's revision succeeds (no SingleOrDefaultAsync crash) and heals duplicates.
        var canonical = Assert.Single(listed!, r => r.GetProperty("purpose").GetString() == "chat");
        await PutRouteAsync(client, "chat", new[] { (secondId, "second-model-2") }, canonical.GetProperty("revision").GetInt64());

        using var scope = _factory.Services.CreateScope();
        await using var db = await scope.ServiceProvider.GetRequiredService<IDbContextFactory<ModelControlDbContext>>().CreateDbContextAsync();
        var activeChats = await db.Routes.Where(x => x.Purpose == "chat" && x.DeletedAt == null).ToListAsync();
        Assert.Single(activeChats);
    }

    [Fact]
    public async Task ConcurrentListRoutesWithLegacyDuplicates_AllReturnCanonicalWithoutFailing()
    {
        using var client = _factory!.CreateClient();
        var (firstId, _) = await CreateProviderAsync(client, "concurrent-first");
        var (secondId, _) = await CreateProviderAsync(client, "concurrent-second");
        await PutRouteAsync(client, "chat", new[] { (firstId, "first-model") });
        await InsertDuplicateChatRouteDirectlyAsync(secondId, "second-model");

        var responses = await Task.WhenAll(Enumerable.Range(0, 4).Select(async _ =>
        {
            using var response = await client.GetAsync("/api/v1/model-routes");
            return (response.StatusCode, Body: response.IsSuccessStatusCode ? await response.Content.ReadFromJsonAsync<JsonElement[]>() : null);
        }));
        foreach (var (status, body) in responses)
        {
            Assert.Equal(HttpStatusCode.OK, status);
            Assert.NotNull(body);
            Assert.Single(body!, r => r.GetProperty("purpose").GetString() == "chat");
        }

        using var scope = _factory.Services.CreateScope();
        await using var db = await scope.ServiceProvider.GetRequiredService<IDbContextFactory<ModelControlDbContext>>().CreateDbContextAsync();
        Assert.Single(await db.Routes.Where(x => x.Purpose == "chat" && x.DeletedAt == null).ToListAsync());
    }

    [Fact]
    public async Task LegacyDanglingRouteCandidates_AreCleanedOnListSoRemoveModelIsNotBlocked()
    {
        using var client = _factory!.CreateClient();
        var (keepId, _) = await CreateProviderAsync(client, "keep-provider");
        var (goneId, goneRev) = await CreateProviderAsync(client, "gone-provider");

        await PutRouteAsync(client, "chat", new[] { (goneId, "gone-model"), (keepId, "keep-model") });
        await PutRouteAsync(client, "legacy_dead", new[] { (goneId, "gone-model") });

        // Simulate an older version's force-delete that soft-deleted the provider without touching routes.
        await SoftDeleteProviderDirectlyAsync(goneId);

        var listed = await client.GetFromJsonAsync<JsonElement[]>("/api/v1/model-routes");
        Assert.DoesNotContain(listed!, r => r.GetProperty("purpose").GetString() == "legacy_dead");
        var chat = Assert.Single(listed!, r => r.GetProperty("purpose").GetString() == "chat");
        var cands = chat.GetProperty("candidates").EnumerateArray().ToArray();
        Assert.Single(cands);
        Assert.Equal(keepId, cands[0].GetProperty("provider_instance_id").GetGuid());
        Assert.True(goneRev > 0);

        // Saving the cleaned route with If-Match now succeeds.
        await PutRouteAsync(client, "chat", new[] { (keepId, "keep-model-2") }, chat.GetProperty("revision").GetInt64());
    }

    private static async Task<(Guid id, long revision)> CreateProviderAsync(HttpClient client, string name)
    {
        using var response = await client.PostAsJsonAsync("/api/v1/model-providers", new
        {
            driver = "openai",
            protocol = "openai-chat",
            display_name = name,
            connection_kind = "api-key",
            base_url = "http://127.0.0.1:59998/v1",
            model = name + "-model",
            models = new[] { name + "-model" },
            api_key = "sk-route-test",
        });
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        return (body.GetProperty("id").GetGuid(), body.GetProperty("revision").GetInt64());
    }

    private static async Task PutRouteAsync(HttpClient client, string purpose, IEnumerable<(Guid id, string model)> candidates, long? revision = null)
    {
        if (revision is null)
        {
            var existing = await client.GetFromJsonAsync<JsonElement[]>("/api/v1/model-routes");
            var match = existing?.FirstOrDefault(r => r.GetProperty("purpose").GetString() == purpose);
            if (match is { ValueKind: JsonValueKind.Object }) revision = match.Value.GetProperty("revision").GetInt64();
        }
        using var request = new HttpRequestMessage(HttpMethod.Put, $"/api/v1/model-routes/{purpose}")
        {
            Content = JsonContent.Create(new
            {
                candidates = candidates.Select(c => new { provider_instance_id = c.id, model = c.model }).ToArray(),
            }),
        };
        if (revision is { } rev) request.Headers.TryAddWithoutValidation("If-Match", $"\"{rev}\"");
        using var response = await client.SendAsync(request);
        Assert.True(response.IsSuccessStatusCode, $"{purpose} save failed: {response.StatusCode} {await response.Content.ReadAsStringAsync()}");
    }

    private async Task InsertDuplicateChatRouteDirectlyAsync(Guid providerId, string model)
    {
        var scopeFactory = _factory!.Services.GetRequiredService<IStorageScopeRegistry>();
        await using var lease = await scopeFactory.AcquireAsync("user");
        using var scope = lease.Services.CreateScope();
        await using var db = await scope.ServiceProvider.GetRequiredService<IDbContextFactory<ModelControlDbContext>>().CreateDbContextAsync();
        var template = await db.Routes.FirstOrDefaultAsync(r => r.Purpose == "chat" && r.DeletedAt == null)
            ?? throw new InvalidOperationException("canonical chat route missing");
        var now = DateTimeOffset.UtcNow.AddSeconds(1);
        var route = new ModelRouteRecord
        {
            Id = Guid.NewGuid(), TenantId = template.TenantId, WorkspaceId = template.WorkspaceId,
            Scope = "workspace", Purpose = "chat", Revision = 1, CreatedByPrincipalId = template.CreatedByPrincipalId,
            CreatedAt = now, UpdatedAt = now,
        };
        var version = new ModelRouteVersionRecord
        {
            Id = Guid.NewGuid(), RouteId = route.Id, Version = 1,
            CreatedByPrincipalId = route.CreatedByPrincipalId, CreatedAt = now,
        };
        route.CurrentVersionId = version.Id;
        db.Routes.Add(route);
        db.RouteVersions.Add(version);
        db.RouteCandidates.Add(new ModelRouteCandidateRecord
        {
            Id = Guid.NewGuid(), RouteVersionId = version.Id, Position = 0, ProviderInstanceId = providerId, Model = model,
        });
        await db.SaveChangesAsync();
    }

    private async Task SoftDeleteProviderDirectlyAsync(Guid providerId)
    {
        var scopeFactory = _factory!.Services.GetRequiredService<IStorageScopeRegistry>();
        await using var lease = await scopeFactory.AcquireAsync("user");
        using var scope = lease.Services.CreateScope();
        await using var db = await scope.ServiceProvider.GetRequiredService<IDbContextFactory<ModelControlDbContext>>().CreateDbContextAsync();
        var provider = await db.Providers.SingleAsync(p => p.Id == providerId);
        provider.DeletedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();
    }

    private sealed class ManagedFactory(string root, string token) : IsolatedApiFactory
    {
        protected override bool UsesManagedStorage => true;
        protected override string? ManagedUserRoot => root;
        protected override void ConfigureClient(HttpClient client)
        {
            base.ConfigureClient(client);
            client.DefaultRequestHeaders.Add("X-Tinadec-Host-Control", token);
        }
        protected override void ConfigureIsolatedWebHost(IWebHostBuilder builder) =>
            builder.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Logging:LogLevel:Default"] = "Warning",
            }));
    }
}
