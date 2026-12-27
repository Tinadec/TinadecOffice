using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using TinadecCore.Abstractions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Events;
using TinadecCore.Persistence;

namespace TinadecCore.Lifecycle;

public sealed class StorageLifecycleService : IStorageMigrationParticipant, IRunStreamPublicationSource, IRunTerminalPublicationSource
{
    private readonly ConcurrentDictionary<Guid, SemaphoreSlim> RunLocks = new();
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private const int StreamAppendMaxAttempts = 8;
    private readonly IDbContextFactory<LifecycleDbContext> _dbFactory;
    private readonly ISessionLocator _sessions;
    private readonly StoragePaths _paths;
    private readonly StorageDiagnostics _diagnostics;
    private readonly ITenantContextAccessor _tenant;
    private readonly object _eventSignalGate = new();
    private TaskCompletionSource<bool> _eventSignal = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly object _streamListenersGate = new();
    private Action<Guid, DurableRunStreamChunk>[] _streamListeners = [];
    private readonly object _terminalListenersGate = new();
    private Action<Guid, RunStatus>[] _terminalListeners = [];

    public IDisposable SubscribeRunTerminal(Action<Guid, RunStatus> listener)
    {
        ArgumentNullException.ThrowIfNull(listener);
        lock (_terminalListenersGate)
        {
            _terminalListeners = [.. _terminalListeners, listener];
        }
        return new RunTerminalSubscription(this, listener);
    }

    private void UnsubscribeRunTerminal(Action<Guid, RunStatus> listener)
    {
        lock (_terminalListenersGate)
        {
            var idx = Array.IndexOf(_terminalListeners, listener);
            if (idx < 0) return;
            if (_terminalListeners.Length == 1)
            {
                _terminalListeners = [];
                return;
            }
            var next = new Action<Guid, RunStatus>[_terminalListeners.Length - 1];
            Array.Copy(_terminalListeners, 0, next, 0, idx);
            Array.Copy(_terminalListeners, idx + 1, next, idx, _terminalListeners.Length - idx - 1);
            _terminalListeners = next;
        }
    }

    private void NotifyRunTerminalListeners(Guid runId, RunStatus status)
    {
        var listeners = Volatile.Read(ref _terminalListeners);
        foreach (var listener in listeners)
        {
            try { listener(runId, status); } catch { /* terminal observers must never fault durable persistence */ }
        }
    }

