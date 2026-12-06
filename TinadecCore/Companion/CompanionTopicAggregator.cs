using Microsoft.EntityFrameworkCore;

namespace TinadecCore.Companion;

internal sealed record CompanionTopicParticipant(
    Guid CompanionId,
    string Name,
    string? Avatar);

internal sealed record CompanionTopicSummary(
    Guid TopicId,
    Guid ParentConversationId,
    Guid RootMessageId,
    string? TopicTitle,
    int ReplyCount,
    IReadOnlyList<CompanionTopicParticipant> ParticipantCompanions,
    string? LastReplyPreview,
    DateTimeOffset? LastReplyAt);

/// <summary>
/// Fixed-query aggregation for topic sub-conversations (reply count, participating companions,
/// latest reply preview/timestamp) and live <c>companion.topic_updated</c> SSE broadcasting.
/// </summary>
internal static class CompanionTopicAggregator
{
    private const int PreviewLength = 80;

    internal static async Task<Dictionary<Guid, CompanionTopicSummary>> LoadByRootMessagesAsync(
        CompanionDbContext db,
        Guid tenantId,
        Guid parentConversationId,
        IReadOnlyCollection<Guid> rootMessageIds,
        CancellationToken cancellationToken)
    {
        if (rootMessageIds.Count == 0) return [];

        var topics = await db.Conversations.AsNoTracking()
            .Where(x => x.TenantId == tenantId
                && x.Kind == "topic"
                && x.ParentConversationId == parentConversationId
                && x.RootMessageId != null
                && rootMessageIds.Contains(x.RootMessageId.Value))
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        if (topics.Count == 0) return [];

        var byTopicId = await BuildSummariesAsync(db, tenantId, topics, cancellationToken).ConfigureAwait(false);
        var result = new Dictionary<Guid, CompanionTopicSummary>(topics.Count);
        foreach (var topic in topics)
        {
            if (topic.RootMessageId is { } rootId && byTopicId.TryGetValue(topic.Id, out var summary))
                result[rootId] = summary;
        }
        return result;
    }

    internal static async Task<Dictionary<Guid, CompanionTopicSummary>> LoadByTopicConversationsAsync(
        CompanionDbContext db,
        Guid tenantId,
        IReadOnlyList<CompanionConversationRecord> topics,
        CancellationToken cancellationToken)
    {
        var validTopics = topics
            .Where(x => x.Kind == "topic" && x.ParentConversationId.HasValue && x.RootMessageId.HasValue)
            .ToList();
        if (validTopics.Count == 0) return [];
        return await BuildSummariesAsync(db, tenantId, validTopics, cancellationToken).ConfigureAwait(false);
    }

    internal static async Task<CompanionTopicSummary?> LoadSingleAsync(
        CompanionDbContext db,
        Guid tenantId,
        CompanionConversationRecord topic,
        CancellationToken cancellationToken)
    {
        if (topic.Kind != "topic" || topic.ParentConversationId is null || topic.RootMessageId is null)
            return null;
        var map = await BuildSummariesAsync(db, tenantId, [topic], cancellationToken).ConfigureAwait(false);
        return map.GetValueOrDefault(topic.Id);
    }

    internal static async Task<Dictionary<Guid, string?>> LoadTopicTitlesAsync(
        CompanionDbContext db,
        Guid tenantId,
        IEnumerable<Guid?> topicIds,
        CancellationToken cancellationToken)
    {
        var ids = topicIds.Where(x => x.HasValue).Select(x => x!.Value).Distinct().ToList();
        if (ids.Count == 0) return [];
        return await db.Conversations.AsNoTracking()
            .Where(x => x.TenantId == tenantId && ids.Contains(x.Id))
            .Select(x => new { x.Id, x.Title })
            .ToDictionaryAsync(x => x.Id, x => x.Title, cancellationToken).ConfigureAwait(false);
    }

