using System.Data;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Persistence;

namespace TinadecCore.TinaChat;

public sealed partial class TinaChatService
{
    public Task<TinaChatMessageDto> SendAsync(Guid conversationId, TinaChatSendMessageRequest request, CancellationToken ct = default) =>
        WriteAsync((db, scope) => SendAsync(scope, db, conversationId, request, ct), ct);

    /// <summary>Overload for a caller that already carries a verified scope (tool turns, wake turns).</summary>
    private Task<TinaChatMessageDto> SendAsync(TenantContext scope, Guid conversationId, TinaChatSendMessageRequest request, CancellationToken ct) =>
        WriteAsync(scope, (db, _) => SendAsync(scope, db, conversationId, request, ct), ct);

    private async Task<TinaChatMessageDto> SendAsync(TenantContext scope, TinaChatDbContext db, Guid conversationId, TinaChatSendMessageRequest request, CancellationToken ct)
    {
        var (actor, conversation, _) = await AccessAsync(db, scope, conversationId, request.ActorId, ct);
        Required(request.Content, "content", 65536);
        var rawClientId = Required(request.ClientMessageId, "client_message_id", 128);
        var key = "message:" + Hash(rawClientId);
        var sources = Ids(request.SourceMessageIds ?? [], "source_message_ids")
            .Concat(request.ReplyToMessageId is { } reply ? new[] { reply } : []).Distinct().Order().ToArray();
        var audience = request.AudienceParticipantIds is null ? null : Ids(request.AudienceParticipantIds, "audience_participant_ids");
        var explicitMentions = request.MentionParticipantIds is null ? null : Ids(request.MentionParticipantIds, "mention_participant_ids");
        var externalMessageId = Optional(request.ExternalMessageId, "external_message_id", 256);
        var externalProvider = Optional(request.ExternalProvider, "external_provider", 64);
        var externalChannelKey = Optional(request.ExternalChannelKey, "external_channel_key", 256);
        if (request.Sensitivity is not ("normal" or "confidential")) throw Invalid("Sensitivity must be normal or confidential.");
        var hash = explicitMentions is null && externalMessageId is null && externalProvider is null && externalChannelKey is null
            ? Hash(new { request.Content, sources, audience, request.ReplyToMessageId, request.Sensitivity, request.AllowDerivedSharing })
            : Hash(new { request.Content, sources, audience, request.ReplyToMessageId, request.Sensitivity, request.AllowDerivedSharing, explicitMentions, externalMessageId, externalProvider, externalChannelKey });
        var existing = await db.Messages.AsNoTracking().SingleOrDefaultAsync(x => x.ConversationId == conversationId && x.SenderId == actor.Id && x.ClientMessageId == key, ct);
        if (existing is not null)
        {
            SameHash(existing.RequestHash, hash);
            if (!await CanReadAsync(db, conversation, actor, existing, ct)) throw Missing();
            return await ToMessageAsync(db, conversation, actor, existing, ct);
        }
        var sourceMessages = await SourcesAsync(db, conversation, actor, sources, ct);
        var recipients = await RecipientsAsync(db, scope, conversation, actor, audience, sourceMessages, derived: false, ct);
        var sensitivity = sourceMessages.Any(x => x.Sensitivity == "confidential") ? "confidential" : request.Sensitivity;
        if (sensitivity == "confidential" && recipients.Any(x => x.WorkspaceId != actor.WorkspaceId))
            throw Forbidden("Confidential content cannot cross workspace boundaries.");
        var row = await AppendMessageAsync(db, conversation, actor, request.Content, key, hash, "message", sensitivity,
            request.AllowDerivedSharing, request.ReplyToMessageId, sources, recipients, ct,
            rawClientMessageId: rawClientId, explicitMentionIds: explicitMentions,
            externalMessageId: externalMessageId, externalProvider: externalProvider, externalChannelKey: externalChannelKey);
        return await ToMessageAsync(db, conversation, actor, row, ct, sources);
    }

