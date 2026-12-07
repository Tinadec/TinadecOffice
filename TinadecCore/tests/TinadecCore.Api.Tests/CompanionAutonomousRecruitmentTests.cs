using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.AI;
using Microsoft.Extensions.Logging.Abstractions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Persistence;
using Xunit;

namespace TinadecCore.Api.Tests;

/// <summary>
/// End-to-end integration tests for Autonomous Companion Recruitment:
/// - SQLite schema reconciliation for <c>recruitment_mode</c>, <c>tool_scope_json</c>, and <c>companion_recruitment_events</c>
/// - <c>pull_companion</c> &amp; <c>recruit_companion</c> tool execution inside <see cref="CompanionRuntime"/>
/// - Per-companion <c>recruitment_mode</c>: <c>auto_notify</c> (default) + <c>undo</c>, <c>require_approval</c> + <c>approve</c>/<c>reject</c>, and <c>disabled</c>
/// - Real C# domain events on <see cref="CompanionService"/> (<c>CompanionChanged</c>, <c>CompanionMembershipChanged</c>, <c>RecruitmentEventCreated</c>)
/// - Live <c>companion.recruitment</c> SSE publication and message-stream attachment
/// </summary>
public sealed class CompanionAutonomousRecruitmentTests
{
    private static readonly JsonSerializerOptions SnakeCase = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    [Fact]
    public async Task EnsureTables_ReconcilesRecruitmentColumnsAndEventTableOnExistingDatabase()
    {
        var dbPath = Path.Combine(Path.GetTempPath(), $"tinadec-companion-recruit-schema-{Guid.NewGuid():N}.db");
        try
        {
            var options = new DbContextOptionsBuilder<CompanionDbContext>()
                .UseSqlite($"Data Source={dbPath}")
                .Options;

            await using (var db = new CompanionDbContext(options))
            {
                await db.Database.ExecuteSqlRawAsync("""
                    create table companion_agents (
                        id text primary key, tenant_id text not null, name text not null, tagline text null,
                        avatar_key text null, persona_document text null, model_purpose text not null,
                        model_provider_id text null, model_name text null, status text not null, role text not null,
                        recruited_by_companion_id text null, autonomy_enabled integer not null,
                        autonomy_paused integer not null, autonomy_interval_minutes integer not null,
                        autonomy_daily_budget integer not null, revision integer not null,
                        created_at text not null, updated_at text not null);
                    """);

                await DbContextSchemaBootstrapper.EnsureTablesAsync(db);

                var agentCols = await ColumnsAsync(db, "companion_agents");
                Assert.Contains("recruitment_mode", agentCols);
                Assert.Contains("tool_scope_json", agentCols);

                var eventCols = await ColumnsAsync(db, "companion_recruitment_events");
                Assert.Contains("kind", eventCols);
                Assert.Contains("status", eventCols);
                Assert.Contains("draft_spec_json", eventCols);
                Assert.Contains("external_thread_key", eventCols);
                Assert.Contains("revision", eventCols);
            }
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            if (File.Exists(dbPath)) File.Delete(dbPath);
        }
    }

    [Fact]
    public async Task EnsureTables_ReconcilesRevisionColumnOnPreExistingRecruitmentEventsTable()
    {
        var dbPath = Path.Combine(Path.GetTempPath(), $"tinadec-companion-recruit-rev-{Guid.NewGuid():N}.db");
        try
        {
            var options = new DbContextOptionsBuilder<CompanionDbContext>()
                .UseSqlite($"Data Source={dbPath}")
                .Options;

            await using (var db = new CompanionDbContext(options))
            {
                await db.Database.ExecuteSqlRawAsync("""
                    create table companion_recruitment_events (
                        id text primary key, tenant_id text not null, kind text not null, status text not null,
                        actor_companion_id text not null, actor_name text not null, target_companion_id text null,
                        target_name text not null, target_avatar text null, role_summary text null,
                        rationale text null, conversation_id text not null, topic_id text null,
                        message_id text null, run_id text null, draft_spec_json text null,
                        created_companion integer not null, source_channel text null,
                        external_thread_key text null, created_at text not null,
                        updated_at text not null, decided_at text null);
                    insert into companion_recruitment_events (
                        id, tenant_id, kind, status, actor_companion_id, actor_name, target_name,
                        conversation_id, created_companion, created_at, updated_at)
                    values (
                        '11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222',
                        'pull', 'pending_approval', '33333333-3333-3333-3333-333333333333', 'Nova', 'Kira',
                        '44444444-4444-4444-4444-444444444444', 0, '2026-12-06T00:00:00+00:00', '2026-12-06T00:00:00+00:00');
                    """);

                await DbContextSchemaBootstrapper.EnsureTablesAsync(db);

                var cols = await ColumnsAsync(db, "companion_recruitment_events");
                Assert.Contains("revision", cols);

                var row = await db.RecruitmentEvents.AsNoTracking()
                    .SingleAsync(x => x.Id == Guid.Parse("11111111-1111-1111-1111-111111111111"));
                Assert.True(row.Revision >= 0);
            }
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            if (File.Exists(dbPath)) File.Delete(dbPath);
        }
    }

