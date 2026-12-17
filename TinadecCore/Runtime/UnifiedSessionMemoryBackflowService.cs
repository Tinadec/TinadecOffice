using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Runtime;

/// <summary>
/// Composition-root decorator over <see cref="ICompanionSessionBackflow"/> implementing
/// <c>Session ↔ Companion</c> unified memory fusion (01-architecture-and-boundaries §二):
/// <list type="bullet">
///   <item>Tracks optional <c>actor_companion_id</c> bindings on work sessions (including Denv dispatches).</item>
///   <item>Persists run completion summaries and distilled learnings into unified memory (<see cref="IContextMemoryService"/>)
///         AND into shared companion memory (<see cref="CompanionDbContext.Memories"/>) so both pure Codex mode
///         and Grok companion mode share one living memory graph without circular module references.</item>
/// </list>
/// </summary>
public sealed class UnifiedSessionMemoryBackflowService : ICompanionSessionBackflow
{
    private const int MaxDedupEntries = 2048;

    private readonly ICompanionSessionBackflow _inner;
    private readonly IContextMemoryService? _contextMemory;
    private readonly IDbContextFactory<CompanionDbContext>? _companionDbFactory;
    private readonly ILogger<UnifiedSessionMemoryBackflowService>? _logger;

    private readonly ConcurrentDictionary<Guid, Guid> _sessionActorCompanions = new();
    private readonly ConcurrentDictionary<string, DateTimeOffset> _persistedRunKeys = new(StringComparer.Ordinal);

    public UnifiedSessionMemoryBackflowService(
        ICompanionSessionBackflow inner,
        IContextMemoryService? contextMemory = null,
        IDbContextFactory<CompanionDbContext>? companionDbFactory = null,
        ILogger<UnifiedSessionMemoryBackflowService>? logger = null)
    {
        _inner = inner ?? throw new ArgumentNullException(nameof(inner));
        _contextMemory = contextMemory;
        _companionDbFactory = companionDbFactory;
        _logger = logger;
    }

    public void TrackCommandedSession(
        Guid tenantId,
        Guid companionId,
        Guid? conversationId,
        Guid sessionId,
        Guid? runId = null)
    {
        if (sessionId != Guid.Empty && companionId != Guid.Empty)
            _sessionActorCompanions[sessionId] = companionId;

        _inner.TrackCommandedSession(tenantId, companionId, conversationId, sessionId, runId);
    }

    /// <summary>Associates an optional <c>actor_companion_id</c> with a work session for memory backflow.</summary>
    public void BindActorCompanion(Guid tenantId, Guid sessionId, Guid actorCompanionId, Guid? runId = null)
    {
        if (sessionId == Guid.Empty || actorCompanionId == Guid.Empty) return;
        _sessionActorCompanions[sessionId] = actorCompanionId;
        _inner.TrackCommandedSession(tenantId, actorCompanionId, conversationId: null, sessionId, runId);
    }

    public Guid? GetBoundActorCompanion(Guid sessionId) =>
        _sessionActorCompanions.TryGetValue(sessionId, out var cid) ? cid : null;