    public async Task<TinaChatMessagePage> ReadMessagesAsync(Guid conversationId, Guid actorId, long afterSequence = 0, int limit = 50, CancellationToken ct = default)
    {
        ValidatePage(afterSequence, limit);
        var scope = await ScopeAsync(ct);
        await using var db = await factory.CreateDbContextAsync(ct);
        var (actor, conversation, member) = await AccessReadOnlyAsync(db, scope, conversationId, actorId, ct);
        var rows = await (from message in db.Messages.AsNoTracking()
                          join audience in db.Audiences.AsNoTracking() on message.Id equals audience.MessageId
                          where message.ConversationId == conversationId && message.Sequence > afterSequence
                              && message.Sequence > member.JoinedAfterSequence
                              && audience.ParticipantId == actorId && audience.CanReadOriginal
                          orderby message.Sequence
                          select message).Take(limit * 4).ToArrayAsync(ct);
        if (rows.Length == 0) return new TinaChatMessagePage([], afterSequence);

        var readCache = await BuildReadCacheAsync(db, conversation, actor, rows, member, ct);
        var result = new List<TinaChatMessageDto>(Math.Min(limit, rows.Length));
        var cursor = afterSequence;
        foreach (var row in rows)
        {
            cursor = row.Sequence;
            if (await CanReadAsync(db, conversation, actor, row, ct, cache: readCache))
                result.Add(await ToMessageAsync(db, conversation, actor, row, ct, cache: readCache));
            if (result.Count == limit) break;
        }
        return new TinaChatMessagePage(result.ToArray(), cursor);
    }

    public async Task<TinaChatInboxPage> ReadInboxAsync(Guid actorId, long afterSequence = 0, int limit = 50, CancellationToken ct = default)
        => await ReadInboxAsync(await ScopeAsync(ct), actorId, afterSequence, limit, ct);

    private async Task<TinaChatInboxPage> ReadInboxAsync(TenantContext scope, Guid actorId, long afterSequence, int limit, CancellationToken ct)
    {
        ValidatePage(afterSequence, limit);
        await using var db = await factory.CreateDbContextAsync(ct);
        var actor = await OwnedReadOnlyAsync(db, scope, actorId, ct);
        var rows = await (from audience in db.Audiences.AsNoTracking()
                          join message in db.Messages.AsNoTracking() on audience.MessageId equals message.Id
                          where audience.ParticipantId == actorId && audience.CanReadOriginal
                              && audience.Id > afterSequence && message.TenantId == scope.TenantId
                          orderby audience.Id
                          select new { Audience = audience, Message = message }).Take(limit * 4).ToArrayAsync(ct);
        if (rows.Length == 0) return new TinaChatInboxPage([], afterSequence);

        var conversationIds = rows.Select(r => r.Message.ConversationId).Distinct().ToArray();
        var conversations = await db.Conversations.AsNoTracking()
            .Where(x => conversationIds.Contains(x.Id) && x.TenantId == scope.TenantId)
            .ToDictionaryAsync(x => x.Id, ct);
        var memberships = await db.Members.AsNoTracking()
            .Where(x => conversationIds.Contains(x.ConversationId) && x.ParticipantId == actorId)
            .ToDictionaryAsync(x => x.ConversationId, ct);

        // Preload provenance messages across all fetched inbox items so CanReadAsync/ToMessageAsync never N+1.
        var allMessages = await PreloadProvenanceMessagesAsync(db, scope.TenantId, rows.Select(r => r.Message).ToArray(), ct);
        var allMessageIds = allMessages.Keys.ToArray();
        var audienceMap = (await db.Audiences.AsNoTracking()
            .Where(x => allMessageIds.Contains(x.MessageId) && x.ParticipantId == actorId)
            .ToArrayAsync(ct))
            .ToDictionary(x => (x.MessageId, x.ParticipantId));
        var senderIds = allMessages.Values.Select(m => m.SenderId).Distinct().ToArray();
        var senders = await db.Participants.AsNoTracking()
            .Where(x => x.TenantId == scope.TenantId && senderIds.Contains(x.Id))
            .ToDictionaryAsync(x => x.Id, ct);
        var workspaceIds = conversations.Values.Select(c => c.WorkspaceId)
            .Concat(senders.Values.Select(s => s.WorkspaceId))
            .Append(actor.WorkspaceId).Distinct().ToArray();
        var policies = workspaceIds.Length <= 1
            ? new Dictionary<Guid, ChatWorkspacePolicy>()
            : await LoadPoliciesAsync(db, scope.TenantId, workspaceIds, ct);
        var isMember = await identity.IsWorkspaceMemberAsync(actor.TenantId, actor.WorkspaceId, actor.OwnerPrincipalId, ct);
        var workspaceMembershipCache = new Dictionary<(Guid, Guid, Guid), bool>
        {
            [(actor.TenantId, actor.WorkspaceId, actor.OwnerPrincipalId)] = isMember
        };

        var result = new List<TinaChatInboxItem>(Math.Min(limit, rows.Length));
        var cursor = afterSequence;
        foreach (var row in rows)
        {
            cursor = row.Audience.Id;
            if (!conversations.TryGetValue(row.Message.ConversationId, out var conversation)) continue;
            memberships.TryGetValue(conversation.Id, out var membership);
            var cache = new ReadAuthCache(membership, allMessages, audienceMap, senders, policies, workspaceMembershipCache);
            if (await CanReadAsync(db, conversation, actor, row.Message, ct, cache: cache))
                result.Add(new TinaChatInboxItem(await ToMessageAsync(db, conversation, actor, row.Message, ct, cache: cache), row.Audience.Acknowledged));
            if (result.Count == limit) break;
        }
        return new TinaChatInboxPage(result.ToArray(), cursor);
    }

