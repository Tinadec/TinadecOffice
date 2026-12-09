using System.Collections.Concurrent;
using System.Data;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.TinaChat;

public sealed partial class TinaChatService
{
    private static readonly TimeSpan WakeCooldown = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan ActiveRunTeammateWakeDebounce = TimeSpan.FromMilliseconds(350);
    public const int MaxTeammateRelayDepth = 8;
    private static readonly TimeSpan WakeRetryBackoff = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan WakeClaimLease = TimeSpan.FromMinutes(5);
    private const int MaxWakeAttempts = 5;
    private static readonly TimeSpan WakeRetention = TimeSpan.FromDays(7);
    private static readonly TimeSpan TurnWindow = TimeSpan.FromHours(1);
    private const int MaxInterpretationCacheEntries = 512;

    // Matches explicit @handle tokens while ignoring email addresses (e.g. user@example.com).
    private static readonly Regex ExplicitHandleRegex = new(
        @"(?<![A-Za-z0-9._%+-])@([A-Za-z0-9][A-Za-z0-9._-]{0,79})",
        RegexOptions.Compiled | RegexOptions.CultureInvariant);

    // Idempotent per-(wakeId, sourceHash) cache for LLM intent interpretations so revision-conflict
    // retries re-validate and persist without re-invoking the model on unchanged sources.
    private readonly ConcurrentDictionary<(long WakeId, string SourceHash), TinaChatIntentContent> _wakeInterpretationCache = new();

    private sealed record WakeClaim(long Id, string Token);

    internal static string BuildPostgresBatchClaimSql() =>
        """
        WITH candidate AS (
            SELECT id
            FROM tina_chat_wakes
            WHERE status = 'pending' AND due_at_unix_ms <= {0}
            ORDER BY id
            LIMIT {1}
            FOR UPDATE SKIP LOCKED
        )
        UPDATE tina_chat_wakes AS w
        SET status = 'running',
            claim_token = {2},
            claimed_at_unix_ms = {0},
            claimed_source_message_ids_json = w.source_message_ids_json,
            source_message_ids_json = '[]',
            attempts = w.attempts + 1,
            updated_at = {3},
            updated_at_unix_ms = {0}
        FROM candidate
        WHERE w.id = candidate.id
        RETURNING w.id AS "Value";
        """;

    private void CacheWakeInterpretation(long wakeId, string sourceHash, TinaChatIntentContent content)
    {
        if (_wakeInterpretationCache.Count >= MaxInterpretationCacheEntries)
            _wakeInterpretationCache.Clear();
        // Drop any stale sourceHash entries for the same wakeId when sources changed.
        foreach (var existingKey in _wakeInterpretationCache.Keys)
        {
            if (existingKey.WakeId == wakeId && !string.Equals(existingKey.SourceHash, sourceHash, StringComparison.Ordinal))
                _wakeInterpretationCache.TryRemove(existingKey, out _);
        }
        _wakeInterpretationCache[(wakeId, sourceHash)] = content;
    }

    private void ClearWakeInterpretationCache(long wakeId)
    {
        foreach (var existingKey in _wakeInterpretationCache.Keys)
        {
            if (existingKey.WakeId == wakeId)
                _wakeInterpretationCache.TryRemove(existingKey, out _);
        }
    }