    [Fact]
    public async Task PullCompanion_AutoNotify_PullsIntoGroupAndTopicEmitsEventsAndSupportsUndo()
    {
        await using var harness = await TestHarness.CreateAsync();
        var commander = await harness.CreateCompanionAsync("Nova", "vector:star:indigo", recruitmentMode: "auto_notify");
        var specialist = await harness.CreateCompanionAsync("Kira", "vector:moon:cyan", tagline: "Security Auditor");

        var group = ToElement(await harness.Conversations.CreateGroupAsync("Release War Room", [commander.Id]));
        var groupId = group.GetProperty("id").GetGuid();

        var post = ToElement(await harness.Conversations.PostMessageAsync(
            groupId,
            new CompanionMessagePostRequest(
                Body: "@Nova please bring Kira in to review auth.",
                ChannelKind: "external_im",
                ThreadKey: "denv:conv_99"),
            null));
        var runId = post.GetProperty("runs")[0].GetProperty("id").GetGuid();

        harness.ChatClients.EnqueueToolCall(
            CompanionToolCatalog.PullCompanion,
            new Dictionary<string, object?> { ["name"] = "kira", ["rationale"] = "Needs security review" });
        harness.ChatClients.EnqueueTextReply("I have pulled Kira into this conversation.");

        await harness.Runtime.ExecuteAsync(runId, CancellationToken.None);

        // Verify event persisted and attached to both conversation recruitment list and reply message
        var events = ToElement(await harness.Recruitment.ListForConversationAsync(groupId));
        Assert.Single(events.EnumerateArray());
        var ev = events[0];
        var eventId = ev.GetProperty("id").GetGuid();
        Assert.Equal("pull", ev.GetProperty("kind").GetString());
        Assert.Equal("applied", ev.GetProperty("status").GetString());
        Assert.Equal(commander.Id, ev.GetProperty("actor_companion_id").GetGuid());
        Assert.Equal(specialist.Id, ev.GetProperty("target_companion_id").GetGuid());
        Assert.Equal("Kira", ev.GetProperty("target_name").GetString());
        Assert.Equal("vector:moon:cyan", ev.GetProperty("target_avatar").GetString());
        Assert.Equal("Security Auditor", ev.GetProperty("role_summary").GetString());
        Assert.True(ev.GetProperty("can_undo").GetBoolean());
        Assert.True(ev.GetProperty("message_id").ValueKind == JsonValueKind.String);

        var messages = ToElement(await harness.Conversations.ListMessagesAsync(groupId, null, 20));
        var replyMsg = messages.EnumerateArray().Last();
        Assert.Single(replyMsg.GetProperty("recruitment_events").EnumerateArray());
        Assert.Equal(eventId, replyMsg.GetProperty("recruitment_events")[0].GetProperty("id").GetGuid());

        // Verify Kira is now an active member of the group
        var updatedGroup = ToElement(await harness.Conversations.GetAsync(groupId));
        Assert.Contains(updatedGroup.GetProperty("members").EnumerateArray(),
            m => m.GetProperty("member_kind").GetString() == "companion"
                 && m.GetProperty("companion_id").GetGuid() == specialist.Id
                 && m.GetProperty("status").GetString() == "active");

        // Verify SSE + C# bridge domain events fired with Denv thread key
        Assert.Single(harness.Broker.RecruitmentEvents);
        var membershipAdded = Assert.Single(harness.MembershipEvents);
        Assert.Equal("added", membershipAdded.Action);
        Assert.Equal(specialist.Id, membershipAdded.CompanionId);
        Assert.Equal("external_im", membershipAdded.SourceChannel);
        Assert.Equal("denv:conv_99", membershipAdded.ExternalThreadKey);
        Assert.Single(harness.RecruitmentNotifications);

        // Undo removes Kira from conversation, marks undone, and emits removed event
        var undone = ToElement(await harness.Recruitment.UndoAsync(eventId));
        Assert.Equal("undone", undone.GetProperty("status").GetString());
        Assert.False(undone.GetProperty("can_undo").GetBoolean());

        var afterUndoGroup = ToElement(await harness.Conversations.GetAsync(groupId));
        Assert.Contains(afterUndoGroup.GetProperty("members").EnumerateArray(),
            m => m.GetProperty("member_kind").GetString() == "companion"
                 && m.GetProperty("companion_id").GetGuid() == specialist.Id
                 && m.GetProperty("status").GetString() == "left");

        Assert.Equal(2, harness.MembershipEvents.Count);
        Assert.Equal("removed", harness.MembershipEvents[1].Action);
        Assert.Equal("denv:conv_99", harness.MembershipEvents[1].ExternalThreadKey);
        Assert.Equal(2, harness.Broker.RecruitmentEvents.Count);
    }