    public async Task AcknowledgeAsync(Guid actorId, Guid messageId, CancellationToken ct = default) => await WriteAsync(async (db, scope) =>
    {
        var actor = await OwnedReadOnlyAsync(db, scope, actorId, ct);
        var message = await db.Messages.AsNoTracking().SingleOrDefaultAsync(x => x.Id == messageId && x.TenantId == scope.TenantId, ct) ?? throw Missing();
        var conversation = await db.Conversations.AsNoTracking().SingleAsync(x => x.Id == message.ConversationId, ct);
        if (!await CanReadAsync(db, conversation, actor, message, ct)) throw Missing();
        var audience = await db.Audiences.SingleAsync(x => x.MessageId == messageId && x.ParticipantId == actorId, ct);
        audience.Acknowledged = true;
        return true;
    }, ct, IsolationLevel.ReadCommitted);

    private async Task<ChatMessage[]> SourcesAsync(TinaChatDbContext db, ChatConversation conversation, ChatParticipant actor, Guid[] sourceIds, CancellationToken ct)
    {
        if (sourceIds.Length == 0) return [];
        var loaded = await db.Messages.AsNoTracking()
            .Where(x => sourceIds.Contains(x.Id) && x.ConversationId == conversation.Id && x.TenantId == conversation.TenantId)
            .ToDictionaryAsync(x => x.Id, ct);
        if (loaded.Count != sourceIds.Length) throw Missing();
        var ordered = sourceIds.Select(id => loaded[id]).ToArray();
        var cache = await BuildReadCacheAsync(db, conversation, actor, ordered, membership: null, ct);
        foreach (var source in ordered)
        {
            if (!await CanReadAsync(db, conversation, actor, source, ct, cache: cache))
                throw Forbidden("A source message is not readable by the acting participant.");
        }
        return ordered;
    }

