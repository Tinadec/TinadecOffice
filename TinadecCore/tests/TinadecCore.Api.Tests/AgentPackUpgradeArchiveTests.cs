using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using TinadecCore.Abstractions.Ports;
using TinadecCore.AgentConfiguration;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Persistence;

namespace TinadecCore.Api.Tests;

public sealed class AgentPackUpgradeArchiveTests : IAsyncDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "tinadec-pack-upgrade", Guid.NewGuid().ToString("N"));
    private readonly IDbContextFactory<AgentConfigurationDbContext> _factory;
    private readonly AgentPackService _service;

    public AgentPackUpgradeArchiveTests()
    {
        Directory.CreateDirectory(_root);
        var dbPath = Path.Combine(_root, "agent-config.db");
        var options = new DbContextOptionsBuilder<AgentConfigurationDbContext>()
            .UseSqlite($"Data Source={dbPath}", b => b.MigrationsAssembly("TinadecCore.Storage.Migrations.Sqlite"))
            .Options;
        _factory = new SimpleFactory(options);
        _service = new AgentPackService(_factory, new InMemoryContentStore(), new OwnerTenantAccessor());
    }

    public async ValueTask DisposeAsync()
    {
        try { if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true); } catch { }
        await ValueTask.CompletedTask;
    }

    [Fact]
    public async Task Upgrade_ArchivesRemovedResources_PreservesVersions_AndMovesDefaults()
    {
        await using (var init = await _factory.CreateDbContextAsync())
            await init.Database.EnsureCreatedAsync();

        var v3 = BuildPack(
            version: "3.7.0",
            agents: ["meeting", "solo_master"],
            modeKey: "free_director",
            modeName: "Team",
            promptKey: "free-base");
        var p3 = await _service.PreviewAsync(v3);
        var r3 = await _service.ApplyAsync(v3.Manifest!.Metadata!.PackId!, new AgentPackApplyRequestDto
        {
            PreviewId = p3.PreviewId,
            Envelope = v3
        }, expectedRevision: 0, idempotencyKey: "install-v3");
        Assert.Equal("installed", r3.Status);

        Guid oldFreeDirectorId;
        Guid oldSoloMasterId;
        await using (var db = await _factory.CreateDbContextAsync())
        {
            oldFreeDirectorId = (await db.AgentModes.SingleAsync(m => m.Slug == "free_director")).Id;
            oldSoloMasterId = (await db.AgentDefinitions.SingleAsync(a => a.Slug == "solo_master")).Id;
            var defaults = await db.WorkspaceDefaults.SingleAsync();
            Assert.Equal(oldFreeDirectorId, defaults.DefaultAgentModeId);
        }

        var v4 = BuildPack(
            version: "4.0.0",
            agents: ["meeting"],
            modeKey: "team",
            modeName: "Team",
            promptKey: "team-base");
        var p4 = await _service.PreviewAsync(v4);
        Assert.Equal("upgrade", p4.Action);
        Assert.True(p4.DefaultsWillAdopt);
        Assert.Contains(p4.Warnings, w => w.Contains("archived", StringComparison.OrdinalIgnoreCase));

        var r4 = await _service.ApplyAsync(v4.Manifest!.Metadata!.PackId!, new AgentPackApplyRequestDto
        {
            PreviewId = p4.PreviewId,
            Envelope = v4
        }, expectedRevision: r3.Revision, idempotencyKey: "upgrade-v4");
        Assert.Equal("updated", r4.Status);
        Assert.True(r4.DefaultsAdopted);

        await using (var db = await _factory.CreateDbContextAsync())
        {
            var oldMode = await db.AgentModes.SingleAsync(m => m.Id == oldFreeDirectorId);
            Assert.Equal("archived", oldMode.Status);
            Assert.NotNull(oldMode.ArchivedAt);
            Assert.True(await db.ModeVersions.AnyAsync(v => v.AgentModeId == oldFreeDirectorId && v.Status == "published"));

            var oldAgent = await db.AgentDefinitions.SingleAsync(a => a.Id == oldSoloMasterId);
            Assert.Equal("archived", oldAgent.Status);
            Assert.NotNull(oldAgent.ArchivedAt);
            Assert.True(await db.AgentVersions.AnyAsync(v => v.AgentDefinitionId == oldSoloMasterId && v.Status == "published"));

            var oldPrompt = await db.PromptPipelines.SingleAsync(p => p.Slug == "free-base");
            Assert.Equal("archived", oldPrompt.Status);
            Assert.NotNull(oldPrompt.ArchivedAt);

            var newMode = await db.AgentModes.SingleAsync(m => m.Slug == "team");
            Assert.Equal("published", newMode.Status);
            Assert.Null(newMode.ArchivedAt);

            var defaults = await db.WorkspaceDefaults.SingleAsync();
            Assert.Equal(newMode.Id, defaults.DefaultAgentModeId);
        }
    }

    [Fact]
    public async Task BundledGraphSeedPackV4_IsDtoClosed_DigestMatches_AndInstallsCleanly()
    {
        await using (var init = await _factory.CreateDbContextAsync())
            await init.Database.EnsureCreatedAsync();

        var repoRoot = FindRepoRoot();
        var manifestPath = Path.Combine(repoRoot, "apps", "desktop", "src", "agentPacks", "GraphSeedPack", "manifest.json");
        var indexPath = Path.Combine(repoRoot, "apps", "desktop", "src", "agentPacks", "GraphSeedPack", "index.ts");
        var rawManifest = await File.ReadAllTextAsync(manifestPath, Encoding.UTF8);
        var indexText = await File.ReadAllTextAsync(indexPath, Encoding.UTF8);

        var serverOptions = new JsonSerializerOptions(JsonSerializerDefaults.Web)
        {
            Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
        };
        var dto = JsonSerializer.Deserialize<AgentPackManifestDto>(rawManifest, serverOptions)!;
        var envelope = AgentPackService.CreateEnvelope(dto);

        Assert.Equal("4.1.0", dto.Metadata!.Version);
        Assert.Contains($"GRAPH_SEED_PACK_VERSION = '4.1.0'", indexText, StringComparison.Ordinal);
        Assert.Contains($"GRAPH_SEED_PACK_DIGEST = '{envelope.Integrity!.Digest}'", indexText, StringComparison.Ordinal);

        Assert.Equal(10, dto.Resources!.Agents.Count);
        Assert.Equal(14, dto.Resources.PromptPipelines.Count);
        Assert.Equal(13, dto.Resources.Modes.Count);
        Assert.DoesNotContain(dto.Resources.Agents, a => a.Slug == "solo_master");

        var expectedSlugs = new[] { "solo", "plan", "team", "review", "spec", "correction", "graph", "workflow", "artex", "assistant", "orchestrator", "swarm", "persistent" };
        Assert.Equal(expectedSlugs, dto.Resources.Modes.Select(m => m.Slug).ToArray());

        foreach (var mode in dto.Resources.Modes)
        {
            Assert.NotNull(mode.DisplayName);
            Assert.All(mode.DisplayName!, ch => Assert.True(ch < 128, $"Mode '{mode.Slug}' display_name must be ASCII English: {mode.DisplayName}"));
        }

        var preview = await _service.PreviewAsync(envelope);
        Assert.Equal("install", preview.Action);
        Assert.Empty(preview.Differences);
        var applied = await _service.ApplyAsync(dto.Metadata.PackId!, new AgentPackApplyRequestDto
        {
            PreviewId = preview.PreviewId,
            Envelope = envelope
        }, expectedRevision: 0, idempotencyKey: "install-graph-seed-v4");
        Assert.Equal("installed", applied.Status);

        await using var db = await _factory.CreateDbContextAsync();
        var defaults = await db.WorkspaceDefaults.SingleAsync();
        var teamMode = await db.AgentModes.SingleAsync(m => m.Slug == "team");
        Assert.Equal(teamMode.Id, defaults.DefaultAgentModeId);
    }

    private static AgentPackEnvelopeDto BuildPack(string version, string[] agents, string modeKey, string modeName, string promptKey)
    {
        var manifest = new AgentPackManifestDto
        {
            ApiVersion = AgentPackService.ManifestApiVersion,
            Kind = AgentPackService.ManifestKind,
            Metadata = new AgentPackMetadataDto
            {
                PackId = "tinadec.test.upgrade",
                Owner = "tinadec",
                ProductId = "tinadec-core",
                Name = "UpgradeTestPack",
                Version = version
            },
            Compatibility = new AgentPackCompatibilityDto
            {
                MinimumCoreVersion = "0.1.0",
                RequiredCoreCapabilities = ["agent_pack_lifecycle", "versioned_agent_configuration", "frozen_agent_version_binding", "graph_mode_packs"]
            },
            Resources = new AgentPackResourcesDto
            {
                Agents = agents.Select(slug => new AgentPackAgentResourceDto
                {
                    ResourceKey = slug,
                    Slug = slug,
                    DisplayName = slug,
                    Layer = slug == "search" ? "execution" : "operation",
                    Role = slug == "search" ? "task_executor" : "session_coordinator",
                    Capabilities = slug == "search" ? ["task.dispatch"] : ["user.respond", "task.dispatch", "agent.spawn"],
                    ModelStrategy = JsonSerializer.SerializeToElement(new { kind = "inherit" }),
                    ToolScope = [],
                    SystemPrompt = "Test",
                    Enabled = true,
                    BasePromptPipelineRef = $"prompt:{promptKey}"
                }).Append(new AgentPackAgentResourceDto
                {
                    ResourceKey = "search",
                    Slug = "search",
                    DisplayName = "Search",
                    Layer = "execution",
                    Role = "task_executor",
                    Capabilities = ["task.dispatch"],
                    ModelStrategy = JsonSerializer.SerializeToElement(new { kind = "inherit" }),
                    ToolScope = [],
                    SystemPrompt = "Search",
                    Enabled = true,
                    BasePromptPipelineRef = $"prompt:{promptKey}"
                }).ToList(),
                PromptPipelines =
                [
                    new AgentPackPromptPipelineResourceDto
                    {
                        ResourceKey = promptKey,
                        Slug = promptKey,
                        DisplayName = promptKey,
                        Graph = JsonSerializer.SerializeToElement(new
                        {
                            nodes = new object[]
                            {
                                new { id = "template", type = "template", config = new { content = "Hello" } },
                                new { id = "assemble", type = "assemble" }
                            },
                            edges = new[] { new { source = "template", target = "assemble" } }
                        })
                    }
                ],
                Modes =
                [
                    new AgentPackModeResourceDto
                    {
                        ResourceKey = modeKey,
                        Slug = modeKey,
                        DisplayName = modeName,
                        PromptPipelineRef = $"prompt:{promptKey}",
                        OrchestrationTier = "free_form",
                        Nodes =
                        [
                            new AgentPackModeNodeDto
                            {
                                NodeKey = "meeting",
                                AgentRef = "agent:meeting",
                                Layer = "operation",
                                Label = "Meeting",
                                Config = JsonSerializer.SerializeToElement(new { conversation = true }),
                                Relationship = JsonSerializer.SerializeToElement(new
                                {
                                    duty = "Coordinate",
                                    inputs_outputs = new { receives = "goal", returns = "answer" },
                                    allowed_dispatch_targets = new[] { "search" },
                                    success_criteria = new[] { "done" },
                                    agent_types = new[] { "search" }
                                }),
                                Position = JsonSerializer.SerializeToElement(new { x = 0, y = 0 })
                            }
                        ],
                        Edges = [],
                        CanvasLayout = JsonSerializer.SerializeToElement(new { })
                    }
                ]
            },
            Activation = new AgentPackActivationDto
            {
                WorkspaceDefaults = new AgentPackWorkspaceDefaultsDto
                {
                    AgentRef = "agent:meeting",
                    ModeRef = $"mode:{modeKey}",
                    PromptPipelineRef = $"prompt:{promptKey}"
                }
            }
        };
        return AgentPackService.CreateEnvelope(manifest);
    }

    private static string FindRepoRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "TinadecOffice.slnx"))) return dir.FullName;
        }
        throw new DirectoryNotFoundException("TinadecOffice repo root not found.");
    }

    private sealed class SimpleFactory(DbContextOptions<AgentConfigurationDbContext> options) : IDbContextFactory<AgentConfigurationDbContext>
    {
        public AgentConfigurationDbContext CreateDbContext() => new(options);
    }

    private sealed class OwnerTenantAccessor : ITenantContextAccessor
    {
        public TenantContext Current { get; } = new(
            Guid.Parse("11111111-1111-1111-1111-111111111111"),
            Guid.Parse("22222222-2222-2222-2222-222222222222"),
            Guid.Parse("33333333-3333-3333-3333-333333333333"),
            "owner");
    }

    private sealed class InMemoryContentStore : IContentStore
    {
        private readonly Dictionary<string, byte[]> _items = new(StringComparer.Ordinal);

        public async Task<ContentReference> PutAsync(ContentWriteRequest request, CancellationToken cancellationToken = default)
        {
            using var ms = new MemoryStream();
            await request.Content.CopyToAsync(ms, cancellationToken).ConfigureAwait(false);
            var bytes = ms.ToArray();
            var hash = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
            var key = $"{request.Kind}:{Guid.NewGuid():N}";
            _items[key] = bytes;
            return new ContentReference(key, hash, bytes.LongLength, request.MediaType);
        }

        public Task<Stream> OpenReadAsync(ContentReference reference, CancellationToken cancellationToken = default)
        {
            if (!_items.TryGetValue(reference.Value, out var bytes))
                throw new FileNotFoundException(reference.Value);
            return Task.FromResult<Stream>(new MemoryStream(bytes, writable: false));
        }

        public Task<bool> ExistsAsync(ContentReference reference, CancellationToken cancellationToken = default) =>
            Task.FromResult(_items.ContainsKey(reference.Value));

        public Task DeleteAsync(ContentReference reference, CancellationToken cancellationToken = default)
        {
            _items.Remove(reference.Value);
            return Task.CompletedTask;
        }
    }
}
