using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using TinadecCore.Persistence;
using TinadecCore.TinaChat;
using Xunit;

namespace TinadecCore.Api.Tests;

/// <summary>
/// The TinaChat wake queue, outcome-announcement columns, covering composite indexes, and
/// lightweight Denv fusion correlation columns are bootstrap-owned like the rest of this
/// context (no migration assembly). A database created before these additions must gain every
/// table, column, and index idempotently at startup, and EF must write through the reconciled shape.
/// </summary>
public sealed class TinaChatWakeSchemaReconciliationTests
{
    [Fact]
    public async Task EnsureTables_CreatesTheWakeQueueAndReconcilesExecutionOutcomeColumns()
    {
        var databasePath = Path.Combine(Path.GetTempPath(), $"tinadec-tinachat-wakes-{Guid.NewGuid():N}.db");
        try
        {
            var options = new DbContextOptionsBuilder<TinaChatDbContext>()
                .UseSqlite($"Data Source={databasePath}")
                .Options;

            await using (var db = new TinaChatDbContext(options))
            {
                // A database from before the wake queue and Denv fusion columns: legacy tables exist
                // in their narrower shape and no wake table exists at all.
                await db.Database.ExecuteSqlRawAsync("""
                    create table tina_chat_executions (
                        id text primary key, tenant_id text not null, workspace_id text not null,
                        conversation_id text not null, intent_id text not null, participant_id text not null,
                        session_id text not null, mode_version_id text not null, project_id text null,
                        run_id text null, revision integer not null);
                    create table tina_chat_participants (
                        id text primary key, tenant_id text not null, workspace_id text not null,
                        owner_principal_id text not null, handle text not null, display_name text not null,
                        kind text not null, receive_human_messages integer not null,
                        can_interpret_intent integer not null, discoverable integer not null,
                        status text not null, revision integer not null, turns_in_window integer not null);
                    create table tina_chat_conversations (
                        id text primary key, tenant_id text not null, workspace_id text not null,
                        creator_id text not null, title text not null, kind text not null,
                        client_request_id text not null, request_hash text not null,
                        allow_cross_workspace integer not null, revision integer not null, last_sequence integer not null);
                    create table tina_chat_messages (
                        id text primary key, tenant_id text not null, conversation_id text not null,
                        sender_id text not null, sender_kind text not null, sequence integer not null,
                        kind text not null, client_message_id text not null, request_hash text not null,
                        content_reference text not null, content_hash text not null, content_length integer not null,
                        sensitivity text not null, allow_derived_sharing integer not null,
                        source_message_ids_json text not null, created_at text not null);
                    """);

                await DbContextSchemaBootstrapper.EnsureTablesAsync(db);

                Assert.Contains("status", await ColumnsAsync(db, "tina_chat_wakes"));
                Assert.Contains("available_at", await ColumnsAsync(db, "tina_chat_wakes"));
                Assert.Contains("due_at_unix_ms", await ColumnsAsync(db, "tina_chat_wakes"));
                Assert.Contains("updated_at_unix_ms", await ColumnsAsync(db, "tina_chat_wakes"));
                Assert.Contains("source_message_ids_json", await ColumnsAsync(db, "tina_chat_wakes"));
                Assert.Contains("claimed_source_message_ids_json", await ColumnsAsync(db, "tina_chat_wakes"));
                Assert.Contains("claim_token", await ColumnsAsync(db, "tina_chat_wakes"));
                Assert.Contains("claimed_at_unix_ms", await ColumnsAsync(db, "tina_chat_wakes"));
                Assert.Contains("result_message_id", await ColumnsAsync(db, "tina_chat_executions"));
                Assert.Contains("participant_id", await ColumnsAsync(db, "tina_chat_session_identities"));
                Assert.Contains("result_run_status", await ColumnsAsync(db, "tina_chat_executions"));

                // Lightweight Denv fusion metadata columns reconciled on legacy tables.
                Assert.Contains("external_participant_ref", await ColumnsAsync(db, "tina_chat_participants"));
                Assert.Contains("external_channel_ref", await ColumnsAsync(db, "tina_chat_conversations"));
                Assert.Contains("external_conversation_id", await ColumnsAsync(db, "tina_chat_conversations"));
                Assert.Contains("external_provider", await ColumnsAsync(db, "tina_chat_conversations"));
                Assert.Contains("external_channel_key", await ColumnsAsync(db, "tina_chat_conversations"));
                Assert.Contains("external_parent_channel_key", await ColumnsAsync(db, "tina_chat_conversations"));
                Assert.Contains("external_provider", await ColumnsAsync(db, "tina_chat_messages"));
                Assert.Contains("external_message_id", await ColumnsAsync(db, "tina_chat_messages"));
                Assert.Contains("external_channel_key", await ColumnsAsync(db, "tina_chat_messages"));

                // Covering composite & filtered unique indexes created idempotently on reconciled database.
                var indexes = await IndexesAsync(db);
                Assert.Contains("IX_tina_chat_wakes_status_due_at_unix_ms_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_wakes_conversation_id_participant_id_reason_status", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_wakes_conversation_id_participant_id_reason_status_updated_at_unix_ms", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_intents_tenant_id_conversation_id_revision", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_members_conversation_id_status_participant_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_audiences_participant_id_can_read_original_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_audiences_participant_id_can_read_original_id_message_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_executions_result_message_id_run_id_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_conversations_tenant_id_external_channel_ref_external_conversation_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_conversations_tenant_id_external_provider_external_channel_key", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_participants_tenant_id_external_participant_ref", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_messages_conversation_id_external_message_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_messages_tenant_id_external_provider_external_message_id", indexes, StringComparer.OrdinalIgnoreCase);
            }

            // Writing through the new members must succeed on the reconciled database.
            await using (var db = new TinaChatDbContext(options))
            {
                var tenantId = Guid.NewGuid();
                var workspaceId = Guid.NewGuid();
                var participant = new ChatParticipant
                {
                    Id = Guid.NewGuid(), TenantId = tenantId, WorkspaceId = workspaceId,
                    OwnerPrincipalId = Guid.NewGuid(), Handle = "denv-agent", DisplayName = "Denv Agent",
                    Kind = "agent", Status = "active", ExternalParticipantRef = "denv:node-42:agent-1"
                };
                var conversation = new ChatConversation
                {
                    Id = Guid.NewGuid(), TenantId = tenantId, WorkspaceId = workspaceId,
                    CreatorId = participant.Id, Title = "Denv Linked Room", Kind = "group",
                    ClientRequestId = "req-1", RequestHash = "hash-1",
                    ExternalChannelRef = "denv:space:alpha", ExternalConversationId = "denv:conv:99"
                };
                var message = new ChatMessage
                {
                    Id = Guid.NewGuid(), TenantId = tenantId, ConversationId = conversation.Id,
                    SenderId = participant.Id, SenderKind = "agent", Sequence = 1,
                    Kind = "message", ClientMessageId = "msg:idempotent-1", RequestHash = "hash-msg",
                    ContentReference = "ref", ContentHash = "sha", ContentLength = 5,
                    CreatedAt = DateTimeOffset.UtcNow, ExternalMessageId = "denv:msg:777"
                };
                var execution = new ChatExecution
                {
                    Id = Guid.NewGuid(), TenantId = tenantId, WorkspaceId = workspaceId,
                    ConversationId = conversation.Id, IntentId = Guid.NewGuid(), ParticipantId = participant.Id,
                    SessionId = Guid.NewGuid(), ModeVersionId = Guid.NewGuid(), RunId = Guid.NewGuid(),
                    ResultRunStatus = "completed"
                };
                db.Participants.Add(participant);
                db.Conversations.Add(conversation);
                db.Messages.Add(message);
                db.Executions.Add(execution);
                db.Wakes.Add(new ChatWake
                {
                    TenantId = execution.TenantId, WorkspaceId = execution.WorkspaceId,
                    ConversationId = execution.ConversationId, ParticipantId = execution.ParticipantId,
                    Reason = "message", SourceMessageIdsJson = "[]", Status = "pending",
                    AvailableAt = DateTimeOffset.UtcNow, CreatedAt = DateTimeOffset.UtcNow, UpdatedAt = DateTimeOffset.UtcNow
                });
                await db.SaveChangesAsync();

                Assert.Equal("completed", (await db.Executions.AsNoTracking().SingleAsync(x => x.Id == execution.Id)).ResultRunStatus);
                Assert.Equal("denv:node-42:agent-1", (await db.Participants.AsNoTracking().SingleAsync(x => x.Id == participant.Id)).ExternalParticipantRef);
                var savedConv = await db.Conversations.AsNoTracking().SingleAsync(x => x.Id == conversation.Id);
                Assert.Equal("denv:space:alpha", savedConv.ExternalChannelRef);
                Assert.Equal("denv:conv:99", savedConv.ExternalConversationId);
                Assert.Equal("denv:msg:777", (await db.Messages.AsNoTracking().SingleAsync(x => x.Id == message.Id)).ExternalMessageId);
                Assert.Equal(1, await db.Wakes.AsNoTracking().CountAsync());
            }

            // Idempotent on a reconciled database: a second pass adds nothing and fails nothing.
            await using (var db = new TinaChatDbContext(options))
                await DbContextSchemaBootstrapper.EnsureTablesAsync(db);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            if (File.Exists(databasePath)) File.Delete(databasePath);
        }
    }

    [Fact]
    public async Task EnsureTables_FreshSqliteDatabase_CreatesAllFusionColumnsAndIndexes()
    {
        var databasePath = Path.Combine(Path.GetTempPath(), $"tinadec-tinachat-fresh-{Guid.NewGuid():N}.db");
        try
        {
            var options = new DbContextOptionsBuilder<TinaChatDbContext>()
                .UseSqlite($"Data Source={databasePath}")
                .Options;

            await using (var db = new TinaChatDbContext(options))
            {
                await DbContextSchemaBootstrapper.EnsureTablesAsync(db);
                Assert.Contains("external_participant_ref", await ColumnsAsync(db, "tina_chat_participants"));
                Assert.Contains("external_channel_ref", await ColumnsAsync(db, "tina_chat_conversations"));
                Assert.Contains("external_conversation_id", await ColumnsAsync(db, "tina_chat_conversations"));
                Assert.Contains("external_message_id", await ColumnsAsync(db, "tina_chat_messages"));

                var indexes = await IndexesAsync(db);
                Assert.Contains("IX_tina_chat_wakes_status_due_at_unix_ms_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_intents_tenant_id_conversation_id_revision", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_members_conversation_id_status_participant_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_audiences_participant_id_can_read_original_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_audiences_participant_id_can_read_original_id_message_id", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_conversations_tenant_id_external_provider_external_channel_key", indexes, StringComparer.OrdinalIgnoreCase);
                Assert.Contains("IX_tina_chat_messages_tenant_id_external_provider_external_message_id", indexes, StringComparer.OrdinalIgnoreCase);

                // Filtered unique indexes allow multiple NULL rows while rejecting duplicate non-null external keys.
                var tenantId = Guid.NewGuid();
                var workspaceId = Guid.NewGuid();
                var creatorId = Guid.NewGuid();
                var c1 = new ChatConversation
                {
                    Id = Guid.NewGuid(), TenantId = tenantId, WorkspaceId = workspaceId, CreatorId = creatorId,
                    Title = "Null Ext 1", Kind = "group", ClientRequestId = "r1", RequestHash = "h1"
                };
                var c2 = new ChatConversation
                {
                    Id = Guid.NewGuid(), TenantId = tenantId, WorkspaceId = workspaceId, CreatorId = creatorId,
                    Title = "Null Ext 2", Kind = "group", ClientRequestId = "r2", RequestHash = "h2"
                };
                var cExt = new ChatConversation
                {
                    Id = Guid.NewGuid(), TenantId = tenantId, WorkspaceId = workspaceId, CreatorId = creatorId,
                    Title = "Denv Ext 1", Kind = "group", ClientRequestId = "r3", RequestHash = "h3",
                    ExternalProvider = "denv", ExternalChannelKey = "space:1:chan:1", ExternalParentChannelKey = "space:1"
                };
                db.Conversations.AddRange(c1, c2, cExt);
                db.Messages.AddRange(
                    new ChatMessage
                    {
                        Id = Guid.NewGuid(), TenantId = tenantId, ConversationId = cExt.Id, SenderId = creatorId,
                        SenderKind = "human", Sequence = 1, Kind = "message", ClientMessageId = "m1", RequestHash = "mh1",
                        ContentReference = "ref1", ContentHash = "ch1", ContentLength = 1, CreatedAt = DateTimeOffset.UtcNow
                    },
                    new ChatMessage
                    {
                        Id = Guid.NewGuid(), TenantId = tenantId, ConversationId = cExt.Id, SenderId = creatorId,
                        SenderKind = "human", Sequence = 2, Kind = "message", ClientMessageId = "m2", RequestHash = "mh2",
                        ContentReference = "ref2", ContentHash = "ch2", ContentLength = 1, CreatedAt = DateTimeOffset.UtcNow
                    },
                    new ChatMessage
                    {
                        Id = Guid.NewGuid(), TenantId = tenantId, ConversationId = cExt.Id, SenderId = creatorId,
                        SenderKind = "human", Sequence = 3, Kind = "message", ClientMessageId = "m3", RequestHash = "mh3",
                        ContentReference = "ref3", ContentHash = "ch3", ContentLength = 1, CreatedAt = DateTimeOffset.UtcNow,
                        ExternalProvider = "denv", ExternalMessageId = "denv-msg-1", ExternalChannelKey = "space:1:chan:1"
                    });
                await db.SaveChangesAsync();

                // Duplicate non-null (tenant_id, external_provider, external_channel_key) on conversations must fail.
                db.Conversations.Add(new ChatConversation
                {
                    Id = Guid.NewGuid(), TenantId = tenantId, WorkspaceId = workspaceId, CreatorId = creatorId,
                    Title = "Denv Ext Dup", Kind = "group", ClientRequestId = "r4", RequestHash = "h4",
                    ExternalProvider = "denv", ExternalChannelKey = "space:1:chan:1"
                });
                await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
                db.ChangeTracker.Clear();

                // Duplicate non-null (tenant_id, external_provider, external_message_id) on messages must fail.
                db.Messages.Add(new ChatMessage
                {
                    Id = Guid.NewGuid(), TenantId = tenantId, ConversationId = cExt.Id, SenderId = creatorId,
                    SenderKind = "human", Sequence = 4, Kind = "message", ClientMessageId = "m4", RequestHash = "mh4",
                    ContentReference = "ref4", ContentHash = "ch4", ContentLength = 1, CreatedAt = DateTimeOffset.UtcNow,
                    ExternalProvider = "denv", ExternalMessageId = "denv-msg-1", ExternalChannelKey = "space:1:chan:1"
                });
                await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
            }

            // Second bootstrap pass is a no-op.
            await using (var db = new TinaChatDbContext(options))
                await DbContextSchemaBootstrapper.EnsureTablesAsync(db);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            if (File.Exists(databasePath)) File.Delete(databasePath);
        }
    }

    private static async Task<string[]> ColumnsAsync(TinaChatDbContext db, string table) =>
        (await db.Database.SqlQueryRaw<string>("SELECT name AS \"Value\" FROM pragma_table_info({0})", table).ToListAsync()).ToArray();

    private static async Task<string[]> IndexesAsync(TinaChatDbContext db) =>
        (await db.Database.SqlQueryRaw<string>("SELECT name AS \"Value\" FROM sqlite_master WHERE type = 'index'").ToListAsync()).ToArray();
}