    private async Task<ChatParticipant[]> RecipientsAsync(TinaChatDbContext db, TenantContext scope, ChatConversation conversation,
        ChatParticipant actor, Guid[]? requestedIds, ChatMessage[] sources, bool derived, CancellationToken ct)
    {
        var ids = requestedIds?.Append(actor.Id).Distinct().ToArray()
            ?? await db.Members.AsNoTracking().Where(x => x.ConversationId == conversation.Id && x.Status == "active")
                .Select(x => x.ParticipantId).ToArrayAsync(ct);
        if (ids.Length > MaxMembers) throw Invalid("Too many audience members.");
        if (ids.Length == 0) throw Forbidden("The sender must remain an authorized audience member.");

        var participants = await db.Participants.AsNoTracking()
            .Where(x => x.TenantId == scope.TenantId && ids.Contains(x.Id))
            .ToDictionaryAsync(x => x.Id, ct);
        var activeMembers = await db.Members.AsNoTracking()
            .Where(x => x.ConversationId == conversation.Id && ids.Contains(x.ParticipantId) && x.Status == "active")
            .ToDictionaryAsync(x => x.ParticipantId, ct);

        Dictionary<Guid, ChatMessage>? allSourceMessages = null;
        Dictionary<(Guid MessageId, Guid ParticipantId), ChatAudience>? sourceAudiences = null;
        Dictionary<Guid, ChatParticipant>? sourceSenders = null;
        var extraWorkspaceIds = new List<Guid>();
        if (sources.Length > 0)
        {
            allSourceMessages = await PreloadProvenanceMessagesAsync(db, scope.TenantId, sources, ct, conversation.Id);
            var allSourceIds = allSourceMessages.Keys.ToArray();
            var audRows = await db.Audiences.AsNoTracking()
                .Where(x => allSourceIds.Contains(x.MessageId) && ids.Contains(x.ParticipantId))
                .ToArrayAsync(ct);
            sourceAudiences = audRows.ToDictionary(x => (x.MessageId, x.ParticipantId));
            var senderIds = allSourceMessages.Values.Select(s => s.SenderId).Distinct().ToArray();
            sourceSenders = await db.Participants.AsNoTracking()
                .Where(x => x.TenantId == scope.TenantId && senderIds.Contains(x.Id))
                .ToDictionaryAsync(x => x.Id, ct);
            extraWorkspaceIds.AddRange(sourceSenders.Values.Select(s => s.WorkspaceId));
        }

        var workspaceIds = participants.Values.Select(p => p.WorkspaceId)
            .Concat(extraWorkspaceIds)
            .Append(actor.WorkspaceId).Append(conversation.WorkspaceId).Distinct().ToArray();
        var policies = workspaceIds.Length <= 1
            ? new Dictionary<Guid, ChatWorkspacePolicy>()
            : await LoadPoliciesAsync(db, scope.TenantId, workspaceIds, ct);

        var workspaceMembershipCache = new Dictionary<(Guid, Guid, Guid), bool>();
        var recipients = new List<ChatParticipant>(ids.Length);
        foreach (var id in ids)
        {
            if (!participants.TryGetValue(id, out var recipient)) throw Missing();
            activeMembers.TryGetValue(id, out var member);
            var wsKey = (scope.TenantId, recipient.WorkspaceId, recipient.OwnerPrincipalId);
            if (!workspaceMembershipCache.TryGetValue(wsKey, out var wsMember))
            {
                wsMember = await identity.IsWorkspaceMemberAsync(scope.TenantId, recipient.WorkspaceId, recipient.OwnerPrincipalId, ct);
                workspaceMembershipCache[wsKey] = wsMember;
            }
            var permitted = member is not null && recipient.Status == "active"
                && wsMember
                && CanCommunicate(conversation, actor.WorkspaceId, recipient.WorkspaceId, policies);
            if (permitted && sources.Length > 0)
            {
                var cache = new ReadAuthCache(member, allSourceMessages!, sourceAudiences!, sourceSenders!, policies, workspaceMembershipCache);
                foreach (var source in sources)
                    if (!await CanReadAsync(db, conversation, recipient, source, ct, derived, cache: cache)) { permitted = false; break; }
            }
            if (permitted) recipients.Add(recipient);
            else if (requestedIds is not null) throw Forbidden("The selected audience is not permitted to receive this content or its sources.");
        }
        if (!recipients.Any(x => x.Id == actor.Id)) throw Forbidden("The sender must remain an authorized audience member.");
        return recipients.ToArray();
    }