    internal static HashSet<string> ExtractExplicitMentionHandles(string? messageBody)
    {
        var handles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(messageBody) || !messageBody.Contains('@'))
            return handles;
        foreach (Match match in ExplicitHandleRegex.Matches(messageBody))
        {
            if (match.Success && match.Groups.Count > 1)
            {
                var token = match.Groups[1].Value.TrimEnd('.');
                if (token.Length > 0) handles.Add(token.ToLowerInvariant());
            }
        }
        return handles;
    }

    private static bool IsActiveRunTeammateParticipant(ChatParticipant participant) =>
        participant.OrgRole == OrganizationRoles.Executor
        || (participant.OrganizationId is not null
            && participant.CurrentRunId is not null
            && !string.Equals(participant.Presence, "offline", StringComparison.OrdinalIgnoreCase));

    private static bool IsActiveRunWakeContext(ChatConversation conversation, ChatParticipant sender, ChatMessage message, ChatParticipant recipient, string? rawClientMessageId = null) =>
        IsActiveRunTeammateParticipant(recipient)
        || (conversation.OrganizationId is not null
            && recipient.OrganizationId == conversation.OrganizationId
            && (sender.OrgRole == OrganizationRoles.Executor
                || sender.CurrentRunId is not null
                || (rawClientMessageId ?? message.ClientMessageId).StartsWith("team:", StringComparison.OrdinalIgnoreCase)));

    private static int? TryParseExplicitRelayDepth(string? clientMessageId)
    {
        if (string.IsNullOrWhiteSpace(clientMessageId)) return null;
        foreach (var marker in new[] { "relay_depth=", "relay=", "hop=" })
        {
            var idx = clientMessageId.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
            if (idx < 0) continue;
            var start = idx + marker.Length;
            var end = start;
            while (end < clientMessageId.Length && char.IsDigit(clientMessageId[end])) end++;
            if (end > start && int.TryParse(clientMessageId[start..end], out var parsed))
                return parsed;
        }
        return null;
    }

    private static async Task<DateTimeOffset> NextWakeSlotAsync(
        TinaChatDbContext db,
        Guid conversationId,
        Guid participantId,
        DateTimeOffset now,
        TimeSpan cooldown,
        CancellationToken ct)
    {
        var lastUnixMs = await db.Wakes.AsNoTracking()
            .Where(w => w.ConversationId == conversationId
                && w.ParticipantId == participantId
                && w.Reason == "message"
                && w.Status != "pending" && w.Status != "running")
            .OrderByDescending(w => w.UpdatedAtUnixMs)
            .Select(w => (long?)w.UpdatedAtUnixMs)
            .FirstOrDefaultAsync(ct);

        if (lastUnixMs is not > 0) return now;
        var last = DateTimeOffset.FromUnixTimeMilliseconds(lastUnixMs.Value);
        var next = last.Add(cooldown);
        return next <= now ? now : next;
    }

    /// <summary>
    /// Queues the turns a committed message owes, inside the caller's Serializable transaction. A
    /// brief is excluded: it is the interpreter's own output and the next move belongs to a human
    /// decision, so waking interpreters on it would only make two of them answer each other.
    ///
    /// Explicit <c>@handle</c> / direct mention IDs fast-path: when a message explicitly targets
    /// active non-sender recipient(s), wakes are enqueued directly for those targeted participant(s)
    /// without invoking any synchronous LLM intent classification and without waking unmentioned
    /// interpreters in the same conversation.
    ///
    /// A live row keeps new arrivals in SourceMessageIdsJson while a claimed turn owns a separate
    /// ClaimedSourceMessageIdsJson snapshot. This is the ACK boundary: a model failure can put the
    /// claimed snapshot back without losing a message that arrived during the call.
    /// </summary>
    private static async Task EnqueueWakesAsync(
        TinaChatDbContext db,
        ChatConversation conversation,
        ChatParticipant sender,
        ChatMessage message,
        ChatParticipant[] recipients,
        List<ChatAudience> audiences,
        CancellationToken ct,
        string? rawClientMessageId = null,
        string? messageBody = null,
        Guid[]? explicitMentionIds = null)
    {
        if (message.Kind == "intent_brief") return;
        var now = DateTimeOffset.UtcNow;
        var nowMs = now.ToUnixTimeMilliseconds();

        var audienceByParticipant = audiences.ToDictionary(x => x.ParticipantId);
        var readableNonSender = new List<ChatParticipant>(recipients.Length);
        foreach (var recipient in recipients)
        {
            if (recipient.Id == sender.Id || recipient.Status != "active") continue;
            if (!audienceByParticipant.TryGetValue(recipient.Id, out var audience)) continue;
            if (!audience.CanReadOriginal && !(message.AllowDerivedSharing && audience.CanReceiveDerived)) continue;
            readableNonSender.Add(recipient);
        }
        if (readableNonSender.Count == 0) return;

        // Explicit @handle / direct mention IDs fast-path: narrow wake targets to the explicitly addressed
        // participant(s) whenever at least one active non-sender recipient is directly targeted.
        var explicitHandles = ExtractExplicitMentionHandles(messageBody);
        var mentionIdSet = explicitMentionIds is { Length: > 0 } ? new HashSet<Guid>(explicitMentionIds) : null;
        List<ChatParticipant> candidatePool = readableNonSender;
        if (explicitHandles.Count > 0 || mentionIdSet is not null)
        {
            var matched = readableNonSender
                .Where(r => (mentionIdSet is not null && mentionIdSet.Contains(r.Id))
                    || (explicitHandles.Count > 0 && explicitHandles.Contains(r.Handle)))
                .ToList();
            if (matched.Count > 0)
            {
                candidatePool = matched;
            }
        }

        var eligible = new List<(ChatParticipant Recipient, bool ActiveRunWake)>(candidatePool.Count);
        foreach (var recipient in candidatePool)
        {
            var standing = recipient.OrganizationId is { } organization
                && conversation.OrganizationId == organization
                && recipient.OrgRole == OrganizationRoles.Governance;
            if (recipient.Kind is not ("agent" or "companion")
                || !(recipient.CanInterpretIntent || standing || recipient.OrgRole == OrganizationRoles.Executor))
                continue;
            var activeRunWake = IsActiveRunWakeContext(conversation, sender, message, recipient, rawClientMessageId);
            eligible.Add((recipient, activeRunWake));
        }
        if (eligible.Count == 0) return;

        var eligibleIds = eligible.Select(e => e.Recipient.Id).ToArray();

        // Batch-load live wakes (tracked because we may merge into them).
        var liveWakes = (await db.Wakes
            .Where(x => x.ConversationId == conversation.Id
                && eligibleIds.Contains(x.ParticipantId)
                && x.Reason == "message"
                && (x.Status == "pending" || x.Status == "running"))
            .ToArrayAsync(ct))
            .ToDictionary(x => x.ParticipantId);

        // Compute last settled timestamp via index-backed SQL aggregation (never loading full history).
        Dictionary<Guid, long> lastSettledUnixMsByParticipant;
        var needingSlotIds = eligibleIds.Where(id => !liveWakes.ContainsKey(id)).ToArray();
        if (needingSlotIds.Length == 0)
        {
            lastSettledUnixMsByParticipant = [];
        }
        else if (needingSlotIds.Length == 1)
        {
            var singleId = needingSlotIds[0];
            var maxMs = await db.Wakes.AsNoTracking()
                .Where(w => w.ConversationId == conversation.Id
                    && w.ParticipantId == singleId
                    && w.Reason == "message"
                    && w.Status != "pending" && w.Status != "running")
                .OrderByDescending(w => w.UpdatedAtUnixMs)
                .Select(w => (long?)w.UpdatedAtUnixMs)
                .FirstOrDefaultAsync(ct);
            lastSettledUnixMsByParticipant = maxMs is > 0
                ? new Dictionary<Guid, long> { [singleId] = maxMs.Value }
                : [];
        }
        else
        {
            lastSettledUnixMsByParticipant = await db.Wakes.AsNoTracking()
                .Where(w => w.ConversationId == conversation.Id
                    && needingSlotIds.Contains(w.ParticipantId)
                    && w.Reason == "message"
                    && w.Status != "pending" && w.Status != "running")
                .GroupBy(w => w.ParticipantId)
                .Select(g => new { ParticipantId = g.Key, MaxMs = g.Max(x => x.UpdatedAtUnixMs) })
                .ToDictionaryAsync(x => x.ParticipantId, x => x.MaxMs, ct);
        }

        // Compute last human reset ONCE if any active-run teammate needs relay-depth checking.
        var senderIsHumanOrHost = sender.Kind == "human" || sender.OrgRole is OrganizationRoles.Human or OrganizationRoles.Host;
        var explicitDepth = TryParseExplicitRelayDepth(rawClientMessageId) ?? TryParseExplicitRelayDepth(message.ClientMessageId);
        Dictionary<Guid, int>? priorRelaysByParticipant = null;
        var activeRunRecipientIds = eligible.Where(e => e.ActiveRunWake).Select(e => e.Recipient.Id).ToArray();
        if (!senderIsHumanOrHost && explicitDepth is null && activeRunRecipientIds.Length > 0)
        {
            var lastHumanReset = await (from msg in db.Messages.AsNoTracking()
                                        join p in db.Participants.AsNoTracking() on msg.SenderId equals p.Id
                                        where msg.ConversationId == conversation.Id
                                              && (p.Kind == "human" || p.OrgRole == OrganizationRoles.Human || p.OrgRole == OrganizationRoles.Host)
                                        orderby msg.Sequence descending
                                        select (DateTimeOffset?)msg.CreatedAt).FirstOrDefaultAsync(ct);

            var relayQuery = db.Wakes.AsNoTracking()
                .Where(x => x.ConversationId == conversation.Id
                    && activeRunRecipientIds.Contains(x.ParticipantId)
                    && x.Reason == "message"
                    && x.Status == "done");
            if (lastHumanReset is { } resetAt)
            {
                var resetUnixMs = resetAt.ToUnixTimeMilliseconds();
                relayQuery = relayQuery.Where(x => x.UpdatedAtUnixMs >= resetUnixMs);
            }
            priorRelaysByParticipant = await relayQuery
                .GroupBy(x => x.ParticipantId)
                .Select(g => new { ParticipantId = g.Key, Count = g.Count() })
                .ToDictionaryAsync(x => x.ParticipantId, x => x.Count, ct);
        }

        foreach (var (recipient, activeRunWake) in eligible)
        {
            if (activeRunWake)
            {
                int relayDepth;
                if (senderIsHumanOrHost)
                {
                    relayDepth = 0;
                }
                else if (explicitDepth is { } parsedDepth)
                {
                    relayDepth = parsedDepth;
                }
                else
                {
                    var priorRelays = priorRelaysByParticipant?.GetValueOrDefault(recipient.Id) ?? 0;
                    relayDepth = priorRelays + 1;
                }
                if (relayDepth > MaxTeammateRelayDepth)
                    continue;
            }

            if (liveWakes.TryGetValue(recipient.Id, out var live))
            {
                // Do not cap this merge: a cap silently loses source ids. Context pressure is handled
                // by the turn's model budget, while the durable queue remains complete and auditable.
                live.SourceMessageIdsJson = Serialize(Merge(Deserialize(live.SourceMessageIdsJson), new[] { message.Id }));
                if (activeRunWake && live.Status == "pending")
                {
                    var debounced = now.Add(ActiveRunTeammateWakeDebounce);
                    if (debounced < live.AvailableAt)
                    {
                        live.AvailableAt = debounced;
                        live.DueAtUnixMs = debounced.ToUnixTimeMilliseconds();
                    }
                }
                live.UpdatedAt = now;
                live.UpdatedAtUnixMs = nowMs;
                continue;
            }

            var cooldown = activeRunWake ? ActiveRunTeammateWakeDebounce : WakeCooldown;
            var lastSettledMs = lastSettledUnixMsByParticipant.GetValueOrDefault(recipient.Id);
            var due = lastSettledMs > 0
                ? DateTimeOffset.FromUnixTimeMilliseconds(lastSettledMs).Add(cooldown) is var next && next > now ? next : now
                : now;
            db.Wakes.Add(new ChatWake
            {
                TenantId = conversation.TenantId, WorkspaceId = recipient.WorkspaceId, ConversationId = conversation.Id,
                ParticipantId = recipient.Id, Reason = "message", Status = "pending",
                SourceMessageIdsJson = Serialize(new[] { message.Id }),
                AvailableAt = due, DueAtUnixMs = due.ToUnixTimeMilliseconds(),
                CreatedAt = now, UpdatedAt = now, UpdatedAtUnixMs = nowMs
            });
        }
    }

    public async Task<long?> GetNextPendingWakeDueUnixMsAsync(CancellationToken ct = default)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        return await db.Wakes.AsNoTracking()
            .Where(x => x.Status == "pending")
            .OrderBy(x => x.DueAtUnixMs)
            .Select(x => (long?)x.DueAtUnixMs)
            .FirstOrDefaultAsync(ct);
    }

    public async Task<int> ProcessPendingWakesAsync(int maxWakes, CancellationToken ct = default)
    {
        var processed = 0;
        var max = Math.Clamp(maxWakes, 1, 20);
        await ReclaimExpiredWakesAsync(max * 2, ct);
        var claimed = await ClaimDueWakesAsync(max, ct);
        await Parallel.ForEachAsync(claimed, new ParallelOptions
        {
            MaxDegreeOfParallelism = Math.Clamp(wakeOptions?.Value.WakeParallelism ?? 4, 1, 16),
            CancellationToken = ct
        }, async (claim, token) =>
        {
            try
            {
                if (await RunWakeAsync(claim, token)) Interlocked.Increment(ref processed);
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested)
            {
                await RequeueClaimAsync(claim, "interrupted", terminal: false, CancellationToken.None);
                throw;
            }
            catch (Exception ex)
            {
                await FailWakeAsync(claim, ex, CancellationToken.None);
            }
        });
        await PruneSettledWakesAsync(ct);
        return processed;
    }

    /// <summary>
    /// Requeues a claim whose host disappeared. The claim token is the fencing boundary: a late old
    /// host cannot settle a row after another host has reclaimed it.
    /// </summary>
    private async Task ReclaimExpiredWakesAsync(int max, CancellationToken ct)
    {
        var before = DateTimeOffset.UtcNow.Subtract(WakeClaimLease).ToUnixTimeMilliseconds();
        await using var db = await factory.CreateDbContextAsync(ct);
        var rows = await db.Wakes.Where(x => x.Status == "running" && x.ClaimedAtUnixMs != null && x.ClaimedAtUnixMs < before)
            .OrderBy(x => x.Id).Take(Math.Clamp(max, 1, 100)).ToArrayAsync(ct);
        if (rows.Length == 0) return;
        var now = DateTimeOffset.UtcNow;
        var nowMs = now.ToUnixTimeMilliseconds();
        foreach (var row in rows)
        {
            row.SourceMessageIdsJson = Serialize(Merge(Deserialize(row.SourceMessageIdsJson), Deserialize(row.ClaimedSourceMessageIdsJson)));
            row.ClaimedSourceMessageIdsJson = "[]";
            row.ClaimToken = null;
            row.ClaimedAtUnixMs = null;
            row.Status = "pending";
            row.AvailableAt = now;
            row.DueAtUnixMs = nowMs;
            row.LastError = "reclaimed: previous wake host stopped before acknowledgement";
            row.UpdatedAt = now;
            row.UpdatedAtUnixMs = nowMs;
        }
        await db.SaveChangesAsync(ct);
        NotifyWakeSignal();
    }

    private async Task<IReadOnlyList<WakeClaim>> ClaimDueWakesAsync(int max, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var nowMs = now.ToUnixTimeMilliseconds();
        var batchToken = Guid.NewGuid().ToString("N");
        await using var db = await factory.CreateDbContextAsync(ct);

        if (!db.Database.IsSqlite())
        {
            // PostgreSQL (Npgsql): atomic single-statement FOR UPDATE SKIP LOCKED + RETURNING.
            var pgClaimedIds = await db.Database
                .SqlQueryRaw<long>(BuildPostgresBatchClaimSql(), nowMs, max, batchToken, now)
                .ToListAsync(ct);
            return pgClaimedIds.Select(id => new WakeClaim(id, batchToken)).ToArray();
        }

        // SQLite: single short Serializable transaction batch claim (zero row-by-row UPDATE loops).
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var ids = await db.Wakes.AsNoTracking()
            .Where(x => x.Status == "pending" && x.DueAtUnixMs <= nowMs)
            .OrderBy(x => x.Id)
            .Select(x => x.Id)
            .Take(max)
            .ToArrayAsync(ct);
        if (ids.Length == 0)
        {
            await tx.CommitAsync(ct);
            return [];
        }

        var won = await db.Wakes
            .Where(x => ids.Contains(x.Id) && x.Status == "pending")
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.Status, "running")
                .SetProperty(x => x.ClaimToken, batchToken)
                .SetProperty(x => x.ClaimedAtUnixMs, nowMs)
                .SetProperty(x => x.ClaimedSourceMessageIdsJson, x => x.SourceMessageIdsJson)
                .SetProperty(x => x.SourceMessageIdsJson, "[]")
                .SetProperty(x => x.Attempts, x => x.Attempts + 1)
                .SetProperty(x => x.UpdatedAt, now)
                .SetProperty(x => x.UpdatedAtUnixMs, nowMs), ct);

        long[] claimedIds;
        if (won == 0)
        {
            claimedIds = [];
        }
        else if (won == ids.Length)
        {
            claimedIds = ids;
        }
        else
        {
            claimedIds = await db.Wakes.AsNoTracking()
                .Where(x => ids.Contains(x.Id) && x.Status == "running" && x.ClaimToken == batchToken)
                .OrderBy(x => x.Id)
                .Select(x => x.Id)
                .ToArrayAsync(ct);
        }

        await tx.CommitAsync(ct);
        return claimedIds.Select(id => new WakeClaim(id, batchToken)).ToArray();
    }

    private async Task<bool> RunWakeAsync(WakeClaim claim, CancellationToken ct)
    {
        await using (var probe = await factory.CreateDbContextAsync(ct))
        {
            var target = await (from wake in probe.Wakes.AsNoTracking()
                                join participant in probe.Participants.AsNoTracking() on wake.ParticipantId equals participant.Id
                                where wake.Id == claim.Id && wake.Status == "running" && wake.ClaimToken == claim.Token
                                select new { participant.OrganizationId, participant.OrgRole }).SingleOrDefaultAsync(ct);
            if (target is null) return false;
            if (target.OrganizationId is not null && target.OrgRole == OrganizationRoles.Governance)
                return await RunMemberWakeAsync(claim, ct);
            if (target.OrgRole == OrganizationRoles.Executor)
                return await RunExecutorWakeAsync(claim, ct);
        }

        Guid[] sources;
        ChatWake wakeRow;
        await using (var db = await factory.CreateDbContextAsync(ct))
        {
            var row = await db.Wakes.AsNoTracking().SingleOrDefaultAsync(x => x.Id == claim.Id && x.Status == "running" && x.ClaimToken == claim.Token, ct);
            if (row is null) return false;
            sources = Deserialize(row.ClaimedSourceMessageIdsJson);
            wakeRow = row;
        }

        if (sources.Length == 0)
        {
            await CompleteWakeAsync(claim, ct);
            return true;
        }

        var scope = await OwnerScopeAsync(wakeRow.TenantId, wakeRow.ParticipantId, ct);
        var sourceHash = Hash(sources);
        var key = "wake:" + claim.Id.ToString() + ":" + sourceHash[..16];
        var cacheKey = (claim.Id, sourceHash);
        for (var attempt = 0; ; attempt++)
        {
            TinaChatGenerateIntentRequest request;
            await using (var db = await factory.CreateDbContextAsync(ct))
            {
                var conversation = await db.Conversations.AsNoTracking().SingleOrDefaultAsync(x => x.Id == wakeRow.ConversationId && x.TenantId == scope.TenantId, ct)
                    ?? throw Missing();
                var actor = await OwnedReadOnlyAsync(db, scope, wakeRow.ParticipantId, ct);
                RequireInterpreter(actor);
                var member = await MemberReadOnlyAsync(db, conversation.Id, actor.Id, ct);
                if (member.Status != "active") throw Forbidden("The woken participant is no longer an active member.");
                var messages = await SourcesAsync(db, conversation, actor, sources, ct);
                var audience = (await RecipientsAsync(db, scope, conversation, actor, null, messages, derived: true, ct))
                    .Select(x => x.Id).ToArray();
                request = new TinaChatGenerateIntentRequest(actor.Id, key, conversation.Revision, sources, audience);
            }
            try
            {
                await GenerateIntentAsync(scope, wakeRow.ConversationId, request, ct, wakeCacheKey: cacheKey);
                break;
            }
            catch (TinaChatException ex) when (ex.Code == "tina_chat_revision_conflict" && attempt < 5)
            {
                await Task.Delay(25 * (attempt + 1), ct);
            }
        }
        await CompleteWakeAsync(claim, ct);
        return true;
    }

    private async Task<bool> RunExecutorWakeAsync(WakeClaim claim, CancellationToken ct)
    {
        if (services?.GetService(typeof(IExecutorMessageWakeSink)) is not IExecutorMessageWakeSink sink)
            throw new TinaChatException(503, "executor_message_wake_unavailable", "The execution run cannot receive TinaChat messages in this host.");

        Guid runId;
        Guid instanceId;
        Guid sessionId;
        Guid[] sources;
        ChatParticipant participant;
        ChatWake wake;
        await using (var db = await factory.CreateDbContextAsync(ct))
        {
            var row = await db.Wakes.AsNoTracking().SingleOrDefaultAsync(x => x.Id == claim.Id && x.Status == "running" && x.ClaimToken == claim.Token, ct)
                ?? throw Missing();
            participant = await db.Participants.AsNoTracking().SingleAsync(x => x.Id == row.ParticipantId, ct);
            var binding = await db.InstanceBindings.AsNoTracking().SingleOrDefaultAsync(x => x.ParticipantId == participant.Id, ct);
            var organization = participant.OrganizationId is { } organizationId
                ? await db.Organizations.AsNoTracking().SingleOrDefaultAsync(x => x.Id == organizationId, ct)
                : null;
            if (binding?.RunId is not { } boundRun || binding.InstanceId == Guid.Empty)
                throw new TinaChatException(409, "executor_message_wake_unbound", "The execution member is no longer bound to a live run.");
            if (organization is null) throw new TinaChatException(409, "executor_message_wake_unbound", "The execution member has no session organization.");
            runId = boundRun;
            instanceId = binding.InstanceId;
            sessionId = organization.SessionId;
            sources = Deserialize(row.ClaimedSourceMessageIdsJson);
            wake = row;
        }

        if (sources.Length == 0)
        {
            await CompleteWakeAsync(claim, ct);
            return true;
        }

        var briefing = await BriefingAsync(participant, wake.ConversationId, sources, ct);
        if (!await sink.DeliverAsync(sessionId, runId, instanceId, briefing, ct).ConfigureAwait(false))
            throw new TinaChatException(409, "executor_message_wake_stale", "The execution run could not accept this message at its context boundary.");
        await CompleteWakeAsync(claim, ct);
        return true;
    }

    private async Task<bool> RunMemberWakeAsync(WakeClaim claim, CancellationToken ct)
    {
        var options = wakeOptions?.Value ?? new TinaChatWakeOptions();
        var now = DateTimeOffset.UtcNow;
        var nowMs = now.ToUnixTimeMilliseconds();
        Guid[] sources = [];
        ChatParticipant? member = null;
        ChatOrganization? organization = null;
        ChatWake? wakeRow = null;
        var postponed = false;
        var settleOnly = false;
        var claimScope = new TenantContext(Guid.Empty, Guid.Empty, Guid.Empty, "tina-chat-member-turn");
        // Budget reservation commits BEFORE the LLM member turn runs so zero SQLite write transactions
        // are ever held open across model/HTTP calls.
        await WriteAsync(claimScope, async (db, _) =>
        {
            var row = await db.Wakes.SingleOrDefaultAsync(x => x.Id == claim.Id && x.Status == "running" && x.ClaimToken == claim.Token, ct) ?? throw Missing();
            var participant = await db.Participants.SingleAsync(x => x.Id == row.ParticipantId, ct);
            var org = participant.OrganizationId is { } orgId ? await db.Organizations.SingleOrDefaultAsync(x => x.Id == orgId, ct) : null;
            wakeRow = row; member = participant; organization = org;
            if (org is null || org.Status != "active" || participant.Status != "active")
            {
                row.SourceMessageIdsJson = "[]";
                row.ClaimedSourceMessageIdsJson = "[]";
                row.Status = "done";
                row.ClaimToken = null;
                row.ClaimedAtUnixMs = null;
                row.UpdatedAt = now;
                row.UpdatedAtUnixMs = nowMs;
                settleOnly = true;
                return true;
            }
            RollWindow(participant, now);
            RollWindow(org, now);
            if (participant.TurnsInWindow >= Math.Max(1, options.MemberTurnsPerHour)
                || org.TurnsInWindow >= Math.Max(1, options.OrganizationTurnsPerHour))
            {
                var memberOpens = participant.TurnsInWindow >= options.MemberTurnsPerHour
                    ? participant.TurnWindowStartedAt!.Value.Add(TurnWindow) : now;
                var orgOpens = org.TurnsInWindow >= options.OrganizationTurnsPerHour
                    ? org.TurnWindowStartedAt!.Value.Add(TurnWindow) : now;
                var next = memberOpens > orgOpens ? memberOpens : orgOpens;
                row.SourceMessageIdsJson = Serialize(Merge(Deserialize(row.SourceMessageIdsJson), Deserialize(row.ClaimedSourceMessageIdsJson)));
                row.ClaimedSourceMessageIdsJson = "[]";
                row.Status = "pending";
                row.ClaimToken = null;
                row.ClaimedAtUnixMs = null;
                row.AvailableAt = next;
                row.DueAtUnixMs = next.ToUnixTimeMilliseconds();
                row.LastError = "budget: postponed to the next turn window";
                row.UpdatedAt = now;
                row.UpdatedAtUnixMs = nowMs;
                postponed = true;
                return true;
            }
            participant.TurnsInWindow++;
            org.TurnsInWindow++;
            sources = Deserialize(row.ClaimedSourceMessageIdsJson);
            return true;
        }, ct);
        if (postponed || settleOnly) return false;
        if (sources.Length == 0 || member is null || organization is null || wakeRow is null)
        {
            await CompleteWakeAsync(claim, ct);
            return true;
        }

        if (services?.GetService(typeof(ITinaChatMemberTurnRunner)) is not ITinaChatMemberTurnRunner runner)
            throw new TinaChatException(503, "member_turn_runner_unavailable", "No member turn runner is registered in this host, so a standing member cannot take a turn.");

        var scope = new TenantContext(organization.TenantId, organization.WorkspaceId, organization.OwnerPrincipalId, "tina-chat-member-turn");
        var briefing = await BriefingAsync(member, wakeRow.ConversationId, sources, ct);
        var toolbox = new MemberToolbox(this, scope, organization.Id, member.Id);
        await runner.RunAsync(new TinaChatMemberTurn(
            organization.TenantId, organization.WorkspaceId, organization.OwnerPrincipalId, organization.SessionId,
            organization.Id, member.Id, member.DisplayName, member.AgentSlug ?? member.DisplayName, briefing,
            member.CurrentRunId, $"wake:{claim.Id}:{Hash(sources)[..12]}"), toolbox, ct);
        await CompleteWakeAsync(claim, ct);
        return true;
    }

    private static void RollWindow(ChatParticipant participant, DateTimeOffset now)
    {
        if (participant.TurnWindowStartedAt is { } started && now - started < TurnWindow) return;
        participant.TurnWindowStartedAt = now;
        participant.TurnsInWindow = 0;
    }

    private static void RollWindow(ChatOrganization organization, DateTimeOffset now)
    {
        if (organization.TurnWindowStartedAt is { } started && now - started < TurnWindow) return;
        organization.TurnWindowStartedAt = now;
        organization.TurnsInWindow = 0;
    }

    private async Task<string> BriefingAsync(ChatParticipant member, Guid conversationId, Guid[] sources, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        var conversation = await db.Conversations.AsNoTracking().SingleAsync(x => x.Id == conversationId, ct);
        var rows = await db.Messages.AsNoTracking().Where(x => sources.Contains(x.Id) && x.ConversationId == conversationId)
            .OrderBy(x => x.Sequence).ToArrayAsync(ct);
        if (rows.Length == 0) return "(the messages that woke you are no longer readable)";

        var rowIds = rows.Select(r => r.Id).ToArray();
        var readableIds = (await db.Audiences.AsNoTracking()
            .Where(x => rowIds.Contains(x.MessageId) && x.ParticipantId == member.Id && x.CanReadOriginal)
            .Select(x => x.MessageId)
            .ToArrayAsync(ct)).ToHashSet();
        var senderIds = rows.Select(r => r.SenderId).Distinct().ToArray();
        var senders = await db.Participants.AsNoTracking().Where(x => senderIds.Contains(x.Id))
            .ToDictionaryAsync(x => x.Id, ct);
        var place = conversation.Kind == "direct" ? "direct" : conversation.Title;
        var lines = new List<string>(rows.Length);
        foreach (var row in rows)
        {
            if (!readableIds.Contains(row.Id)) continue;
            var sender = senders.TryGetValue(row.SenderId, out var found) ? found.DisplayName : "unknown";
            lines.Add($"[{row.Kind} from {sender} in {place}, message_id {row.Id:N}] {Clip(await ReadBodyAsync(row, ct))}");
        }
        return lines.Count == 0 ? "(the messages that woke you are no longer readable)" : string.Join("\n", lines);
    }

    private async Task<TenantContext> OwnerScopeAsync(Guid tenantId, Guid participantId, CancellationToken ct)
    {
        await using var db = await factory.CreateDbContextAsync(ct);
        var participant = await ParticipantReadOnlyAsync(db, tenantId, participantId, ct);
        if (!await identity.IsWorkspaceMemberAsync(participant.TenantId, participant.WorkspaceId, participant.OwnerPrincipalId, ct))
            throw Forbidden("The participant owner no longer holds an active workspace membership.");
        return new TenantContext(participant.TenantId, participant.WorkspaceId, participant.OwnerPrincipalId, "tina-chat-service");
    }

    private async Task CompleteWakeAsync(WakeClaim claim, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var nowMs = now.ToUnixTimeMilliseconds();
        var requeued = false;
        ClearWakeInterpretationCache(claim.Id);
        await using var db = await factory.CreateDbContextAsync(ct);
        var row = await db.Wakes.SingleOrDefaultAsync(x => x.Id == claim.Id && x.Status == "running" && x.ClaimToken == claim.Token, ct);
        if (row is null) return;
        var arrived = Deserialize(row.SourceMessageIdsJson);
        row.ClaimedSourceMessageIdsJson = "[]";
        row.ClaimToken = null;
        row.ClaimedAtUnixMs = null;
        if (arrived.Length == 0)
        {
            row.Status = "done";
            row.LastError = null;
        }
        else
        {
            var participant = await db.Participants.AsNoTracking().SingleOrDefaultAsync(x => x.Id == row.ParticipantId, ct);
            var activeTeammate = participant is not null && IsActiveRunTeammateParticipant(participant);
            if (activeTeammate)
            {
                var settledCount = await db.Wakes.AsNoTracking().CountAsync(x =>
                    x.ConversationId == row.ConversationId
                    && x.ParticipantId == row.ParticipantId
                    && x.Reason == "message"
                    && x.Status == "done", ct);
                if (settledCount + 1 >= MaxTeammateRelayDepth)
                {
                    row.SourceMessageIdsJson = "[]";
                    row.Status = "done";
                    row.LastError = $"relay_depth_limit: capped at {MaxTeammateRelayDepth}";
                    row.UpdatedAt = now;
                    row.UpdatedAtUnixMs = nowMs;
                    await db.SaveChangesAsync(ct);
                    return;
                }
            }
            row.Status = "pending";
            var cooldown = activeTeammate ? ActiveRunTeammateWakeDebounce : WakeCooldown;
            row.AvailableAt = now.Add(cooldown);
            row.DueAtUnixMs = row.AvailableAt.ToUnixTimeMilliseconds();
            row.LastError = null;
            requeued = true;
        }
        row.UpdatedAt = now;
        row.UpdatedAtUnixMs = nowMs;
        await db.SaveChangesAsync(ct);
        if (requeued) NotifyWakeSignal();
    }

    private async Task RequeueClaimAsync(WakeClaim claim, string note, bool terminal, CancellationToken ct, DateTimeOffset? availableAt = null)
    {
        var now = DateTimeOffset.UtcNow;
        var nowMs = now.ToUnixTimeMilliseconds();
        if (terminal) ClearWakeInterpretationCache(claim.Id);
        await using var db = await factory.CreateDbContextAsync(ct);
        var row = await db.Wakes.SingleOrDefaultAsync(x => x.Id == claim.Id && x.Status == "running" && x.ClaimToken == claim.Token, ct);
        if (row is null) return;
        row.SourceMessageIdsJson = Serialize(Merge(Deserialize(row.SourceMessageIdsJson), Deserialize(row.ClaimedSourceMessageIdsJson)));
        row.ClaimedSourceMessageIdsJson = "[]";
        row.ClaimToken = null;
        row.ClaimedAtUnixMs = null;
        row.Status = terminal ? "failed" : "pending";
        if (!terminal)
        {
            row.AvailableAt = availableAt ?? now;
            row.DueAtUnixMs = row.AvailableAt.ToUnixTimeMilliseconds();
        }
        row.LastError = note;
        row.UpdatedAt = now;
        row.UpdatedAtUnixMs = nowMs;
        await db.SaveChangesAsync(ct);
        if (!terminal) NotifyWakeSignal();
    }

    private async Task FailWakeAsync(WakeClaim claim, Exception ex, CancellationToken ct)
    {
        var attempts = 0;
        await using (var db = await factory.CreateDbContextAsync(ct))
            attempts = await db.Wakes.AsNoTracking().Where(x => x.Id == claim.Id && x.Status == "running" && x.ClaimToken == claim.Token)
                .Select(x => x.Attempts).SingleOrDefaultAsync(ct);
        var terminal = attempts >= MaxWakeAttempts
            || (ex is TinaChatException chat && chat.StatusCode is 400 or 403 or 404 or 409);
        var detail = ex.Message.Length > 500 ? ex.Message[..500] : ex.Message;
        var retryAt = DateTimeOffset.UtcNow.Add(WakeRetryBackoff * Math.Max(1, attempts));
        await RequeueClaimAsync(claim, detail, terminal, ct, retryAt);
    }

    private async Task PruneSettledWakesAsync(CancellationToken ct)
    {
        var cutoff = DateTimeOffset.UtcNow - WakeRetention;
        var cutoffMs = cutoff.ToUnixTimeMilliseconds();
        await using var db = await factory.CreateDbContextAsync(ct);
        var settled = await db.Wakes.AsNoTracking()
            .Where(x => (x.Status == "done" || x.Status == "failed") && (x.UpdatedAtUnixMs == 0 || x.UpdatedAtUnixMs < cutoffMs))
            .OrderBy(x => x.Id)
            .Select(x => new { x.Id, x.UpdatedAt })
            .Take(500)
            .ToArrayAsync(ct);
        var doomed = settled.Where(x => x.UpdatedAt < cutoff).Select(x => x.Id).ToArray();
        if (doomed.Length > 0) await db.Wakes.Where(x => doomed.Contains(x.Id)).ExecuteDeleteAsync(ct);
    }

    private static Guid[] Merge(Guid[] left, Guid[] right) => left.Concat(right).Distinct().Order().ToArray();
    private static Guid[] Deserialize(string json) => JsonSerializer.Deserialize<Guid[]>(json, Json) ?? [];
    private static string Serialize(Guid[] ids) => JsonSerializer.Serialize(ids, Json);
}
