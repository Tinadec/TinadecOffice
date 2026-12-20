using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using TinadecCore.Abstractions.Ports;
using TinadecCore.AgentConfiguration;
using TinadecCore.Contracts.Dtos;
using TinadecCore.DmaEA;
using TinadecCore.Lifecycle;
using TinadecCore.Memory;
using TinadecCore.Peers;

namespace TinadecCore.Runtime.DenvBridge;

/// <summary>
/// Host-level implementation of <see cref="IDenvWorkSessionGateway"/> in <c>TinadecCore.Runtime</c>.
/// Routes <c>executor_kind="tinadec_mode"</c> directly into <see cref="IFullDuplexRunCoordinator"/>
/// (with <c>mode_version_id</c>, <c>project_id</c>, <c>permission_mode</c>, <c>actor_companion_id</c>)
/// and <c>executor_kind="external_cli"</c> into <see cref="IExternalAgentAdapterRegistry"/>,
/// projecting streaming events and resolving anti-TOCTOU unified <c>interaction.gate_decided</c>
/// decisions back into Core <see cref="IToolDispatcher.ResumeAsync"/> / run confirmation callbacks.
/// </summary>
public sealed class DenvWorkSessionGateway : IDenvWorkSessionGateway
{
    private readonly IServiceProvider _services;
    private readonly IExternalAgentAdapterRegistry _externalAgents;
    private readonly UnifiedSessionMemoryBackflowService? _memoryBackflow;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<DenvWorkSessionGateway>? _logger;

    private readonly ConcurrentDictionary<string, TrackedDispatch> _dispatches = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, string> _dispatchByThreadId = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, string> _dispatchByOfficeSessionId = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, TrackedGate> _pendingGates = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, DenvInteractionGateResultDto> _gateDecisionsByIdempotency = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, (bool Archived, long ArchivedAt)> _archiveStates = new(StringComparer.Ordinal);