    private async Task<ChatMessage> AppendMessageAsync(TinaChatDbContext db, ChatConversation conversation, ChatParticipant actor,
        string body, string key, string requestHash, string kind, string sensitivity, bool allowDerivedSharing,
        Guid? replyTo, Guid[] sources, ChatParticipant[] recipients, CancellationToken ct,
        string? rawClientMessageId = null, Guid[]? explicitMentionIds = null, string? externalMessageId = null,
        string? externalProvider = null, string? externalChannelKey = null)
    {
        await using var stream = new MemoryStream(Encoding.UTF8.GetBytes(body));
        var stored = await content.PutAsync(new ContentWriteRequest(conversation.TenantId, conversation.WorkspaceId, "tina-chat-message", "text/plain; charset=utf-8", stream), ct);
        conversation.LastSequence++;
        conversation.Revision++;
        var row = new ChatMessage
        {
            Id = Guid.NewGuid(), TenantId = conversation.TenantId, ConversationId = conversation.Id,
            SenderId = actor.Id, SenderKind = actor.Kind, Sequence = conversation.LastSequence,
            Kind = kind, ClientMessageId = key, RequestHash = requestHash,
            ContentReference = stored.Value, ContentHash = stored.Sha256, ContentLength = stored.Length,
            Sensitivity = sensitivity, AllowDerivedSharing = allowDerivedSharing, ReplyToMessageId = replyTo,
            SourceMessageIdsJson = JsonSerializer.Serialize(sources, Json), CreatedAt = DateTimeOffset.UtcNow,
            ExternalMessageId = externalMessageId, ExternalProvider = externalProvider, ExternalChannelKey = externalChannelKey
        };
        db.Messages.Add(row);
        var audienceRows = new List<ChatAudience>(recipients.Length);
        foreach (var recipient in recipients)
        {
            var original = actor.Kind != "human" || recipient.ReceiveHumanMessages || recipient.Id == actor.Id;
            var audience = new ChatAudience
            {
                MessageId = row.Id, ParticipantId = recipient.Id, CanReadOriginal = original,
                CanReceiveDerived = allowDerivedSharing, Acknowledged = recipient.Id == actor.Id
            };
            audienceRows.Add(audience);
            db.Audiences.Add(audience);
        }
        await EnqueueWakesAsync(db, conversation, actor, row, recipients, audienceRows, ct,
            rawClientMessageId: rawClientMessageId, messageBody: body, explicitMentionIds: explicitMentionIds);
        return row;
    }

    private sealed class ReadAuthCache(
        ChatMember? membership,
        Dictionary<Guid, ChatMessage> messages,
        Dictionary<(Guid MessageId, Guid ParticipantId), ChatAudience> audiences,
        Dictionary<Guid, ChatParticipant> senders,
        Dictionary<Guid, ChatWorkspacePolicy> policies,
        Dictionary<(Guid TenantId, Guid WorkspaceId, Guid PrincipalId), bool> workspaceMemberships,
        bool provenanceComplete = true)
    {
        public ChatMember? Membership { get; } = membership;
        public Dictionary<Guid, ChatMessage> Messages { get; } = messages;
        public Dictionary<(Guid MessageId, Guid ParticipantId), ChatAudience> Audiences { get; } = audiences;
        public Dictionary<Guid, ChatParticipant> Senders { get; } = senders;
        public Dictionary<Guid, ChatWorkspacePolicy> Policies { get; } = policies;
        public Dictionary<(Guid TenantId, Guid WorkspaceId, Guid PrincipalId), bool> WorkspaceMemberships { get; } = workspaceMemberships;
        public bool ProvenanceComplete { get; } = provenanceComplete;
    }

