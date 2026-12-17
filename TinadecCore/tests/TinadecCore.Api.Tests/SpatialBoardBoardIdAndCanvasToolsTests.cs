using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Runtime.SpatialBoard;
using TinadecCore.Tools;

namespace TinadecCore.Api.Tests;

/// <summary>
/// Track B tests for:
/// 1. First-class <c>board_id</c>-decoupled SpatialBoard routes (<c>/api/v1/spatial-boards/*</c>) + legacy <c>sessionId</c> compatibility
/// 2. All 7 governed AI Canvas virtual tools via <see cref="ISpatialCanvasToolGateway"/> enforcing polite
///    <c>proposal_layer = true</c> default and human drag-lock protection
/// 3. <see cref="CoreSpatialCanvasTools"/> manifest declarations matching <see cref="CoreVirtualToolPolicy.CanvasToolIds"/>
/// </summary>
public sealed class SpatialBoardBoardIdAndCanvasToolsTests : IAsyncLifetime
{
    private readonly string _root = ApiTestStorage.CreateRoot("spatial-board-id-api");
    private BoardFactory? _factory;

    public Task InitializeAsync()
    {
        Directory.CreateDirectory(_root);
        _factory = new BoardFactory(_root);
        return Task.CompletedTask;
    }

    public Task DisposeAsync()
    {
        _factory?.Dispose();
        SqliteConnection.ClearAllPools();
        try { if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true); } catch { }
        return Task.CompletedTask;
    }

    [Fact]
    public async Task SpatialBoards_FirstClassBoardIdRoutes_DecoupledFromSessionId_WorkEndToEnd()
    {
        using var client = _factory!.CreateClient();

        // 1. Create a project-owned first-class board document without any chat sessionId
        var createResp = await client.PostAsJsonAsync("/api/v1/spatial-boards", new SpatialBoardDocumentDto
        {
            BoardId = "board-arch-01",
            Title = "Architecture Canvas",
            OwnerKind = SpatialBoardOwnerKinds.Project,
            ProjectId = "proj-core-1"
        });
        Assert.Equal(HttpStatusCode.OK, createResp.StatusCode);
        var createdDoc = await createResp.Content.ReadFromJsonAsync<SpatialBoardDocumentDto>();
        Assert.NotNull(createdDoc);
        Assert.Equal("board-arch-01", createdDoc!.BoardId);
        Assert.Equal(SpatialBoardOwnerKinds.Project, createdDoc.OwnerKind);

        // 2. List boards filtered by project_id
        var list = await client.GetFromJsonAsync<List<SpatialBoardDocumentDto>>("/api/v1/spatial-boards?project_id=proj-core-1");
        Assert.NotNull(list);
        Assert.Contains(list!, b => b.BoardId == "board-arch-01");

        // 3. Apply LWW ops directly on board_id route
        var opsResp = await client.PostAsJsonAsync("/api/v1/spatial-boards/board-arch-01/ops", new SpatialBoardOpsRequestDto
        {
            BoardId = "board-arch-01",
            ClientId = "alice",
            BaseSeq = 0,
            Ops =
            [
                new SpatialPropertyOpDto
                {
                    ClientOpId = "op-1",
                    ObjectId = "work-card-1",
                    Kind = "work",
                    X = 100,
                    Y = 120,
                    Props = new Dictionary<string, JsonElement>
                    {
                        ["title"] = JsonSerializer.SerializeToElement("Unified Node Bus")
                    }
                }
            ]
        });
        Assert.Equal(HttpStatusCode.OK, opsResp.StatusCode);
        var opsBody = await opsResp.Content.ReadFromJsonAsync<SpatialBoardOpsResponseDto>();
        Assert.Equal("board-arch-01", opsBody!.BoardId);
        Assert.True(opsBody.Objects.ContainsKey("work-card-1"));

        // 4. Snapshot returns BoardId + EffectiveBoardId + objects
        var snap = await client.GetFromJsonAsync<SpatialBoardSnapshotDto>("/api/v1/spatial-boards/board-arch-01");
        Assert.NotNull(snap);
        Assert.Equal("board-arch-01", snap!.BoardId);
        Assert.Equal("board-arch-01", snap.EffectiveBoardId);
        Assert.Equal(Guid.Empty, snap.SessionId);
        Assert.True(snap.Objects.ContainsKey("work-card-1"));

        // 5. Seed two AI proposal objects, accept one and dismiss the other via proposal decision route
        var seedProposals = await client.PostAsJsonAsync("/api/v1/spatial-boards/board-arch-01/ops", new SpatialBoardOpsRequestDto
        {
            BoardId = "board-arch-01",
            ClientId = "ai-agent",
            BaseSeq = snap.Seq,
            Ops =
            [
                new SpatialPropertyOpDto
                {
                    ClientOpId = "prop-1",
                    ObjectId = "sticky-prop-accept",
                    Kind = "sticky",
                    X = 300,
                    Y = 120,
                    Props = new Dictionary<string, JsonElement>
                    {
                        ["text"] = JsonSerializer.SerializeToElement("Proposed idea A"),
                        ["proposal"] = JsonSerializer.SerializeToElement(true),
                        ["proposal_layer"] = JsonSerializer.SerializeToElement(true)
                    }
                },
                new SpatialPropertyOpDto
                {
                    ClientOpId = "prop-2",
                    ObjectId = "sticky-prop-dismiss",
                    Kind = "sticky",
                    X = 560,
                    Y = 120,
                    Props = new Dictionary<string, JsonElement>
                    {
                        ["text"] = JsonSerializer.SerializeToElement("Proposed idea B"),
                        ["proposal"] = JsonSerializer.SerializeToElement(true),
                        ["proposal_layer"] = JsonSerializer.SerializeToElement(true)
                    }
                }
            ]
        });
        Assert.Equal(HttpStatusCode.OK, seedProposals.StatusCode);

        var acceptResp = await client.PostAsJsonAsync("/api/v1/spatial-boards/board-arch-01/proposals/sticky-prop-accept/decision", new { decision = "accept" });
        Assert.Equal(HttpStatusCode.OK, acceptResp.StatusCode);
        var dismissResp = await client.PostAsJsonAsync("/api/v1/spatial-boards/board-arch-01/proposals/sticky-prop-dismiss/decision", new { decision = "dismiss" });
        Assert.Equal(HttpStatusCode.OK, dismissResp.StatusCode);

        var snapAfterDecisions = await client.GetFromJsonAsync<SpatialBoardSnapshotDto>("/api/v1/spatial-boards/board-arch-01");
        Assert.NotNull(snapAfterDecisions);
        Assert.True(snapAfterDecisions!.Objects.ContainsKey("sticky-prop-accept"));
        Assert.False(snapAfterDecisions.Objects["sticky-prop-accept"].Props["proposal"].GetBoolean());
        Assert.Equal("accepted", snapAfterDecisions.Objects["sticky-prop-accept"].Props["proposal_status"].GetString());
        Assert.False(snapAfterDecisions.Objects.ContainsKey("sticky-prop-dismiss"));

        // 6. Publish spatial board via both canonical and denv-bridge alias routes
        var pubResp = await client.PostAsJsonAsync("/api/v1/spatial-boards/board-arch-01/publish", new
        {
            binding_id = "bind_test_1",
            channel_id = "ch_design_1",
            title = "Architecture Canvas (Published)"
        });
        Assert.Equal(HttpStatusCode.OK, pubResp.StatusCode);
        using (var pubJson = JsonDocument.Parse(await pubResp.Content.ReadAsStringAsync()))
        {
            Assert.True(pubJson.RootElement.GetProperty("ok").GetBoolean());
            Assert.Equal("board-arch-01", pubJson.RootElement.GetProperty("board_id").GetString());
            Assert.False(string.IsNullOrWhiteSpace(pubJson.RootElement.GetProperty("remote_board_id").GetString()));
            Assert.Equal("ch_design_1", pubJson.RootElement.GetProperty("channel_id").GetString());
        }

        var pubAliasResp = await client.PostAsJsonAsync("/api/v1/denv-bridge/spatial-boards/board-arch-01/publish", new
        {
            binding_id = "bind_test_1",
            channel_id = "ch_design_1"
        });
        Assert.Equal(HttpStatusCode.OK, pubAliasResp.StatusCode);

        // 7. Unified Node Bus catalog & External Agents discovery/probe routes aligned with TinadecGateway (#36)
        foreach (var catPath in new[] { "/api/v1/denv-bridge/node-catalog", "/api/companions/denv-bridge/node-catalog" })
        {
            var catResp = await client.GetAsync(catPath);
            Assert.Equal(HttpStatusCode.OK, catResp.StatusCode);
            using var catJson = JsonDocument.Parse(await catResp.Content.ReadAsStringAsync());
            Assert.Equal(DenvNodeRings.Office, catJson.RootElement.GetProperty("ring").GetString());
            Assert.True(catJson.RootElement.TryGetProperty("external_agents", out var extEl) && extEl.ValueKind == JsonValueKind.Array);
        }

        foreach (var extPath in new[] { "/api/v1/external-agents", "/api/v1/denv-bridge/external-agents" })
        {
            var extResp = await client.GetAsync(extPath);
            Assert.Equal(HttpStatusCode.OK, extResp.StatusCode);
            using var extJson = JsonDocument.Parse(await extResp.Content.ReadAsStringAsync());
            Assert.True(extJson.RootElement.TryGetProperty("items", out var itemsEl) && itemsEl.ValueKind == JsonValueKind.Array);
            Assert.True(itemsEl.GetArrayLength() >= 4);
        }

        var probeResp = await client.PostAsJsonAsync("/api/v1/external-agents/probe", new { refresh = true });
        Assert.Equal(HttpStatusCode.OK, probeResp.StatusCode);
        using (var probeJson = JsonDocument.Parse(await probeResp.Content.ReadAsStringAsync()))
        {
            Assert.True(probeJson.RootElement.TryGetProperty("external_agents", out var probedEl) && probedEl.ValueKind == JsonValueKind.Array);
            Assert.True(probedEl.GetArrayLength() >= 4);
        }
    }

    [Fact]
    public async Task SpatialCanvasToolGateway_AllSevenTools_EnforceProposalLayerAndHumanDragLocks()
    {
        await using var conn = new SqliteConnection("Data Source=:memory:");
        await conn.OpenAsync();
        var dbOpts = new DbContextOptionsBuilder<SpatialBoardDbContext>().UseSqlite(conn).Options;
        var dbFactory = new InMemorySpatialDbFactory(dbOpts);

        var hub = new SpatialPresenceHub();
        var coordinator = new SpatialBoardCoordinator(dbFactory, hub);
        var gateway = new SpatialCanvasToolGateway(coordinator, hub);
        const string boardId = "board-ai-tools-1";

        // Verify all 7 virtual tool manifest entries exist in CoreSpatialCanvasTools
        var manifests = CoreSpatialCanvasTools.AllManifestEntries();
        Assert.Equal(7, manifests.Count);
        foreach (var toolId in CoreVirtualToolPolicy.CanvasToolIds)
        {
            Assert.Contains(manifests, m => string.Equals(m.Id, toolId, StringComparison.Ordinal));
        }

        // Seed human-created sticky notes and a comment pin
        await coordinator.ApplyOpsAsync(boardId, new SpatialBoardOpsRequestDto
        {
            BoardId = boardId,
            ClientId = "human-alice",
            Ops =
            [
                new SpatialPropertyOpDto
                {
                    ClientOpId = "h1",
                    ObjectId = "note-free",
                    Kind = "sticky",
                    X = 100,
                    Y = 100,
                    Width = 200,
                    Height = 140,
                    Props = new Dictionary<string, JsonElement> { ["text"] = JsonSerializer.SerializeToElement("Free note") }
                },
                new SpatialPropertyOpDto
                {
                    ClientOpId = "h2",
                    ObjectId = "note-dragged",
                    Kind = "sticky",
                    X = 360,
                    Y = 100,
                    Width = 200,
                    Height = 140,
                    Props = new Dictionary<string, JsonElement> { ["text"] = JsonSerializer.SerializeToElement("Alice is dragging this") }
                }
            ]
        });

        var pin = await coordinator.CreateCommentAsync(boardId, new CreateSpatialCommentRequestDto
        {
            PinId = "pin-1",
            ObjectId = "note-free",
            X = 150,
            Y = 120,
            AuthorId = "alice",
            AuthorName = "Alice",
            Body = "Should we split this into tasks?"
        });

        // Human collaborator locks "note-dragged" while actively dragging it
        hub.SetHumanDragLocks(boardId, "human-alice", ["note-dragged"]);

        // 1. canvas_read_viewport
        var vpRes = await gateway.ReadViewportAsync(new CanvasReadViewportRequestDto
        {
            BoardId = boardId,
            Viewport = new SpatialViewportDto(0, 0, 1.0),
            Width = 800,
            Height = 600,
            IncludeComments = true
        });
        Assert.True(vpRes.IsSuccess);
        Assert.Equal(2, vpRes.Value!.Objects.Count);
        Assert.Single(vpRes.Value.Comments);

        // 2. canvas_read_selection
        var selRes = await gateway.ReadSelectionAsync(new CanvasReadSelectionRequestDto
        {
            BoardId = boardId,
            ObjectIds = ["note-free"],
            IncludeComments = true
        });
        Assert.True(selRes.IsSuccess);
        Assert.Single(selRes.Value!.Objects);
        Assert.Equal("note-free", selRes.Value.Objects[0].Id);
        Assert.Single(selRes.Value.Comments);

        // 3. canvas_create_objects (default proposal_layer = true, AND refuses overwriting human-dragged object!)
        var createRes = await gateway.CreateObjectsAsync(new CanvasCreateObjectsRequestDto
        {
            BoardId = boardId,
            Objects =
            [
                new CanvasCreateObjectInputDto
                {
                    ObjectId = "ai-note-1",
                    Kind = "sticky",
                    X = 120,
                    Y = 320,
                    Props = new Dictionary<string, JsonElement> { ["text"] = JsonSerializer.SerializeToElement("AI proposal idea") }
                },
                new CanvasCreateObjectInputDto
                {
                    ObjectId = "note-dragged", // collides with human-dragged object!
                    Kind = "sticky",
                    X = 999,
                    Y = 999
                }
            ]
        });
        Assert.True(createRes.IsSuccess);
        Assert.True(createRes.Value!.ProposalLayer);
        Assert.Single(createRes.Value.CreatedObjects);
        var aiNote = createRes.Value.CreatedObjects[0];
        Assert.Equal("ai-note-1", aiNote.Id);
        Assert.True(aiNote.Props["proposal"].GetBoolean());
        Assert.True(aiNote.Props["proposal_layer"].GetBoolean());
        Assert.Equal("pending", aiNote.Props["proposal_status"].GetString());
        Assert.Equal("proposal", aiNote.Props["layer"].GetString());
        var lockedRejection = Assert.Single(createRes.Value.RejectedOps);
        Assert.Equal("note-dragged", lockedRejection.ObjectId);
        Assert.Equal("human_locked", lockedRejection.Code);

        // Verify human-dragged object was NEVER overwritten
        var snapAfterCreate = await coordinator.GetSnapshotAsync(boardId);
        Assert.Equal(360, snapAfterCreate.Objects["note-dragged"].X);

        // 4. canvas_group_section (skips human-dragged object, groups unlocked object into proposal section)
        var groupRes = await gateway.GroupSectionAsync(new CanvasGroupSectionRequestDto
        {
            BoardId = boardId,
            Title = "Sprint Ideas",
            ObjectIds = ["note-free", "note-dragged"]
        });
        Assert.True(groupRes.IsSuccess);
        Assert.True(groupRes.Value!.ProposalLayer);
        Assert.NotNull(groupRes.Value.Section);
        Assert.Equal(["note-free"], groupRes.Value.GroupedObjectIds);
        var skipped = Assert.Single(groupRes.Value.SkippedObjects);
        Assert.Equal("note-dragged", skipped.ObjectId);
        Assert.Equal("human_locked", skipped.Reason);
        Assert.Equal("human-alice", skipped.LockedByClientId);

        // 5. canvas_link_objects
        var linkRes = await gateway.LinkObjectsAsync(new CanvasLinkObjectsRequestDto
        {
            BoardId = boardId,
            SourceObjectId = "note-free",
            TargetObjectId = "ai-note-1",
            Label = "inspires"
        });
        Assert.True(linkRes.IsSuccess);
        Assert.True(linkRes.Value!.ProposalLayer);
        Assert.NotNull(linkRes.Value.Connector);
        Assert.Equal("connector", linkRes.Value.Connector!.Kind);
        Assert.Equal("note-free", linkRes.Value.Connector.Props["source_id"].GetString());
        Assert.Equal("ai-note-1", linkRes.Value.Connector.Props["target_id"].GetString());

        // 6. canvas_reply_comment
        var replyRes = await gateway.ReplyCommentAsync(new CanvasReplyCommentRequestDto
        {
            BoardId = boardId,
            PinId = pin.PinId,
            Body = "Yes! I proposed a Sprint Ideas section and linked follow-up card."
        });
        Assert.True(replyRes.IsSuccess);
        Assert.NotNull(replyRes.Value!.Reply);
        Assert.Equal("ai", replyRes.Value.Reply!.AuthorKind);

        // 7. canvas_promote_to_work (default proposal_layer = true creates draft/proposed work card, no work_item_id yet)
        var promoteProposed = await gateway.PromoteToWorkAsync(new CanvasPromoteToWorkRequestDto
        {
            BoardId = boardId,
            SourceObjectIds = ["note-free", "ai-note-1"],
            Title = "Build Spatial AI Proposal Layer",
            DescriptionMd = "Promoted from canvas cluster",
            ModeSlug = "team"
        });
        Assert.True(promoteProposed.IsSuccess);
        Assert.True(promoteProposed.Value!.ProposalLayer);
        Assert.NotNull(promoteProposed.Value.WorkCardObject);
        Assert.Equal("proposed", promoteProposed.Value.WorkCardObject!.Props["status"].GetString());
        Assert.Null(promoteProposed.Value.WorkItemId);

        // Explicit proposal_layer = false commits promotion and mints work_item_id
        var promoteDirect = await gateway.PromoteToWorkAsync(new CanvasPromoteToWorkRequestDto
        {
            BoardId = boardId,
            SourceObjectIds = ["note-free"],
            Title = "Execute Directly",
            ProposalLayer = false
        });
        Assert.True(promoteDirect.IsSuccess);
        Assert.False(promoteDirect.Value!.ProposalLayer);
        Assert.Equal("promoted", promoteDirect.Value.WorkCardObject!.Props["status"].GetString());
        Assert.False(string.IsNullOrWhiteSpace(promoteDirect.Value.WorkItemId));
    }

    private sealed class InMemorySpatialDbFactory(DbContextOptions<SpatialBoardDbContext> opts) : IDbContextFactory<SpatialBoardDbContext>
    {
        public SpatialBoardDbContext CreateDbContext() => new(opts);
    }

    private sealed class BoardFactory(string root) : IsolatedApiFactory
    {
        protected override bool UsesManagedStorage => false;

        protected override void ConfigureIsolatedWebHost(IWebHostBuilder builder)
        {
            builder.ConfigureAppConfiguration((_, cfg) => cfg.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Logging:LogLevel:Default"] = "Warning",
                ["TinadecPersistence:Sqlite:DatabasePath"] = Path.Combine(root, "tinadec.db"),
                ["TinadecPersistence:DataRoot"] = Path.Combine(root, "data")
            }));
        }
    }
}