    internal static void PublishUpdated(
        ICompanionStreamBroker? broker,
        Guid tenantId,
        CompanionTopicSummary summary,
        Guid? mirroredMessageId = null)
    {
        broker?.PublishTopicUpdated(
            tenantId,
            summary.ParentConversationId,
            summary.RootMessageId,
            summary.TopicId,
            summary.TopicTitle,
            summary.ReplyCount,
            summary.ParticipantCompanions.Select(CompanionContracts.TopicParticipantJson).ToList(),
            summary.LastReplyPreview,
            summary.LastReplyAt,
            mirroredMessageId);
    }

    private static async Task<Dictionary<Guid, CompanionTopicSummary>> BuildSummariesAsync(
        CompanionDbContext db,
        Guid tenantId,
        IReadOnlyList<CompanionConversationRecord> topics,
        CancellationToken cancellationToken)
    {
        var topicIds = topics.Select(x => x.Id).Distinct().ToList();
        var messageRows = await db.Messages.AsNoTracking()
            .Where(x => x.TenantId == tenantId && topicIds.Contains(x.ConversationId))
            .OrderBy(x => x.Seq)
            .Select(x => new
            {
                x.ConversationId,
                x.Seq,
                x.AuthorKind,
                x.AuthorCompanionId,
                x.Body,
                x.CreatedAt
            })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var companionIds = messageRows
            .Where(x => x.AuthorKind == "companion" && x.AuthorCompanionId.HasValue)
            .Select(x => x.AuthorCompanionId!.Value)
            .Distinct()
            .ToList();

        var companionsById = companionIds.Count == 0
            ? []
            : await db.Companions.AsNoTracking()
                .Where(x => x.TenantId == tenantId && companionIds.Contains(x.Id))
                .Select(x => new { x.Id, x.Name, x.AvatarKey })
                .ToDictionaryAsync(x => x.Id, x => (x.Name, x.AvatarKey), cancellationToken).ConfigureAwait(false);

        var messagesByTopic = messageRows
            .GroupBy(x => x.ConversationId)
            .ToDictionary(group => group.Key, group => group.ToList());

        var result = new Dictionary<Guid, CompanionTopicSummary>(topics.Count);
        foreach (var topic in topics)
        {
            if (topic.ParentConversationId is not { } parentId || topic.RootMessageId is not { } rootId)
                continue;

            var rows = messagesByTopic.GetValueOrDefault(topic.Id) ?? [];
            var visibleReplies = rows.Where(x => !string.Equals(x.AuthorKind, "system", StringComparison.OrdinalIgnoreCase)).ToList();
            var replyCount = visibleReplies.Count;

            var seenCompanions = new HashSet<Guid>();
            var participants = new List<CompanionTopicParticipant>();
            foreach (var msg in rows)
            {
                if (msg.AuthorKind != "companion" || msg.AuthorCompanionId is not { } cid) continue;
                if (!seenCompanions.Add(cid)) continue;
                var info = companionsById.TryGetValue(cid, out var found)
                    ? found
                    : ("伙伴", (string?)null);
                participants.Add(new CompanionTopicParticipant(cid, info.Item1, info.Item2));
            }

            var latest = visibleReplies.Count > 0 ? visibleReplies[^1] : (rows.Count > 0 ? rows[^1] : null);
            result[topic.Id] = new CompanionTopicSummary(
                TopicId: topic.Id,
                ParentConversationId: parentId,
                RootMessageId: rootId,
                TopicTitle: topic.Title,
                ReplyCount: replyCount,
                ParticipantCompanions: participants,
                LastReplyPreview: latest is null ? null : Preview(latest.Body, PreviewLength),
                LastReplyAt: latest?.CreatedAt);
        }

        return result;
    }

    private static string Preview(string body, int max)
    {
        var oneLine = body.Replace('\r', ' ').Replace('\n', ' ').Trim();
        return oneLine.Length <= max ? oneLine : oneLine[..max] + "…";
    }
}