    /// <summary>
    /// Breadth-first batch preload of transitive provenance messages (<c>SourceMessageIdsJson</c>)
    /// up to the 256-node provenance ceiling, eliminating N+1 queries inside <see cref="CanReadAsync"/>
    /// and <see cref="ToMessageAsync"/>.
    /// </summary>
    private static async Task<Dictionary<Guid, ChatMessage>> PreloadProvenanceMessagesAsync(
        TinaChatDbContext db,
        Guid tenantId,
        IReadOnlyList<ChatMessage> seeds,
        CancellationToken ct,
        Guid? conversationId = null)
    {
        var loaded = new Dictionary<Guid, ChatMessage>(seeds.Count);
        var frontier = new HashSet<Guid>();
        foreach (var msg in seeds)
        {
            loaded[msg.Id] = msg;
        }
        foreach (var msg in seeds)
        {
            foreach (var srcId in Deserialize(msg.SourceMessageIdsJson))
            {
                if (!loaded.ContainsKey(srcId)) frontier.Add(srcId);
            }
        }

        const int maxProvenanceNodes = 256;
        while (frontier.Count > 0 && loaded.Count < maxProvenanceNodes)
        {
            var batchIds = frontier.Take(maxProvenanceNodes - loaded.Count).ToArray();
            frontier.Clear();
            var query = db.Messages.AsNoTracking().Where(x => batchIds.Contains(x.Id) && x.TenantId == tenantId);
            if (conversationId.HasValue) query = query.Where(x => x.ConversationId == conversationId.Value);
            var batch = await query.ToArrayAsync(ct);
            if (batch.Length == 0) break;
            foreach (var msg in batch)
            {
                loaded[msg.Id] = msg;
            }
            foreach (var msg in batch)
            {
                foreach (var srcId in Deserialize(msg.SourceMessageIdsJson))
                {
                    if (!loaded.ContainsKey(srcId)) frontier.Add(srcId);
                }
            }
        }
        return loaded;
    }

    private async Task<ReadAuthCache> BuildReadCacheAsync(
        TinaChatDbContext db,
        ChatConversation conversation,
        ChatParticipant actor,
        ChatMessage[] rows,
        ChatMember? membership,
        CancellationToken ct)
    {
        membership ??= await db.Members.AsNoTracking()
            .SingleOrDefaultAsync(x => x.ConversationId == conversation.Id && x.ParticipantId == actor.Id, ct);
        var allMessages = await PreloadProvenanceMessagesAsync(db, actor.TenantId, rows, ct, conversation.Id);
        var allMessageIds = allMessages.Keys.ToArray();
        var audienceRows = await db.Audiences.AsNoTracking()
            .Where(x => allMessageIds.Contains(x.MessageId) && x.ParticipantId == actor.Id)
            .ToArrayAsync(ct);
        var audiences = audienceRows.ToDictionary(x => (x.MessageId, x.ParticipantId));
        var senderIds = allMessages.Values.Select(r => r.SenderId).Distinct().ToArray();
        var senders = await db.Participants.AsNoTracking()
            .Where(x => x.TenantId == actor.TenantId && senderIds.Contains(x.Id))
            .ToDictionaryAsync(x => x.Id, ct);
        var workspaceIds = senders.Values.Select(s => s.WorkspaceId)
            .Append(actor.WorkspaceId).Append(conversation.WorkspaceId).Distinct().ToArray();
        var policies = workspaceIds.Length <= 1
            ? new Dictionary<Guid, ChatWorkspacePolicy>()
            : await LoadPoliciesAsync(db, actor.TenantId, workspaceIds, ct);
        var wsMember = await identity.IsWorkspaceMemberAsync(actor.TenantId, actor.WorkspaceId, actor.OwnerPrincipalId, ct);
        var wsCache = new Dictionary<(Guid, Guid, Guid), bool>
        {
            [(actor.TenantId, actor.WorkspaceId, actor.OwnerPrincipalId)] = wsMember
        };
        return new ReadAuthCache(membership, allMessages, audiences, senders, policies, wsCache);
    }