    [Fact]
    public async Task RecruitCompanion_AutoNotify_CreatesRealSpecialistWithValidVectorAvatarAndSupportsUndoArchive()
    {
        await using var harness = await TestHarness.CreateAsync();
        var commander = await harness.CreateCompanionAsync("Nova", "vector:star:indigo");
        var dm = ToElement(await harness.Conversations.EnsurePrivateAsync(commander.Id));
        var dmId = dm.GetProperty("id").GetGuid();

        var post = ToElement(await harness.Conversations.PostMessageAsync(
            dmId,
            new CompanionMessagePostRequest(Body: "We need a dedicated Rust performance specialist."),
            null));
        var runId = post.GetProperty("runs")[0].GetProperty("id").GetGuid();

        harness.ChatClients.EnqueueToolCall(
            CompanionToolCatalog.RecruitCompanion,
            new Dictionary<string, object?>
            {
                ["name"] = "Ferrous",
                ["role_summary"] = "Rust 异步运行时与性能调优专家",
                ["system_prompt"] = "You specialize in Tokio, profiling, and lock-free Rust.",
                ["tool_scope"] = new[] { "companion_memory_search", "companion_list_sessions" },
                ["rationale"] = "Complex Rust profiling requested"
            });
        harness.ChatClients.EnqueueTextReply("Recruited Ferrous and brought them in.");

        await harness.Runtime.ExecuteAsync(runId, CancellationToken.None);

        var events = ToElement(await harness.Recruitment.ListForConversationAsync(dmId));
        Assert.Single(events.EnumerateArray());
        var ev = events[0];
        var eventId = ev.GetProperty("id").GetGuid();
        var newCompanionId = ev.GetProperty("target_companion_id").GetGuid();
        Assert.Equal("recruit", ev.GetProperty("kind").GetString());
        Assert.Equal("applied", ev.GetProperty("status").GetString());
        Assert.Equal("Ferrous", ev.GetProperty("target_name").GetString());
        Assert.True(CompanionVectorAvatarCatalog.IsValidVectorAvatar(ev.GetProperty("target_avatar").GetString()));
        Assert.True(ev.GetProperty("can_undo").GetBoolean());

        // Real companion persisted in CompanionService
        var createdDetail = ToElement(await harness.Companions.GetAsync(newCompanionId));
        Assert.Equal("Ferrous", createdDetail.GetProperty("name").GetString());
        Assert.Equal("Rust 异步运行时与性能调优专家", createdDetail.GetProperty("tagline").GetString());
        Assert.Equal("auto_notify", createdDetail.GetProperty("recruitment_mode").GetString());
        Assert.Equal(commander.Id, createdDetail.GetProperty("recruited_by_companion_id").GetGuid());
        Assert.Equal(2, createdDetail.GetProperty("tool_scope").GetArrayLength());

        // Domain events fired for bridge live sync
        Assert.Contains(harness.CompanionChanges, e => e.CompanionId == newCompanionId && e.ChangeKind == "created");
        Assert.Contains(harness.MembershipEvents, e => e.CompanionId == newCompanionId && e.Action == "added");

        // Undo with archive_companion=true removes from conversation AND archives the companion
        var undone = ToElement(await harness.Recruitment.UndoAsync(eventId, archiveCompanion: true));
        Assert.Equal("undone", undone.GetProperty("status").GetString());
        var archivedDetail = ToElement(await harness.Companions.GetAsync(newCompanionId));
        Assert.Equal("archived", archivedDetail.GetProperty("status").GetString());
        Assert.Contains(harness.CompanionChanges, e => e.CompanionId == newCompanionId && e.ChangeKind == "archived");
    }

