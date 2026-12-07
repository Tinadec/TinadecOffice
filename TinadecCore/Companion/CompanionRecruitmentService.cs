using System.Collections.Concurrent;
using System.Data;
using System.Data.Common;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using TinadecCore.Abstractions.Ports;

namespace TinadecCore.Companion;

/// <summary>
/// Autonomous companion recruitment and pull-in engine. Enforces per-companion
/// <c>recruitment_mode</c> (<c>auto_notify</c> default | <c>require_approval</c> | <c>disabled</c>),
/// persists <see cref="CompanionRecruitmentEventRecord"/> rows attached to conversation streams,
/// emits live <c>companion.recruitment</c> SSE frames, and raises domain events on
/// <see cref="CompanionService"/> so external bridges (e.g. TinadecDenv) sync without polling.
///
/// Every mutating state transition (<c>Approve</c>, <c>Reject</c>, <c>Undo</c>, and <c>auto_notify</c>
/// companion creation) executes inside a per-tenant serialized database transaction guarded by
/// optimistic concurrency (<see cref="CompanionRecruitmentEventRecord.Revision"/>), preventing
/// duplicate companion creation or recruit-limit quota races under concurrent requests.
/// </summary>
public sealed class CompanionRecruitmentService(
    IDbContextFactory<CompanionDbContext> dbFactory,
    ITenantContextAccessor tenant,
    CompanionService companionService,
    ICompanionStreamBroker? streamBroker = null)
{
    public const string RecruitmentActivityKind = "companion_recruitment_event";
    private const int MaxPersonaBytes = 64 * 1024;

    private static readonly ConcurrentDictionary<Guid, SemaphoreSlim> TenantMutationGates = new();

    private static readonly JsonSerializerOptions SnakeCase = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    private Guid TenantId => tenant.Current.TenantId;

    private static SemaphoreSlim GateFor(Guid tenantId) =>
        TenantMutationGates.GetOrAdd(tenantId, static _ => new SemaphoreSlim(1, 1));

    // ── tool execution entrypoints (called by CompanionRuntime) ──

    public async Task<string> ExecutePullToolAsync(
        Guid tenantId,
        Guid actorCompanionId,
        Guid? conversationId,
        Guid? runId,
        string? sourceChannel,
        string? externalThreadKey,
        Guid? targetCompanionId,
        string? targetName,
        string? rationale,
        CancellationToken cancellationToken = default)
    {
        if (conversationId is not { } convId || convId == Guid.Empty)
            return ToolError("conversation_required", "pull_companion requires an active conversation context.");

        var gate = GateFor(tenantId);
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        CompanionRecruitmentEventRecord record;
        CompanionAgentRecord target;
        Guid effectiveConversationId;
        Guid? topicId;
        string mode;
        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
            await using var tx = await BeginCrossProcessWriteTransactionAsync(db, tenantId, cancellationToken).ConfigureAwait(false);

            var actor = await db.Companions.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == actorCompanionId && x.TenantId == tenantId && x.Status != "archived", cancellationToken)
                .ConfigureAwait(false);
            if (actor is null)
                return ToolError("companion_not_found", "Acting companion was not found.");

            mode = CompanionContracts.NormalizeRecruitmentMode(actor.RecruitmentMode);
            if (mode == "disabled")
                return ToolError("recruitment_disabled", "Autonomous recruitment and pulling companions is disabled for this companion (recruitment_mode=disabled).");

            var conversation = await db.Conversations.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == convId && x.TenantId == tenantId, cancellationToken)
                .ConfigureAwait(false);
            if (conversation is null)
                return ToolError("companion_conversation_not_found", "Current conversation was not found.");

            var resolvedTarget = await ResolveTargetCompanionAsync(db, tenantId, targetCompanionId, targetName, cancellationToken)
                .ConfigureAwait(false);
            if (resolvedTarget is null)
                return ToolError("companion_not_found", "No active companion matched the requested companion_id or name.");
            if (resolvedTarget.Id == actorCompanionId)
                return ToolError("invalid_target", "A companion cannot pull itself into the conversation.");
            target = resolvedTarget;

            var alreadyActive = await db.ConversationMembers.AsNoTracking()
                .AnyAsync(x => x.TenantId == tenantId && x.ConversationId == convId
                    && x.MemberKind == "companion" && x.CompanionId == target.Id && x.Status == "active", cancellationToken)
                .ConfigureAwait(false);
            if (alreadyActive)
                return ToolError("already_member", $"Companion '{target.Name}' is already an active member of this conversation.");

            var now = DateTimeOffset.UtcNow;
            topicId = conversation.Kind == "topic" ? conversation.Id : (Guid?)null;
            effectiveConversationId = conversation.Kind == "topic" && conversation.ParentConversationId is { } parentId
                ? parentId
                : conversation.Id;
            var cleanRationale = Truncate(TrimToNull(rationale), 2048);

            record = new CompanionRecruitmentEventRecord
            {
                Id = Guid.NewGuid(),
                TenantId = tenantId,
                Kind = "pull",
                Status = mode == "require_approval" ? "pending_approval" : "applied",
                ActorCompanionId = actor.Id,
                ActorName = actor.Name,
                TargetCompanionId = target.Id,
                TargetName = target.Name,
                TargetAvatar = target.AvatarKey,
                RoleSummary = target.Tagline,
                Rationale = cleanRationale,
                ConversationId = conversation.Id,
                TopicId = topicId,
                RunId = runId,
                DraftSpecJson = null,
                CreatedCompanion = false,
                SourceChannel = TrimToNull(sourceChannel),
                ExternalThreadKey = TrimToNull(externalThreadKey),
                Revision = 1,
                CreatedAt = now,
                UpdatedAt = now,
                DecidedAt = mode == "require_approval" ? null : now
            };

            if (mode == "auto_notify")
            {
                await AddCompanionToConversationTreeAsync(db, tenantId, conversation, target.Id, now, cancellationToken)
                    .ConfigureAwait(false);
            }

            db.RecruitmentEvents.Add(record);
            db.Activities.Add(BuildActivity(tenantId, record,
                mode == "require_approval"
                    ? $"伙伴 {actor.Name} 提议拉入伙伴「{target.Name}」（待确认）"
                    : $"伙伴 {actor.Name} 已拉入伙伴「{target.Name}」"));
            await CompanionActivities.SaveAsync(db, tenantId, cancellationToken).ConfigureAwait(false);
            await tx.CommitAsync(cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            gate.Release();
        }

        streamBroker?.NotifyActivityCommitted(tenantId);
        streamBroker?.PublishRecruitmentEvent(tenantId, CompanionContracts.RecruitmentEventJson(record));
        if (mode == "auto_notify")
        {
            companionService.RaiseMembershipChanged(
                tenantId, effectiveConversationId, topicId, target.Id, "added",
                record.SourceChannel, record.ExternalThreadKey, record.ActorCompanionId);
        }
        companionService.RaiseRecruitmentEventCreated(tenantId, "created", record, target);

        return JsonSerializer.Serialize(new
        {
            status = record.Status,
            event_id = record.Id,
            revision = record.Revision,
            kind = record.Kind,
            target_companion_id = target.Id,
            target_name = target.Name,
            target_avatar = target.AvatarKey,
            role_summary = target.Tagline,
            can_undo = record.Status == "applied",
            message = record.Status == "pending_approval"
                ? $"Pull request for '{target.Name}' is waiting for user approval."
                : $"Companion '{target.Name}' has been pulled into this conversation."
        }, SnakeCase);
    }

    public async Task<string> ExecuteRecruitToolAsync(
        Guid tenantId,
        Guid actorCompanionId,
        Guid? conversationId,
        Guid? runId,
        string? sourceChannel,
        string? externalThreadKey,
        CompanionRecruitmentDraftSpecDto draft,
        string? rationale,
        CancellationToken cancellationToken = default)
    {
        if (conversationId is not { } convId || convId == Guid.Empty)
            return ToolError("conversation_required", "recruit_companion requires an active conversation context.");

        var name = draft.Name?.Trim();
        if (string.IsNullOrEmpty(name) || name.Length > 128)
            return ToolError("invalid_arguments", "name is required and must be at most 128 characters.");

        var systemPrompt = string.IsNullOrWhiteSpace(draft.SystemPrompt) ? null : draft.SystemPrompt.Trim();
        if (systemPrompt is not null && Encoding.UTF8.GetByteCount(systemPrompt) > MaxPersonaBytes)
            return ToolError("invalid_arguments", "system_prompt must not exceed 64 KiB.");

        var roleSummary = Truncate(TrimToNull(draft.RoleSummary), 512);
        var modelPurpose = NormalizePurpose(draft.ModelPurpose);
        Guid? modelProviderId = null;
        string? modelName = null;
        if (!string.IsNullOrWhiteSpace(draft.Model))
        {
            if (!TryParseModel(draft.Model, out modelProviderId, out modelName))
                return ToolError("invalid_arguments", "model must be \"<providerInstanceId>|<model>\" or empty.");
        }

        var gate = GateFor(tenantId);
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        CompanionRecruitmentEventRecord record;
        CompanionAgentRecord? createdCompanion = null;
        Guid effectiveConversationId;
        Guid? topicId;
        string resolvedAvatar;
        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
            await using var tx = await BeginCrossProcessWriteTransactionAsync(db, tenantId, cancellationToken).ConfigureAwait(false);

            var actor = await db.Companions.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == actorCompanionId && x.TenantId == tenantId && x.Status != "archived", cancellationToken)
                .ConfigureAwait(false);
            if (actor is null)
                return ToolError("companion_not_found", "Acting companion was not found.");

            var mode = CompanionContracts.NormalizeRecruitmentMode(actor.RecruitmentMode);
            if (mode == "disabled")
                return ToolError("recruitment_disabled", "Autonomous recruitment and pulling companions is disabled for this companion (recruitment_mode=disabled).");

            var conversation = await db.Conversations.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == convId && x.TenantId == tenantId, cancellationToken)
                .ConfigureAwait(false);
            if (conversation is null)
                return ToolError("companion_conversation_not_found", "Current conversation was not found.");

            var limitCheck = await CheckRecruitLimitAsync(db, tenantId, cancellationToken).ConfigureAwait(false);
            if (!limitCheck.Allowed)
                return ToolError("recruit_limit_reached", $"Recruit limit ({limitCheck.Limit}) leaves no room for another autonomously recruited companion.");

            var existingAvatars = await db.Companions.AsNoTracking()
                .Where(x => x.TenantId == tenantId && x.Status != "archived")
                .Select(x => x.AvatarKey)
                .ToListAsync(cancellationToken).ConfigureAwait(false);
            resolvedAvatar = CompanionVectorAvatarCatalog.ResolveOrPickVectorAvatar(draft.Avatar, name, existingAvatars);

            var normalizedToolScope = CompanionContracts.ParseToolScope(CompanionContracts.SerializeToolScope(draft.ToolScope));
            var resolvedDraft = new CompanionRecruitmentDraftSpecDto(
                Name: name,
                RoleSummary: roleSummary,
                SystemPrompt: systemPrompt,
                Avatar: resolvedAvatar,
                Model: TrimToNull(draft.Model),
                ModelPurpose: modelPurpose,
                ToolScope: normalizedToolScope);

            var now = DateTimeOffset.UtcNow;
            topicId = conversation.Kind == "topic" ? conversation.Id : (Guid?)null;
            effectiveConversationId = conversation.Kind == "topic" && conversation.ParentConversationId is { } parentId
                ? parentId
                : conversation.Id;
            var cleanRationale = Truncate(TrimToNull(rationale), 2048);

            if (mode == "auto_notify")
            {
                createdCompanion = new CompanionAgentRecord
                {
                    Id = Guid.NewGuid(),
                    TenantId = tenantId,
                    Name = name,
                    Tagline = roleSummary,
                    AvatarKey = resolvedAvatar,
                    PersonaDocument = systemPrompt,
                    ModelPurpose = modelPurpose,
                    ModelProviderId = modelProviderId,
                    ModelName = modelName,
                    Status = "active",
                    Role = "autonomous",
                    RecruitmentMode = "auto_notify",
                    ToolScopeJson = CompanionContracts.SerializeToolScope(normalizedToolScope),
                    RecruitedByCompanionId = actor.Id,
                    Revision = 1,
                    CreatedAt = now,
                    UpdatedAt = now
                };
                db.Companions.Add(createdCompanion);
                await AddCompanionToConversationTreeAsync(db, tenantId, conversation, createdCompanion.Id, now, cancellationToken)
                    .ConfigureAwait(false);
            }

            record = new CompanionRecruitmentEventRecord
            {
                Id = Guid.NewGuid(),
                TenantId = tenantId,
                Kind = "recruit",
                Status = mode == "require_approval" ? "pending_approval" : "applied",
                ActorCompanionId = actor.Id,
                ActorName = actor.Name,
                TargetCompanionId = createdCompanion?.Id,
                TargetName = name,
                TargetAvatar = resolvedAvatar,
                RoleSummary = roleSummary,
                Rationale = cleanRationale,
                ConversationId = conversation.Id,
                TopicId = topicId,
                RunId = runId,
                DraftSpecJson = JsonSerializer.Serialize(resolvedDraft, SnakeCase),
                CreatedCompanion = createdCompanion is not null,
                SourceChannel = TrimToNull(sourceChannel),
                ExternalThreadKey = TrimToNull(externalThreadKey),
                Revision = 1,
                CreatedAt = now,
                UpdatedAt = now,
                DecidedAt = mode == "require_approval" ? null : now
            };

            db.RecruitmentEvents.Add(record);
            db.Activities.Add(BuildActivity(tenantId, record,
                mode == "require_approval"
                    ? $"伙伴 {actor.Name} 提议招募新伙伴「{name}」（待确认）"
                    : $"伙伴 {actor.Name} 已招募并拉入新伙伴「{name}」"));
            await CompanionActivities.SaveAsync(db, tenantId, cancellationToken).ConfigureAwait(false);
            await tx.CommitAsync(cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            gate.Release();
        }

        streamBroker?.NotifyActivityCommitted(tenantId);
        streamBroker?.PublishRecruitmentEvent(tenantId, CompanionContracts.RecruitmentEventJson(record));
        if (createdCompanion is not null)
        {
            companionService.RaiseCompanionChanged(tenantId, "created", createdCompanion);
            companionService.RaiseMembershipChanged(
                tenantId, effectiveConversationId, topicId, createdCompanion.Id, "added",
                record.SourceChannel, record.ExternalThreadKey, record.ActorCompanionId);
        }
        companionService.RaiseRecruitmentEventCreated(tenantId, "created", record, createdCompanion);

        return JsonSerializer.Serialize(new
        {
            status = record.Status,
            event_id = record.Id,
            revision = record.Revision,
            kind = record.Kind,
            target_companion_id = createdCompanion?.Id,
            target_name = name,
            target_avatar = resolvedAvatar,
            role_summary = roleSummary,
            can_undo = record.Status == "applied",
            message = record.Status == "pending_approval"
                ? $"Recruitment request for new specialist '{name}' is waiting for user approval."
                : $"New specialist companion '{name}' has been created and pulled into this conversation."
        }, SnakeCase);
    }

    // ── REST & bridge management operations ──

    public async Task<object> ListForConversationAsync(Guid conversationId, CancellationToken cancellationToken = default)
    {
        var rows = await ListForConversationCoreAsync(TenantId, conversationId, cancellationToken).ConfigureAwait(false);
        return rows.Select(CompanionContracts.RecruitmentEventJson).ToList();
    }

    public async Task<IReadOnlyList<CompanionRecruitmentEventRecord>> ListForConversationCoreAsync(
        Guid tenantId,
        Guid conversationId,
        CancellationToken cancellationToken = default)
    {
        await using var db = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var exists = await db.Conversations.AsNoTracking()
            .AnyAsync(x => x.Id == conversationId && x.TenantId == tenantId, cancellationToken)
            .ConfigureAwait(false);
        if (!exists)
            throw new CompanionException("companion_conversation_not_found", "Conversation not found.", 404);

        var rows = await db.RecruitmentEvents.AsNoTracking()
            .Where(x => x.TenantId == tenantId && (x.ConversationId == conversationId || x.TopicId == conversationId))
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return rows
            .OrderBy(x => x.CreatedAt)
            .ThenBy(x => x.Id)
            .ToList();
    }

    public Task<object?> ApproveAsync(Guid eventId, CancellationToken cancellationToken = default) =>
        ApproveAsync(eventId, expectedRevision: null, cancellationToken);

    public async Task<object?> ApproveAsync(Guid eventId, int? expectedRevision, CancellationToken cancellationToken = default)
    {
        var row = await ApproveCoreAsync(TenantId, eventId, expectedRevision, cancellationToken).ConfigureAwait(false);
        return row is null ? null : CompanionContracts.RecruitmentEventJson(row);
    }

    public Task<CompanionRecruitmentEventRecord?> ApproveCoreAsync(
        Guid tenantId,
        Guid eventId,
        CancellationToken cancellationToken = default) =>
        ApproveCoreAsync(tenantId, eventId, expectedRevision: null, cancellationToken);

    public async Task<CompanionRecruitmentEventRecord?> ApproveCoreAsync(
        Guid tenantId,
        Guid eventId,
        int? expectedRevision,
        CancellationToken cancellationToken = default)
    {
        var gate = GateFor(tenantId);
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        CompanionRecruitmentEventRecord record;
        CompanionAgentRecord? targetCompanion;
        Guid effectiveConversationId;
        var createdNewCompanion = false;
        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
            await using var tx = await BeginCrossProcessWriteTransactionAsync(db, tenantId, cancellationToken).ConfigureAwait(false);

            var found = await db.RecruitmentEvents
                .SingleOrDefaultAsync(x => x.Id == eventId && x.TenantId == tenantId, cancellationToken)
                .ConfigureAwait(false);
            if (found is null) return null;
            record = found;

            EnsureExpectedRevision(record.Revision, expectedRevision);
            if (record.Status != "pending_approval")
                throw new CompanionException("recruitment_event_already_decided", "Recruitment event is no longer pending approval.", 409);

            var conversation = await db.Conversations.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == record.ConversationId && x.TenantId == tenantId, cancellationToken)
                .ConfigureAwait(false)
                ?? throw new CompanionException("companion_conversation_not_found", "Conversation not found.", 404);

            var now = DateTimeOffset.UtcNow;
            effectiveConversationId = conversation.Kind == "topic" && conversation.ParentConversationId is { } parentId
                ? parentId
                : conversation.Id;

            if (record.Kind == "pull")
            {
                if (record.TargetCompanionId is not { } targetId)
                    throw new CompanionException("companion_not_found", "Target companion not found.", 404);
                targetCompanion = await db.Companions.AsNoTracking()
                    .SingleOrDefaultAsync(x => x.Id == targetId && x.TenantId == tenantId && x.Status == "active", cancellationToken)
                    .ConfigureAwait(false)
                    ?? throw new CompanionException("companion_not_found", "Target companion is no longer active.", 404);

                await AddCompanionToConversationTreeAsync(db, tenantId, conversation, targetCompanion.Id, now, cancellationToken)
                    .ConfigureAwait(false);
            }
            else
            {
                var limitCheck = await CheckRecruitLimitAsync(db, tenantId, cancellationToken).ConfigureAwait(false);
                if (!limitCheck.Allowed)
                    throw new CompanionException("recruit_limit_reached", "The recruit limit leaves no room for another companion.", 409);

                var draft = ParseDraftSpec(record.DraftSpecJson, record);
                Guid? providerId = null;
                string? modelName = null;
                if (!string.IsNullOrWhiteSpace(draft.Model) && !TryParseModel(draft.Model, out providerId, out modelName))
                    throw new CompanionException("invalid_request", "Draft spec contains an invalid model pin.", 400);

                var existingAvatars = await db.Companions.AsNoTracking()
                    .Where(x => x.TenantId == tenantId && x.Status != "archived")
                    .Select(x => x.AvatarKey)
                    .ToListAsync(cancellationToken).ConfigureAwait(false);
                var resolvedAvatar = CompanionVectorAvatarCatalog.ResolveOrPickVectorAvatar(draft.Avatar, draft.Name, existingAvatars);

                targetCompanion = new CompanionAgentRecord
                {
                    Id = Guid.NewGuid(),
                    TenantId = tenantId,
                    Name = draft.Name,
                    Tagline = TrimToNull(draft.RoleSummary),
                    AvatarKey = resolvedAvatar,
                    PersonaDocument = TrimToNull(draft.SystemPrompt),
                    ModelPurpose = NormalizePurpose(draft.ModelPurpose),
                    ModelProviderId = providerId,
                    ModelName = modelName,
                    Status = "active",
                    Role = "autonomous",
                    RecruitmentMode = "auto_notify",
                    ToolScopeJson = CompanionContracts.SerializeToolScope(draft.ToolScope),
                    RecruitedByCompanionId = record.ActorCompanionId,
                    Revision = 1,
                    CreatedAt = now,
                    UpdatedAt = now
                };
                db.Companions.Add(targetCompanion);
                createdNewCompanion = true;
                record.TargetCompanionId = targetCompanion.Id;
                record.TargetAvatar = targetCompanion.AvatarKey;
                record.CreatedCompanion = true;

                await AddCompanionToConversationTreeAsync(db, tenantId, conversation, targetCompanion.Id, now, cancellationToken)
                    .ConfigureAwait(false);
            }

            record.Status = "approved";
            record.DecidedAt = now;
            record.UpdatedAt = now;
            record.Revision++;
            db.Activities.Add(BuildActivity(tenantId, record,
                record.Kind == "recruit"
                    ? $"已同意招募并拉入新伙伴「{record.TargetName}」"
                    : $"已同意拉入伙伴「{record.TargetName}」"));

            await CompanionActivities.SaveAsync(
                db, tenantId, token => SaveWithConcurrencyGuardAsync(db, token), cancellationToken)
                .ConfigureAwait(false);
            await tx.CommitAsync(cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            gate.Release();
        }

        streamBroker?.NotifyActivityCommitted(tenantId);
        streamBroker?.PublishRecruitmentEvent(tenantId, CompanionContracts.RecruitmentEventJson(record));
        if (createdNewCompanion && targetCompanion is not null)
            companionService.RaiseCompanionChanged(tenantId, "created", targetCompanion);
        if (targetCompanion is not null)
        {
            companionService.RaiseMembershipChanged(
                tenantId, effectiveConversationId, record.TopicId, targetCompanion.Id, "added",
                record.SourceChannel, record.ExternalThreadKey, record.ActorCompanionId);
        }
        companionService.RaiseRecruitmentEventCreated(tenantId, "approved", record, targetCompanion);
        return record;
    }

    public Task<object?> RejectAsync(Guid eventId, CancellationToken cancellationToken = default) =>
        RejectAsync(eventId, expectedRevision: null, cancellationToken);

    public async Task<object?> RejectAsync(Guid eventId, int? expectedRevision, CancellationToken cancellationToken = default)
    {
        var row = await RejectCoreAsync(TenantId, eventId, expectedRevision, cancellationToken).ConfigureAwait(false);
        return row is null ? null : CompanionContracts.RecruitmentEventJson(row);
    }

    public Task<CompanionRecruitmentEventRecord?> RejectCoreAsync(
        Guid tenantId,
        Guid eventId,
        CancellationToken cancellationToken = default) =>
        RejectCoreAsync(tenantId, eventId, expectedRevision: null, cancellationToken);

    public async Task<CompanionRecruitmentEventRecord?> RejectCoreAsync(
        Guid tenantId,
        Guid eventId,
        int? expectedRevision,
        CancellationToken cancellationToken = default)
    {
        var gate = GateFor(tenantId);
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        CompanionRecruitmentEventRecord record;
        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
            await using var tx = await BeginCrossProcessWriteTransactionAsync(db, tenantId, cancellationToken).ConfigureAwait(false);

            var found = await db.RecruitmentEvents
                .SingleOrDefaultAsync(x => x.Id == eventId && x.TenantId == tenantId, cancellationToken)
                .ConfigureAwait(false);
            if (found is null) return null;
            record = found;

            EnsureExpectedRevision(record.Revision, expectedRevision);
            if (record.Status != "pending_approval")
                throw new CompanionException("recruitment_event_already_decided", "Recruitment event is no longer pending approval.", 409);

            var now = DateTimeOffset.UtcNow;
            record.Status = "rejected";
            record.DecidedAt = now;
            record.UpdatedAt = now;
            record.Revision++;
            db.Activities.Add(BuildActivity(tenantId, record,
                record.Kind == "recruit"
                    ? $"已拒绝招募伙伴「{record.TargetName}」"
                    : $"已拒绝拉入伙伴「{record.TargetName}」"));

            await CompanionActivities.SaveAsync(
                db, tenantId, token => SaveWithConcurrencyGuardAsync(db, token), cancellationToken)
                .ConfigureAwait(false);
            await tx.CommitAsync(cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            gate.Release();
        }

        streamBroker?.NotifyActivityCommitted(tenantId);
        streamBroker?.PublishRecruitmentEvent(tenantId, CompanionContracts.RecruitmentEventJson(record));
        companionService.RaiseRecruitmentEventCreated(tenantId, "rejected", record, null);
        return record;
    }

    public Task<object?> UndoAsync(Guid eventId, bool archiveCompanion = false, CancellationToken cancellationToken = default) =>
        UndoAsync(eventId, archiveCompanion, expectedRevision: null, cancellationToken);

    public async Task<object?> UndoAsync(Guid eventId, bool archiveCompanion, int? expectedRevision, CancellationToken cancellationToken = default)
    {
        var row = await UndoCoreAsync(TenantId, eventId, archiveCompanion, expectedRevision, cancellationToken).ConfigureAwait(false);
        return row is null ? null : CompanionContracts.RecruitmentEventJson(row);
    }

    public Task<CompanionRecruitmentEventRecord?> UndoCoreAsync(
        Guid tenantId,
        Guid eventId,
        bool archiveCompanion = false,
        CancellationToken cancellationToken = default) =>
        UndoCoreAsync(tenantId, eventId, archiveCompanion, expectedRevision: null, cancellationToken);

    public async Task<CompanionRecruitmentEventRecord?> UndoCoreAsync(
        Guid tenantId,
        Guid eventId,
        bool archiveCompanion,
        int? expectedRevision,
        CancellationToken cancellationToken = default)
    {
        var gate = GateFor(tenantId);
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        CompanionRecruitmentEventRecord record;
        CompanionAgentRecord? archivedCompanion = null;
        Guid effectiveConversationId;
        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
            await using var tx = await BeginCrossProcessWriteTransactionAsync(db, tenantId, cancellationToken).ConfigureAwait(false);

            var found = await db.RecruitmentEvents
                .SingleOrDefaultAsync(x => x.Id == eventId && x.TenantId == tenantId, cancellationToken)
                .ConfigureAwait(false);
            if (found is null) return null;
            record = found;

            EnsureExpectedRevision(record.Revision, expectedRevision);
            if (record.Status is not ("applied" or "approved"))
                throw new CompanionException("recruitment_event_cannot_undo", "Only applied or approved recruitment events can be undone.", 409);

            var conversation = await db.Conversations.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == record.ConversationId && x.TenantId == tenantId, cancellationToken)
                .ConfigureAwait(false);

            var now = DateTimeOffset.UtcNow;
            effectiveConversationId = conversation is { Kind: "topic", ParentConversationId: { } parentId }
                ? parentId
                : record.ConversationId;

            if (record.TargetCompanionId is { } targetId && conversation is not null)
            {
                await RemoveCompanionFromConversationTreeAsync(db, tenantId, conversation, targetId, cancellationToken)
                    .ConfigureAwait(false);
            }

            if (archiveCompanion && record.Kind == "recruit" && record.CreatedCompanion && record.TargetCompanionId is { } createdId)
            {
                var targetRow = await db.Companions
                    .SingleOrDefaultAsync(x => x.Id == createdId && x.TenantId == tenantId, cancellationToken)
                    .ConfigureAwait(false);
                if (targetRow is not null && targetRow.Status != "archived")
                {
                    targetRow.Status = "archived";
                    targetRow.Revision++;
                    targetRow.UpdatedAt = now;
                    archivedCompanion = targetRow;
                }
            }

            record.Status = "undone";
            record.UpdatedAt = now;
            record.Revision++;
            db.Activities.Add(BuildActivity(tenantId, record, $"已撤销并移出伙伴「{record.TargetName}」"));

            await CompanionActivities.SaveAsync(
                db, tenantId, token => SaveWithConcurrencyGuardAsync(db, token), cancellationToken)
                .ConfigureAwait(false);
            await tx.CommitAsync(cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            gate.Release();
        }

        streamBroker?.NotifyActivityCommitted(tenantId);
        streamBroker?.PublishRecruitmentEvent(tenantId, CompanionContracts.RecruitmentEventJson(record));
        if (record.TargetCompanionId is { } removedId)
        {
            companionService.RaiseMembershipChanged(
                tenantId, effectiveConversationId, record.TopicId, removedId, "removed",
                record.SourceChannel, record.ExternalThreadKey, record.ActorCompanionId);
        }
        if (archivedCompanion is not null)
            companionService.RaiseCompanionChanged(tenantId, "archived", archivedCompanion);
        companionService.RaiseRecruitmentEventCreated(tenantId, "undone", record, archivedCompanion);
        return record;
    }

    // ── helpers ──

    private static void EnsureExpectedRevision(int currentRevision, int? expectedRevision)
    {
        if (expectedRevision is { } expected && expected >= 0 && currentRevision != expected)
        {
            throw new CompanionException(
                "recruitment_event_revision_conflict",
                $"Recruitment event revision conflict (expected {expected}, actual {currentRevision}).",
                409);
        }
    }

    /// <summary>
    /// Opens a cross-process write-locked transaction so concurrent <c>TinadecCore</c> processes
    /// serialize recruitment state transitions and tenant <c>recruit_limit</c> quota checks:
    /// - SQLite: <c>BEGIN IMMEDIATE</c> (<c>deferred: false</c>), acquiring the RESERVED write lock before any read.
    /// - PostgreSQL: upserts + locks the tenant's <c>companion_settings</c> row via <c>SELECT ... FOR UPDATE</c>.
    /// </summary>
    internal static async Task<CrossProcessWriteTransaction> BeginCrossProcessWriteTransactionAsync(
        CompanionDbContext db,
        Guid tenantId,
        CancellationToken cancellationToken)
    {
        if (db.Database.IsSqlite())
        {
            var conn = db.Database.GetDbConnection();
            var openedHere = conn.State != ConnectionState.Open;
            if (openedHere)
                await conn.OpenAsync(cancellationToken).ConfigureAwait(false);

            if (conn is SqliteConnection sqliteConn)
            {
                SqliteTransaction? rawTx = null;
                for (var attempt = 0; ; attempt++)
                {
                    try
                    {
                        rawTx = sqliteConn.BeginTransaction(IsolationLevel.Serializable, deferred: false);
                        break;
                    }
                    catch (SqliteException ex) when ((ex.SqliteErrorCode == 5 || ex.SqliteErrorCode == 6) && attempt < 20)
                    {
                        await Task.Delay(25 * (attempt + 1), cancellationToken).ConfigureAwait(false);
                    }
                }

                try
                {
                    var efTx = await db.Database.UseTransactionAsync(rawTx, cancellationToken).ConfigureAwait(false)
                        ?? throw new InvalidOperationException("Failed to attach SQLite BEGIN IMMEDIATE transaction to EF Core.");
                    return new CrossProcessWriteTransaction(efTx, rawTx, openedHere ? conn : null);
                }
                catch
                {
                    await rawTx.DisposeAsync().ConfigureAwait(false);
                    if (openedHere) await conn.CloseAsync().ConfigureAwait(false);
                    throw;
                }
            }
        }

        if (db.Database.ProviderName?.Contains("Npgsql", StringComparison.OrdinalIgnoreCase) == true)
        {
            var efTx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken).ConfigureAwait(false);
            try
            {
                var now = DateTimeOffset.UtcNow;
                await db.Database.ExecuteSqlInterpolatedAsync(
                    $"""
                    INSERT INTO companion_settings (tenant_id, recruit_limit, max_bot_hop_depth, autonomy_paused, revision, updated_at)
                    VALUES ({tenantId}, 3, 3, FALSE, 0, {now})
                    ON CONFLICT (tenant_id) DO NOTHING
                    """,
                    cancellationToken).ConfigureAwait(false);
                _ = await db.Database
                    .SqlQuery<Guid>($"SELECT tenant_id AS \"Value\" FROM companion_settings WHERE tenant_id = {tenantId} FOR UPDATE")
                    .ToListAsync(cancellationToken).ConfigureAwait(false);
                return new CrossProcessWriteTransaction(efTx, rawTransaction: null, connectionToClose: null);
            }
            catch
            {
                await efTx.DisposeAsync().ConfigureAwait(false);
                throw;
            }
        }

        var fallbackTx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken).ConfigureAwait(false);
        return new CrossProcessWriteTransaction(fallbackTx, rawTransaction: null, connectionToClose: null);
    }

    internal sealed class CrossProcessWriteTransaction(
        IDbContextTransaction efTransaction,
        DbTransaction? rawTransaction,
        DbConnection? connectionToClose) : IAsyncDisposable
    {
        private bool _completed;

        public async Task CommitAsync(CancellationToken cancellationToken = default)
        {
            await efTransaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            _completed = true;
        }

        public async ValueTask DisposeAsync()
        {
            try
            {
                if (!_completed)
                {
                    await efTransaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
                }
            }
            catch
            {
                // Ignore rollback failures on already-aborted transactions.
            }

            await efTransaction.DisposeAsync().ConfigureAwait(false);
            if (rawTransaction is not null)
                await rawTransaction.DisposeAsync().ConfigureAwait(false);
            if (connectionToClose is not null)
                await connectionToClose.CloseAsync().ConfigureAwait(false);
        }
    }

    private static async Task SaveWithConcurrencyGuardAsync(CompanionDbContext db, CancellationToken cancellationToken)
    {
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateConcurrencyException)
        {
            throw new CompanionException(
                "recruitment_event_revision_conflict",
                "Recruitment event was modified concurrently.",
                409);
        }
    }

    private static async Task AddCompanionToConversationTreeAsync(
        CompanionDbContext db,
        Guid tenantId,
        CompanionConversationRecord conversation,
        Guid companionId,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var targetConversationIds = new HashSet<Guid> { conversation.Id };

        if (conversation.Kind == "group")
        {
            var childTopicIds = await db.Conversations.AsNoTracking()
                .Where(x => x.TenantId == tenantId && x.Kind == "topic" && x.ParentConversationId == conversation.Id)
                .Select(x => x.Id)
                .ToListAsync(cancellationToken).ConfigureAwait(false);
            foreach (var topicId in childTopicIds) targetConversationIds.Add(topicId);
        }
        else if (conversation.Kind == "topic" && conversation.ParentConversationId is { } parentId)
        {
            var parent = await db.Conversations.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == parentId && x.TenantId == tenantId, cancellationToken)
                .ConfigureAwait(false);
            if (parent is { Kind: "group" })
            {
                targetConversationIds.Add(parent.Id);
                var siblingTopics = await db.Conversations.AsNoTracking()
                    .Where(x => x.TenantId == tenantId && x.Kind == "topic" && x.ParentConversationId == parent.Id)
                    .Select(x => x.Id)
                    .ToListAsync(cancellationToken).ConfigureAwait(false);
                foreach (var siblingId in siblingTopics) targetConversationIds.Add(siblingId);
            }
        }

        var existingMembers = await db.ConversationMembers
            .Where(x => x.TenantId == tenantId && targetConversationIds.Contains(x.ConversationId)
                && x.MemberKind == "companion" && x.CompanionId == companionId)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var byConv = existingMembers.ToDictionary(x => x.ConversationId);

        foreach (var targetConvId in targetConversationIds)
        {
            if (byConv.TryGetValue(targetConvId, out var existing))
            {
                existing.Status = "active";
                existing.JoinedAt = now;
            }
            else
            {
                db.ConversationMembers.Add(new CompanionConversationMemberRecord
                {
                    Id = Guid.NewGuid(),
                    TenantId = tenantId,
                    ConversationId = targetConvId,
                    MemberKind = "companion",
                    CompanionId = companionId,
                    JoinedAt = now,
                    Status = "active"
                });
            }
        }
    }

    private static async Task RemoveCompanionFromConversationTreeAsync(
        CompanionDbContext db,
        Guid tenantId,
        CompanionConversationRecord conversation,
        Guid companionId,
        CancellationToken cancellationToken)
    {
        var targetConversationIds = new HashSet<Guid> { conversation.Id };

        if (conversation.Kind == "group")
        {
            var childTopicIds = await db.Conversations.AsNoTracking()
                .Where(x => x.TenantId == tenantId && x.Kind == "topic" && x.ParentConversationId == conversation.Id)
                .Select(x => x.Id)
                .ToListAsync(cancellationToken).ConfigureAwait(false);
            foreach (var topicId in childTopicIds) targetConversationIds.Add(topicId);
        }
        else if (conversation.Kind == "topic" && conversation.ParentConversationId is { } parentId)
        {
            var parent = await db.Conversations.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == parentId && x.TenantId == tenantId, cancellationToken)
                .ConfigureAwait(false);
            if (parent is { Kind: "group" })
            {
                targetConversationIds.Add(parent.Id);
                var siblingTopics = await db.Conversations.AsNoTracking()
                    .Where(x => x.TenantId == tenantId && x.Kind == "topic" && x.ParentConversationId == parent.Id)
                    .Select(x => x.Id)
                    .ToListAsync(cancellationToken).ConfigureAwait(false);
                foreach (var siblingId in siblingTopics) targetConversationIds.Add(siblingId);
            }
        }

        var members = await db.ConversationMembers
            .Where(x => x.TenantId == tenantId && targetConversationIds.Contains(x.ConversationId)
                && x.MemberKind == "companion" && x.CompanionId == companionId && x.Status == "active")
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        foreach (var member in members)
            member.Status = "left";
    }

    private static async Task<CompanionAgentRecord?> ResolveTargetCompanionAsync(
        CompanionDbContext db,
        Guid tenantId,
        Guid? targetCompanionId,
        string? targetName,
        CancellationToken cancellationToken)
    {
        if (targetCompanionId is { } id && id != Guid.Empty)
        {
            return await db.Companions.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == id && x.TenantId == tenantId && x.Status == "active", cancellationToken)
                .ConfigureAwait(false);
        }

        var trimmedName = TrimToNull(targetName);
        if (trimmedName is null) return null;

        var active = await db.Companions.AsNoTracking()
            .Where(x => x.TenantId == tenantId && x.Status == "active")
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var exact = active.FirstOrDefault(x => string.Equals(x.Name, trimmedName, StringComparison.Ordinal));
        if (exact is not null) return exact;

        var ignoreCase = active.FirstOrDefault(x => string.Equals(x.Name, trimmedName, StringComparison.OrdinalIgnoreCase));
        if (ignoreCase is not null) return ignoreCase;

        var substringMatches = active
            .Where(x => x.Name.Contains(trimmedName, StringComparison.OrdinalIgnoreCase))
            .ToList();
        return substringMatches.Count == 1 ? substringMatches[0] : null;
    }

    private static async Task<(bool Allowed, int Limit)> CheckRecruitLimitAsync(
        CompanionDbContext db,
        Guid tenantId,
        CancellationToken cancellationToken)
    {
        var limit = await db.Settings.AsNoTracking()
            .Where(x => x.TenantId == tenantId)
            .Select(x => (int?)x.RecruitLimit)
            .SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false) ?? 3;
        if (limit <= 0) return (false, limit);

        var recruited = await db.Companions.AsNoTracking()
            .CountAsync(x => x.TenantId == tenantId && x.RecruitedByCompanionId != null && x.Status != "archived", cancellationToken)
            .ConfigureAwait(false);
        return (recruited < limit, limit);
    }

    private static CompanionRecruitmentDraftSpecDto ParseDraftSpec(string? json, CompanionRecruitmentEventRecord fallback)
    {
        if (!string.IsNullOrWhiteSpace(json))
        {
            try
            {
                var parsed = JsonSerializer.Deserialize<CompanionRecruitmentDraftSpecDto>(json, SnakeCase);
                if (parsed is not null && !string.IsNullOrWhiteSpace(parsed.Name))
                    return parsed;
            }
            catch (JsonException)
            {
                // Fall back to event columns below.
            }
        }
        return new CompanionRecruitmentDraftSpecDto(
            Name: fallback.TargetName,
            RoleSummary: fallback.RoleSummary,
            SystemPrompt: null,
            Avatar: fallback.TargetAvatar,
            Model: null,
            ModelPurpose: "chat",
            ToolScope: null);
    }

    private static CompanionActivityRecord BuildActivity(Guid tenantId, CompanionRecruitmentEventRecord record, string summary) => new()
    {
        Id = Guid.NewGuid(),
        TenantId = tenantId,
        Kind = RecruitmentActivityKind,
        CompanionId = record.ActorCompanionId,
        ConversationId = record.ConversationId,
        Summary = Truncate(summary, 512) ?? summary,
        Detail = record.RoleSummary,
        PayloadJson = JsonSerializer.Serialize(CompanionContracts.RecruitmentEventJson(record), SnakeCase),
        CreatedAt = record.UpdatedAt
    };

    private static string ToolError(string error, string message) =>
        JsonSerializer.Serialize(new { error, message }, SnakeCase);

    private static string NormalizePurpose(string? value)
    {
        var trimmed = TrimToNull(value);
        return trimmed is null || trimmed.Length > 64 ? "chat" : trimmed;
    }

    private static bool TryParseModel(string value, out Guid? providerId, out string? modelName)
    {
        providerId = null;
        modelName = null;
        var text = value.Trim();
        if (text.Length == 0) return true;
        var sep = text.IndexOf('|');
        if (sep <= 0) return false;
        var providerPart = text[..sep].Trim();
        var modelPart = text[(sep + 1)..].Trim();
        if (!Guid.TryParse(providerPart, out var parsed) || parsed == Guid.Empty) return false;
        if (modelPart.Length > 256) return false;
        providerId = parsed;
        modelName = modelPart.Length == 0 ? null : modelPart;
        return true;
    }

    private static string? TrimToNull(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static string? Truncate(string? value, int max) =>
        value is null ? null : (value.Length <= max ? value : value[..max]);
}