    private async Task<bool> CanReadAsync(TinaChatDbContext db, ChatConversation conversation, ChatParticipant actor, ChatMessage message,
        CancellationToken ct, bool allowDerived = false, Dictionary<(Guid, bool), bool>? evaluated = null, ReadAuthCache? cache = null)
    {
        evaluated ??= [];
        var key = (message.Id, allowDerived);
        if (evaluated.TryGetValue(key, out var known)) return known;
        // Fail closed on a damaged/cyclic or excessively deep provenance graph.
        if (evaluated.Count >= 256) return false;
        evaluated[key] = false;
        if (actor.Status != "active" || message.TenantId != actor.TenantId || message.ConversationId != conversation.Id) return false;
        var membership = cache is not null && cache.Membership?.ConversationId == conversation.Id && cache.Membership.ParticipantId == actor.Id
            ? cache.Membership
            : await db.Members.AsNoTracking().SingleOrDefaultAsync(x => x.ConversationId == conversation.Id && x.ParticipantId == actor.Id, ct);
        if (membership?.Status != "active" || message.Sequence <= membership.JoinedAfterSequence) return false;

        var wsKey = (actor.TenantId, actor.WorkspaceId, actor.OwnerPrincipalId);
        bool wsMember;
        if (cache is not null && cache.WorkspaceMemberships.TryGetValue(wsKey, out var cachedWs))
        {
            wsMember = cachedWs;
        }
        else
        {
            wsMember = await identity.IsWorkspaceMemberAsync(actor.TenantId, actor.WorkspaceId, actor.OwnerPrincipalId, ct);
            if (cache is not null) cache.WorkspaceMemberships[wsKey] = wsMember;
        }
        if (!wsMember) return false;

        ChatAudience? audience;
        if (cache is not null && cache.Audiences.TryGetValue((message.Id, actor.Id), out var cachedAud))
        {
            audience = cachedAud;
        }
        else if (cache is not null && cache.ProvenanceComplete && cache.Messages.ContainsKey(message.Id))
        {
            audience = null;
        }
        else
        {
            audience = await db.Audiences.AsNoTracking().SingleOrDefaultAsync(x => x.MessageId == message.Id && x.ParticipantId == actor.Id, ct);
            if (cache is not null && audience is not null) cache.Audiences[(message.Id, actor.Id)] = audience;
        }
        if (audience is null) return false;
        var original = audience.CanReadOriginal && (message.SenderKind != "human" || actor.ReceiveHumanMessages || message.SenderId == actor.Id);
        if (!original && !(allowDerived && message.AllowDerivedSharing && audience.CanReceiveDerived)) return false;

        ChatParticipant sender;
        if (cache is not null && cache.Senders.TryGetValue(message.SenderId, out var cachedSender))
        {
            sender = cachedSender;
        }
        else
        {
            sender = await ParticipantReadOnlyAsync(db, actor.TenantId, message.SenderId, ct);
            if (cache is not null) cache.Senders[message.SenderId] = sender;
        }

        var canCommunicate = cache is not null
            && (conversation.WorkspaceId == sender.WorkspaceId && sender.WorkspaceId == actor.WorkspaceId
                || cache.Policies.ContainsKey(conversation.WorkspaceId))
            ? CanCommunicate(conversation, sender.WorkspaceId, actor.WorkspaceId, cache.Policies)
            : await CanCommunicateAsync(db, conversation, sender.WorkspaceId, actor.WorkspaceId, ct);
        if (!canCommunicate) return false;
        if (message.Sensitivity == "confidential" && sender.WorkspaceId != actor.WorkspaceId) return false;

        var sourceIds = Deserialize(message.SourceMessageIdsJson);
        if (sourceIds.Length > 0)
        {
            Dictionary<Guid, ChatMessage>? fallbackSources = null;
            if (cache is null || !cache.ProvenanceComplete)
            {
                var missingIds = cache is null ? sourceIds : sourceIds.Where(id => !cache.Messages.ContainsKey(id)).ToArray();
                if (missingIds.Length > 0)
                {
                    fallbackSources = await db.Messages.AsNoTracking()
                        .Where(x => missingIds.Contains(x.Id) && x.ConversationId == conversation.Id && x.TenantId == actor.TenantId)
                        .ToDictionaryAsync(x => x.Id, ct);
                }
            }
            foreach (var sourceId in sourceIds)
            {
                ChatMessage? source = null;
                if (cache is not null && cache.Messages.TryGetValue(sourceId, out var cachedMsg)
                    && cachedMsg.ConversationId == conversation.Id && cachedMsg.TenantId == actor.TenantId)
                {
                    source = cachedMsg;
                }
                else if (fallbackSources is not null && fallbackSources.TryGetValue(sourceId, out var loadedMsg))
                {
                    source = loadedMsg;
                }
                if (source is null || !await CanReadAsync(db, conversation, actor, source, ct,
                    message.Kind == "intent_brief" || allowDerived, evaluated, cache))
                    return false;
            }
        }
        evaluated[key] = true;
        return true;
    }

