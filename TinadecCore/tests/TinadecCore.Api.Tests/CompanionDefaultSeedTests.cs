using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Persistence;
using Xunit;

namespace TinadecCore.Api.Tests;

/// <summary>
/// Verifies idempotent seeding of the built-in default autonomous partner (<c>Tina</c>):
/// - Fresh tenant with 0 active companions gets <c>Tina</c> (host-default model, DM created, MainCompanionId set).
/// - Repeated calls are idempotent and never create duplicates.
/// - Tenants that already have an active companion (e.g. a user-created partner) are never modified.
/// </summary>
public sealed class CompanionDefaultSeedTests
{
    private static readonly JsonSerializerOptions SnakeCase = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    [Fact]
    public async Task EnsureDefaultCompanion_SeedsTinaOnceWithHostDefaultModelAndPrivateDm()
    {
        var dbPath = Path.Combine(Path.GetTempPath(), $"tinadec-default-tina-{Guid.NewGuid():N}.db");
        try
        {
            var options = new DbContextOptionsBuilder<CompanionDbContext>()
                .UseSqlite($"Data Source={dbPath}")
                .Options;
            await using (var setup = new CompanionDbContext(options))
            {
                await DbContextSchemaBootstrapper.EnsureTablesAsync(setup);
            }

            var tenantId = Guid.NewGuid();
            var factory = new SimpleDbContextFactory(options);
            var service = new CompanionService(factory, new FixedTenantAccessor(tenantId));

            var firstJson = JsonSerializer.SerializeToElement(await service.EnsureDefaultCompanionAsync(), SnakeCase);
            Assert.True(firstJson.GetProperty("created").GetBoolean());
            var tina = firstJson.GetProperty("companion");
            Assert.Equal("Tina", tina.GetProperty("name").GetString());
            Assert.Equal("autonomous", tina.GetProperty("role").GetString());
            Assert.Equal("vector:whale:indigo", tina.GetProperty("avatar").GetString());
            Assert.Equal(JsonValueKind.Null, tina.GetProperty("model_provider_id").ValueKind);
            var tinaId = Guid.Parse(tina.GetProperty("id").GetString()!);

            // Repeated call is idempotent
            var secondJson = JsonSerializer.SerializeToElement(await service.EnsureDefaultCompanionAsync(), SnakeCase);
            Assert.False(secondJson.GetProperty("created").GetBoolean());
            Assert.Equal(tinaId, Guid.Parse(secondJson.GetProperty("companion").GetProperty("id").GetString()!));

            // Verify DB state: 1 companion, MainCompanionId == Tina, 1 private DM conversation
            await using var verify = new CompanionDbContext(options);
            var allCompanions = await verify.Companions.Where(x => x.TenantId == tenantId).ToListAsync();
            Assert.Single(allCompanions);

            var settings = await verify.Settings.SingleAsync(x => x.TenantId == tenantId);
            Assert.Equal(tinaId, settings.MainCompanionId);

            var dm = await verify.Conversations.SingleAsync(x => x.TenantId == tenantId && x.Kind == "private");
            var members = await verify.ConversationMembers.Where(x => x.ConversationId == dm.Id).ToListAsync();
            Assert.Contains(members, m => m.MemberKind == "user");
            Assert.Contains(members, m => m.MemberKind == "companion" && m.CompanionId == tinaId);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            if (File.Exists(dbPath)) File.Delete(dbPath);
        }
    }

    [Fact]
    public async Task EnsureDefaultCompanion_DoesNotOverwriteOrDuplicateExistingUserPartner()
    {
        var dbPath = Path.Combine(Path.GetTempPath(), $"tinadec-default-existing-{Guid.NewGuid():N}.db");
        try
        {
            var options = new DbContextOptionsBuilder<CompanionDbContext>()
                .UseSqlite($"Data Source={dbPath}")
                .Options;
            await using (var setup = new CompanionDbContext(options))
            {
                await DbContextSchemaBootstrapper.EnsureTablesAsync(setup);
            }

            var tenantId = Guid.NewGuid();
            var factory = new SimpleDbContextFactory(options);
            var service = new CompanionService(factory, new FixedTenantAccessor(tenantId));

            var existing = await service.CreateCoreAsync(tenantId, new CompanionCreateRequest
            {
                Name = "大肥鱼",
                Tagline = "User-created partner",
                Avatar = "deepseek"
            });

            var resultJson = JsonSerializer.SerializeToElement(await service.EnsureDefaultCompanionAsync(), SnakeCase);
            Assert.False(resultJson.GetProperty("created").GetBoolean());
            Assert.Equal(existing.Id, Guid.Parse(resultJson.GetProperty("companion").GetProperty("id").GetString()!));
            Assert.Equal("大肥鱼", resultJson.GetProperty("companion").GetProperty("name").GetString());

            await using var verify = new CompanionDbContext(options);
            Assert.Equal(1, await verify.Companions.CountAsync(x => x.TenantId == tenantId));
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            if (File.Exists(dbPath)) File.Delete(dbPath);
        }
    }

    private sealed class SimpleDbContextFactory(DbContextOptions<CompanionDbContext> options)
        : IDbContextFactory<CompanionDbContext>
    {
        public CompanionDbContext CreateDbContext() => new(options);
    }

    private sealed class FixedTenantAccessor(Guid tenantId) : ITenantContextAccessor
    {
        public TenantContext Current { get; } = new(tenantId, Guid.NewGuid(), Guid.NewGuid(), "local");
    }
}