    [Fact]
    public async Task RequireApprovalMode_DefersMutationUntilApprovedAndRejectLeavesNoMutation()
    {
        await using var harness = await TestHarness.CreateAsync();
        var commander = await harness.CreateCompanionAsync("Nova", "vector:star:indigo", recruitmentMode: "require_approval");
        var peer = await harness.CreateCompanionAsync("Echo", "vector:cloud:emerald", tagline: "Docs Editor");
        var group = ToElement(await harness.Conversations.CreateGroupAsync("Planning", [commander.Id]));
        var groupId = group.GetProperty("id").GetGuid();

        // 1. Pull in require_approval -> pending_approval, Echo NOT in group yet
        var post1 = ToElement(await harness.Conversations.PostMessageAsync(
            groupId,
            new CompanionMessagePostRequest(Body: "@Nova can we involve Echo?"),
            null));
        harness.ChatClients.EnqueueToolCall(
            CompanionToolCatalog.PullCompanion,
            new Dictionary<string, object?> { ["companion_id"] = peer.Id.ToString("D"), ["rationale"] = "Docs help" });
        harness.ChatClients.EnqueueTextReply("I asked for your confirmation to pull Echo in.");
        await harness.Runtime.ExecuteAsync(post1.GetProperty("runs")[0].GetProperty("id").GetGuid(), CancellationToken.None);

        var events1 = ToElement(await harness.Recruitment.ListForConversationAsync(groupId));
        var pullEventId = events1[0].GetProperty("id").GetGuid();
        Assert.Equal("pending_approval", events1[0].GetProperty("status").GetString());
        Assert.False(events1[0].GetProperty("can_undo").GetBoolean());
        Assert.Empty(harness.MembershipEvents);

        // Approve -> Echo added to group, status approved, can_undo true
        var approvedPull = ToElement(await harness.Recruitment.ApproveAsync(pullEventId));
        Assert.Equal("approved", approvedPull.GetProperty("status").GetString());
        Assert.True(approvedPull.GetProperty("can_undo").GetBoolean());
        Assert.Single(harness.MembershipEvents);
        Assert.Equal("added", harness.MembershipEvents[0].Action);

        // Re-approving returns 409 conflict
        var conflict = await Assert.ThrowsAsync<CompanionException>(() => harness.Recruitment.ApproveAsync(pullEventId));
        Assert.Equal(409, conflict.StatusCode);

        // 2. Recruit in require_approval -> Reject leaves zero new companion created
        var post2 = ToElement(await harness.Conversations.PostMessageAsync(
            groupId,
            new CompanionMessagePostRequest(Body: "@Nova recruit a QA bot"),
            null));
        harness.ChatClients.EnqueueToolCall(
            CompanionToolCatalog.RecruitCompanion,
            new Dictionary<string, object?>
            {
                ["name"] = "QA Sentinel",
                ["role_summary"] = "Regression tester",
                ["system_prompt"] = "Write thorough tests.",
                ["avatar"] = "vector:spark:amber"
            });
        harness.ChatClients.EnqueueTextReply("Drafted QA Sentinel for your approval.");
        await harness.Runtime.ExecuteAsync(post2.GetProperty("runs")[0].GetProperty("id").GetGuid(), CancellationToken.None);

        var events2 = ToElement(await harness.Recruitment.ListForConversationAsync(groupId));
        var recruitRejectEvent = events2[1];
        Assert.Equal("pending_approval", recruitRejectEvent.GetProperty("status").GetString());
        Assert.Equal(JsonValueKind.Null, recruitRejectEvent.GetProperty("target_companion_id").ValueKind);
        Assert.Equal("QA Sentinel", recruitRejectEvent.GetProperty("draft_spec").GetProperty("name").GetString());
        var countBeforeReject = ToElement(await harness.Companions.ListAsync(includeArchived: true)).GetArrayLength();

        var rejected = ToElement(await harness.Recruitment.RejectAsync(recruitRejectEvent.GetProperty("id").GetGuid()));
        Assert.Equal("rejected", rejected.GetProperty("status").GetString());
        Assert.Equal(countBeforeReject, ToElement(await harness.Companions.ListAsync(includeArchived: true)).GetArrayLength());

        // 3. Recruit in require_approval -> Approve creates the real companion and adds to group
        var post3 = ToElement(await harness.Conversations.PostMessageAsync(
            groupId,
            new CompanionMessagePostRequest(Body: "@Nova recruit a SQL expert"),
            null));
        harness.ChatClients.EnqueueToolCall(
            CompanionToolCatalog.RecruitCompanion,
            new Dictionary<string, object?>
            {
                ["name"] = "SQL Sage",
                ["role_summary"] = "Query tuning specialist",
                ["system_prompt"] = "Optimize SQLite and Postgres plans."
            });
        harness.ChatClients.EnqueueTextReply("Drafted SQL Sage for your approval.");
        await harness.Runtime.ExecuteAsync(post3.GetProperty("runs")[0].GetProperty("id").GetGuid(), CancellationToken.None);

        var events3 = ToElement(await harness.Recruitment.ListForConversationAsync(groupId));
        var recruitApproveEventId = events3[2].GetProperty("id").GetGuid();

        var approvedRecruit = ToElement(await harness.Recruitment.ApproveAsync(recruitApproveEventId));
        Assert.Equal("approved", approvedRecruit.GetProperty("status").GetString());
        Assert.True(approvedRecruit.GetProperty("can_undo").GetBoolean());
        var sqlSageId = approvedRecruit.GetProperty("target_companion_id").GetGuid();
        Assert.Contains(harness.CompanionChanges, e => e.CompanionId == sqlSageId && e.ChangeKind == "created");

        var groupAfterApprove = ToElement(await harness.Conversations.GetAsync(groupId));
        Assert.Contains(groupAfterApprove.GetProperty("members").EnumerateArray(),
            m => m.GetProperty("member_kind").GetString() == "companion"
                 && m.GetProperty("companion_id").GetGuid() == sqlSageId
                 && m.GetProperty("status").GetString() == "active");
    }