    private sealed class RunTerminalSubscription(StorageLifecycleService owner, Action<Guid, RunStatus> listener) : IDisposable
    {
        private int _disposed;
        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) == 0)
                owner.UnsubscribeRunTerminal(listener);
        }
    }

    public IDisposable SubscribeRunStream(Action<Guid, DurableRunStreamChunk> listener)
    {
        ArgumentNullException.ThrowIfNull(listener);
        lock (_streamListenersGate)
        {
            _streamListeners = [.. _streamListeners, listener];
        }
        return new RunStreamSubscription(this, listener);
    }

    private void UnsubscribeRunStream(Action<Guid, DurableRunStreamChunk> listener)
    {
        lock (_streamListenersGate)
        {
            var idx = Array.IndexOf(_streamListeners, listener);
            if (idx < 0) return;
            if (_streamListeners.Length == 1)
            {
                _streamListeners = [];
                return;
            }
            var next = new Action<Guid, DurableRunStreamChunk>[_streamListeners.Length - 1];
            Array.Copy(_streamListeners, 0, next, 0, idx);
            Array.Copy(_streamListeners, idx + 1, next, idx, _streamListeners.Length - idx - 1);
            _streamListeners = next;
        }
    }

    private void NotifyRunStreamListeners(Guid runId, DurableRunStreamChunk chunk)
    {
        var listeners = Volatile.Read(ref _streamListeners);
        foreach (var listener in listeners)
        {
            try { listener(runId, chunk); } catch { /* stream observers must never fault durable persistence */ }
        }
    }

    private sealed class RunStreamSubscription(StorageLifecycleService owner, Action<Guid, DurableRunStreamChunk> listener) : IDisposable
    {
        private int _disposed;
        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) == 0)
                owner.UnsubscribeRunStream(listener);
        }
    }

    public Task GetEventSignalTask()
    {
        lock (_eventSignalGate)
        {
            return _eventSignal.Task;
        }
    }

    private void SignalEventSubscribers()
    {
        TaskCompletionSource<bool> previous;
        lock (_eventSignalGate)
        {
            previous = _eventSignal;
            _eventSignal = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        }
        previous.TrySetResult(true);
    }

    public StorageLifecycleService(
        IDbContextFactory<LifecycleDbContext> dbFactory,
        ISessionLocator sessions,
        StoragePaths paths,
        StorageDiagnostics diagnostics,
        IContentStore contentStore,
        ITenantContextAccessor tenant)
    {
        _dbFactory = dbFactory;
        _sessions = sessions;
        _paths = paths;
        _diagnostics = diagnostics;
        _contentStore = contentStore;
        _tenant = tenant;
    }

    private readonly IContentStore _contentStore;

    public async Task<RunRecord> StartRunAsync(Guid sessionId, Guid triggerMessageId, CancellationToken cancellationToken = default) =>
        (await StartOrGetRunAsync(sessionId, triggerMessageId, null, cancellationToken).ConfigureAwait(false)).Run;

    public async Task<RunRecord> StartRunAsync(Guid sessionId, Guid triggerMessageId, RunStartOptions? options, CancellationToken cancellationToken = default) =>
        (await StartOrGetRunAsync(sessionId, triggerMessageId, options, cancellationToken).ConfigureAwait(false)).Run;

    /// <summary>
    /// Creates exactly one run for a durable trigger message. The database unique index
    /// makes this hold across processes; callers can safely retry an admission after a
    /// crash between creating the run and attaching its conversation turn.
    /// </summary>
    public async Task<RunStartResultRecord> StartOrGetRunAsync(Guid sessionId, Guid triggerMessageId, RunStartOptions? options, CancellationToken cancellationToken = default)
    {
        var session = await _sessions.FindAsync(sessionId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException("Session was not found.");
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var existing = await db.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.TenantId == session.TenantId
            && x.WorkspaceId == session.WorkspaceId
            && x.SessionId == sessionId
            && x.TriggerMessageId == triggerMessageId, cancellationToken).ConfigureAwait(false);
        if (existing is not null)
        {
            return new RunStartResultRecord(existing, Existing: true);
        }

        var now = DateTimeOffset.UtcNow;
        var initiatedByPrincipalId = _tenant.Current.PrincipalId;
        if (!string.IsNullOrWhiteSpace(options?.InitiatedByPrincipalId))
        {
            if (!Guid.TryParse(options.InitiatedByPrincipalId, out var requestedPrincipal)
                || requestedPrincipal == Guid.Empty)
            {
                throw new ArgumentException("InitiatedByPrincipalId must be a valid non-empty Guid.", nameof(options));
            }

            // The request may carry the authenticated principal as an explicit
            // admission fact, but it must never be allowed to impersonate the
            // tenant context established by the host.
            if (requestedPrincipal != _tenant.Current.PrincipalId)
            {
                throw new UnauthorizedAccessException("The run initiator does not match the authenticated principal.");
            }

            initiatedByPrincipalId = requestedPrincipal;
        }

        Guid? parentRunId = null;
        Guid? parentTaskId = null;
        var runKind = string.IsNullOrWhiteSpace(options?.RunKind) ? "root" : options!.RunKind.Trim().ToLowerInvariant();
        if (runKind is not ("root" or "execution_child" or "correction_reopen" or "side_question"))
            throw new ArgumentException("RunKind must be root, execution_child, correction_reopen, or side_question.", nameof(options));
        if (!string.IsNullOrWhiteSpace(options?.ParentRunId))
        {
            if (!Guid.TryParse(options.ParentRunId, out var parsedParentRun) || parsedParentRun == Guid.Empty)
                throw new ArgumentException("A child run requires a valid parent_run_id.", nameof(options));
            Guid? parsedParentTask = null;
            if (runKind == "execution_child")
            {
                if (!Guid.TryParse(options.ParentTaskId, out var taskId) || taskId == Guid.Empty)
                    throw new ArgumentException("An execution child requires valid parent_task_id.", nameof(options));
                parsedParentTask = taskId;
            }
            else if (runKind is not ("correction_reopen" or "side_question"))
            {
                throw new ArgumentException("Only execution children may declare a parent task.", nameof(options));
            }
            var parent = await db.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == parsedParentRun
                && x.TenantId == session.TenantId && x.WorkspaceId == session.WorkspaceId && x.SessionId == sessionId, cancellationToken).ConfigureAwait(false)
                ?? throw new InvalidOperationException("The parent run does not belong to this session boundary.");
            if (runKind == "execution_child" && RunStatusMachine.IsTerminal(parent.Status))
                throw new InvalidOperationException("A terminal run cannot admit a child run.");
            parentRunId = parsedParentRun;
            parentTaskId = parsedParentTask;
        }
        else if (runKind != "root")
        {
            throw new ArgumentException("An execution_child run requires a parent run.", nameof(options));
        }

        var run = new RunRecord
        {
            Id = Guid.NewGuid(), TenantId = session.TenantId, WorkspaceId = session.WorkspaceId, SessionId = sessionId, TriggerMessageId = triggerMessageId,
            ParentRunId = parentRunId, ParentTaskId = parentTaskId, RunKind = runKind,
            InitiatedByPrincipalId = initiatedByPrincipalId,
            TurnId = options?.TurnId, ContextRevision = options?.ContextRevision ?? 0, ConfigurationVersion = options?.ConfigurationVersion ?? 0,
            ConfigurationHash = options?.ConfigurationHash ?? string.Empty, PermissionMode = options?.PermissionMode ?? "default",
            RuntimeProfileId = options?.RuntimeProfileId ?? string.Empty, Status = options is null ? "planning" : "planning", CreatedAt = now, UpdatedAt = now
        };
        db.Runs.Add(run);
        db.RunStreamCursors.Add(new RunStreamCursorRecord { RunId = run.Id, NextSequence = 0, UpdatedAt = now });
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException)
        {
            // A competing host admitted the same trigger. The unique database index is
            // the authority; discard this local attempt and return the durable winner.
            await using var retry = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
            var winner = await retry.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.TenantId == session.TenantId
                && x.WorkspaceId == session.WorkspaceId
                && x.SessionId == sessionId
                && x.TriggerMessageId == triggerMessageId, cancellationToken).ConfigureAwait(false);
            if (winner is not null)
            {
                return new RunStartResultRecord(winner, Existing: true);
            }
            throw;
        }
        await WriteTaskSnapshotAsync(run.Id, new TaskSnapshotFile { RunId = run.Id }, cancellationToken).ConfigureAwait(false);
        Directory.CreateDirectory(_paths.Artifacts(run.Id));
        return new RunStartResultRecord(run, Existing: false);
    }

    public Task<IReadOnlyList<RunRecord>> ListRunsAsync(Guid sessionId, CancellationToken cancellationToken = default) =>
        SqliteTransientRetry.ReadAsync<IReadOnlyList<RunRecord>>(async ct =>
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            var session = await _sessions.FindAsync(sessionId, ct).ConfigureAwait(false);
            if (session is null) return [];
            var runs = await db.Runs.AsNoTracking().Where(x => x.SessionId == sessionId && x.TenantId == session.TenantId && x.WorkspaceId == session.WorkspaceId).ToListAsync(ct).ConfigureAwait(false);
            return runs.OrderByDescending(x => x.CreatedAt).ToList();
        }, cancellationToken);

    public Task<RunRecord?> FindRunAsync(Guid runId, CancellationToken cancellationToken = default) =>
        SqliteTransientRetry.ReadAsync(async ct =>
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            return await db.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == runId, ct).ConfigureAwait(false);
        }, cancellationToken);

    public Task AdvanceRunContextRevisionAsync(Guid runId, long contextRevision, CancellationToken cancellationToken = default)
    {
        if (contextRevision < 0) throw new ArgumentOutOfRangeException(nameof(contextRevision));
        return SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            var now = DateTimeOffset.UtcNow;
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            await db.Runs.Where(item => item.Id == runId && item.ContextRevision < contextRevision)
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(item => item.ContextRevision, contextRevision)
                    .SetProperty(item => item.UpdatedAt, now), ct).ConfigureAwait(false);
        }, cancellationToken);
    }

    public Task<RunRecord?> FindRunByTriggerMessageAsync(Guid sessionId, Guid triggerMessageId, CancellationToken cancellationToken = default) =>
        SqliteTransientRetry.ReadAsync(async ct =>
        {
            var session = await _sessions.FindAsync(sessionId, ct).ConfigureAwait(false);
            if (session is null) return null;
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            return await db.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.TenantId == session.TenantId
                && x.WorkspaceId == session.WorkspaceId
                && x.SessionId == sessionId
                && x.TriggerMessageId == triggerMessageId, ct).ConfigureAwait(false);
        }, cancellationToken);

    public async Task CompleteRunAsync(Guid runId, CancellationToken cancellationToken = default)
    {
        var updated = await SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            var now = DateTimeOffset.UtcNow;
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            // First terminal fact wins at the database boundary. A tracked
            // read/SaveChanges pair lets cancel/fail/complete all validate the same old
            // status and then overwrite one another; the conditional update makes the
            // terminal claim itself atomic across hosts and DbContext instances.
            return await db.Runs
                .Where(x => x.Id == runId
                    && x.Status != "completed"
                    && x.Status != "failed"
                    && x.Status != "cancelled")
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.Status, "completed")
                    .SetProperty(x => x.Summary, x => x.Summary == "Legacy approval decision committed; resuming run." || x.Summary == "Permission decision committed; run resumed." || (x.Summary != null && x.Summary.StartsWith("Awaiting decision for '")) ? "" : x.Summary)
                    .SetProperty(x => x.CompletedAt, x => x.CompletedAt ?? now)
                    .SetProperty(x => x.UpdatedAt, now), ct)
                .ConfigureAwait(false);
        }, cancellationToken).ConfigureAwait(false);
        if (updated > 0)
        {
            NotifyRunTerminalListeners(runId, RunStatus.Completed);
        }
    }

    public Task<bool> TryClaimRunCompletionAsync(
        Guid runId,
        string expectedStatus,
        string? expectedLeaseOwner,
        int? expectedRecoveryCount,
        CancellationToken cancellationToken = default)
    {
        var expected = expectedStatus?.Trim().ToLowerInvariant();
        if (expected is not ("executing" or "reviewing"))
            throw new ArgumentException("Successful completion may only be claimed from executing or reviewing.", nameof(expectedStatus));
        return SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            var now = DateTimeOffset.UtcNow;
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            var claim = db.Runs.Where(x => x.Id == runId
                && x.CompletedAt == null
                && x.Status == expected);
            if (!string.IsNullOrWhiteSpace(expectedLeaseOwner))
                claim = claim.Where(x => x.LeaseOwner == expectedLeaseOwner);
            if (expectedRecoveryCount is not null)
                claim = claim.Where(x => x.RecoveryCount == expectedRecoveryCount.Value);
            var updated = await claim
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.CompletedAt, now)
                    .SetProperty(x => x.UpdatedAt, now), ct)
                .ConfigureAwait(false);
            if (updated == 1) return true;
            if (!await db.Runs.AsNoTracking().AnyAsync(x => x.Id == runId, ct).ConfigureAwait(false))
                throw new KeyNotFoundException("Run was not found.");
            return false;
        }, cancellationToken);
    }

    public Task<int> CountActiveRunsAsync(Guid sessionId, CancellationToken cancellationToken = default) =>
        SqliteTransientRetry.ReadAsync(async ct =>
        {
            var session = await _sessions.FindAsync(sessionId, ct).ConfigureAwait(false);
            if (session is null) return 0;
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            // Runs parked on awaiting_user are waiting for a human decision, not
            // consuming worker capacity, so they do not count against the session's
            // active-run admission limit.
            return await db.Runs.CountAsync(x => x.SessionId == sessionId && x.TenantId == session.TenantId && x.WorkspaceId == session.WorkspaceId && x.Status != "completed" && x.Status != "failed" && x.Status != "cancelled" && x.Status != "awaiting_user", ct).ConfigureAwait(false);
        }, cancellationToken);

    public Task SetRunStatusAsync(
        Guid runId,
        string status,
        string? summary = null,
        CancellationToken cancellationToken = default) =>
        SetRunStatusCoreAsync(runId, status, summary, null, null, null, cancellationToken);

    public Task SetRunStatusUnderLeaseAsync(
        Guid runId,
        string status,
        string? summary,
        string expectedLeaseOwner,
        int expectedRecoveryCount,
        CancellationToken cancellationToken = default) =>
        SetRunStatusCoreAsync(
            runId,
            status,
            summary,
            null,
            expectedLeaseOwner,
            expectedRecoveryCount,
            cancellationToken);

    public Task SetRunFailedUnderLeaseAsync(
        Guid runId,
        string summary,
        string errorCategory,
        string expectedLeaseOwner,
        int expectedRecoveryCount,
        CancellationToken cancellationToken = default) =>
        SetRunStatusCoreAsync(
            runId,
            "failed",
            summary,
            errorCategory,
            expectedLeaseOwner,
            expectedRecoveryCount,
            cancellationToken);

    private async Task SetRunStatusCoreAsync(
        Guid runId,
        string status,
        string? summary,
        string? terminalErrorCategory,
        string? expectedLeaseOwner,
        int? expectedRecoveryCount,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(status)) throw new ArgumentException("Run status is required.", nameof(status));
        var target = status.Trim().ToLowerInvariant();
        if (!RunStatusMachine.IsKnown(target)) throw new ArgumentException($"Unknown run status '{status}'.", nameof(status));

        // Status is a state machine and therefore needs compare-and-set semantics,
        // not optimistic intent followed by an unconditional tracked write. Reload
        // and retry only when another writer changed the observed source state; a
        // competing terminal winner then fails CanTransition and remains final.
        for (var attempt = 0; attempt < 16; attempt++)
        {
            var applied = await SqliteTransientRetry.WriteInTransactionAsync(async ct =>
            {
                await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
                var current = await db.Runs.AsNoTracking()
                    .Where(x => x.Id == runId)
                    .Select(x => new { x.Status, x.Summary, x.TerminalErrorCategory, x.CompletedAt, x.CheckpointRevision, x.RunKind })
                    .SingleOrDefaultAsync(ct)
                    .ConfigureAwait(false);
                if (current is null) throw new KeyNotFoundException("Run was not found.");
                if (current.CompletedAt is not null
                    && !RunStatusMachine.IsTerminal(current.Status)
                    && !string.Equals(target, "completed", StringComparison.OrdinalIgnoreCase))
                {
                    throw new InvalidOperationException("Run completion has already been claimed and is being durably finalized.");
                }
                if (!RunStatusMachine.CanTransition(current.Status, target))
                    throw new InvalidOperationException($"Run cannot transition from '{current.Status}' to '{target}'.");

                var now = DateTimeOffset.UtcNow;
                var nextSummary = summary ?? current.Summary;
                var query = db.Runs.Where(x => x.Id == runId
                    && x.Status == current.Status
                    && x.TerminalErrorCategory == current.TerminalErrorCategory
                    && x.CompletedAt == current.CompletedAt
                    && x.CheckpointRevision == current.CheckpointRevision);
                if (!string.IsNullOrWhiteSpace(expectedLeaseOwner))
                    query = query.Where(x => x.LeaseOwner == expectedLeaseOwner);
                if (expectedRecoveryCount is not null)
                    query = query.Where(x => x.RecoveryCount == expectedRecoveryCount.Value);
                int updated;
                if (RunStatusMachine.IsTerminal(target))
                {
                    var completedAt = current.CompletedAt ?? now;
                    var nextTerminalErrorCategory = string.Equals(target, "failed", StringComparison.Ordinal)
                        ? string.IsNullOrWhiteSpace(terminalErrorCategory)
                            ? current.TerminalErrorCategory
                            : terminalErrorCategory.Trim()
                        : null;
                    updated = await query.ExecuteUpdateAsync(setters => setters
                        .SetProperty(x => x.Status, target)
                        .SetProperty(x => x.Summary, nextSummary)
                        .SetProperty(x => x.TerminalErrorCategory, nextTerminalErrorCategory)
                        .SetProperty(x => x.CompletedAt, completedAt)
                        .SetProperty(x => x.UpdatedAt, now), ct).ConfigureAwait(false);
                }
                else
                {
                    updated = await query.ExecuteUpdateAsync(setters => setters
                        .SetProperty(x => x.Status, target)
                        .SetProperty(x => x.Summary, nextSummary)
                        .SetProperty(x => x.UpdatedAt, now), ct).ConfigureAwait(false);
                }

                if (updated == 1)
                {
                    await CascadeChildStatusAsync(db, runId, target, now, ct).ConfigureAwait(false);
                    return true;
                }
                return false;
            }, cancellationToken).ConfigureAwait(false);

            if (applied)
            {
                if (RunStatusMachine.IsTerminal(target))
                {
                    var terminalStatus = target switch
                    {
                        "completed" => RunStatus.Completed,
                        "failed" => RunStatus.Failed,
                        "cancelled" => RunStatus.Cancelled,
                        _ => RunStatus.Completed,
                    };
                    NotifyRunTerminalListeners(runId, terminalStatus);
                }
                return;
            }
        }

        throw new InvalidOperationException($"Run '{runId}' status changed too frequently to apply transition to '{target}'.");
    }

    private static async Task CascadeChildStatusAsync(LifecycleDbContext db, Guid parentRunId, string target,
        DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (target == "cancelled")
        {
            await db.Runs.Where(x => x.ParentRunId == parentRunId
                    && x.Status != "completed" && x.Status != "failed" && x.Status != "cancelled")
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.Status, "cancelled")
                    .SetProperty(x => x.CompletedAt, now)
                    .SetProperty(x => x.Summary, "Cancelled with the parent run.")
                    .SetProperty(x => x.UpdatedAt, now), cancellationToken).ConfigureAwait(false);
        }
        else if (target == "paused")
        {
            await db.Runs.Where(x => x.ParentRunId == parentRunId
                    && (x.Status == "executing" || x.Status == "reviewing"))
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.Status, "paused")
                    .SetProperty(x => x.Summary, "Paused with the parent run.")
                    .SetProperty(x => x.UpdatedAt, now), cancellationToken).ConfigureAwait(false);
        }
        else if (target == "executing")
        {
            await db.Runs.Where(x => x.ParentRunId == parentRunId && x.Status == "paused")
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.Status, "executing")
                    .SetProperty(x => x.Summary, "Resumed with the parent run.")
                    .SetProperty(x => x.UpdatedAt, now), cancellationToken).ConfigureAwait(false);
        }
    }

    public async Task<EventIndexRecord> AppendEventAsync(
        Guid runId,
        string eventType,
        object? payload,
        string summary,
        string severity = "info",
        Guid? taskId = null,
        Guid? approvalId = null,
        string? toolId = null,
        CancellationToken cancellationToken = default,
        string? idempotencyKey = null)
    {
        if (string.IsNullOrWhiteSpace(eventType) || string.IsNullOrWhiteSpace(summary))
        {
            throw new ArgumentException("Event type and summary are required.");
        }

        var gate = RunLocks.GetOrAdd(runId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
            if (!string.IsNullOrWhiteSpace(idempotencyKey))
            {
                // Event idempotency (plan §3.3 item 6): terminal events must be
                // persisted exactly once, mirroring the run stream's key semantics.
                var existing = await db.EventIndex.AsNoTracking()
                    .SingleOrDefaultAsync(x => x.RunId == runId && x.IdempotencyKey == idempotencyKey, cancellationToken)
                    .ConfigureAwait(false);
                if (existing is not null) return existing;
            }
            var run = await db.Runs.SingleOrDefaultAsync(x => x.Id == runId, cancellationToken).ConfigureAwait(false)
                ?? throw new KeyNotFoundException("Run was not found.");
            var session = await _sessions.FindAsync(run.SessionId, cancellationToken).ConfigureAwait(false)
                ?? throw new InvalidOperationException("Run references a missing session.");
            var sequence = run.LastEventSequence + 1;
            var timestamp = DateTimeOffset.UtcNow;
            var payloadElement = JsonSerializer.SerializeToElement(payload, JsonOptions);
            var record = new EventFileRecord
            {
                Version = EventEnvelope.SchemaVersion,
                EventId = Guid.NewGuid(),
                RunId = runId,
                SessionId = session.SessionId,
                ProjectId = session.ProjectId,
                EventType = eventType,
                Severity = severity,
                Sequence = sequence,
                TaskId = taskId,
                ApprovalId = approvalId,
                ToolId = toolId,
                Summary = summary,
                Timestamp = timestamp,
                Payload = payloadElement
            };
            var serialized = JsonSerializer.SerializeToUtf8Bytes(record, JsonOptions);
            var location = await AppendLineAsync(runId, serialized, cancellationToken).ConfigureAwait(false);
            var index = new EventIndexRecord
            {
                EventId = record.EventId, TenantId = session.TenantId, WorkspaceId = session.WorkspaceId, RunId = runId, SessionId = record.SessionId, ProjectId = record.ProjectId,
                EventType = eventType, Severity = severity, Sequence = sequence, TaskId = taskId, ApprovalId = approvalId,
                ToolId = toolId, Summary = summary, SchemaVersion = record.Version,
                PayloadHash = Convert.ToHexString(SHA256.HashData(serialized)).ToLowerInvariant(),
                RelativeFilePath = Path.Combine("events", runId + ".events.jsonl"), ByteOffset = location.Offset,
                ByteLength = location.Length, Timestamp = timestamp, IdempotencyKey = idempotencyKey
            };
            // Only the transaction is retried. AppendLineAsync above already wrote the journal
            // line, so re-running it would leave an orphan line for reconcile to skip; the index
            // record and its sequence are stable, and the run head is set by a keyed update
            // rather than through the pre-read's tracked entity.
            var persisted = await Persistence.SqliteTransientRetry.WriteInTransactionAsync(async ct =>
            {
                await using var txDb = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
                await using var transaction = await txDb.Database.BeginTransactionAsync(ct).ConfigureAwait(false);
                txDb.EventIndex.Add(index);
                await txDb.Runs.Where(x => x.Id == runId).ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.LastEventSequence, sequence)
                    .SetProperty(x => x.LastEventAt, timestamp)
                    .SetProperty(x => x.UpdatedAt, timestamp), ct).ConfigureAwait(false);
                await txDb.SaveChangesAsync(ct).ConfigureAwait(false);
                await transaction.CommitAsync(ct).ConfigureAwait(false);
                return index;
            }, cancellationToken).ConfigureAwait(false);
            SignalEventSubscribers();
            return persisted;
        }
        finally { gate.Release(); }
    }

    /// <param name="eventTypes">
    /// Narrows the replay in the index query. A projection that needs a handful of event kinds
    /// should name them: most of a session's rows are model output deltas, and every row that
    /// survives the query costs a journal read.
    /// </param>
    public async Task<IReadOnlyList<EventEnvelope>> ReplayEventsAsync(Guid? sessionId, long afterSequence, CancellationToken cancellationToken = default,
        IReadOnlyCollection<string>? eventTypes = null)
    {
        var rows = await SqliteTransientRetry.ReadAsync(token => ReplayRowsAsync(sessionId, afterSequence, eventTypes, token), cancellationToken).ConfigureAwait(false);
        return await MaterializeAsync(rows, cancellationToken).ConfigureAwait(false);
    }

    private async Task<List<EventIndexRecord>> ReplayRowsAsync(Guid? sessionId, long afterSequence,
        IReadOnlyCollection<string>? eventTypes, CancellationToken cancellationToken)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var query = db.EventIndex.AsNoTracking().Where(x => x.Sequence > afterSequence);
        if (sessionId is { } id)
        {
            var session = await _sessions.FindAsync(id, cancellationToken).ConfigureAwait(false);
            if (session is null) return [];
            query = query.Where(x => x.SessionId == id && x.TenantId == session.TenantId && x.WorkspaceId == session.WorkspaceId);
        }
        if (eventTypes?.ToArray() is { } types) query = query.Where(x => types.Contains(x.EventType));
        return await query.ToListAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// One run's events inside one session, filtered in the index query so a caller that
    /// asks about a single run does not materialise the whole session journal.
    /// </summary>
    public async Task<IReadOnlyList<EventEnvelope>> ReplayRunEventsAsync(Guid sessionId, Guid runId, CancellationToken cancellationToken = default,
        IReadOnlyCollection<string>? eventTypes = null)
    {
        var rows = await SqliteTransientRetry.ReadAsync(token => ReplayRunRowsAsync(sessionId, runId, eventTypes, token), cancellationToken).ConfigureAwait(false);
        return await MaterializeAsync(rows, cancellationToken).ConfigureAwait(false);
    }

    private async Task<List<EventIndexRecord>> ReplayRunRowsAsync(Guid sessionId, Guid runId,
        IReadOnlyCollection<string>? eventTypes, CancellationToken cancellationToken)
    {
        var session = await _sessions.FindAsync(sessionId, cancellationToken).ConfigureAwait(false);
        if (session is null) return [];
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var query = db.EventIndex.AsNoTracking()
            .Where(x => x.SessionId == sessionId && x.RunId == runId
                && x.TenantId == session.TenantId && x.WorkspaceId == session.WorkspaceId);
        if (eventTypes?.ToArray() is { } types) query = query.Where(x => types.Contains(x.EventType));
        return await query.ToListAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Incremental follow query for long-lived SSE loops. Sequences are allocated per run and
    /// committed in order under the run's append gate, together with the run's
    /// <c>last_event_sequence</c>, so "what is new" is exactly the rows past each run's
    /// watermark: one read of the runs' sequence heads, then an indexed (run_id, sequence)
    /// range read for the runs that moved. The previous timestamp watermark could not be
    /// compared in SQLite and re-read every index row of the session (or, unfiltered, of the
    /// whole scope) on every 200 ms tick.
    /// </summary>
    /// <param name="watermarks">
    /// Highest sequence already read per run. Advanced to the highest index row read, including
    /// a row whose journal line cannot be materialised, so a damaged line is read once and not
    /// on every tick.
    /// </param>
    public async Task<IReadOnlyList<EventEnvelope>> FollowEventsAsync(Guid? sessionId, IDictionary<Guid, long> watermarks, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(watermarks);
        // The caller's watermarks advance only after the whole read succeeds. A retry that began
        // from a half-advanced map would skip the rows the failed attempt had already read, and
        // the subscriber would never see them. Materialising stays outside the retry: it reads
        // the journal, not the database, so it cannot raise a transient SQLite error.
        var advanced = new Dictionary<Guid, long>();
        var rows = await SqliteTransientRetry.ReadAsync(async token =>
        {
            advanced.Clear();
            return await FollowRowsAsync(sessionId, watermarks, advanced, token).ConfigureAwait(false);
        }, cancellationToken).ConfigureAwait(false);
        foreach (var (runId, sequence) in advanced) watermarks[runId] = sequence;
        return await MaterializeAsync(rows, cancellationToken).ConfigureAwait(false);
    }

    private async Task<List<EventIndexRecord>> FollowRowsAsync(Guid? sessionId, IDictionary<Guid, long> watermarks,
        IDictionary<Guid, long> advanced, CancellationToken cancellationToken)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var runs = db.Runs.AsNoTracking();
        if (sessionId is { } id)
        {
            var session = await _sessions.FindAsync(id, cancellationToken).ConfigureAwait(false);
            if (session is null) return [];
            runs = runs.Where(x => x.SessionId == id && x.TenantId == session.TenantId && x.WorkspaceId == session.WorkspaceId);
        }
        var heads = await runs.Select(x => new { x.Id, x.LastEventSequence }).ToListAsync(cancellationToken).ConfigureAwait(false);
        var rows = new List<EventIndexRecord>();
        foreach (var head in heads)
        {
            watermarks.TryGetValue(head.Id, out var seen);
            if (head.LastEventSequence <= seen) continue;
            var query = db.EventIndex.AsNoTracking().Where(x => x.RunId == head.Id && x.Sequence > seen);
            if (sessionId is { } scoped) query = query.Where(x => x.SessionId == scoped);
            var fresh = await query
                .Select(x => new EventIndexRecord { RunId = x.RunId, Sequence = x.Sequence, Timestamp = x.Timestamp, ByteOffset = x.ByteOffset, ByteLength = x.ByteLength })
                .ToListAsync(cancellationToken).ConfigureAwait(false);
            if (fresh.Count == 0) continue;
            advanced[head.Id] = fresh.Max(x => x.Sequence);
            rows.AddRange(fresh);
        }
        return rows;
    }

    private async Task<List<EventEnvelope>> MaterializeAsync(List<EventIndexRecord> rows, CancellationToken cancellationToken)
    {
        rows = rows.OrderBy(x => x.Timestamp).ThenBy(x => x.Sequence).ToList();
        var events = new List<EventEnvelope>(rows.Count);
        // One handle per run journal for the whole pass. Opening a file is the dominant cost on
        // Windows (measured: 1,295 rows of one session 692 ms with an open per row, 40 ms with an
        // open per journal), and a session replay reads the same few journals hundreds of times.
        var journals = new Dictionary<Guid, FileStream?>();
        try
        {
            foreach (var row in rows)
            {
                if (!journals.TryGetValue(row.RunId, out var stream))
                {
                    var filePath = _paths.EventLog(row.RunId);
                    stream = File.Exists(filePath)
                        ? new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)
                        : null;
                    journals[row.RunId] = stream;
                }
                if (stream is null) continue;
                stream.Seek(row.ByteOffset, SeekOrigin.Begin);
                var bytes = new byte[row.ByteLength];
                var read = 0;
                while (read < bytes.Length)
                {
                    var count = await stream.ReadAsync(bytes.AsMemory(read), cancellationToken).ConfigureAwait(false);
                    if (count == 0) break;
                    read += count;
                }
                if (read != bytes.Length) continue;
                EventFileRecord? record;
                try
                {
                    record = JsonSerializer.Deserialize<EventFileRecord>(bytes, JsonOptions);
                }
                catch (JsonException)
                {
                    // 与 ReconcileAsync 同一容错口径：单个损坏/错位的事件行（追加写入途中
                    // 进程被强杀，或 event_index 的 ByteOffset/ByteLength 与文件实际字节错位）
                    // 不得让整个 replay/follow 端点 500——那会打断整条事件流，聊天与运行状态
                    // 全部不可见。文件行本身通常仍合法（ReconcileAsync 启动时按换行重建索引会
                    // 补齐缺失行），这里只跳过索引错位的单行并留痕，保持事件流可用。
                    _diagnostics.Add($"Ignoring malformed JSONL record for run {row.RunId} at byte {row.ByteOffset}.");
                    continue;
                }
                if (record is null) continue;
                events.Add(new EventEnvelope { Version = record.Version, EventId = record.EventId.ToString(), EventType = record.EventType, Timestamp = record.Timestamp, SessionId = record.SessionId.ToString(), RunId = record.RunId.ToString(), Payload = new Dictionary<string, object?> { ["sequence"] = record.Sequence, ["summary"] = record.Summary, ["severity"] = record.Severity, ["payload"] = record.Payload } });
            }
        }
        finally
        {
            foreach (var stream in journals.Values)
                if (stream is not null) await stream.DisposeAsync().ConfigureAwait(false);
        }
        return events;
    }

    public async Task<IReadOnlyList<RunRecord>> ListNonTerminalRunsAsync(CancellationToken cancellationToken = default)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var runs = await db.Runs.AsNoTracking()
            .Where(x => x.Status != "completed" && x.Status != "failed" && x.Status != "cancelled")
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return runs.OrderByDescending(x => x.CreatedAt).ToList();
    }

    public async Task<IReadOnlyList<Guid>> ListCancelledRunsMissingTerminalStreamAsync(
        CancellationToken cancellationToken = default)
    {
        // One correlated query instead of listing every cancelled run and sending the whole id
        // list back: this runs every 15 s for each mounted scope and the run history only grows.
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        return await db.Runs.AsNoTracking()
            .Where(x => x.Status == "cancelled" && x.TurnId != null
                && !db.RunStream.Any(stream => stream.RunId == x.Id && stream.Kind == "done" && stream.FinishReason == "cancelled"))
            .Select(x => x.Id)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<Guid>> ListFailedRunsMissingTerminalStreamAsync(
        CancellationToken cancellationToken = default)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        return await db.Runs.AsNoTracking()
            .Where(x => x.Status == "failed" && x.TurnId != null
                && !db.RunStream.Any(stream => stream.RunId == x.Id && stream.Kind == "error"))
            .Select(x => x.Id)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<Guid>> ListTerminalRunsWithPendingQueuedInteractionsAsync(
        CancellationToken cancellationToken = default)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        return await db.RunDirectives.AsNoTracking()
            .Where(directive => directive.RunId != null
                && directive.Status == "pending"
                && directive.Kind == "queued_interaction"
                && db.Runs.Any(run => run.Id == directive.RunId
                    && (run.Status == "completed" || run.Status == "failed" || run.Status == "cancelled")))
            .Select(directive => directive.RunId!.Value)
            .Distinct()
            .ToListAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Lists active runs whose lease can be recovered. Runs younger than the
    /// admission grace period are skipped: a submit is still freezing the run
    /// configuration while the manifest handshake runs, and the recovery scan
    /// must not execute a run that has not been fully admitted yet.
    /// </summary>
    public async Task<IReadOnlyList<RunRecord>> ListLeaseEligibleRunsAsync(DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        var nowUnixMilliseconds = now.ToUnixTimeMilliseconds();
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        // Terminal and awaiting runs carry no lease, so without the status predicate this
        // 2-second engine scan loaded every run the scope ever had. Status is plain text and
        // stays in SQL; the in-memory checks below remain the authority (case, grace window).
        // ponytail: EF Core SQLite cannot translate DateTimeOffset comparisons, so the admission-grace
        // filter runs in memory; a stored unix-ms column would keep it in SQL when the runs table grows.
        var runs = await db.Runs.AsNoTracking()
            .Where(x => !NeverLeaseEligibleStatuses.Contains(x.Status))
            .Where(x => x.LeaseOwner == null || x.LeaseExpiresUnixMilliseconds == null || x.LeaseExpiresUnixMilliseconds <= nowUnixMilliseconds)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        // Protection + grace come from the shared RecoveryPolicy (plan §4.3 item 5):
        // awaiting_* decision states and terminal runs are never lease-eligible.
        return runs
            .Where(x => !RunStatusMachine.IsTerminal(x.Status) && !RecoveryPolicy.IsAwaitingDecision(x.Status))
            .Where(x => RecoveryPolicy.IsAdmissionGraceElapsed(x.CreatedAt, now))
            .OrderBy(x => x.UpdatedAt).ToList();
    }

    private static readonly string[] NeverLeaseEligibleStatuses =
        ["completed", "failed", "cancelled", .. RecoveryPolicy.AwaitingDecisionStatuses];

    /// <summary>
    /// Persists one resolved run configuration as immutable content. Repeating the
    /// same freeze is safe; a different body is rejected so a restarted run cannot
    /// silently adopt a newly hot-reloaded profile.
    /// </summary>
    public async Task<FrozenRunConfiguration> FreezeRunConfigurationAsync(Guid runId, FrozenRunConfigurationWrite configuration, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        if (string.IsNullOrWhiteSpace(configuration.SchemaVersion)) throw new ArgumentException("Configuration schema version is required.", nameof(configuration));
        if (string.IsNullOrWhiteSpace(configuration.Content)) throw new ArgumentException("Frozen configuration content is required.", nameof(configuration));
        var bindings = configuration.Bindings ?? [];
        var schemaVersion = configuration.SchemaVersion.Trim();

        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var run = await db.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == runId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException("Run was not found.");
        var bytes = Encoding.UTF8.GetBytes(configuration.Content);
        var requestedHash = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        if (!string.IsNullOrWhiteSpace(run.FrozenConfigurationReference))
        {
            if (!string.Equals(run.FrozenConfigurationHash, requestedHash, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("The run already has a different frozen configuration.");
            }
            return await ReadFrozenConfigurationAsync(run, cancellationToken).ConfigureAwait(false);
        }

        await using var body = new MemoryStream(bytes, writable: false);
        var stored = await _contentStore.PutAsync(new ContentWriteRequest(
            run.TenantId, run.WorkspaceId, "run_configuration", "application/json", body), cancellationToken).ConfigureAwait(false);
        var now = DateTimeOffset.UtcNow;
        // The blob is already stored and its reference is stable, so only the transaction is
        // retried. The compare-and-set on FrozenConfigurationReference makes a retry after an
        // ambiguous commit fall through to the winner path instead of freezing twice.
        return await Persistence.SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            await using var txDb = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            await using var transaction = await txDb.Database.BeginTransactionAsync(ct).ConfigureAwait(false);
            var frozen = await txDb.Runs.Where(x => x.Id == runId && x.FrozenConfigurationReference == null)
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.FrozenConfigurationReference, stored.Value)
                    .SetProperty(x => x.FrozenConfigurationHash, stored.Sha256)
                    .SetProperty(x => x.FrozenConfigurationLength, stored.Length)
                    .SetProperty(x => x.FrozenConfigurationSchemaVersion, schemaVersion)
                    .SetProperty(x => x.FrozenConfigurationAt, now)
                    .SetProperty(x => x.UpdatedAt, now), ct).ConfigureAwait(false);
            if (frozen == 1)
            {
                foreach (var binding in bindings
                    .Where(item => !string.IsNullOrWhiteSpace(item.ConfigurationKind))
                    .GroupBy(item => new { Kind = item.ConfigurationKind.Trim().ToLowerInvariant(), item.ConfigurationVersionId }))
                {
                    var item = binding.First();
                    var exists = await txDb.RunConfigurationBindings.AnyAsync(x => x.RunId == runId
                        && x.ConfigurationKind == binding.Key.Kind
                        && x.ConfigurationVersionId == item.ConfigurationVersionId, ct).ConfigureAwait(false);
                    if (exists) continue;
                    txDb.RunConfigurationBindings.Add(new RunConfigurationBindingRecord
                    {
                        RunId = runId,
                        TenantId = run.TenantId,
                        ConfigurationKind = binding.Key.Kind,
                        ConfigurationId = item.ConfigurationId,
                        ConfigurationVersionId = item.ConfigurationVersionId,
                        ManifestHash = item.ManifestHash ?? string.Empty,
                        BoundAt = now
                    });
                }
                await txDb.SaveChangesAsync(ct).ConfigureAwait(false);
                await transaction.CommitAsync(ct).ConfigureAwait(false);
                return new FrozenRunConfiguration(run.Id.ToString(), schemaVersion, configuration.Content,
                    stored.Value, stored.Sha256, stored.Length, now, bindings.ToArray());
            }

            await transaction.RollbackAsync(ct).ConfigureAwait(false);
            await using var winnerDb = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            var winner = await winnerDb.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == runId, ct).ConfigureAwait(false)
                ?? throw new KeyNotFoundException("Run was not found.");
            if (!string.Equals(winner.FrozenConfigurationHash, requestedHash, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("The run already has a different frozen configuration.");
            }
            return await ReadFrozenConfigurationAsync(winner, ct).ConfigureAwait(false);
        }, cancellationToken).ConfigureAwait(false);
    }

    public async Task<FrozenRunConfiguration?> GetFrozenRunConfigurationAsync(Guid runId, CancellationToken cancellationToken = default)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var run = await db.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == runId, cancellationToken).ConfigureAwait(false);
        if (run is null || string.IsNullOrWhiteSpace(run.FrozenConfigurationReference)) return null;
        return await ReadFrozenConfigurationAsync(run, cancellationToken).ConfigureAwait(false);
    }

    public async Task<RunCheckpoint> SaveRunCheckpointAsync(Guid runId, RunCheckpointWrite checkpoint, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(checkpoint);
        if (checkpoint.ExpectedRevision < 0 || checkpoint.ExpectedRevision == long.MaxValue) throw new ArgumentOutOfRangeException(nameof(checkpoint));
        if (string.IsNullOrWhiteSpace(checkpoint.Phase)) throw new ArgumentException("Checkpoint phase is required.", nameof(checkpoint));
        if (string.IsNullOrWhiteSpace(checkpoint.Content)) throw new ArgumentException("Checkpoint content is required.", nameof(checkpoint));
        var key = string.IsNullOrWhiteSpace(checkpoint.IdempotencyKey)
            ? $"checkpoint:{checkpoint.ExpectedRevision + 1}:{checkpoint.Phase.Trim().ToLowerInvariant()}"
            : checkpoint.IdempotencyKey.Trim();
        if (key.Length > 256) throw new ArgumentException("Checkpoint idempotency key is too long.", nameof(checkpoint));
        var phase = checkpoint.Phase.Trim();
        if (phase.Length > 64) throw new ArgumentException("Checkpoint phase is too long.", nameof(checkpoint));
        var expectedRunStatus = string.IsNullOrWhiteSpace(checkpoint.ExpectedRunStatus)
            ? null
            : checkpoint.ExpectedRunStatus.Trim().ToLowerInvariant();
        if (expectedRunStatus is not null && !RunStatusMachine.IsKnown(expectedRunStatus))
            throw new ArgumentException($"Unknown expected run status '{checkpoint.ExpectedRunStatus}'.", nameof(checkpoint));
        var appliedThroughEventSequence = Math.Max(0, checkpoint.AppliedThroughEventSequence);
        var bytes = Encoding.UTF8.GetBytes(checkpoint.Content);
        var requestedHash = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

        await using var metadataDb = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var run = await metadataDb.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == runId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException("Run was not found.");
        var existing = await metadataDb.RunCheckpoints.AsNoTracking()
            .SingleOrDefaultAsync(x => x.RunId == runId && x.IdempotencyKey == key, cancellationToken).ConfigureAwait(false);
        if (existing is not null)
        {
            return await ReadMatchingCheckpointAsync(existing, runId, checkpoint, phase, requestedHash, appliedThroughEventSequence, cancellationToken).ConfigureAwait(false);
        }

        await using var body = new MemoryStream(bytes, writable: false);
        var stored = await _contentStore.PutAsync(new ContentWriteRequest(
            run.TenantId, run.WorkspaceId, "run_checkpoint", "application/json", body), cancellationToken).ConfigureAwait(false);
        var now = DateTimeOffset.UtcNow;
        var record = new RunCheckpointRecord
        {
            Id = Guid.NewGuid(), TenantId = run.TenantId, WorkspaceId = run.WorkspaceId, RunId = runId,
            Revision = checkpoint.ExpectedRevision + 1, Phase = phase, IdempotencyKey = key,
            ContentReference = stored.Value, ContentHash = stored.Sha256, ContentLength = stored.Length,
            AppliedThroughEventSequence = appliedThroughEventSequence, CreatedAt = now
        };

        // The content reference and the row id are produced above, outside the transaction, so a
        // retry reuses the same stored blob and the same identity instead of writing a second one.
        return await Persistence.SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            await using var transaction = await db.Database.BeginTransactionAsync(ct).ConfigureAwait(false);
            var runUpdate = db.Runs.Where(x => x.Id == runId && x.CheckpointRevision == checkpoint.ExpectedRevision);
            if (expectedRunStatus is not null) runUpdate = runUpdate.Where(x => x.Status == expectedRunStatus);
            if (checkpoint.RequireCompletionUnclaimed) runUpdate = runUpdate.Where(x => x.CompletedAt == null);
            if (!string.IsNullOrWhiteSpace(checkpoint.ExpectedLeaseOwner))
                runUpdate = runUpdate.Where(x => x.LeaseOwner == checkpoint.ExpectedLeaseOwner);
            if (checkpoint.ExpectedRecoveryCount is not null)
                runUpdate = runUpdate.Where(x => x.RecoveryCount == checkpoint.ExpectedRecoveryCount.Value);
            var updated = await runUpdate
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.CurrentCheckpointId, record.Id)
                    .SetProperty(x => x.CheckpointRevision, record.Revision)
                    .SetProperty(x => x.UpdatedAt, now), ct).ConfigureAwait(false);
            if (updated == 1)
            {
                db.RunCheckpoints.Add(record);
                await db.SaveChangesAsync(ct).ConfigureAwait(false);
                await transaction.CommitAsync(ct).ConfigureAwait(false);
                return new RunCheckpoint(record.Id, runId.ToString(), record.Revision, record.Phase, checkpoint.Content,
                    record.ContentReference, record.ContentHash, record.ContentLength, record.AppliedThroughEventSequence, record.IdempotencyKey, record.CreatedAt);
            }

            await transaction.RollbackAsync(ct).ConfigureAwait(false);
            await using var conflictDb = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            var winner = await conflictDb.RunCheckpoints.AsNoTracking()
                .SingleOrDefaultAsync(x => x.RunId == runId && x.IdempotencyKey == key, ct).ConfigureAwait(false);
            if (winner is not null)
            {
                return await ReadMatchingCheckpointAsync(winner, runId, checkpoint, phase, requestedHash, appliedThroughEventSequence, ct).ConfigureAwait(false);
            }
            var actualRevision = await conflictDb.Runs.AsNoTracking().Where(x => x.Id == runId)
                .Select(x => (long?)x.CheckpointRevision).SingleOrDefaultAsync(ct).ConfigureAwait(false);
            if (actualRevision is null) throw new KeyNotFoundException("Run was not found.");
            throw new RunCheckpointConflictException(runId.ToString(), checkpoint.ExpectedRevision, actualRevision.Value);
        }, cancellationToken).ConfigureAwait(false);
    }

    public Task<RunCheckpoint?> GetCurrentRunCheckpointAsync(Guid runId, CancellationToken cancellationToken = default) =>
        SqliteTransientRetry.ReadAsync(async ct =>
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            var run = await db.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == runId, ct).ConfigureAwait(false);
            if (run?.CurrentCheckpointId is not { } checkpointId) return null;
            var checkpoint = await db.RunCheckpoints.AsNoTracking().SingleOrDefaultAsync(x => x.Id == checkpointId && x.RunId == runId, ct).ConfigureAwait(false);
            return checkpoint is null ? null : await ReadCheckpointAsync(checkpoint, ct).ConfigureAwait(false);
        }, cancellationToken);

    public Task<IReadOnlyList<RunDirective>> ListPendingRunDirectivesAsync(Guid runId, CancellationToken cancellationToken = default) =>
        SqliteTransientRetry.ReadAsync<IReadOnlyList<RunDirective>>(async ct =>
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            var rows = await db.RunDirectives.AsNoTracking()
                .Where(x => x.RunId == runId && x.Status == "pending")
                .ToListAsync(ct).ConfigureAwait(false);
            return rows.OrderBy(x => x.CreatedAt).ThenBy(x => x.Id)
                .Select(x => new RunDirective(x.Id, x.SessionId, x.Kind, x.PayloadJson, x.IdempotencyKey))
                .ToList();
        }, cancellationToken);

    public Task<RunDirectiveDrainResult> DrainRunDirectivesAsync(Guid runId, IReadOnlyList<Guid> directiveIds, string drainedStatus, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(directiveIds);
        if (directiveIds.Count == 0) return Task.FromResult(new RunDirectiveDrainResult(0));
        return SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            var now = DateTimeOffset.UtcNow;
            var updated = await db.RunDirectives
                .Where(x => x.RunId == runId && directiveIds.Contains(x.Id) && x.Status == "pending")
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.Status, drainedStatus)
                    .SetProperty(x => x.DrainedAt, now)
                    .SetProperty(x => x.UpdatedAt, now), ct).ConfigureAwait(false);
            return new RunDirectiveDrainResult(updated);
        }, cancellationToken);
    }

    public Task<int> RequeueRunDirectivesAsync(Guid fromRunId, IReadOnlyList<Guid> directiveIds, Guid toRunId, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(directiveIds);
        if (directiveIds.Count == 0 || fromRunId == toRunId) return Task.FromResult(0);
        return SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            var target = await db.Runs.AsNoTracking().Where(x => x.Id == toRunId).Select(x => new { x.SessionId }).SingleOrDefaultAsync(ct).ConfigureAwait(false)
                ?? throw new KeyNotFoundException("Target run was not found.");
            var now = DateTimeOffset.UtcNow;
            // Only pending rows of the same session move; CreatedAt is untouched, so the order survives the move.
            return await db.RunDirectives
                .Where(x => x.RunId == fromRunId && directiveIds.Contains(x.Id) && x.Status == "pending" && x.SessionId == target.SessionId)
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.RunId, toRunId)
                    .SetProperty(x => x.UpdatedAt, now), ct).ConfigureAwait(false);
        }, cancellationToken);
    }

    public Task<RunDirective> EnqueueRunDirectiveAsync(RunDirectiveWrite write, CancellationToken cancellationToken = default) =>
        SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            if (!string.IsNullOrWhiteSpace(write.IdempotencyKey))
            {
                var replay = await db.RunDirectives.AsNoTracking()
                    .FirstOrDefaultAsync(x => x.IdempotencyKey == write.IdempotencyKey, ct).ConfigureAwait(false);
                if (replay is not null)
                    return new RunDirective(replay.Id, replay.SessionId, replay.Kind, replay.PayloadJson, replay.IdempotencyKey);
            }
            var run = await db.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == write.TargetRunId, ct).ConfigureAwait(false)
                ?? throw new KeyNotFoundException("Target run was not found.");
            var row = new RunDirectiveRecord
            {
                Id = Guid.NewGuid(),
                TenantId = run.TenantId,
                WorkspaceId = run.WorkspaceId,
                SessionId = write.SessionId,
                RunId = write.TargetRunId,
                MessageId = write.MessageId,
                Kind = write.Kind,
                Status = "pending",
                PayloadJson = write.PayloadJson,
                IdempotencyKey = write.IdempotencyKey,
                CreatedAt = DateTimeOffset.UtcNow,
                UpdatedAt = DateTimeOffset.UtcNow
            };
            db.RunDirectives.Add(row);
            await db.SaveChangesAsync(ct).ConfigureAwait(false);
            return new RunDirective(row.Id, row.SessionId, row.Kind, row.PayloadJson, row.IdempotencyKey);
        }, cancellationToken);

    public Task<RunLease> TryAcquireRunLeaseAsync(Guid runId, string ownerId, TimeSpan duration, CancellationToken cancellationToken = default)
    {
        var owner = NormalizeLeaseOwner(ownerId);
        var leaseDuration = NormalizeLeaseDuration(duration);
        return SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            var now = DateTimeOffset.UtcNow;
            var expires = now.Add(leaseDuration);
            var nowUnixMilliseconds = now.ToUnixTimeMilliseconds();
            var expiresUnixMilliseconds = expires.ToUnixTimeMilliseconds();
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            var updated = await db.Runs.Where(x => x.Id == runId
                    && x.Status != "completed" && x.Status != "failed" && x.Status != "cancelled"
                    && (x.LeaseOwner == null || x.LeaseExpiresUnixMilliseconds == null || x.LeaseExpiresUnixMilliseconds <= nowUnixMilliseconds || x.LeaseOwner == owner))
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.LeaseOwner, owner)
                    .SetProperty(x => x.LeaseExpiresAt, expires)
                    .SetProperty(x => x.LeaseHeartbeatAt, now)
                    .SetProperty(x => x.LeaseExpiresUnixMilliseconds, expiresUnixMilliseconds)
                    .SetProperty(x => x.LeaseHeartbeatUnixMilliseconds, nowUnixMilliseconds)
                    .SetProperty(x => x.RecoveryCount, x => x.RecoveryCount + 1)
                    .SetProperty(x => x.UpdatedAt, now), ct).ConfigureAwait(false);
            var current = await db.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == runId, ct).ConfigureAwait(false)
                ?? throw new KeyNotFoundException("Run was not found.");
            return new RunLease(runId.ToString(), owner, updated == 1, current.LeaseExpiresAt, current.LeaseHeartbeatAt, current.RecoveryCount);
        }, cancellationToken);
    }

    public Task<bool> HeartbeatRunLeaseAsync(Guid runId, string ownerId, TimeSpan duration, CancellationToken cancellationToken = default)
    {
        var owner = NormalizeLeaseOwner(ownerId);
        var leaseDuration = NormalizeLeaseDuration(duration);
        return SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            var now = DateTimeOffset.UtcNow;
            var nowUnixMilliseconds = now.ToUnixTimeMilliseconds();
            var expiresUnixMilliseconds = now.Add(leaseDuration).ToUnixTimeMilliseconds();
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            var updated = await db.Runs.Where(x => x.Id == runId && x.LeaseOwner == owner && x.LeaseExpiresUnixMilliseconds != null && x.LeaseExpiresUnixMilliseconds > nowUnixMilliseconds)
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.LeaseExpiresAt, now.Add(leaseDuration))
                    .SetProperty(x => x.LeaseHeartbeatAt, now)
                    .SetProperty(x => x.LeaseExpiresUnixMilliseconds, expiresUnixMilliseconds)
                    .SetProperty(x => x.LeaseHeartbeatUnixMilliseconds, nowUnixMilliseconds)
                    .SetProperty(x => x.UpdatedAt, now), ct).ConfigureAwait(false);
            return updated == 1;
        }, cancellationToken);
    }

    public Task ReleaseRunLeaseAsync(Guid runId, string ownerId, CancellationToken cancellationToken = default)
    {
        var owner = NormalizeLeaseOwner(ownerId);
        return SqliteTransientRetry.WriteInTransactionAsync(async ct =>
        {
            var now = DateTimeOffset.UtcNow;
            await using var db = await _dbFactory.CreateDbContextAsync(ct).ConfigureAwait(false);
            await db.Runs.Where(x => x.Id == runId && x.LeaseOwner == owner)
                .ExecuteUpdateAsync(setters => setters
                    .SetProperty(x => x.LeaseOwner, (string?)null)
                    .SetProperty(x => x.LeaseExpiresAt, (DateTimeOffset?)null)
                    .SetProperty(x => x.LeaseHeartbeatAt, (DateTimeOffset?)null)
                    .SetProperty(x => x.LeaseExpiresUnixMilliseconds, (long?)null)
                    .SetProperty(x => x.LeaseHeartbeatUnixMilliseconds, (long?)null)
                    .SetProperty(x => x.UpdatedAt, now), ct).ConfigureAwait(false);
        }, cancellationToken);
    }

    /// <summary>
    /// Appends a durable stream chunk. The run-scoped cursor is independent from the
    /// event journal so a reconnect can replay exactly the user-facing turn output.
    /// </summary>
    public async Task<DurableRunStreamChunk> AppendRunStreamAsync(Guid runId, DurableRunStreamAppend item, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        if (item.TurnId == Guid.Empty) throw new ArgumentException("Stream turn id is required.", nameof(item));
        if (string.IsNullOrWhiteSpace(item.Kind)) throw new ArgumentException("Stream kind is required.", nameof(item));
        if (item.SafeErrorMessage?.Length > 4096) throw new ArgumentException("Safe error message is too long.", nameof(item));
        var key = string.IsNullOrWhiteSpace(item.IdempotencyKey) ? null : item.IdempotencyKey.Trim();
        if (key?.Length > 256) throw new ArgumentException("Stream idempotency key is too long.", nameof(item));
        var kind = item.Kind.Trim().ToLowerInvariant();
        var deltaText = string.IsNullOrEmpty(item.Delta) ? null : item.Delta;
        var usageJson = string.IsNullOrWhiteSpace(item.UsageJson) ? null : item.UsageJson;

        Guid tenantId;
        Guid workspaceId;
        await using (var metadataDb = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false))
        {
            var run = await metadataDb.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == runId, cancellationToken).ConfigureAwait(false)
                ?? throw new KeyNotFoundException("Run was not found.");
            if (key is not null)
            {
                var existing = await metadataDb.RunStream.AsNoTracking().SingleOrDefaultAsync(x => x.RunId == runId && x.IdempotencyKey == key, cancellationToken).ConfigureAwait(false);
                if (existing is not null)
                {
                    return await ReadRunStreamChunkAsync(existing, cancellationToken).ConfigureAwait(false);
                }
            }
            tenantId = run.TenantId;
            workspaceId = run.WorkspaceId;
        }

        ContentReference? delta = null;
        if (deltaText is not null)
        {
            await using var deltaBody = new MemoryStream(Encoding.UTF8.GetBytes(deltaText), writable: false);
            delta = await _contentStore.PutAsync(new ContentWriteRequest(
                tenantId, workspaceId, "run_stream_delta", "text/plain; charset=utf-8", deltaBody), cancellationToken).ConfigureAwait(false);
        }
        ContentReference? usage = null;
        if (usageJson is not null)
        {
            await using var usageBody = new MemoryStream(Encoding.UTF8.GetBytes(usageJson), writable: false);
            usage = await _contentStore.PutAsync(new ContentWriteRequest(
                tenantId, workspaceId, "run_stream_usage", "application/json", usageBody), cancellationToken).ConfigureAwait(false);
        }

        for (var attempt = 1; ; attempt++)
        {
            try
            {
                await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
                if (key is not null)
                {
                    var existing = await db.RunStream.AsNoTracking().SingleOrDefaultAsync(x => x.RunId == runId && x.IdempotencyKey == key, cancellationToken).ConfigureAwait(false);
                    if (existing is not null)
                    {
                        return await ReadRunStreamChunkAsync(existing, cancellationToken).ConfigureAwait(false);
                    }
                }
                await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
                var cursor = await db.RunStreamCursors.SingleOrDefaultAsync(x => x.RunId == runId, cancellationToken).ConfigureAwait(false);
                if (cursor is null)
                {
                    cursor = new RunStreamCursorRecord { RunId = runId, NextSequence = 0, UpdatedAt = DateTimeOffset.UtcNow };
                    db.RunStreamCursors.Add(cursor);
                }
                var now = DateTimeOffset.UtcNow;
                var record = new RunStreamRecord
                {
                    Id = Guid.NewGuid(), TenantId = tenantId, WorkspaceId = workspaceId, RunId = runId,
                    TurnId = item.TurnId, MessageId = item.MessageId, Sequence = cursor.NextSequence + 1,
                    Kind = kind, IdempotencyKey = key,
                    DeltaReference = delta?.Value, DeltaHash = delta?.Sha256, DeltaLength = delta?.Length,
                    UsageReference = usage?.Value, UsageHash = usage?.Sha256, UsageLength = usage?.Length,
                    FinishReason = item.FinishReason, ErrorCategory = item.ErrorCategory, SafeErrorMessage = item.SafeErrorMessage,
                    CreatedAt = now
                };
                cursor.NextSequence = record.Sequence;
                cursor.UpdatedAt = now;
                db.RunStream.Add(record);
                await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
                var chunk = new DurableRunStreamChunk(runId.ToString(), record.TurnId, record.MessageId, record.Sequence, record.Kind,
                    deltaText, usageJson, record.FinishReason, record.ErrorCategory, record.SafeErrorMessage, record.CreatedAt);
                NotifyRunStreamListeners(runId, chunk);
                return chunk;
            }
            catch (DbUpdateConcurrencyException) when (attempt < StreamAppendMaxAttempts)
            {
                await DelayBeforeStreamRetryAsync(attempt, cancellationToken).ConfigureAwait(false);
            }
            catch (DbUpdateException) when (attempt < StreamAppendMaxAttempts)
            {
                await DelayBeforeStreamRetryAsync(attempt, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception exception) when (attempt < StreamAppendMaxAttempts && IsTransientStreamContention(exception))
            {
                await DelayBeforeStreamRetryAsync(attempt, cancellationToken).ConfigureAwait(false);
            }
        }
    }

    public async Task<IReadOnlyList<DurableRunStreamChunk>> ReplayRunStreamAsync(Guid runId, Guid? turnId, long afterSequence, CancellationToken cancellationToken = default)
    {
        if (afterSequence < 0) throw new ArgumentOutOfRangeException(nameof(afterSequence));
        var records = await SqliteTransientRetry.ReadAsync(token => ReplayRunStreamRowsAsync(runId, turnId, afterSequence, token), cancellationToken).ConfigureAwait(false);
        var chunks = new List<DurableRunStreamChunk>(records.Count);
        foreach (var record in records)
        {
            chunks.Add(await ReadRunStreamChunkAsync(record, cancellationToken).ConfigureAwait(false));
        }
        return chunks;
    }

    private async Task<List<RunStreamRecord>> ReplayRunStreamRowsAsync(Guid runId, Guid? turnId, long afterSequence, CancellationToken cancellationToken)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var run = await db.Runs.AsNoTracking().SingleOrDefaultAsync(x => x.Id == runId, cancellationToken).ConfigureAwait(false);
        if (run is null) throw new KeyNotFoundException("Run was not found.");
        var query = db.RunStream.AsNoTracking().Where(x => x.RunId == runId && x.Sequence > afterSequence);
        if (turnId is { } selectedTurn) query = query.Where(x => x.TurnId == selectedTurn);
        return await query.OrderBy(x => x.Sequence).ToListAsync(cancellationToken).ConfigureAwait(false);
    }

    public async Task<ToolExecutionRecord> StartToolExecutionAsync(ToolExecutionStart start, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(start);
        var run = await FindRunAsync(start.RunId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException("Run was not found.");
        var session = await _sessions.FindAsync(start.SessionId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException("Session was not found.");
        var parametersBytes = System.Text.Encoding.UTF8.GetBytes(start.ParametersJson);
        var reference = await _contentStore.PutAsync(
            new ContentWriteRequest(run.TenantId, run.WorkspaceId, "tool_parameters", "application/json", new MemoryStream(parametersBytes)),
            cancellationToken).ConfigureAwait(false);
        var now = DateTimeOffset.UtcNow;
        var record = new ToolExecutionRecord
        {
            Id = Guid.NewGuid(), TenantId = run.TenantId, WorkspaceId = run.WorkspaceId, ProjectId = session.ProjectId,
            SessionId = start.SessionId, RunId = start.RunId, TaskId = start.TaskId, AgentInstanceId = start.AgentInstanceId,
            ApprovalId = start.ApprovalId, ToolId = start.ToolId, Risk = start.Risk, RequiresApproval = start.RequiresApproval,
            Status = "running",
            ParametersHash = Convert.ToHexString(SHA256.HashData(parametersBytes)).ToLowerInvariant(),
            ParametersReference = reference.Value, ParametersLength = reference.Length,
            Attempt = 1, CreatedAt = now, UpdatedAt = now
        };
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        db.ToolExecutions.Add(record);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return record;
    }

    public async Task CompleteToolExecutionAsync(Guid executionId, ToolExecutionCompletion completion, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(completion);
        var run = await FindToolExecutionRunAsync(executionId, cancellationToken).ConfigureAwait(false);
        var resultBytes = System.Text.Encoding.UTF8.GetBytes(completion.ResultJson);
        var reference = await _contentStore.PutAsync(
            new ContentWriteRequest(run.TenantId, run.WorkspaceId, "tool_results", completion.ResultMediaType, new MemoryStream(resultBytes)),
            cancellationToken).ConfigureAwait(false);
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var record = await db.ToolExecutions.SingleOrDefaultAsync(x => x.Id == executionId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException("Tool execution was not found.");
        record.Status = "completed";
        record.ResultReference = reference.Value;
        record.ResultHash = reference.Sha256;
        record.ResultLength = reference.Length;
        record.CompletedAt = DateTimeOffset.UtcNow;
        record.UpdatedAt = record.CompletedAt.Value;
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    public async Task FailToolExecutionAsync(Guid executionId, string errorCategory, string safeMessage, CancellationToken cancellationToken = default)
    {
        var run = await FindToolExecutionRunAsync(executionId, cancellationToken).ConfigureAwait(false);
        var errorJson = JsonSerializer.Serialize(new { error_category = errorCategory, message = safeMessage }, JsonOptions);
        var resultBytes = System.Text.Encoding.UTF8.GetBytes(errorJson);
        var reference = await _contentStore.PutAsync(
            new ContentWriteRequest(run.TenantId, run.WorkspaceId, "tool_results", "application/json", new MemoryStream(resultBytes)),
            cancellationToken).ConfigureAwait(false);
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var record = await db.ToolExecutions.SingleOrDefaultAsync(x => x.Id == executionId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException("Tool execution was not found.");
        record.Status = "failed";
        record.ResultReference = reference.Value;
        record.ResultHash = reference.Sha256;
        record.ResultLength = reference.Length;
        record.CompletedAt = DateTimeOffset.UtcNow;
        record.UpdatedAt = record.CompletedAt.Value;
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    private async Task<RunRecord> FindToolExecutionRunAsync(Guid executionId, CancellationToken cancellationToken)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var runId = await db.ToolExecutions.AsNoTracking().Where(x => x.Id == executionId).Select(x => x.RunId).SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        return await FindRunAsync(runId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException("Run was not found for the tool execution.");
    }

    public async Task ReconcileAsync(CancellationToken cancellationToken = default)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var runs = await db.Runs.AsNoTracking().ToListAsync(cancellationToken).ConfigureAwait(false);
        // One existence read for the whole pass, never one per record: the rescan replays every
        // line of every event file, and the previous per-record AnyAsync cost one round trip per
        // line (measured 3,247 trips / ~55 s mounting one real project scope, which the first page
        // load waits behind). The set keeps the original global event_id test exactly: an event
        // already indexed under a different run stays a skip, not a duplicate-key insert.
        //
        // The sequence set is the other half of the same hazard. AppendEventAsync fsyncs the
        // journal line before it opens the index transaction, so a SQLITE_BUSY at commit leaves
        // the line behind with no row and no advance of the run's counter. The next append reuses
        // that sequence under a new event_id, and an event_id-only test then re-indexes the orphan
        // into UNIQUE(run_id, sequence) — which fails the whole scope mount, so one transient lock
        // turns into a project the user cannot open. The indexed row is authoritative: the run's
        // counter advanced for it.
        var indexed = await db.EventIndex.AsNoTracking()
            .Select(x => new { x.EventId, x.RunId, x.Sequence })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var known = indexed.Select(x => x.EventId).ToHashSet();
        var indexedSequences = indexed.Select(x => (x.RunId, x.Sequence)).ToHashSet();
        // A line can reach the journal while its index row and the run's sequence counter do
        // not (the host stopped between the two writes). Re-indexing the line without moving the
        // counter left the run one append away from a duplicate (run_id, sequence) key, and left
        // the session follow, which reads each run's counter, blind to the row.
        var recoveredHeads = new Dictionary<Guid, long>();
        foreach (var run in runs)
        {
            var path = _paths.EventLog(run.Id);
            if (!File.Exists(path)) continue;
            var bytes = await File.ReadAllBytesAsync(path, cancellationToken).ConfigureAwait(false);
            var offset = 0;
            while (offset < bytes.Length)
            {
                var newline = Array.IndexOf(bytes, (byte)'\n', offset);
                if (newline < 0)
                {
                    _diagnostics.Add($"Ignoring incomplete JSONL tail for run {run.Id}.");
                    break;
                }
                var length = newline - offset + 1;
                try
                {
                    var record = JsonSerializer.Deserialize<EventFileRecord>(bytes.AsSpan(offset, newline - offset), JsonOptions)
                        ?? throw new JsonException("Event record was empty.");
                    var isNewEvent = known.Add(record.EventId);
                    var isNewSequence = indexedSequences.Add((record.RunId, record.Sequence));
                    if (isNewEvent && !isNewSequence)
                        _diagnostics.Add($"Ignoring orphaned JSONL record for run {record.RunId} at byte {offset}: sequence {record.Sequence} is already indexed under another event.");
                    if (isNewEvent && isNewSequence)
                    {
                        db.EventIndex.Add(new EventIndexRecord { EventId = record.EventId, TenantId = run.TenantId, WorkspaceId = run.WorkspaceId, RunId = record.RunId, SessionId = record.SessionId, ProjectId = record.ProjectId, EventType = record.EventType, Severity = record.Severity, Sequence = record.Sequence, TaskId = record.TaskId, ApprovalId = record.ApprovalId, ToolId = record.ToolId, Summary = record.Summary, SchemaVersion = record.Version, PayloadHash = Convert.ToHexString(SHA256.HashData(bytes.AsSpan(offset, newline - offset))).ToLowerInvariant(), RelativeFilePath = Path.Combine("events", run.Id + ".events.jsonl"), ByteOffset = offset, ByteLength = length, Timestamp = record.Timestamp });
                        if (record.RunId == run.Id && record.Sequence > Math.Max(run.LastEventSequence, recoveredHeads.GetValueOrDefault(run.Id)))
                            recoveredHeads[run.Id] = record.Sequence;
                    }
                }
                catch (JsonException)
                {
                    _diagnostics.Add($"Ignoring malformed JSONL record for run {run.Id} at byte {offset}.");
                }
                offset += length;
            }
        }
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        foreach (var (runId, head) in recoveredHeads)
        {
            await db.Runs.Where(x => x.Id == runId && x.LastEventSequence < head)
                .ExecuteUpdateAsync(setters => setters.SetProperty(x => x.LastEventSequence, head), cancellationToken).ConfigureAwait(false);
        }
    }

    public async Task MigrateAsync(CancellationToken cancellationToken = default)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        await db.Database.MigrateAsync(cancellationToken).ConfigureAwait(false);
        await DbContextSchemaBootstrapper.EnsureTablesAsync(db, cancellationToken).ConfigureAwait(false);
        await EnsureRunTableColumnsAsync(db, cancellationToken).ConfigureAwait(false);
        await EnsureToolExecutionColumnsAsync(db, cancellationToken).ConfigureAwait(false);
    }

    // ponytail: SQLite-only additive column alignment for the runtime-owned runs table.
    // EnsureTablesAsync only creates missing tables, so databases created before the
    // full-duplex runtime lack the lease/frozen-configuration columns on RunRecord.
    // PostgreSQL schema stays migration-managed; this helper is SQLite-only.
    private static async Task EnsureRunTableColumnsAsync(LifecycleDbContext db, CancellationToken cancellationToken)
    {
        if (!db.Database.IsSqlite()) return;
        var existing = (await db.Database
                .SqlQueryRaw<string>("SELECT name FROM pragma_table_info('runs')")
                .ToListAsync(cancellationToken).ConfigureAwait(false))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var entityType = db.Model.FindEntityType(typeof(RunRecord))
            ?? throw new InvalidOperationException("RunRecord entity type was not found.");
        foreach (var property in entityType.GetProperties())
        {
            var column = property.GetColumnName();
            if (existing.Contains(column)) continue;
            var type = property.ClrType == typeof(long) || property.ClrType == typeof(long?)
                ? "INTEGER NULL"
                : "TEXT NULL";
#pragma warning disable EF1002 // column/type are model-metadata or literal SQL identifiers
            await db.Database.ExecuteSqlRawAsync($"ALTER TABLE \"runs\" ADD COLUMN \"{EnsureSqliteIdentifier(column)}\" {type}", cancellationToken).ConfigureAwait(false);
#pragma warning restore EF1002
        }
    }

    // SQLite identifiers cannot be bound parameters, so ADD COLUMN interpolates them.
    // Names come from EF model metadata or a hard-coded allow-list; this check is the
    // tripwire that keeps an unexpected character out of the interpolated DDL.
    private static string EnsureSqliteIdentifier(string? name)
    {
        if (string.IsNullOrEmpty(name)
            || name.Any(static c => !(char.IsLetterOrDigit(c) || c == '_')))
        {
            throw new InvalidOperationException($"Unsafe SQLite identifier: {name}");
        }
        return name;
    }

    // SQLite migrations are intentionally additive for local databases that may
    // have been created by an earlier Core build. Keep the durable tool record
    // readable before a restart even when an older migration history omitted one
    // of the governance bindings.
    private static async Task EnsureToolExecutionColumnsAsync(LifecycleDbContext db, CancellationToken cancellationToken)
    {
        if (!db.Database.IsSqlite()) return;

        var existing = (await db.Database
                .SqlQueryRaw<string>("SELECT name FROM pragma_table_info('tool_executions')")
                .ToListAsync(cancellationToken).ConfigureAwait(false))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        var required = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["permission_request_id"] = "TEXT NULL",
            ["authorization_decision_id"] = "TEXT NULL",
            ["capability_lease_id"] = "TEXT NULL",
            ["lease_uses"] = "INTEGER NOT NULL DEFAULT 1",
            ["mutates_workspace"] = "INTEGER NOT NULL DEFAULT 0",
            ["error_category"] = "TEXT NULL",
            ["safe_error_message"] = "TEXT NULL",
            ["workspace_snapshot_id"] = "TEXT NULL",
            ["workspace_snapshot_hash"] = "TEXT NULL",
            ["outcome"] = "TEXT NULL",
            ["retryable"] = "INTEGER NULL",
            ["policy_ref"] = "TEXT NULL",
            ["agent_guidance"] = "TEXT NULL"
        };

        foreach (var (column, definition) in required)
        {
            if (existing.Contains(column)) continue;
#pragma warning disable EF1002 // column is a hard-coded allow-list identifier, definition a literal
            await db.Database.ExecuteSqlRawAsync(
                $"ALTER TABLE \"tool_executions\" ADD COLUMN \"{EnsureSqliteIdentifier(column)}\" {definition}",
                cancellationToken).ConfigureAwait(false);
#pragma warning restore EF1002
        }
    }

    private async Task<(long Offset, int Length)> AppendLineAsync(Guid runId, byte[] record, CancellationToken cancellationToken)
    {
        var path = _paths.EventLog(runId);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        await using var stream = new FileStream(path, FileMode.OpenOrCreate, FileAccess.Write, FileShare.Read, 4096, FileOptions.WriteThrough);
        stream.Seek(0, SeekOrigin.End);
        var offset = stream.Position;
        await stream.WriteAsync(record, cancellationToken).ConfigureAwait(false);
        await stream.WriteAsync("\n"u8.ToArray(), cancellationToken).ConfigureAwait(false);
        await stream.FlushAsync(cancellationToken).ConfigureAwait(false);
        stream.Flush(flushToDisk: true);
        return (offset, checked(record.Length + 1));
    }

    public async Task WriteTaskSnapshotAsync(Guid runId, TaskSnapshotFile snapshot, CancellationToken cancellationToken = default)
    {
        var path = _paths.TaskSnapshot(runId);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            await using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            {
                await JsonSerializer.SerializeAsync(stream, snapshot, JsonOptions, cancellationToken).ConfigureAwait(false);
                await stream.FlushAsync(cancellationToken).ConfigureAwait(false);
                stream.Flush(flushToDisk: true);
            }
            if (File.Exists(path)) File.Replace(temporary, path, null); else File.Move(temporary, path);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    public async Task UpdateTaskAsync(Guid runId, object taskNode, CancellationToken cancellationToken = default)
    {
        var path = _paths.TaskSnapshot(runId);
        TaskSnapshotFile snapshot;
        if (File.Exists(path))
        {
            await using var s = File.OpenRead(path);
            snapshot = await JsonSerializer.DeserializeAsync<TaskSnapshotFile>(s, JsonOptions, cancellationToken).ConfigureAwait(false) ?? new TaskSnapshotFile { RunId = runId };
        }
        else
        {
            snapshot = new TaskSnapshotFile { RunId = runId };
        }
        snapshot.Tasks.Add(taskNode);
        await WriteTaskSnapshotAsync(runId, snapshot, cancellationToken).ConfigureAwait(false);
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var run = await db.Runs.SingleOrDefaultAsync(x => x.Id == runId, cancellationToken).ConfigureAwait(false);
        if (run != null)
        {
            run.TaskRevision++;
            run.UpdatedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
    }

    private async Task<FrozenRunConfiguration> ReadFrozenConfigurationAsync(RunRecord run, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(run.FrozenConfigurationReference)
            || string.IsNullOrWhiteSpace(run.FrozenConfigurationHash)
            || run.FrozenConfigurationLength is not { } length
            || string.IsNullOrWhiteSpace(run.FrozenConfigurationSchemaVersion)
            || run.FrozenConfigurationAt is not { } frozenAt)
        {
            throw new InvalidDataException("Run frozen configuration metadata is incomplete.");
        }
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var bindings = await db.RunConfigurationBindings.AsNoTracking().Where(x => x.RunId == run.Id)
            .OrderBy(x => x.ConfigurationKind).ThenBy(x => x.ConfigurationVersionId).ToListAsync(cancellationToken).ConfigureAwait(false);
        var content = await ReadContentAsync(run.FrozenConfigurationReference, run.FrozenConfigurationHash, length, "application/json", cancellationToken).ConfigureAwait(false);
        return new FrozenRunConfiguration(run.Id.ToString(), run.FrozenConfigurationSchemaVersion, content,
            run.FrozenConfigurationReference, run.FrozenConfigurationHash, length, frozenAt,
            bindings.Select(x => new RunConfigurationBinding(x.ConfigurationKind, x.ConfigurationId, x.ConfigurationVersionId, x.ManifestHash)).ToArray());
    }

    private async Task<RunCheckpoint> ReadCheckpointAsync(RunCheckpointRecord checkpoint, CancellationToken cancellationToken)
    {
        var content = await ReadContentAsync(checkpoint.ContentReference, checkpoint.ContentHash, checkpoint.ContentLength, "application/json", cancellationToken).ConfigureAwait(false);
        return new RunCheckpoint(checkpoint.Id, checkpoint.RunId.ToString(), checkpoint.Revision, checkpoint.Phase, content,
            checkpoint.ContentReference, checkpoint.ContentHash, checkpoint.ContentLength, checkpoint.AppliedThroughEventSequence,
            checkpoint.IdempotencyKey, checkpoint.CreatedAt);
    }

    private async Task<RunCheckpoint> ReadMatchingCheckpointAsync(
        RunCheckpointRecord checkpoint,
        Guid runId,
        RunCheckpointWrite request,
        string phase,
        string requestedHash,
        long appliedThroughEventSequence,
        CancellationToken cancellationToken)
    {
        if (checkpoint.Revision != request.ExpectedRevision + 1
            || !string.Equals(checkpoint.ContentHash, requestedHash, StringComparison.OrdinalIgnoreCase)
            || !string.Equals(checkpoint.Phase, phase, StringComparison.OrdinalIgnoreCase)
            || checkpoint.AppliedThroughEventSequence != appliedThroughEventSequence)
        {
            throw new InvalidOperationException($"Checkpoint idempotency key '{checkpoint.IdempotencyKey}' was reused with different checkpoint data for run '{runId}'.");
        }
        return await ReadCheckpointAsync(checkpoint, cancellationToken).ConfigureAwait(false);
    }

    private async Task<DurableRunStreamChunk> ReadRunStreamChunkAsync(RunStreamRecord record, CancellationToken cancellationToken)
    {
        var delta = string.IsNullOrWhiteSpace(record.DeltaReference)
            ? null
            : await ReadContentAsync(record.DeltaReference, record.DeltaHash ?? string.Empty, record.DeltaLength ?? 0,
                "text/plain; charset=utf-8", cancellationToken).ConfigureAwait(false);
        var usage = string.IsNullOrWhiteSpace(record.UsageReference)
            ? null
            : await ReadContentAsync(record.UsageReference, record.UsageHash ?? string.Empty, record.UsageLength ?? 0,
                "application/json", cancellationToken).ConfigureAwait(false);
        return new DurableRunStreamChunk(record.RunId.ToString(), record.TurnId, record.MessageId, record.Sequence,
            record.Kind, delta, usage, record.FinishReason, record.ErrorCategory, record.SafeErrorMessage, record.CreatedAt);
    }

    private async Task<string> ReadContentAsync(string reference, string hash, long length, string mediaType, CancellationToken cancellationToken)
    {
        await using var stream = await _contentStore.OpenReadAsync(new ContentReference(reference, hash, length, mediaType), cancellationToken).ConfigureAwait(false);
        using var reader = new StreamReader(stream, Encoding.UTF8, detectEncodingFromByteOrderMarks: true, leaveOpen: false);
        return await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
    }

    private static string NormalizeLeaseOwner(string ownerId)
    {
        if (string.IsNullOrWhiteSpace(ownerId)) throw new ArgumentException("Lease owner id is required.", nameof(ownerId));
        var owner = ownerId.Trim();
        if (owner.Length > 256) throw new ArgumentException("Lease owner id is too long.", nameof(ownerId));
        return owner;
    }

    private static TimeSpan NormalizeLeaseDuration(TimeSpan duration)
    {
        if (duration < TimeSpan.FromSeconds(1) || duration > TimeSpan.FromMinutes(30))
        {
            throw new ArgumentOutOfRangeException(nameof(duration), "Lease duration must be between one second and thirty minutes.");
        }
        return duration;
    }

    private static Task DelayBeforeStreamRetryAsync(int attempt, CancellationToken cancellationToken) =>
        Task.Delay(TimeSpan.FromMilliseconds(Math.Min(100, attempt * 10)), cancellationToken);

    private static bool IsTransientStreamContention(Exception exception)
    {
        for (Exception? current = exception; current is not null; current = current.InnerException)
        {
            var type = current.GetType();
            if (type.FullName == "Microsoft.Data.Sqlite.SqliteException"
                && type.GetProperty("SqliteErrorCode")?.GetValue(current) is int sqliteCode
                && (sqliteCode == 5 || sqliteCode == 6))
            {
                return true;
            }
            if (type.FullName == "Npgsql.PostgresException"
                && type.GetProperty("SqlState")?.GetValue(current) is string sqlState
                && (sqlState == "40001" || sqlState == "40P01"))
            {
                return true;
            }
        }
        return false;
    }
}

public sealed record RunStartResultRecord(RunRecord Run, bool Existing);

public sealed class EventFileRecord
{
    public string Version { get; set; } = EventEnvelope.SchemaVersion;
    public Guid EventId { get; set; }
    public Guid RunId { get; set; }
    public Guid SessionId { get; set; }
    public Guid? ProjectId { get; set; }
    public string EventType { get; set; } = string.Empty;
    public string Severity { get; set; } = "info";
    public long Sequence { get; set; }
    public Guid? TaskId { get; set; }
    public Guid? ApprovalId { get; set; }
    public string? ToolId { get; set; }
    public string Summary { get; set; } = string.Empty;
    public DateTimeOffset Timestamp { get; set; }
    public JsonElement Payload { get; set; }
}

public sealed class TaskSnapshotFile
{
    public int Version { get; set; } = 1;
    public Guid RunId { get; set; }
    public long AppliedThroughSeq { get; set; }
    public List<object> Tasks { get; set; } = [];
}

public sealed record RunStartOptions(
    Guid? TurnId,
    long ContextRevision,
    long ConfigurationVersion,
    string ConfigurationHash,
    string PermissionMode,
    string RuntimeProfileId,
    string? InitiatedByPrincipalId = null,
    string? ParentRunId = null,
    string? ParentTaskId = null,
    string RunKind = "root");

// RunStatusMachine lives in TinadecCore.Abstractions (shared Contracts/Abstractions
// layer, plan §3.3 item 3); Lifecycle consumes the shared rules without a local copy.

public sealed class StorageDiagnostics
{
    private const int MaxMessages = 256;
    private readonly ConcurrentQueue<string> _messages = new();
    public IReadOnlyList<string> Messages => _messages.ToArray();
    public void Add(string message)
    {
        _messages.Enqueue(message);
        // 有界：MaterializeAsync 可能在 replay/follow 路径反复跳过同一损坏行，
        // 无界队列会被刷爆；超过上限丢弃最旧消息。
        while (_messages.Count > MaxMessages && _messages.TryDequeue(out _)) { }
    }
}