    public async Task NotifySessionTransitionAsync(
        CompanionSessionBackflowEvent transition,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(transition);
        await _inner.NotifySessionTransitionAsync(transition, cancellationToken).ConfigureAwait(false);

        if (!string.Equals(transition.Status, "completed", StringComparison.OrdinalIgnoreCase))
            return;

        var actorCompanionId = GetBoundActorCompanion(transition.SessionId);
        await PersistUnifiedCompletionMemoryAsync(
            tenantId: transition.TenantId,
            projectId: transition.ProjectId,
            sessionId: transition.SessionId,
            runId: transition.RunId,
            sessionTitle: transition.SessionTitle,
            modeName: transition.ModeName,
            summary: transition.Summary,
            planSummary: transition.PlanSummary,
            actorCompanionId: actorCompanionId,
            cancellationToken: cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Persists a completed work session summary (from native DmaEA runs OR external CLI sessions)
    /// into unified context memory and shared companion memory with idempotent run-level deduplication.
    /// </summary>
    public async Task PersistUnifiedCompletionMemoryAsync(
        Guid tenantId,
        Guid? projectId,
        Guid? sessionId,
        Guid? runId,
        string? sessionTitle,
        string? modeName,
        string? summary,
        string? planSummary = null,
        Guid? actorCompanionId = null,
        string? externalRunKey = null,
        CancellationToken cancellationToken = default)
    {
        var trimmedSummary = summary?.Trim();
        if (string.IsNullOrWhiteSpace(trimmedSummary))
            return;

        var dedupeKey = !string.IsNullOrWhiteSpace(externalRunKey)
            ? $"ext:{externalRunKey.Trim()}"
            : runId is { } rid && rid != Guid.Empty
                ? $"run:{rid:N}"
                : $"sess:{sessionId:N}:{trimmedSummary.GetHashCode(StringComparison.Ordinal)}";

        var now = DateTimeOffset.UtcNow;
        if (!_persistedRunKeys.TryAdd(dedupeKey, now))
            return;
        if (_persistedRunKeys.Count > MaxDedupEntries)
        {
            foreach (var stale in _persistedRunKeys.OrderBy(kv => kv.Value).Take(MaxDedupEntries / 2).Select(kv => kv.Key).ToList())
                _persistedRunKeys.TryRemove(stale, out _);
        }

        var modeTag = string.IsNullOrWhiteSpace(modeName) ? "work" : modeName.Trim();
        var titlePart = string.IsNullOrWhiteSpace(sessionTitle) ? "Work session" : sessionTitle.Trim();
        var content = string.IsNullOrWhiteSpace(planSummary)
            ? $"[{modeTag}] {titlePart}: {Clamp(trimmedSummary, 600)}"
            : $"[{modeTag}] {titlePart}: {Clamp(trimmedSummary, 500)} (Plan: {Clamp(planSummary.Trim(), 160)})";

        // 1. Write to unified context memory (project-scoped when project_id exists, else user-scoped).
        if (_contextMemory is not null)
        {
            try
            {
                var scope = projectId is { } pid && pid != Guid.Empty ? "project" : "user";
                await _contextMemory.UpsertItemAsync(new UpsertMemoryItemRequest
                {
                    Scope = scope,
                    Kind = "fact",
                    Section = "Work Session Learnings",
                    Content = content,
                    ProjectId = projectId is { } p && p != Guid.Empty ? p : null,
                    CompanionId = actorCompanionId is { } c && c != Guid.Empty ? c : null,
                    SourceSessionId = sessionId is { } s && s != Guid.Empty ? s : null,
                    SourceRunId = runId is { } r && r != Guid.Empty ? r : null,
                    Reason = $"Automatic session completion backflow ({dedupeKey})",
                    IsCompanionWriter = actorCompanionId is { } ac && ac != Guid.Empty,
                    RespectEvolutionMode = false
                }, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger?.LogDebug(ex, "Unified context memory backflow skipped for {DedupeKey}.", dedupeKey);
            }
        }

        // 2. Mirror concise shared memory into CompanionDbContext so Grok companion mode recalls pure Codex work too.
        if (_companionDbFactory is not null && tenantId != Guid.Empty)
        {
            try
            {
                await using var db = await _companionDbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
                var targetCompanionId = actorCompanionId;
                if (targetCompanionId is null || targetCompanionId == Guid.Empty)
                {
                    targetCompanionId = await db.Settings.AsNoTracking()
                        .Where(x => x.TenantId == tenantId)
                        .Select(x => x.MainCompanionId)
                        .SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);
                }

                if (targetCompanionId is null || targetCompanionId == Guid.Empty)
                {
                    targetCompanionId = await db.Companions.AsNoTracking()
                        .Where(x => x.TenantId == tenantId && x.Status == "active")
                        .OrderBy(x => x.CreatedAt)
                        .Select(x => (Guid?)x.Id)
                        .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
                }

                if (targetCompanionId is { } compId && compId != Guid.Empty)
                {
                    var marker = $"<!-- {dedupeKey} -->";
                    var exists = await db.Memories.AsNoTracking()
                        .AnyAsync(m => m.TenantId == tenantId
                            && m.CompanionId == compId
                            && EF.Functions.Like(m.Content, $"%{marker}%"), cancellationToken)
                        .ConfigureAwait(false);
                    if (!exists)
                    {
                        db.Memories.Add(new CompanionMemoryRecord
                        {
                            Id = Guid.NewGuid(),
                            TenantId = tenantId,
                            CompanionId = compId,
                            Content = $"{content} {marker}",
                            SourceKind = "work_session",
                            Visibility = "shared",
                            IndexStatus = "ready",
                            Revision = 1,
                            CreatedAt = now,
                            UpdatedAt = now
                        });
                        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
                    }
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger?.LogDebug(ex, "Companion memory backflow skipped for {DedupeKey}.", dedupeKey);
            }
        }
    }

    private static string Clamp(string value, int maxLen) =>
        value.Length <= maxLen ? value : value[..maxLen].TrimEnd() + "…";
}