    [Fact]
    public async Task DisabledMode_HidesRecruitmentToolsAndRefusesDirectInvocation()
    {
        await using var harness = await TestHarness.CreateAsync();
        var restricted = await harness.CreateCompanionAsync("StrictBot", "vector:bear:slate", recruitmentMode: "disabled");
        var peer = await harness.CreateCompanionAsync("Helper", "vector:puppy:coral");
        var dm = ToElement(await harness.Conversations.EnsurePrivateAsync(restricted.Id));
        var dmId = dm.GetProperty("id").GetGuid();

        var post = ToElement(await harness.Conversations.PostMessageAsync(
            dmId,
            new CompanionMessagePostRequest(Body: "Say hello."),
            null));
        harness.ChatClients.EnqueueTextReply("Hello!");
        await harness.Runtime.ExecuteAsync(post.GetProperty("runs")[0].GetProperty("id").GetGuid(), CancellationToken.None);

        // Tools offered to model must NOT contain pull_companion or recruit_companion
        var offeredTools = harness.ChatClients.CapturedToolNames.SelectMany(x => x).ToList();
        Assert.DoesNotContain(CompanionToolCatalog.PullCompanion, offeredTools);
        Assert.DoesNotContain(CompanionToolCatalog.RecruitCompanion, offeredTools);

        // Direct tool execution returns policy refusal
        var pullRefusal = JsonDocument.Parse(await harness.Runtime.ExecuteToolAsync(
            harness.TenantId, restricted.Id, dmId, Guid.NewGuid(),
            CompanionToolCatalog.PullCompanion,
            new Dictionary<string, object?> { ["companion_id"] = peer.Id.ToString("D") },
            gateway: null, planning: null, cancellationToken: CancellationToken.None)).RootElement;
        Assert.Equal("recruitment_disabled", pullRefusal.GetProperty("error").GetString());

        var recruitRefusal = JsonDocument.Parse(await harness.Runtime.ExecuteToolAsync(
            harness.TenantId, restricted.Id, dmId, Guid.NewGuid(),
            CompanionToolCatalog.RecruitCompanion,
            new Dictionary<string, object?> { ["name"] = "Blocked" },
            gateway: null, planning: null, cancellationToken: CancellationToken.None)).RootElement;
        Assert.Equal("recruitment_disabled", recruitRefusal.GetProperty("error").GetString());

        Assert.Empty(ToElement(await harness.Recruitment.ListForConversationAsync(dmId)).EnumerateArray());
    }

    [Fact]
    public async Task CompanionService_PersistsRecruitmentModeAndEmitsCompanionChangedEvents()
    {
        await using var harness = await TestHarness.CreateAsync();

        // Default recruitment_mode is auto_notify
        var created = ToElement(await harness.Companions.CreateAsync(new CompanionCreateRequest(
            Name: "DefaultModeBot",
            Tagline: "Default policy test")));
        var id = created.GetProperty("id").GetGuid();
        Assert.Equal("auto_notify", created.GetProperty("recruitment_mode").GetString());

        // Patch recruitment_mode to require_approval and tool_scope
        var patched = ToElement(await harness.Companions.PatchAsync(id, 1, new CompanionPatchRequest(
            RecruitmentMode: "require_approval",
            ToolScope: ["pull_companion", "recruit_companion"])));
        Assert.Equal("require_approval", patched.GetProperty("recruitment_mode").GetString());
        Assert.Equal(2, patched.GetProperty("tool_scope").GetArrayLength());

        // Archive emits archived event
        var archived = ToElement(await harness.Companions.ArchiveAsync(id, 2));
        Assert.Equal("archived", archived.GetProperty("status").GetString());

        Assert.Collection(harness.CompanionChanges,
            c => { Assert.Equal("created", c.ChangeKind); Assert.Equal(id, c.CompanionId); },
            c => { Assert.Equal("updated", c.ChangeKind); Assert.Equal(id, c.CompanionId); },
            c => { Assert.Equal("archived", c.ChangeKind); Assert.Equal(id, c.CompanionId); });
    }

    [Fact]
    public async Task ConcurrentApprove_SameRecruitEvent_ProducesOneSuccessOneConflictAndSingleCompanion()
    {
        await using var harness = await TestHarness.CreateAsync();
        var commander = await harness.CreateCompanionAsync("Nova", "vector:star:indigo", recruitmentMode: "require_approval");
        var group = ToElement(await harness.Conversations.CreateGroupAsync("Concurrency Room", [commander.Id]));
        var groupId = group.GetProperty("id").GetGuid();

        var post = ToElement(await harness.Conversations.PostMessageAsync(
            groupId,
            new CompanionMessagePostRequest(Body: "@Nova recruit a Go expert"),
            null));
        harness.ChatClients.EnqueueToolCall(
            CompanionToolCatalog.RecruitCompanion,
            new Dictionary<string, object?>
            {
                ["name"] = "Gopher",
                ["role_summary"] = "Go concurrency specialist",
                ["system_prompt"] = "Write race-free Go."
            });
        harness.ChatClients.EnqueueTextReply("Drafted Gopher for approval.");
        await harness.Runtime.ExecuteAsync(post.GetProperty("runs")[0].GetProperty("id").GetGuid(), CancellationToken.None);

        var events = ToElement(await harness.Recruitment.ListForConversationAsync(groupId));
        var eventId = events[0].GetProperty("id").GetGuid();
        var initialRev = events[0].GetProperty("revision").GetInt32();
        Assert.Equal(1, initialRev);

        var startBarrier = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        async Task<(bool Ok, int? StatusCode, string? Code, JsonElement? Body)> AttemptApproveAsync()
        {
            await startBarrier.Task;
            try
            {
                var res = await harness.Recruitment.ApproveAsync(eventId, expectedRevision: initialRev);
                return (true, 200, null, ToElement(res));
            }
            catch (CompanionException ex)
            {
                return (false, ex.StatusCode, ex.Code, null);
            }
        }

        var t1 = Task.Run(AttemptApproveAsync);
        var t2 = Task.Run(AttemptApproveAsync);
        startBarrier.SetResult();
        var results = await Task.WhenAll(t1, t2);

        var winner = Assert.Single(results, r => r.Ok);
        var loser = Assert.Single(results, r => !r.Ok);
        Assert.Equal(409, loser.StatusCode);
        Assert.Equal("recruitment_event_revision_conflict", loser.Code);
        Assert.Equal("approved", winner.Body!.Value.GetProperty("status").GetString());
        Assert.Equal(2, winner.Body!.Value.GetProperty("revision").GetInt32());

        // Exactly ONE Gopher companion created in SQLite
        await using var db = await harness.DbFactory.CreateDbContextAsync();
        var recruitedCount = await db.Companions.AsNoTracking()
            .CountAsync(x => x.TenantId == harness.TenantId && x.RecruitedByCompanionId == commander.Id);
        Assert.Equal(1, recruitedCount);
    }