    public DenvWorkSessionGateway(
        IServiceProvider services,
        IExternalAgentAdapterRegistry externalAgents,
        UnifiedSessionMemoryBackflowService? memoryBackflow = null,
        TimeProvider? timeProvider = null,
        ILogger<DenvWorkSessionGateway>? logger = null)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        _externalAgents = externalAgents ?? throw new ArgumentNullException(nameof(externalAgents));
        _memoryBackflow = memoryBackflow;
        _timeProvider = timeProvider ?? TimeProvider.System;
        _logger = logger;
    }

    public async Task<DenvWorkSessionDispatchResultDto> DispatchAsync(
        DenvWorkSessionDispatchRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var dispatchId = string.IsNullOrWhiteSpace(request.DispatchId)
            ? $"dsp_{Guid.NewGuid():N}"
            : request.DispatchId.Trim();
        var threadId = request.ThreadId?.Trim() ?? string.Empty;

        if (string.IsNullOrWhiteSpace(request.Text))
        {
            return RejectDispatch(dispatchId, threadId, request.ExecutorKind, "invalid_request", "Session dispatch text is required.");
        }

        // Non-overridable security boundary: external guests have zero default visibility.
        if (TrustFirstPermissionPolicy.TryParsePrincipal(request.SenderPrincipalKind, out var principal)
            && principal == TrustPrincipalKind.ExternalGuest)
        {
            var boundary = NonOverridableSecurityInvariants.EvaluateHardBoundary(
                hasValidToken: true,
                pathWithinAuthorizedRoot: true,
                principal: principal,
                hasExplicitGuestGrant: false);
            if (!boundary.Allowed)
            {
                return RejectDispatch(dispatchId, threadId, request.ExecutorKind,
                    boundary.DenialCode ?? TrustSecurityDenialCodes.GuestZeroVisibilityDenied,
                    boundary.Message ?? "External guest access denied.");
            }
        }

        var executorKind = DenvWorkExecutorKinds.TryParse(request.ExecutorKind, out var parsedKind)
            ? parsedKind
            : DenvWorkExecutorKind.TinadecMode;

        return executorKind == DenvWorkExecutorKind.ExternalCli
            ? await DispatchExternalCliAsync(dispatchId, threadId, request, cancellationToken).ConfigureAwait(false)
            : await DispatchTinadecModeAsync(dispatchId, threadId, request, cancellationToken).ConfigureAwait(false);
    }

    public async IAsyncEnumerable<DenvWorkSessionStreamEventDto> StreamEventsAsync(
        DenvWorkSessionStreamRequestDto request,
        [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var tracked = ResolveDispatch(request.DispatchId, request.ThreadId, request.OfficeSessionId);
        if (tracked is null)
        {
            yield return new DenvWorkSessionStreamEventDto
            {
                EventType = DenvNodeBusFrameTypes.SessionError,
                DispatchId = request.DispatchId,
                ThreadId = request.ThreadId,
                OfficeSessionId = request.OfficeSessionId,
                Seq = 1,
                Code = "dispatch_not_found",
                Message = $"No tracked work session dispatch found for '{request.DispatchId}'.",
                TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
            };
            yield break;
        }

        var (replay, reader, completed) = tracked.Subscribe(request.AfterSeq);
        long lastSeq = request.AfterSeq;
        foreach (var item in replay)
        {
            lastSeq = item.Seq;
            yield return item;
        }
        if (completed || reader is null) yield break;

        await foreach (var item in reader.ReadAllAsync(cancellationToken).ConfigureAwait(false))
        {
            if (item.Seq <= lastSeq) continue;
            lastSeq = item.Seq;
            yield return item;
        }
    }

    public async Task<DenvWorkSessionSteerResultDto> SteerAsync(
        DenvWorkSessionSteerRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (string.IsNullOrWhiteSpace(request.Guidance))
        {
            return new DenvWorkSessionSteerResultDto
            {
                Accepted = false,
                DispatchId = request.DispatchId,
                OfficeSessionId = request.OfficeSessionId,
                Status = "invalid_request",
                ErrorCode = "invalid_request",
                ErrorMessage = "Steering guidance is required."
            };
        }

        var tracked = ResolveDispatch(request.DispatchId, request.ThreadId, request.OfficeSessionId);
        if (tracked is null)
        {
            return new DenvWorkSessionSteerResultDto
            {
                Accepted = false,
                DispatchId = request.DispatchId,
                OfficeSessionId = request.OfficeSessionId,
                Status = "not_found",
                ErrorCode = "dispatch_not_found",
                ErrorMessage = "No active work session found to steer."
            };
        }

        if (tracked.ExecutorKind == DenvWorkExecutorKind.ExternalCli && tracked.ExternalAdapter is not null)
        {
            var extRes = await tracked.ExternalAdapter.SteerAsync(new ExternalAgentSteerRequestDto
            {
                LocalSessionId = tracked.OfficeSessionId,
                DispatchId = tracked.DispatchId,
                Guidance = request.Guidance.Trim(),
                IdempotencyKey = request.IdempotencyKey
            }, cancellationToken).ConfigureAwait(false);
            return new DenvWorkSessionSteerResultDto
            {
                Accepted = extRes.Accepted,
                DispatchId = tracked.DispatchId,
                OfficeSessionId = tracked.OfficeSessionId,
                Status = extRes.Status,
                ErrorCode = extRes.ErrorCode,
                ErrorMessage = extRes.ErrorMessage
            };
        }

        if (!Guid.TryParse(tracked.OfficeSessionId, out var sessionGuid))
        {
            return new DenvWorkSessionSteerResultDto
            {
                Accepted = false,
                DispatchId = tracked.DispatchId,
                OfficeSessionId = tracked.OfficeSessionId,
                Status = "invalid_session",
                ErrorCode = "invalid_session_id",
                ErrorMessage = "Bound Office session id is not a valid GUID."
            };
        }

        await using var scope = await AcquireProjectOrDefaultScopeAsync(tracked.ProjectId, cancellationToken).ConfigureAwait(false);
        var sp = scope.Services;
        var conversations = sp.GetRequiredService<IConversationStore>();
        var runInterrupts = sp.GetService<IRunInterrupts>();
        var runEngine = sp.GetService<IFullDuplexRunEngine>();
        var storageLifecycle = sp.GetService<StorageLifecycleService>();

        var guidance = request.Guidance.Trim();
        var baseRev = await conversations.GetContextRevisionAsync(sessionGuid, cancellationToken).ConfigureAwait(false);
        var targetRunId = tracked.RunGuid ?? Guid.Empty;
        var patch = await conversations.ApplyContextPatchAsync(
            new ContextPatchRequest(sessionGuid, baseRev, guidance, $"Denv steering for {targetRunId}", targetRunId, Kind: "supplement"),
            cancellationToken).ConfigureAwait(false);
        if (patch.Status == "stale")
        {
            patch = await conversations.ApplyContextPatchAsync(
                new ContextPatchRequest(sessionGuid, patch.CurrentRevision, guidance, $"Denv steering for {targetRunId}", targetRunId, Kind: "supplement"),
                cancellationToken).ConfigureAwait(false);
        }

        if (targetRunId != Guid.Empty)
        {
            runInterrupts?.Request(targetRunId, new RunInterruptRequest(patch.PatchId, guidance, _timeProvider.GetUtcNow()));
            if (storageLifecycle is not null)
            {
                await storageLifecycle.AppendEventAsync(
                    targetRunId,
                    "interaction.steering",
                    new { interaction_id = Guid.NewGuid(), target_run_id = targetRunId, content = guidance, source = "denv_bus" },
                    $"Denv steering injected into run {targetRunId}",
                    "info",
                    cancellationToken: cancellationToken).ConfigureAwait(false);
            }
            if (runEngine is not null)
                await runEngine.EnqueueAsync(targetRunId, cancellationToken).ConfigureAwait(false);
        }

        return new DenvWorkSessionSteerResultDto
        {
            Accepted = true,
            DispatchId = tracked.DispatchId,
            OfficeSessionId = tracked.OfficeSessionId,
            Status = DenvWorkThreadStatuses.Running
        };
    }

    public async Task<DenvWorkSessionCancelResultDto> CancelAsync(
        DenvWorkSessionCancelRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var tracked = ResolveDispatch(request.DispatchId, request.ThreadId, request.OfficeSessionId);
        if (tracked is null)
        {
            return new DenvWorkSessionCancelResultDto
            {
                Cancelled = false,
                DispatchId = request.DispatchId,
                OfficeSessionId = request.OfficeSessionId,
                Status = "not_found",
                ErrorCode = "dispatch_not_found",
                ErrorMessage = "No active work session found to cancel."
            };
        }

        if (tracked.ExecutorKind == DenvWorkExecutorKind.ExternalCli && tracked.ExternalAdapter is not null)
        {
            var extRes = await tracked.ExternalAdapter.CancelAsync(new ExternalAgentCancelRequestDto
            {
                LocalSessionId = tracked.OfficeSessionId,
                DispatchId = tracked.DispatchId,
                Reason = request.Reason
            }, cancellationToken).ConfigureAwait(false);
            return new DenvWorkSessionCancelResultDto
            {
                Cancelled = extRes.Cancelled,
                DispatchId = tracked.DispatchId,
                OfficeSessionId = tracked.OfficeSessionId,
                Status = extRes.Status,
                ErrorCode = extRes.ErrorCode,
                ErrorMessage = extRes.ErrorMessage
            };
        }

        if (tracked.RunGuid is { } runGuid && runGuid != Guid.Empty)
        {
            await using var scope = await AcquireProjectOrDefaultScopeAsync(tracked.ProjectId, cancellationToken).ConfigureAwait(false);
            var coordinator = scope.Services.GetRequiredService<IFullDuplexRunCoordinator>();
            var control = await coordinator.ControlAsync(
                runGuid,
                new RunControlCommand("cancel", $"denv-cancel-{tracked.DispatchId}"),
                cancellationToken).ConfigureAwait(false);
            return new DenvWorkSessionCancelResultDto
            {
                Cancelled = control.Accepted,
                DispatchId = tracked.DispatchId,
                OfficeSessionId = tracked.OfficeSessionId,
                Status = control.Status
            };
        }

        return new DenvWorkSessionCancelResultDto
        {
            Cancelled = false,
            DispatchId = tracked.DispatchId,
            OfficeSessionId = tracked.OfficeSessionId,
            Status = "no_active_run",
            ErrorCode = "no_active_run",
            ErrorMessage = "No active run bound to this dispatch."
        };
    }

    public Task<DenvWorkSessionArchiveResultDto> ArchiveAsync(
        DenvWorkSessionArchiveRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var nowMs = request.ArchivedAt is > 0
            ? request.ArchivedAt.Value
            : _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        var key = !string.IsNullOrWhiteSpace(request.ThreadId) ? request.ThreadId.Trim() : request.OfficeSessionId.Trim();
        if (string.IsNullOrWhiteSpace(key))
        {
            return Task.FromResult(new DenvWorkSessionArchiveResultDto
            {
                Updated = false,
                ErrorCode = "invalid_request",
                ErrorMessage = "thread_id or office_session_id is required."
            });
        }

        _archiveStates[key] = (request.Archived, request.Archived ? nowMs : 0);
        return Task.FromResult(new DenvWorkSessionArchiveResultDto
        {
            Updated = true,
            ThreadId = request.ThreadId ?? string.Empty,
            OfficeSessionId = request.OfficeSessionId ?? string.Empty,
            Archived = request.Archived,
            ArchivedAt = request.Archived ? nowMs : 0
        });
    }

    public async Task<DenvInteractionGateResultDto> SubmitGateDecisionAsync(
        DenvInteractionGateDecisionDto decision,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(decision);
        if (string.IsNullOrWhiteSpace(decision.GateId))
        {
            return new DenvInteractionGateResultDto
            {
                GateId = string.Empty,
                Accepted = false,
                Decision = DenvInteractionGateDecisions.Pending,
                Code = "invalid_request",
                Message = "gate_id is required."
            };
        }

        var gateId = decision.GateId.Trim();
        var idemKey = !string.IsNullOrWhiteSpace(decision.IdempotencyKey)
            ? $"{gateId}:{decision.IdempotencyKey.Trim()}"
            : null;
        if (idemKey is not null && _gateDecisionsByIdempotency.TryGetValue(idemKey, out var cachedResult))
        {
            return cachedResult;
        }

        if (!_pendingGates.TryGetValue(gateId, out var gate))
        {
            return new DenvInteractionGateResultDto
            {
                GateId = gateId,
                Accepted = false,
                Decision = DenvInteractionGateDecisions.Pending,
                Code = "gate_not_found",
                Message = $"Interaction gate '{gateId}' was not found or already resolved."
            };
        }

        var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        if (gate.Request.ExpiresAt > 0 && nowMs > gate.Request.ExpiresAt)
        {
            _pendingGates.TryRemove(gateId, out _);
            return new DenvInteractionGateResultDto
            {
                GateId = gateId,
                Accepted = false,
                Decision = DenvInteractionGateDecisions.Expired,
                Code = "gate_expired",
                Message = $"Interaction gate '{gateId}' has expired."
            };
        }

        // Anti-TOCTOU constant-time nonce check.
        var expectedNonceBytes = Encoding.UTF8.GetBytes(gate.Request.Nonce);
        var actualNonceBytes = Encoding.UTF8.GetBytes((decision.Nonce ?? string.Empty).Trim());
        if (expectedNonceBytes.Length == 0
            || expectedNonceBytes.Length != actualNonceBytes.Length
            || !CryptographicOperations.FixedTimeEquals(expectedNonceBytes, actualNonceBytes))
        {
            return new DenvInteractionGateResultDto
            {
                GateId = gateId,
                Accepted = false,
                Decision = DenvInteractionGateDecisions.Pending,
                Code = "gate_nonce_mismatch",
                Message = "Interaction gate decision nonce does not match the active challenge."
            };
        }

        if (!_pendingGates.TryRemove(gateId, out _))
        {
            if (idemKey is not null && _gateDecisionsByIdempotency.TryGetValue(idemKey, out var raceResult))
                return raceResult;
            return new DenvInteractionGateResultDto
            {
                GateId = gateId,
                Accepted = false,
                Decision = DenvInteractionGateDecisions.Pending,
                Code = "gate_already_decided",
                Message = $"Interaction gate '{gateId}' was already decided."
            };
        }

        var normalizedDecision = DenvInteractionGateDecisions.TryParse(decision.Decision, out var parsedDec)
            ? DenvInteractionGateDecisions.ToWire(parsedDec)
            : DenvInteractionGateDecisions.Rejected;

        DenvInteractionGateResultDto result;
        if (gate.ExternalAdapter is not null)
        {
            result = await gate.ExternalAdapter.SubmitGateDecisionAsync(new ExternalAgentGateDecisionRequestDto
            {
                LocalSessionId = gate.Request.OfficeSessionId,
                GateId = gateId,
                Nonce = decision.Nonce ?? string.Empty,
                Decision = normalizedDecision,
                DecisionPayload = decision.DecisionPayload
            }, cancellationToken).ConfigureAwait(false);
        }
        else
        {
            result = await ResolveNativeGateAsync(gate, decision, normalizedDecision, cancellationToken).ConfigureAwait(false);
        }

        if (idemKey is not null)
            _gateDecisionsByIdempotency[idemKey] = result;

        if (_dispatches.TryGetValue(gate.Request.DispatchId, out var tracked))
        {
            tracked.Publish(new DenvWorkSessionStreamEventDto
            {
                EventType = DenvNodeBusFrameTypes.InteractionGateResult,
                DispatchId = tracked.DispatchId,
                ThreadId = tracked.ThreadId,
                OfficeSessionId = tracked.OfficeSessionId,
                RunId = tracked.RunGuid?.ToString("D"),
                Seq = tracked.NextSeq(),
                GateResult = result,
                TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
            });
        }

        return result;
    }

    public Task<IReadOnlyList<DenvInteractionGateRequestDto>> ListPendingGatesAsync(
        string? threadId = null,
        string? officeSessionId = null,
        CancellationToken cancellationToken = default)
    {
        var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        var list = _pendingGates.Values
            .Where(g => g.Request.ExpiresAt == 0 || g.Request.ExpiresAt >= nowMs)
            .Where(g => string.IsNullOrWhiteSpace(threadId) || string.Equals(g.Request.ThreadId, threadId.Trim(), StringComparison.Ordinal))
            .Where(g => string.IsNullOrWhiteSpace(officeSessionId) || string.Equals(g.Request.OfficeSessionId, officeSessionId.Trim(), StringComparison.OrdinalIgnoreCase))
            .Select(g => g.Request)
            .OrderBy(g => g.CreatedAt)
            .ToList();
        return Task.FromResult<IReadOnlyList<DenvInteractionGateRequestDto>>(list);
    }

    /// <summary>
    /// Registers an active native interaction gate (approval, plan confirm, spec confirm, supervision, question)
    /// and emits <c>interaction.gate_requested</c> on the bound dispatch stream.
    /// </summary>
    public DenvInteractionGateRequestDto RegisterNativeGate(
        string dispatchId,
        string gateKind,
        string title,
        string summary,
        Guid? approvalId = null,
        Guid? executionId = null,
        JsonElement? payload = null,
        TimeSpan? ttl = null)
    {
        var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        var expiresAt = nowMs + (long)(ttl ?? TimeSpan.FromMinutes(10)).TotalMilliseconds;
        var gateId = approvalId is { } aid && aid != Guid.Empty
            ? $"gate_apr_{aid:N}"
            : $"gate_{Guid.NewGuid():N}";
        var nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();

        _dispatches.TryGetValue(dispatchId, out var tracked);
        var req = new DenvInteractionGateRequestDto
        {
            GateId = gateId,
            SpaceId = tracked?.SpaceId ?? string.Empty,
            ConversationId = tracked?.ConversationId ?? string.Empty,
            ThreadId = tracked?.ThreadId ?? string.Empty,
            DispatchId = dispatchId,
            NodeId = tracked?.NodeId ?? string.Empty,
            OfficeSessionId = tracked?.OfficeSessionId ?? string.Empty,
            GateKind = gateKind,
            Title = title,
            Summary = summary,
            Payload = payload,
            Nonce = nonce,
            ExpiresAt = expiresAt,
            CreatedAt = nowMs
        };

        var gate = new TrackedGate(
            Request: req,
            ProjectId: tracked?.ProjectId,
            RunGuid: tracked?.RunGuid,
            ApprovalId: approvalId,
            ExecutionId: executionId,
            ExternalAdapter: null);
        _pendingGates[gateId] = gate;

        tracked?.Publish(new DenvWorkSessionStreamEventDto
        {
            EventType = DenvNodeBusFrameTypes.InteractionGateRequested,
            DispatchId = tracked.DispatchId,
            ThreadId = tracked.ThreadId,
            OfficeSessionId = tracked.OfficeSessionId,
            RunId = tracked.RunGuid?.ToString("D"),
            Seq = tracked.NextSeq(),
            GateRequest = req,
            TimestampUnixMs = nowMs
        });
        return req;
    }

    // ── Native Tinadec Mode Execution ──

    private async Task<DenvWorkSessionDispatchResultDto> DispatchTinadecModeAsync(
        string dispatchId,
        string threadId,
        DenvWorkSessionDispatchRequestDto request,
        CancellationToken ct)
    {
        Guid? parsedProjectId = Guid.TryParse(request.ProjectId?.Trim(), out var pid) && pid != Guid.Empty ? pid : null;
        var scope = await AcquireProjectOrDefaultScopeAsync(parsedProjectId, ct).ConfigureAwait(false);
        try
        {
            var sp = scope.Services;

            var sessionStore = sp.GetRequiredService<ProjectSessionStore>();
            var coordinator = sp.GetRequiredService<IFullDuplexRunCoordinator>();
            var tenant = sp.GetService<ITenantContextAccessor>()?.Current;
            var tenantId = tenant?.TenantId ?? Guid.Empty;

            Guid? modeVersionId = Guid.TryParse(request.ModeVersionId?.Trim(), out var mvid) && mvid != Guid.Empty ? mvid : null;
            if (modeVersionId is null && !string.IsNullOrWhiteSpace(request.ModeSlug))
            {
                var workGw = sp.GetService<ICompanionWorkGateway>() ?? _services.GetService<ICompanionWorkGateway>();
                if (workGw is not null)
                {
                    var modesRes = await workGw.ListModesAsync(null, ct).ConfigureAwait(false);
                    modeVersionId = modesRes.Value?
                        .FirstOrDefault(m => string.Equals(m.Slug, request.ModeSlug.Trim(), StringComparison.OrdinalIgnoreCase))
                        ?.ModeVersionId;
                }
            }

            Guid sessionId;
            string sessionTitle;
            if (Guid.TryParse(request.OfficeSessionId?.Trim(), out var existingSid) && existingSid != Guid.Empty)
            {
                var existing = await sessionStore.GetSessionAsync(existingSid, ct).ConfigureAwait(false);
                if (existing is null && parsedProjectId is null)
                {
                    var located = await TryAcquireScopeContainingSessionAsync(existingSid, ct).ConfigureAwait(false);
                    if (located is not null)
                    {
                        await scope.DisposeAsync().ConfigureAwait(false);
                        scope = located.Value.Scope;
                        sp = scope.Services;
                        sessionStore = sp.GetRequiredService<ProjectSessionStore>();
                        coordinator = sp.GetRequiredService<IFullDuplexRunCoordinator>();
                        tenant = sp.GetService<ITenantContextAccessor>()?.Current;
                        tenantId = tenant?.TenantId ?? Guid.Empty;
                        parsedProjectId = located.Value.ProjectId;
                        existing = located.Value.Session;
                    }
                }
                if (existing is null)
                {
                    return RejectDispatch(dispatchId, threadId, DenvWorkExecutorKinds.TinadecMode, "session_not_found",
                        $"Office session '{existingSid}' was not found.");
                }
                sessionId = existing.Id;
                sessionTitle = existing.Title;
                modeVersionId ??= existing.ModeVersionId;
                parsedProjectId ??= existing.ProjectId;
            }
            else
            {
                var effectiveModeId = modeVersionId ?? await ResolveDefaultModeVersionIdAsync(sp, ct).ConfigureAwait(false);
                if (effectiveModeId is null || effectiveModeId == Guid.Empty)
                {
                    return RejectDispatch(dispatchId, threadId, DenvWorkExecutorKinds.TinadecMode, "agent_mode_not_configured",
                        "No published Agent Mode is configured on this Office node.");
                }
                modeVersionId = effectiveModeId;
                var (nodeKey, templateSlug) = await ResolveConversationIdentityAsync(sp, effectiveModeId.Value, ct).ConfigureAwait(false);
                var title = request.Text.Trim();
                if (title.Length > 72) title = title[..72] + "…";
                var created = await sessionStore.CreateSessionAsync(
                    projectId: parsedProjectId,
                    title: title,
                    modeVersionId: effectiveModeId.Value,
                    conversationNodeKey: nodeKey,
                    conversationTemplateSlug: templateSlug,
                    cancellationToken: ct,
                    permissionMode: ResolveEffectivePermissionMode(request)).ConfigureAwait(false);
                sessionId = created.Id;
                sessionTitle = created.Title;
            }

            Guid? actorCompanionId = Guid.TryParse(request.ActorCompanionId?.Trim(), out var cid) && cid != Guid.Empty ? cid : null;
            if (actorCompanionId is { } boundComp)
            {
                _memoryBackflow?.BindActorCompanion(tenantId, sessionId, boundComp);
            }

            var spaceOptions = request.Worktree is { } wt
                ? new SpaceRunOptions(Worktree: wt, WorkflowModeVersionId: modeVersionId)
                : null;
            var clientMessageId = !string.IsNullOrWhiteSpace(request.IdempotencyKey)
                ? request.IdempotencyKey.Trim()
                : $"denv-session-{dispatchId}";

            RunSubmission submission;
            try
            {
                submission = await coordinator.SubmitAsync(new FullDuplexInvocation(
                    SessionId: sessionId,
                    Content: request.Text.Trim(),
                    ClientMessageId: clientMessageId,
                    PermissionMode: ResolveEffectivePermissionMode(request),
                    TargetRunId: null,
                    ExpectedContextRevision: null,
                    ModeVersionId: modeVersionId,
                    SpaceOptions: spaceOptions), ct).ConfigureAwait(false);
            }
            catch (RunAdmissionException ex)
            {
                return RejectDispatch(dispatchId, threadId, DenvWorkExecutorKinds.TinadecMode, ex.Code.ToLowerInvariant(), ex.Message);
            }
            catch (Exception ex)
            {
                return RejectDispatch(dispatchId, threadId, DenvWorkExecutorKinds.TinadecMode, "dispatch_failed", ex.Message);
            }

            if (actorCompanionId is { } activeComp)
            {
                _memoryBackflow?.BindActorCompanion(tenantId, sessionId, activeComp, submission.RunId);
            }

            var promptContext = request.Text.Trim();
            if (promptContext.Length > 320) promptContext = promptContext[..320];

            var officeSessionIdStr = sessionId.ToString("D");
            var tracked = new TrackedDispatch(
                DispatchId: dispatchId,
                ThreadId: threadId,
                SpaceId: request.SpaceId ?? string.Empty,
                ConversationId: request.ConversationId ?? string.Empty,
                NodeId: string.Empty,
                OfficeSessionId: officeSessionIdStr,
                ProjectId: parsedProjectId,
                RunGuid: submission.RunId,
                ExecutorKind: DenvWorkExecutorKind.TinadecMode,
                ActorCompanionId: actorCompanionId,
                SessionTitle: sessionTitle,
                ModeName: request.ModeSlug ?? "tinadec_mode",
                TenantId: tenantId,
                ExternalAdapter: null,
                PromptContext: promptContext);

            RegisterTrackedDispatch(tracked);
            _ = Task.Run(() => PumpNativeRunStreamAsync(tracked, submission.RunId), CancellationToken.None);

            return new DenvWorkSessionDispatchResultDto
            {
                Accepted = true,
                DispatchId = dispatchId,
                ThreadId = threadId,
                OfficeSessionId = officeSessionIdStr,
                RunId = submission.RunId.ToString("D"),
                ExecutorKind = DenvWorkExecutorKinds.TinadecMode,
                Status = DenvWorkThreadStatuses.Running
            };
        }
        finally
        {
            await scope.DisposeAsync().ConfigureAwait(false);
        }
    }

    private async Task PumpNativeRunStreamAsync(TrackedDispatch tracked, Guid runId)
    {
        var outputBuilder = new StringBuilder();
        var toolOutputBuilder = new StringBuilder();
        try
        {
            await using var scope = await AcquireProjectOrDefaultScopeAsync(tracked.ProjectId, CancellationToken.None).ConfigureAwait(false);
            var sp = scope.Services;
            var coordinator = sp.GetRequiredService<IFullDuplexRunCoordinator>();
            var runDbFactory = sp.GetService<IDbContextFactory<LifecycleDbContext>>();
            var seenApprovalIds = new HashSet<Guid>();

            await foreach (var chunk in coordinator.FollowAsync(runId, turnId: null, afterSequence: 0, CancellationToken.None).ConfigureAwait(false))
            {
                var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
                var kind = (chunk.Kind ?? string.Empty).Trim().ToLowerInvariant();
                switch (kind)
                {
                    case "delta" or "answer_delta" or "answer.delta":
                        if (!string.IsNullOrEmpty(chunk.Delta))
                        {
                            if (outputBuilder.Length < 65536) outputBuilder.Append(chunk.Delta);
                            tracked.Publish(new DenvWorkSessionStreamEventDto
                            {
                                EventType = DenvNodeBusFrameTypes.SessionDelta,
                                DispatchId = tracked.DispatchId,
                                ThreadId = tracked.ThreadId,
                                OfficeSessionId = tracked.OfficeSessionId,
                                RunId = runId.ToString("D"),
                                Seq = tracked.NextSeq(),
                                Delta = chunk.Delta,
                                TimestampUnixMs = nowMs
                            });
                        }
                        break;

                    case "plan_updated" or "worker_assigned" or "task_graph" or "steering":
                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.SessionProgress,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            RunId = runId.ToString("D"),
                            Seq = tracked.NextSeq(),
                            Kind = kind switch
                            {
                                "worker_assigned" => DenvSessionProgressKinds.WorkerAssigned,
                                "plan_updated" => DenvSessionProgressKinds.PlanUpdated,
                                _ => DenvSessionProgressKinds.TaskGraph
                            },
                            Payload = JsonSerializer.SerializeToElement(new { chunk.Kind, chunk.Delta, chunk.Seq }),
                            TimestampUnixMs = nowMs
                        });
                        break;

                    case "tool_call" or "tool_event" or "tool.execution":
                        if (!string.IsNullOrEmpty(chunk.Delta) && toolOutputBuilder.Length < 32768)
                        {
                            toolOutputBuilder.AppendLine(chunk.Delta);
                        }
                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.ChatToolEvent,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            RunId = runId.ToString("D"),
                            Seq = tracked.NextSeq(),
                            Payload = JsonSerializer.SerializeToElement(new { chunk.Kind, chunk.Delta, chunk.Seq }),
                            TimestampUnixMs = nowMs
                        });
                        break;

                    case "awaiting_approval" or "awaiting_user":
                        await EmitPendingApprovalsAsGatesAsync(tracked, runId, runDbFactory, seenApprovalIds).ConfigureAwait(false);
                        break;

                    case "done" or "completed":
                    {
                        var fullOutput = outputBuilder.ToString().Trim();
                        var finalSummary = fullOutput.Length == 0
                            ? "Run completed."
                            : (fullOutput.Length <= 4000 ? fullOutput : fullOutput[..4000] + "...");

                        var extractedArtifacts = DenvSessionArtifactExtractor.Extract(
                            fullOutput,
                            toolOutputBuilder.ToString(),
                            tracked.DispatchId,
                            tracked.PromptContext);

                        foreach (var artifact in extractedArtifacts)
                        {
                            tracked.Publish(new DenvWorkSessionStreamEventDto
                            {
                                EventType = DenvNodeBusFrameTypes.SessionArtifact,
                                DispatchId = tracked.DispatchId,
                                ThreadId = tracked.ThreadId,
                                OfficeSessionId = tracked.OfficeSessionId,
                                RunId = runId.ToString("D"),
                                Seq = tracked.NextSeq(),
                                Artifact = artifact,
                                TimestampUnixMs = nowMs
                            });
                        }

                        if (_memoryBackflow is not null && Guid.TryParse(tracked.OfficeSessionId, out var sid))
                        {
                            await _memoryBackflow.PersistUnifiedCompletionMemoryAsync(
                                tenantId: tracked.TenantId,
                                projectId: tracked.ProjectId,
                                sessionId: sid,
                                runId: runId,
                                sessionTitle: tracked.SessionTitle,
                                modeName: tracked.ModeName,
                                summary: finalSummary,
                                actorCompanionId: tracked.ActorCompanionId).ConfigureAwait(false);
                        }

                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.SessionComplete,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            RunId = runId.ToString("D"),
                            Seq = tracked.NextSeq(),
                            Summary = finalSummary,
                            SessionRef = tracked.OfficeSessionId,
                            Artifacts = extractedArtifacts,
                            TimestampUnixMs = nowMs
                        });
                        tracked.Complete();
                        return;
                    }

                    case "error" or "failed":
                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.SessionError,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            RunId = runId.ToString("D"),
                            Seq = tracked.NextSeq(),
                            Code = chunk.ErrorCategory ?? "run_failed",
                            Message = chunk.SafeErrorMessage ?? "Work session run failed.",
                            TimestampUnixMs = nowMs
                        });
                        tracked.Complete();
                        return;
                }
            }
        }
        catch (Exception ex)
        {
            _logger?.LogDebug(ex, "Native work session stream ended with error for dispatch {DispatchId}.", tracked.DispatchId);
            tracked.Publish(new DenvWorkSessionStreamEventDto
            {
                EventType = DenvNodeBusFrameTypes.SessionError,
                DispatchId = tracked.DispatchId,
                ThreadId = tracked.ThreadId,
                OfficeSessionId = tracked.OfficeSessionId,
                RunId = runId.ToString("D"),
                Seq = tracked.NextSeq(),
                Code = "stream_error",
                Message = ex.Message,
                TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
            });
        }
        finally
        {
            tracked.Complete();
        }
    }

    private async Task EmitPendingApprovalsAsGatesAsync(
        TrackedDispatch tracked,
        Guid runId,
        IDbContextFactory<LifecycleDbContext>? runDbFactory,
        HashSet<Guid> seenApprovalIds)
    {
        if (runDbFactory is null) return;
        try
        {
            await using var db = await runDbFactory.CreateDbContextAsync(CancellationToken.None).ConfigureAwait(false);
            var approvals = await db.ApprovalRequests.AsNoTracking()
                .Where(a => a.RunId == runId && a.Status == "pending")
                .ToListAsync(CancellationToken.None).ConfigureAwait(false);
            foreach (var apr in approvals)
            {
                if (!seenApprovalIds.Add(apr.Id)) continue;
                RegisterNativeGate(
                    dispatchId: tracked.DispatchId,
                    gateKind: DenvInteractionGateKinds.ToolApproval,
                    title: $"Approval required: {apr.ToolId}",
                    summary: apr.Summary ?? $"Tool '{apr.ToolId}' requested approval.",
                    approvalId: apr.Id,
                    executionId: apr.ExecutionId,
                    payload: JsonSerializer.SerializeToElement(new
                    {
                        approval_id = apr.Id,
                        execution_id = apr.ExecutionId,
                        tool_id = apr.ToolId,
                        risk_level = apr.Risk
                    }));
            }
        }
        catch (Exception ex)
        {
            _logger?.LogDebug(ex, "Failed projecting pending approvals as interaction gates for run {RunId}.", runId);
        }
    }

    // ── External CLI Execution ──

    private async Task<DenvWorkSessionDispatchResultDto> DispatchExternalCliAsync(
        string dispatchId,
        string threadId,
        DenvWorkSessionDispatchRequestDto request,
        CancellationToken ct)
    {
        var agentId = (request.ExternalAgentId ?? string.Empty).Trim();
        if (string.IsNullOrWhiteSpace(agentId))
        {
            return RejectDispatch(dispatchId, threadId, DenvWorkExecutorKinds.ExternalCli, "invalid_request",
                "external_agent_id is required when executor_kind is 'external_cli'.");
        }

        var adapter = _externalAgents.FindAdapter(agentId);
        if (adapter is null)
        {
            return RejectDispatch(dispatchId, threadId, DenvWorkExecutorKinds.ExternalCli, "external_agent_not_found",
                $"No external agent adapter registered for '{agentId}'.");
        }

        var workspaceRoot = await ResolveWorkspaceRootAsync(request.ProjectId, ct).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(workspaceRoot))
        {
            return RejectDispatch(dispatchId, threadId, DenvWorkExecutorKinds.ExternalCli, "workspace_not_found",
                $"Authorized project workspace '{request.ProjectId}' was not found on this node.");
        }

        ExternalAgentSessionHandleDto handle;
        try
        {
            handle = await adapter.StartOrResumeAsync(new ExternalAgentSessionStartRequestDto
            {
                LocalSessionId = request.OfficeSessionId,
                DispatchId = dispatchId,
                ThreadId = threadId,
                AgentId = agentId,
                WorkspaceRoot = workspaceRoot!,
                Prompt = request.Text.Trim(),
                PermissionMode = ResolveEffectivePermissionMode(request),
                TrustPolicy = request.TrustPolicy,
                Attachments = request.Attachments
            }, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            return RejectDispatch(dispatchId, threadId, DenvWorkExecutorKinds.ExternalCli, "external_cli_start_failed", ex.Message);
        }

        var tenantId = _services.GetService<ITenantContextAccessor>()?.Current.TenantId ?? Guid.Empty;
        Guid? parsedProjectId = Guid.TryParse(request.ProjectId?.Trim(), out var pid) && pid != Guid.Empty ? pid : null;
        Guid? actorCompanionId = Guid.TryParse(request.ActorCompanionId?.Trim(), out var cid) && cid != Guid.Empty ? cid : null;

        var promptContext = request.Text.Trim();
        if (promptContext.Length > 320) promptContext = promptContext[..320];

        var tracked = new TrackedDispatch(
            DispatchId: dispatchId,
            ThreadId: threadId,
            SpaceId: request.SpaceId ?? string.Empty,
            ConversationId: request.ConversationId ?? string.Empty,
            NodeId: string.Empty,
            OfficeSessionId: handle.LocalSessionId,
            ProjectId: parsedProjectId,
            RunGuid: null,
            ExecutorKind: DenvWorkExecutorKind.ExternalCli,
            ActorCompanionId: actorCompanionId,
            SessionTitle: request.Text.Length <= 72 ? request.Text : request.Text[..72] + "…",
            ModeName: agentId,
            TenantId: tenantId,
            ExternalAdapter: adapter,
            PromptContext: promptContext);

        RegisterTrackedDispatch(tracked);
        _ = Task.Run(() => PumpExternalCliStreamAsync(tracked, adapter, handle.LocalSessionId), CancellationToken.None);

        return new DenvWorkSessionDispatchResultDto
        {
            Accepted = true,
            DispatchId = dispatchId,
            ThreadId = threadId,
            OfficeSessionId = handle.LocalSessionId,
            RunId = handle.LocalSessionId,
            ExecutorKind = DenvWorkExecutorKinds.ExternalCli,
            Status = handle.Status
        };
    }

    private async Task PumpExternalCliStreamAsync(TrackedDispatch tracked, IExternalAgentAdapter adapter, string localSessionId)
    {
        var outputBuilder = new StringBuilder();
        var emittedArtifacts = new List<DenvSessionArtifactDto>();
        var seenArtifactUris = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            await foreach (var evt in adapter.StreamSessionAsync(localSessionId, CancellationToken.None).ConfigureAwait(false))
            {
                var nowMs = evt.TimestampUnixMs > 0 ? evt.TimestampUnixMs : _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
                switch (evt.Kind)
                {
                    case ExternalAgentStreamEventKinds.Delta:
                        if (!string.IsNullOrEmpty(evt.Text) && outputBuilder.Length < 65536)
                        {
                            outputBuilder.Append(evt.Text);
                        }
                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.SessionDelta,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            Seq = tracked.NextSeq(),
                            Delta = evt.Text,
                            TimestampUnixMs = nowMs
                        });
                        break;

                    case ExternalAgentStreamEventKinds.ToolCall or ExternalAgentStreamEventKinds.ToolResult:
                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.ChatToolEvent,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            Seq = tracked.NextSeq(),
                            Payload = evt.Payload,
                            TimestampUnixMs = nowMs
                        });
                        break;

                    case ExternalAgentStreamEventKinds.Progress:
                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.SessionProgress,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            Seq = tracked.NextSeq(),
                            Kind = DenvSessionProgressKinds.TaskGraph,
                            Payload = evt.Payload,
                            TimestampUnixMs = nowMs
                        });
                        break;

                    case ExternalAgentStreamEventKinds.Artifact when evt.Artifact is not null:
                        if (!string.IsNullOrWhiteSpace(evt.Artifact.UriOrBlobId))
                        {
                            seenArtifactUris.Add(evt.Artifact.UriOrBlobId.Trim());
                        }
                        emittedArtifacts.Add(evt.Artifact);
                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.SessionArtifact,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            Seq = tracked.NextSeq(),
                            Artifact = evt.Artifact,
                            TimestampUnixMs = nowMs
                        });
                        break;

                    case ExternalAgentStreamEventKinds.GateRequested when evt.GateRequest is not null:
                        _pendingGates[evt.GateRequest.GateId] = new TrackedGate(
                            Request: evt.GateRequest,
                            ProjectId: tracked.ProjectId,
                            RunGuid: null,
                            ApprovalId: null,
                            ExecutionId: null,
                            ExternalAdapter: adapter);
                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.InteractionGateRequested,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            Seq = tracked.NextSeq(),
                            GateRequest = evt.GateRequest,
                            TimestampUnixMs = nowMs
                        });
                        break;

                    case ExternalAgentStreamEventKinds.Completed:
                    {
                        var streamedText = outputBuilder.ToString().Trim();
                        var rawSummary = !string.IsNullOrWhiteSpace(evt.Text)
                            ? evt.Text.Trim()
                            : streamedText;
                        var finalSummary = string.IsNullOrWhiteSpace(rawSummary)
                            ? "External CLI session completed."
                            : (rawSummary.Length <= 4000 ? rawSummary : rawSummary[..4000] + "...");

                        var combinedOutput = string.IsNullOrWhiteSpace(evt.Text)
                            ? streamedText
                            : string.IsNullOrWhiteSpace(streamedText)
                                ? evt.Text.Trim()
                                : string.Concat(streamedText, "\n", evt.Text.Trim());

                        var extracted = DenvSessionArtifactExtractor.Extract(
                            combinedOutput,
                            null,
                            tracked.DispatchId,
                            tracked.PromptContext);

                        foreach (var artifact in extracted)
                        {
                            if (!string.IsNullOrWhiteSpace(artifact.UriOrBlobId)
                                && !seenArtifactUris.Add(artifact.UriOrBlobId.Trim()))
                            {
                                continue;
                            }
                            emittedArtifacts.Add(artifact);
                            tracked.Publish(new DenvWorkSessionStreamEventDto
                            {
                                EventType = DenvNodeBusFrameTypes.SessionArtifact,
                                DispatchId = tracked.DispatchId,
                                ThreadId = tracked.ThreadId,
                                OfficeSessionId = tracked.OfficeSessionId,
                                Seq = tracked.NextSeq(),
                                Artifact = artifact,
                                TimestampUnixMs = nowMs
                            });
                        }

                        if (_memoryBackflow is not null && !string.IsNullOrWhiteSpace(finalSummary))
                        {
                            await _memoryBackflow.PersistUnifiedCompletionMemoryAsync(
                                tenantId: tracked.TenantId,
                                projectId: tracked.ProjectId,
                                sessionId: null,
                                runId: null,
                                sessionTitle: tracked.SessionTitle,
                                modeName: tracked.ModeName,
                                summary: finalSummary,
                                actorCompanionId: tracked.ActorCompanionId,
                                externalRunKey: tracked.DispatchId).ConfigureAwait(false);
                        }

                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.SessionComplete,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            Seq = tracked.NextSeq(),
                            Summary = finalSummary,
                            SessionRef = !string.IsNullOrWhiteSpace(evt.ExternalSessionId) ? evt.ExternalSessionId : tracked.OfficeSessionId,
                            Artifacts = emittedArtifacts,
                            TimestampUnixMs = nowMs
                        });
                        tracked.Complete();
                        return;
                    }

                    case ExternalAgentStreamEventKinds.Error:
                        tracked.Publish(new DenvWorkSessionStreamEventDto
                        {
                            EventType = DenvNodeBusFrameTypes.SessionError,
                            DispatchId = tracked.DispatchId,
                            ThreadId = tracked.ThreadId,
                            OfficeSessionId = tracked.OfficeSessionId,
                            Seq = tracked.NextSeq(),
                            Code = evt.ErrorCode ?? "external_cli_error",
                            Message = evt.ErrorMessage ?? "External CLI session failed.",
                            TimestampUnixMs = nowMs
                        });
                        tracked.Complete();
                        return;
                }
            }
        }
        finally
        {
            tracked.Complete();
        }
    }

    // ── Unified Gate Decision Callback into Core ──

    private async Task<DenvInteractionGateResultDto> ResolveNativeGateAsync(
        TrackedGate gate,
        DenvInteractionGateDecisionDto decision,
        string normalizedDecision,
        CancellationToken ct)
    {
        await using var scope = await AcquireProjectOrDefaultScopeAsync(gate.ProjectId, ct).ConfigureAwait(false);
        var sp = scope.Services;

            var reason = decision.DecisionPayload is { ValueKind: JsonValueKind.Object } payloadObj
                && payloadObj.TryGetProperty("reason", out var rEl) && rEl.ValueKind == JsonValueKind.String
                ? rEl.GetString()
                : $"Decided via Denv Unified Node Bus by {decision.DecidedByUserId}";

        if (gate.ApprovalId is { } approvalId && approvalId != Guid.Empty)
        {
            var approvalCoord = sp.GetService<IToolApprovalCoordinator>();
            var approvalGate = sp.GetService<IToolApprovalGate>();
            var toolDispatcher = sp.GetService<IToolDispatcher>();
            var runEngine = sp.GetService<IFullDuplexRunEngine>();

            var coreDecision = normalizedDecision == DenvInteractionGateDecisions.Approved ? "approved" : "rejected";
            if (approvalCoord is not null)
            {
                await approvalCoord.DecideAsync(approvalId, coreDecision, reason, ct).ConfigureAwait(false);
            }
            approvalGate?.Resolve(approvalId, coreDecision);

            if (coreDecision == "approved" && gate.ExecutionId is { } execId && execId != Guid.Empty && toolDispatcher is not null)
            {
                await toolDispatcher.ResumeAsync(execId.ToString("D"), ct).ConfigureAwait(false);
            }
            if (gate.RunGuid is { } runId && runId != Guid.Empty && runEngine is not null)
            {
                await runEngine.EnqueueAsync(runId, ct).ConfigureAwait(false);
            }

            return new DenvInteractionGateResultDto
            {
                GateId = gate.Request.GateId,
                Accepted = true,
                Decision = normalizedDecision,
                ResumedRunId = gate.RunGuid?.ToString("D"),
                Message = $"Tool approval '{approvalId:D}' marked {coreDecision}."
            };
        }

        // Plan confirm / spec confirm / supervision review / agent question / browser handoff callback.
        if (Guid.TryParse(gate.Request.OfficeSessionId, out var sessionGuid) && gate.RunGuid is { } targetRunId && targetRunId != Guid.Empty)
        {
            var conversations = sp.GetService<IConversationStore>();
            var storageLifecycle = sp.GetService<StorageLifecycleService>();
            var runEngine = sp.GetService<IFullDuplexRunEngine>();
            var summaryNote = $"[Denv gate:{gate.Request.GateKind}] decision={normalizedDecision}"
                + (string.IsNullOrWhiteSpace(reason) ? string.Empty : $"; note={reason}");

            if (conversations is not null)
            {
                var rev = await conversations.GetContextRevisionAsync(sessionGuid, ct).ConfigureAwait(false);
                await conversations.ApplyContextPatchAsync(
                    new ContextPatchRequest(sessionGuid, rev, summaryNote, $"Gate {gate.Request.GateId}", targetRunId, Kind: "supplement"),
                    ct).ConfigureAwait(false);
            }
            if (storageLifecycle is not null)
            {
                await storageLifecycle.SetRunStatusAsync(targetRunId, "executing", summaryNote, ct).ConfigureAwait(false);
            }
            if (runEngine is not null)
            {
                await runEngine.EnqueueAsync(targetRunId, ct).ConfigureAwait(false);
            }
        }

        return new DenvInteractionGateResultDto
        {
            GateId = gate.Request.GateId,
            Accepted = true,
            Decision = normalizedDecision,
            ResumedRunId = gate.RunGuid?.ToString("D"),
            Message = $"Interaction gate '{gate.Request.GateId}' resolved as {normalizedDecision}."
        };
    }

    // ── Scope & Resolution Helpers ──

    private void RegisterTrackedDispatch(TrackedDispatch tracked)
    {
        _dispatches[tracked.DispatchId] = tracked;
        if (!string.IsNullOrWhiteSpace(tracked.ThreadId))
            _dispatchByThreadId[tracked.ThreadId] = tracked.DispatchId;
        if (!string.IsNullOrWhiteSpace(tracked.OfficeSessionId))
            _dispatchByOfficeSessionId[tracked.OfficeSessionId] = tracked.DispatchId;
    }

    private TrackedDispatch? ResolveDispatch(string? dispatchId, string? threadId, string? officeSessionId)
    {
        if (!string.IsNullOrWhiteSpace(dispatchId) && _dispatches.TryGetValue(dispatchId.Trim(), out var byDisp))
            return byDisp;
        if (!string.IsNullOrWhiteSpace(threadId)
            && _dispatchByThreadId.TryGetValue(threadId.Trim(), out var mappedDisp)
            && _dispatches.TryGetValue(mappedDisp, out var byThread))
            return byThread;
        if (!string.IsNullOrWhiteSpace(officeSessionId)
            && _dispatchByOfficeSessionId.TryGetValue(officeSessionId.Trim(), out var mappedBySess)
            && _dispatches.TryGetValue(mappedBySess, out var bySess))
            return bySess;
        return null;
    }

    private async Task<string?> ResolveWorkspaceRootAsync(string? projectIdRaw, CancellationToken ct)
    {
        var trimmed = projectIdRaw?.Trim() ?? string.Empty;
        if (Guid.TryParse(trimmed, out var projectId) && projectId != Guid.Empty)
        {
            await using var scope = await AcquireProjectOrDefaultScopeAsync(projectId, ct).ConfigureAwait(false);
            if (scope.Services.GetService<ProjectSessionStore>() is { } store)
            {
                var proj = await store.GetProjectAnyStatusAsync(projectId, ct).ConfigureAwait(false);
                if (proj is not null && proj.LifecycleStatus == LifecycleStatuses.Active && !string.IsNullOrWhiteSpace(proj.RootPath))
                    return proj.RootPath;
            }
            return null;
        }

        // Support Denv project IDs (`prj_...`), project names, or authorized workspace root paths.
        await using var defaultScope = await AcquireProjectOrDefaultScopeAsync(null, ct).ConfigureAwait(false);
        if (defaultScope.Services.GetService<ProjectSessionStore>() is { } defaultStore)
        {
            var activeProjects = await defaultStore.ListProjectsAsync(LifecycleStatuses.Active, ct).ConfigureAwait(false);
            var matched = MatchActiveProjectWorkspace(activeProjects, trimmed);
            if (!string.IsNullOrWhiteSpace(matched))
                return matched;
        }

        if (_services.GetService<IStorageScopeRegistry>() is { } registry)
        {
            foreach (var desc in registry.List())
            {
                if (desc.ProjectId is null || desc.ProjectId == Guid.Empty) continue;
                await using var lease = await registry.AcquireAsync(desc.StorageId, ct).ConfigureAwait(false);
                if (lease.Services.GetService<ProjectSessionStore>() is { } pStore)
                {
                    var activeProjects = await pStore.ListProjectsAsync(LifecycleStatuses.Active, ct).ConfigureAwait(false);
                    var matched = MatchActiveProjectWorkspace(activeProjects, trimmed);
                    if (!string.IsNullOrWhiteSpace(matched))
                        return matched;
                }
            }
        }

        return null;
    }

    private static string? MatchActiveProjectWorkspace(IReadOnlyList<ProjectRecord> activeProjects, string projectKey)
    {
        if (activeProjects.Count == 0) return null;

        if (!string.IsNullOrWhiteSpace(projectKey))
        {
            var exact = activeProjects.FirstOrDefault(p =>
                !string.IsNullOrWhiteSpace(p.RootPath)
                && (string.Equals(p.Name, projectKey, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(p.RootPath.TrimEnd('\\', '/'), projectKey.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase)));
            if (exact is not null)
                return exact.RootPath;
        }

        // Denv control-plane dispatches carry Denv project IDs (`prj_...`) rather than Office GUIDs.
        if (string.IsNullOrWhiteSpace(projectKey) || projectKey.StartsWith("prj_", StringComparison.OrdinalIgnoreCase))
        {
            return activeProjects
                .Where(p => !string.IsNullOrWhiteSpace(p.RootPath))
                .OrderByDescending(p => p.UpdatedAt)
                .Select(p => p.RootPath)
                .FirstOrDefault();
        }

        return null;
    }

    private async Task<(ScopeHandle Scope, Guid? ProjectId, SessionRecord Session)?> TryAcquireScopeContainingSessionAsync(
        Guid sessionId,
        CancellationToken ct)
    {
        if (_services.GetService<IStorageScopeRegistry>() is not { } registry)
            return null;

        foreach (var desc in registry.List())
        {
            if (string.Equals(desc.StorageId, "user", StringComparison.OrdinalIgnoreCase))
                continue;
            var lease = await registry.AcquireAsync(desc.StorageId, ct).ConfigureAwait(false);
            if (lease.Services.GetService<ProjectSessionStore>() is { } store)
            {
                var found = await store.GetSessionAsync(sessionId, ct).ConfigureAwait(false);
                if (found is not null)
                {
                    return (new ScopeHandle(lease.Services, lease), desc.ProjectId, found);
                }
            }
            await lease.DisposeAsync().ConfigureAwait(false);
        }

        return null;
    }

    private readonly record struct ScopeHandle(IServiceProvider Services, StorageRuntimeLease? Lease) : IAsyncDisposable
    {
        public ValueTask DisposeAsync() => Lease?.DisposeAsync() ?? ValueTask.CompletedTask;
    }

    private async ValueTask<ScopeHandle> AcquireProjectOrDefaultScopeAsync(Guid? projectId, CancellationToken ct)
    {
        if (_services.GetService<IStorageScopeRegistry>() is { } registry)
        {
            if (projectId is { } pid && pid != Guid.Empty)
            {
                var matching = registry.List().FirstOrDefault(s => s.ProjectId == pid);
                if (matching is not null)
                {
                    var lease = await registry.AcquireAsync(matching.StorageId, ct).ConfigureAwait(false);
                    return new ScopeHandle(lease.Services, lease);
                }
            }
            var userLease = await registry.AcquireAsync("user", ct).ConfigureAwait(false);
            return new ScopeHandle(userLease.Services, userLease);
        }
        return new ScopeHandle(_services, null);
    }

    private static async Task<Guid?> ResolveDefaultModeVersionIdAsync(IServiceProvider sp, CancellationToken ct)
    {
        var cfgDb = sp.GetService<IDbContextFactory<AgentConfigurationDbContext>>();
        var globalCfg = sp.GetService<GlobalAgentConfiguration>();
        var tenant = sp.GetService<ITenantContextAccessor>()?.Current;
        if (cfgDb is not null && globalCfg is not null && tenant is not null)
        {
            return await AgentConfigurationLookup.GetDefaultModeVersionIdAsync(
                cfgDb, globalCfg, tenant.TenantId, tenant.WorkspaceId, ct).ConfigureAwait(false);
        }
        var gw = sp.GetService<ICompanionWorkGateway>();
        if (gw is not null)
        {
            var modes = await gw.ListModesAsync(null, ct).ConfigureAwait(false);
            return modes.Value?.FirstOrDefault()?.ModeVersionId;
        }
        return null;
    }

    private static async Task<(string? NodeKey, string? TemplateSlug)> ResolveConversationIdentityAsync(
        IServiceProvider sp, Guid modeVersionId, CancellationToken ct)
    {
        var cfgDb = sp.GetService<IDbContextFactory<AgentConfigurationDbContext>>();
        var globalCfg = sp.GetService<GlobalAgentConfiguration>();
        var tenant = sp.GetService<ITenantContextAccessor>()?.Current;
        if (cfgDb is null || tenant is null) return (null, null);

        var factory = globalCfg is not null
            ? await AgentConfigurationLookup.SelectModeFactoryAsync(cfgDb, globalCfg, tenant.TenantId, tenant.WorkspaceId, modeVersionId, ct).ConfigureAwait(false)
            : cfgDb;
        await using var db = await factory.CreateDbContextAsync(ct).ConfigureAwait(false);
        var ver = await db.ModeVersions.AsNoTracking()
            .Where(x => x.Id == modeVersionId && x.TenantId == tenant.TenantId && x.WorkspaceId == tenant.WorkspaceId)
            .Select(x => x.SnapshotJson)
            .FirstOrDefaultAsync(ct).ConfigureAwait(false);
        if (ver is null) return (null, null);

        var defs = await db.AgentDefinitions.AsNoTracking()
            .Where(x => x.TenantId == tenant.TenantId && x.WorkspaceId == tenant.WorkspaceId)
            .Select(x => new ConversationIdentityResolver.DefinitionInput(x.Id, x.Slug, x.Layer, x.CapabilitiesJson))
            .ToListAsync(ct).ConfigureAwait(false);
        var id = ConversationIdentityResolver.Resolve(ver, defs);
        return (id?.NodeKey, id?.TemplateSlug);
    }

    private static string ResolveEffectivePermissionMode(DenvWorkSessionDispatchRequestDto request)
    {
        if (request.TrustPolicy is { } tp)
        {
            if (string.Equals(tp.Posture, TrustPermissionPostureValues.OptInStrict, StringComparison.OrdinalIgnoreCase))
                return "ask";
            if (tp.AllowFullAccess && string.Equals(request.PermissionMode, "full-access", StringComparison.OrdinalIgnoreCase))
                return "full-access";
            if (tp.AllowAutoApprove)
                return string.IsNullOrWhiteSpace(request.PermissionMode) ? "auto-approve" : request.PermissionMode.Trim();
        }
        return string.IsNullOrWhiteSpace(request.PermissionMode) ? "auto-approve" : request.PermissionMode.Trim();
    }

    private static DenvWorkSessionDispatchResultDto RejectDispatch(
        string dispatchId,
        string threadId,
        string executorKind,
        string errorCode,
        string errorMessage) => new()
    {
        Accepted = false,
        DispatchId = dispatchId,
        ThreadId = threadId,
        OfficeSessionId = string.Empty,
        ExecutorKind = string.IsNullOrWhiteSpace(executorKind) ? DenvWorkExecutorKinds.TinadecMode : executorKind,
        Status = DenvWorkThreadStatuses.Failed,
        ErrorCode = errorCode,
        ErrorMessage = errorMessage
    };

    private sealed record TrackedGate(
        DenvInteractionGateRequestDto Request,
        Guid? ProjectId,
        Guid? RunGuid,
        Guid? ApprovalId,
        Guid? ExecutionId,
        IExternalAgentAdapter? ExternalAdapter);

    private sealed class TrackedDispatch(
        string DispatchId,
        string ThreadId,
        string SpaceId,
        string ConversationId,
        string NodeId,
        string OfficeSessionId,
        Guid? ProjectId,
        Guid? RunGuid,
        DenvWorkExecutorKind ExecutorKind,
        Guid? ActorCompanionId,
        string SessionTitle,
        string ModeName,
        Guid TenantId,
        IExternalAgentAdapter? ExternalAdapter,
        string PromptContext = "")
    {
        private readonly object _lock = new();
        private readonly List<DenvWorkSessionStreamEventDto> _history = [];
        private readonly List<Channel<DenvWorkSessionStreamEventDto>> _subscribers = [];
        private long _seq;
        private bool _completed;

        public string DispatchId { get; } = DispatchId;
        public string ThreadId { get; } = ThreadId;
        public string SpaceId { get; } = SpaceId;
        public string ConversationId { get; } = ConversationId;
        public string NodeId { get; } = NodeId;
        public string OfficeSessionId { get; } = OfficeSessionId;
        public Guid? ProjectId { get; } = ProjectId;
        public Guid? RunGuid { get; } = RunGuid;
        public DenvWorkExecutorKind ExecutorKind { get; } = ExecutorKind;
        public Guid? ActorCompanionId { get; } = ActorCompanionId;
        public string SessionTitle { get; } = SessionTitle;
        public string ModeName { get; } = ModeName;
        public Guid TenantId { get; } = TenantId;
        public IExternalAgentAdapter? ExternalAdapter { get; } = ExternalAdapter;
        public string PromptContext { get; } = PromptContext;

        public long NextSeq() => Interlocked.Increment(ref _seq);

        public void Publish(DenvWorkSessionStreamEventDto evt)
        {
            lock (_lock)
            {
                if (_completed) return;
                _history.Add(evt);
                foreach (var ch in _subscribers)
                    ch.Writer.TryWrite(evt);
            }
        }

        public (IReadOnlyList<DenvWorkSessionStreamEventDto> Replay, ChannelReader<DenvWorkSessionStreamEventDto>? Reader, bool Completed) Subscribe(long afterSeq)
        {
            lock (_lock)
            {
                var replay = _history.Where(e => e.Seq > afterSeq).ToList();
                if (_completed)
                    return (replay, null, true);

                var ch = Channel.CreateUnbounded<DenvWorkSessionStreamEventDto>();
                _subscribers.Add(ch);
                return (replay, ch.Reader, false);
            }
        }

        public void Complete()
        {
            lock (_lock)
            {
                if (_completed) return;
                _completed = true;
                foreach (var ch in _subscribers)
                    ch.Writer.TryComplete();
                _subscribers.Clear();
            }
        }
    }
}