    private async Task<string> ReadBodyAsync(ChatMessage row, CancellationToken ct)
    {
        await using var stream = await content.OpenReadAsync(new ContentReference(row.ContentReference, row.ContentHash, row.ContentLength, "text/plain; charset=utf-8"), ct);
        using var reader = new StreamReader(stream);
        return await reader.ReadToEndAsync(ct);
    }

    private async Task<TinaChatMessageDto> ToMessageAsync(TinaChatDbContext db, ChatConversation conversation, ChatParticipant actor,
        ChatMessage row, CancellationToken ct, Guid[]? alreadyAuthorizedSources = null, ReadAuthCache? cache = null)
    {
        var visibleSources = alreadyAuthorizedSources?.ToList() ?? [];
        if (alreadyAuthorizedSources is null)
        {
            var sourceIds = Deserialize(row.SourceMessageIdsJson);
            if (sourceIds.Length > 0)
            {
                Dictionary<Guid, ChatMessage>? fallbackSources = null;
                if (cache is null || !cache.ProvenanceComplete)
                {
                    var missingIds = cache is null ? sourceIds : sourceIds.Where(id => !cache.Messages.ContainsKey(id)).ToArray();
                    if (missingIds.Length > 0)
                    {
                        fallbackSources = await db.Messages.AsNoTracking()
                            .Where(x => missingIds.Contains(x.Id) && x.ConversationId == conversation.Id)
                            .ToDictionaryAsync(x => x.Id, ct);
                    }
                }
                foreach (var sourceId in sourceIds)
                {
                    ChatMessage? source = null;
                    if (cache is not null && cache.Messages.TryGetValue(sourceId, out var cachedMsg)
                        && cachedMsg.ConversationId == conversation.Id)
                    {
                        source = cachedMsg;
                    }
                    else if (fallbackSources is not null && fallbackSources.TryGetValue(sourceId, out var loadedMsg))
                    {
                        source = loadedMsg;
                    }
                    if (source is not null && await CanReadAsync(db, conversation, actor, source, ct, cache: cache))
                        visibleSources.Add(sourceId);
                }
            }
        }
        return new TinaChatMessageDto(row.Id, row.ConversationId, row.SenderId, row.SenderKind, row.Sequence, row.Kind,
            await ReadBodyAsync(row, ct), row.Sensitivity, row.AllowDerivedSharing,
            row.ReplyToMessageId is { } reply && visibleSources.Contains(reply) ? reply : null,
            visibleSources.ToArray(), row.CreatedAt, row.ExternalMessageId, row.ExternalProvider, row.ExternalChannelKey);
    }

    private static void ValidatePage(long cursor, int limit)
    {
        if (cursor < 0 || limit is < 1 or > 100) throw Invalid("Cursor must be nonnegative and limit must be between 1 and 100.");
    }
}