    [Fact]
    public async Task ConcurrentApprove_DistinctRecruitEvents_EnforcesTenantRecruitQuotaCap()
    {
        await using var harness = await TestHarness.CreateAsync();
        var commander = await harness.CreateCompanionAsync("Nova", "vector:star:indigo", recruitmentMode: "require_approval");
        await harness.Companions.PatchSettingsAsync(0, false, null, recruitLimit: 1, maxBotHopDepth: null, autonomyPaused: null);

        var group = ToElement(await harness.Conversations.CreateGroupAsync("Quota Room", [commander.Id]));
        var groupId = group.GetProperty("id").GetGuid();

        var tool1 = JsonDocument.Parse(await harness.Recruitment.ExecuteRecruitToolAsync(
            harness.TenantId, commander.Id, groupId, Guid.NewGuid(), "desktop_chat", null,
            new CompanionRecruitmentDraftSpecDto("Specialist A", "Role A", "Prompt A"), "Need A")).RootElement;
        var tool2 = JsonDocument.Parse(await harness.Recruitment.ExecuteRecruitToolAsync(
            harness.TenantId, commander.Id, groupId, Guid.NewGuid(), "desktop_chat", null,
            new CompanionRecruitmentDraftSpecDto("Specialist B", "Role B", "Prompt B"), "Need B")).RootElement;

        var id1 = tool1.GetProperty("event_id").GetGuid();
        var id2 = tool2.GetProperty("event_id").GetGuid();

        var startBarrier = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        async Task<(bool Ok, int? StatusCode, string? Code)> AttemptAsync(Guid eventId)
        {
            await startBarrier.Task;
            try
            {
                await harness.Recruitment.ApproveAsync(eventId, expectedRevision: 1);
                return (true, 200, null);
            }
            catch (CompanionException ex)
            {
                return (false, ex.StatusCode, ex.Code);
            }
        }

        var t1 = Task.Run(() => AttemptAsync(id1));
        var t2 = Task.Run(() => AttemptAsync(id2));
        startBarrier.SetResult();
        var results = await Task.WhenAll(t1, t2);

        Assert.Single(results, r => r.Ok);
        var capped = Assert.Single(results, r => !r.Ok);
        Assert.Equal(409, capped.StatusCode);
        Assert.Equal("recruit_limit_reached", capped.Code);

        await using var db = await harness.DbFactory.CreateDbContextAsync();
        var recruitedCount = await db.Companions.AsNoTracking()
            .CountAsync(x => x.TenantId == harness.TenantId && x.RecruitedByCompanionId != null && x.Status != "archived");
        Assert.Equal(1, recruitedCount);
    }

    [Fact]
    public async Task StaleExpectedRevision_Returns409OnApproveRejectAndUndo()
    {
        await using var harness = await TestHarness.CreateAsync();
        var commander = await harness.CreateCompanionAsync("Nova", "vector:star:indigo", recruitmentMode: "require_approval");
        var peer = await harness.CreateCompanionAsync("Echo", "vector:cloud:emerald");
        var group = ToElement(await harness.Conversations.CreateGroupAsync("Rev Room", [commander.Id]));
        var groupId = group.GetProperty("id").GetGuid();

        var pullRes = JsonDocument.Parse(await harness.Recruitment.ExecutePullToolAsync(
            harness.TenantId, commander.Id, groupId, Guid.NewGuid(), "desktop_chat", null,
            peer.Id, null, "Need Echo")).RootElement;
        var eventId = pullRes.GetProperty("event_id").GetGuid();
        Assert.Equal(1, pullRes.GetProperty("revision").GetInt32());

        // Stale revision on approve -> 409
        var staleApprove = await Assert.ThrowsAsync<CompanionException>(() => harness.Recruitment.ApproveAsync(eventId, expectedRevision: 99));
        Assert.Equal(409, staleApprove.StatusCode);
        Assert.Equal("recruitment_event_revision_conflict", staleApprove.Code);

        // Stale revision on reject -> 409
        var staleReject = await Assert.ThrowsAsync<CompanionException>(() => harness.Recruitment.RejectAsync(eventId, expectedRevision: 99));
        Assert.Equal(409, staleReject.StatusCode);
        Assert.Equal("recruitment_event_revision_conflict", staleReject.Code);

        // Valid approve bumps revision to 2
        var approved = ToElement(await harness.Recruitment.ApproveAsync(eventId, expectedRevision: 1));
        Assert.Equal(2, approved.GetProperty("revision").GetInt32());

        // Stale revision (1) on undo -> 409
        var staleUndo = await Assert.ThrowsAsync<CompanionException>(() => harness.Recruitment.UndoAsync(eventId, archiveCompanion: false, expectedRevision: 1));
        Assert.Equal(409, staleUndo.StatusCode);
        Assert.Equal("recruitment_event_revision_conflict", staleUndo.Code);

        // Valid revision (2) on undo succeeds and bumps revision to 3
        var undone = ToElement(await harness.Recruitment.UndoAsync(eventId, archiveCompanion: false, expectedRevision: 2));
        Assert.Equal("undone", undone.GetProperty("status").GetString());
        Assert.Equal(3, undone.GetProperty("revision").GetInt32());
    }

    [Fact]
    public async Task SqliteBeginImmediate_SerializesIndependentConnectionsBeforeQuotaCount()
    {
        await using var harness = await TestHarness.CreateAsync();

        // Simulate two independent TinadecCore processes opening separate SQLite connections
        // to the exact same database file without sharing any in-process SemaphoreSlim.
        await using var db1 = await harness.DbFactory.CreateDbContextAsync();
        await using var tx1 = await CompanionRecruitmentService.BeginCrossProcessWriteTransactionAsync(
            db1, harness.TenantId, CancellationToken.None);

        var secondLockAcquired = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var secondTask = Task.Run(async () =>
        {
            await using var db2 = await harness.DbFactory.CreateDbContextAsync();
            await using var tx2 = await CompanionRecruitmentService.BeginCrossProcessWriteTransactionAsync(
                db2, harness.TenantId, CancellationToken.None);
            secondLockAcquired.TrySetResult(true);
            await tx2.CommitAsync(CancellationToken.None);
        });

        // While tx1 holds the SQLite BEGIN IMMEDIATE RESERVED write lock, db2 MUST block
        // rather than proceeding into a stale read-before-write race.
        var completedEarly = await Task.WhenAny(secondLockAcquired.Task, Task.Delay(150)) == secondLockAcquired.Task;
        Assert.False(completedEarly, "Second independent SQLite connection should block while BEGIN IMMEDIATE lock is held.");

        await tx1.CommitAsync(CancellationToken.None);
        await tx1.DisposeAsync();

        // Once tx1 commits and releases the lock, db2 acquires BEGIN IMMEDIATE and completes cleanly.
        var completedAfterCommit = await Task.WhenAny(secondTask, Task.Delay(5000)) == secondTask;
        Assert.True(completedAfterCommit, "Second independent SQLite connection should complete once tx1 commits.");
        await secondTask;
    }

    // ── helpers ──

    private static JsonElement ToElement(object? value) =>
        JsonSerializer.SerializeToElement(value, SnakeCase);

    private static async Task<HashSet<string>> ColumnsAsync(CompanionDbContext db, string table)
    {
        var cols = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var conn = db.Database.GetDbConnection();
        if (conn.State != System.Data.ConnectionState.Open) await conn.OpenAsync();
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = $"PRAGMA table_info('{table}');";
        await using var reader = await cmd.ExecuteReaderAsync();
        while (await reader.ReadAsync()) cols.Add(reader.GetString(1));
        return cols;
    }

    private sealed class TestHarness : IAsyncDisposable
    {
        private readonly string _dbPath;
        public Guid TenantId { get; } = Guid.NewGuid();
        public IDbContextFactory<CompanionDbContext> DbFactory { get; }
        public RecordingStreamBroker Broker { get; } = new();
        public ScriptedToolChatClientFactory ChatClients { get; } = new();
        public CompanionService Companions { get; }
        public CompanionRecruitmentService Recruitment { get; }
        public CompanionRuntime Runtime { get; }
        public CompanionChannelService Channel { get; }
        public CompanionConversationService Conversations { get; }

        public List<CompanionChangedEventArgs> CompanionChanges { get; } = [];
        public List<CompanionMembershipChangedEventArgs> MembershipEvents { get; } = [];
        public List<RecruitmentEventNotificationArgs> RecruitmentNotifications { get; } = [];

        private TestHarness(string dbPath)
        {
            _dbPath = dbPath;
            var options = new DbContextOptionsBuilder<CompanionDbContext>()
                .UseSqlite($"Data Source={dbPath}")
                .Options;
            DbFactory = new SimpleDbContextFactory(options);
            var tenantAccessor = new FixedTenantAccessor(TenantId);

            Companions = new CompanionService(DbFactory, tenantAccessor, Broker);
            Companions.CompanionChanged += (_, e) => CompanionChanges.Add(e);
            Companions.CompanionMembershipChanged += (_, e) => MembershipEvents.Add(e);
            Companions.RecruitmentEventCreated += (_, e) => RecruitmentNotifications.Add(e);

            Recruitment = new CompanionRecruitmentService(DbFactory, tenantAccessor, Companions, Broker);
            var services = new SimpleServiceProvider();
            services.Register(Recruitment);
            Runtime = new CompanionRuntime(
                DbFactory,
                ChatClients,
                NullLogger<CompanionRuntime>.Instance,
                options: new CompanionRunOptions { DrainEnabled = false },
                streamBroker: Broker,
                services: services,
                recruitment: Recruitment);
            Channel = new CompanionChannelService(DbFactory, Runtime, Broker);
            services.Register<ICompanionChannel>(Channel);
            Conversations = new CompanionConversationService(DbFactory, tenantAccessor, Runtime, Channel, Broker, Companions);
        }

        public static async Task<TestHarness> CreateAsync()
        {
            var dbPath = Path.Combine(Path.GetTempPath(), $"tinadec-companion-recruit-{Guid.NewGuid():N}.db");
            var harness = new TestHarness(dbPath);
            await using var db = await harness.DbFactory.CreateDbContextAsync();
            await DbContextSchemaBootstrapper.EnsureTablesAsync(db);
            return harness;
        }

        public async Task<CompanionAgentRecord> CreateCompanionAsync(
            string name,
            string? avatar = null,
            string? tagline = null,
            string recruitmentMode = "auto_notify")
        {
            await using var db = await DbFactory.CreateDbContextAsync();
            var now = DateTimeOffset.UtcNow;
            var row = new CompanionAgentRecord
            {
                Id = Guid.NewGuid(),
                TenantId = TenantId,
                Name = name,
                Tagline = tagline,
                AvatarKey = avatar,
                PersonaDocument = $"You are {name}.",
                Status = "active",
                Role = "autonomous",
                RecruitmentMode = recruitmentMode,
                Revision = 1,
                CreatedAt = now,
                UpdatedAt = now
            };
            db.Companions.Add(row);
            await db.SaveChangesAsync();
            return row;
        }

        public ValueTask DisposeAsync()
        {
            Runtime.Dispose();
            SqliteConnection.ClearAllPools();
            if (File.Exists(_dbPath)) File.Delete(_dbPath);
            return ValueTask.CompletedTask;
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

    private sealed class SimpleServiceProvider : IServiceProvider
    {
        private readonly Dictionary<Type, object> _map = [];
        public void Register<T>(T instance) where T : notnull => _map[typeof(T)] = instance;
        public object? GetService(Type serviceType) => _map.GetValueOrDefault(serviceType);
    }

    private sealed class RecordingStreamBroker : ICompanionStreamBroker
    {
        public List<object> RecruitmentEvents { get; } = [];
        public void PublishDelta(Guid tenantId, Guid runId, Guid companionId, Guid conversationId, string delta, int seq) { }
        public void PublishToolCall(Guid tenantId, Guid runId, Guid companionId, Guid conversationId, string callId, string toolName, string status, string? argumentsPreview = null, string? resultPreview = null) { }
        public void PublishProposal(Guid tenantId, Guid companionId, Guid? conversationId, string kind, Guid proposalId, string action, string status, string summary, object? payload = null) { }
        public void PublishStageCue(Guid tenantId, Guid companionId, Guid? conversationId, Guid? runId, string emotion, bool speaking, double intensity = 0.6, string? gesture = null) { }
        public void PublishRecruitmentEvent(Guid tenantId, object payload) => RecruitmentEvents.Add(payload);
        public void NotifyActivityCommitted(Guid tenantId) { }
        public ICompanionStreamSubscription Subscribe(Guid tenantId) => throw new NotSupportedException();
    }

    private sealed class ScriptedToolChatClientFactory : IAgentChatClientFactory
    {
        private readonly Queue<ChatMessage> _turns = new();
        public List<List<string>> CapturedToolNames { get; } = [];

        public void EnqueueToolCall(string toolName, IDictionary<string, object?> args)
        {
            var call = new FunctionCallContent($"call-{_turns.Count + 1}", toolName, args);
            _turns.Enqueue(new ChatMessage(ChatRole.Assistant, [call]));
        }

        public void EnqueueTextReply(string text) =>
            _turns.Enqueue(new ChatMessage(ChatRole.Assistant, text));

        internal ChatMessage NextTurn() =>
            _turns.Count > 0 ? _turns.Dequeue() : new ChatMessage(ChatRole.Assistant, "done");

        public Task<ChatResolution> ResolveChatAsync(string purpose, CancellationToken cancellationToken = default) =>
            Task.FromResult(new ChatResolution { IsAvailable = true, Model = "mock-model" });

        public Task<ChatResolution> ResolveModelChatAsync(Guid providerInstanceId, string? modelName, CancellationToken cancellationToken = default) =>
            Task.FromResult(new ChatResolution { IsAvailable = true, Model = modelName ?? "mock-model" });

        public Task<IChatClient> CreateAsync(ChatResolution resolution, CancellationToken cancellationToken = default) =>
            Task.FromResult<IChatClient>(new ScriptedToolChatClient(this));
    }

    private sealed class ScriptedToolChatClient(ScriptedToolChatClientFactory owner) : IChatClient
    {
        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default)
        {
            owner.CapturedToolNames.Add(options?.Tools?.Select(t => t.Name).ToList() ?? []);
            return Task.FromResult(new ChatResponse([owner.NextTurn()]));
        }

        public async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(
            IEnumerable<ChatMessage> messages,
            ChatOptions? options = null,
            [EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            await Task.Yield();
            yield break; // Triggers CompanionRuntime fallback to GetResponseAsync with full FunctionCallContent fidelity
        }

        public object? GetService(Type serviceType, object? serviceKey = null) => null;
        public void Dispose() { }
    }
}
