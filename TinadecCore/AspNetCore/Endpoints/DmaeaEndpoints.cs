using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TinadecCore.Abstractions.Ports;
using TinadecCore.AgentConfiguration;
using TinadecCore.Contracts.Dtos;
using TinadecCore.DmaEA;
using TinadecCore.Lifecycle;
using TinadecCore.Memory;
using TinadecCore.Runtime;
using TinadecCore.Tools;

namespace TinadecCore.AspNetCore.Endpoints;

/// <summary>
/// DmaEA runtime endpoints: full-duplex SSE invoke-stream, run control, run-scoped
/// projections, agent lineage, context versions, and TOML-driven mode catalogs.
/// The coordinator appends the user message (Desktop never double-writes) and keeps
/// running after a subscriber disconnects. No fake success: without a chat route the
/// invoke-stream returns an error chunk and the run records a run.failed event.
/// </summary>
public static class DmaeaEndpoints
{
    private const int MaxToolExecutionLimit = 1000;

    public static IEndpointRouteBuilder MapDmaeaEndpoints(this IEndpointRouteBuilder app)
    {
        // POST /sessions/{sessionId}/invoke-stream was retired (plan §4.3 item 4):
        // the durable admission path is POST /sessions/{id}/interactions followed by
        // GET /runs/{runId}/stream; no Desktop consumer remains on the legacy wire.

        app.MapGet("/api/v1/runs/{runId}/stream", async (HttpContext context, string runId, Guid? turn_id, long? after_seq, IFullDuplexRunCoordinator coordinator, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var runGuid))
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                await context.Response.WriteAsJsonAsync(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." }, ct);
                return;
            }

            var cursor = after_seq ?? 0;
            if (context.Request.Headers.TryGetValue("Last-Event-ID", out var lastEventId)
                && long.TryParse(lastEventId.ToString(), out var headerCursor)) cursor = Math.Max(cursor, headerCursor);
            if (cursor < 0)
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                await context.Response.WriteAsJsonAsync(new { code = "INVALID_STREAM_CURSOR" }, ct);
                return;
            }

            context.Response.ContentType = "text/event-stream";
            context.Response.Headers.CacheControl = "no-cache";
            try
            {
                await foreach (var chunk in coordinator.FollowAsync(runGuid, turn_id, cursor, context.RequestAborted))
                {
                    if (chunk.Kind is "heartbeat")
                    {
                        // Idle keep-alive as an SSE comment: never advances the
                        // client cursor and every parser ignores it by spec.
                        await context.Response.WriteAsync(": heartbeat\n\n", context.RequestAborted);
                        await context.Response.Body.FlushAsync(context.RequestAborted);
                        continue;
                    }
                    await WriteChunkAsync(context, chunk.Seq, chunk.Kind, chunk.OccurredAt == default
                        ? DateTimeOffset.UtcNow
                        : chunk.OccurredAt, new
                    {
                        run_id = chunk.RunId,
                        turn_id = chunk.TurnId,
                        message_id = chunk.MessageId,
                        seq = chunk.Seq,
                        purpose = "dual_layer",
                        kind = chunk.Kind,
                        occurred_at = (chunk.OccurredAt == default ? DateTimeOffset.UtcNow : chunk.OccurredAt).ToString("o"),
                        delta = chunk.Delta,
                        usage = chunk.Usage,
                        finish_reason = chunk.FinishReason,
                        error_category = chunk.ErrorCategory,
                        safe_error_message = chunk.SafeErrorMessage
                    }, context.RequestAborted);
                    await context.Response.Body.FlushAsync(context.RequestAborted);
                }
            }
            catch (KeyNotFoundException)
            {
                if (!context.Response.HasStarted)
                {
                    context.Response.StatusCode = StatusCodes.Status404NotFound;
                    await context.Response.WriteAsJsonAsync(new { code = "NOT_FOUND", message = "Run was not found." }, ct);
                }
            }
            catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested) { }
        });

        app.MapGet("/api/v1/sessions/{sessionId}/orchestration", async (string sessionId, StorageLifecycleService lifecycle, ILifecycleManager manager, ProjectSessionStore sessions, IDbContextFactory<AgentConfigurationDbContext> cfgFactory, CancellationToken ct) =>
        {
            if (!Guid.TryParse(sessionId, out var sessionGuid)) return Results.BadRequest(new { code = "INVALID_SESSION_ID" });
            var session = await sessions.FindAsync(sessionGuid, ct);
            if (session is null) return Results.NotFound(new { code = "NOT_FOUND", message = "Session was not found." });

            var runs = await lifecycle.ListRunsAsync(sessionGuid, ct);
            var run = runs.FirstOrDefault();
            FrozenRunConfigurationV1? frozenRun = null;
            if (run is not null && await manager.GetFrozenRunConfigurationAsync(run.Id.ToString(), ct) is { } frozen)
            {
                try { frozenRun = JsonSerializer.Deserialize<FrozenRunConfigurationV1>(frozen.Content, CheckpointJsonOptions); } catch (JsonException) { }
            }
            // A run is projected from its frozen graph; the current selection is
            // only a preview before the session has any run.
            var declaredGraph = (object?)null;
            if ((run is null ? session.ModeVersionId : frozenRun?.ModeVersionId) is { } modeVersionId)
            {
                await using var cfg = await cfgFactory.CreateDbContextAsync(ct);
                var snapshotJson = await cfg.ModeVersions.AsNoTracking()
                    .Where(x => x.Id == modeVersionId && x.TenantId == session.TenantId && x.WorkspaceId == session.WorkspaceId)
                    .Select(x => x.SnapshotJson)
                    .FirstOrDefaultAsync(ct);
                declaredGraph = run is null ? OrchestrationGraphProjection.FromSnapshot(snapshotJson)
                    : ProjectFrozenGraph(frozenRun, snapshotJson);
            }
            if (run is null) return Results.Json(new { run = (object?)null, graph = declaredGraph, nodes = Array.Empty<object>(), lanes = Array.Empty<object>(), flows = Array.Empty<object>(), teammates = Array.Empty<object>(), assignments = Array.Empty<object>(), step_results = Array.Empty<object>(), context_packs = Array.Empty<object>(), supervision_findings = Array.Empty<object>() }, options: Options);
            // The snapshot describes one run, so it reads that run's events only, and only the
            // kinds it projects: the desktop refreshes this view after every live event batch,
            // and most of a session's rows are model output deltas it never looks at. Reading the
            // whole session also labelled other runs' step results with this run's id.
            var events = await lifecycle.ReplayRunEventsAsync(sessionGuid, run.Id, ct, SessionOrchestrationEventTypes);
            var checkpointRow = await lifecycle.GetCurrentRunCheckpointAsync(run.Id, ct);
            FullDuplexCheckpointV1? checkpoint = null;
            if (checkpointRow is not null)
            {
                try { checkpoint = System.Text.Json.JsonSerializer.Deserialize<FullDuplexCheckpointV1>(checkpointRow.Content, CheckpointJsonOptions); } catch { }
            }
            static string LaneOfTaskSession(DurableTaskNode task) =>
                string.IsNullOrWhiteSpace(task.LaneKey) ? "main" : task.LaneKey.Trim();
            var taskLaneById = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (checkpoint is not null)
            {
                foreach (var task in checkpoint.Tasks)
                {
                    taskLaneById.TryAdd(task.TaskKey, LaneOfTaskSession(task));
                    taskLaneById.TryAdd(task.TaskId.ToString(), LaneOfTaskSession(task));
                }
            }
            var lanes = checkpoint is null
                ? new List<object>()
                : (checkpoint.Lanes.Count > 0
                    ? checkpoint.Lanes.Select(l => (object)new
                    {
                        lane_key = l.LaneKey,
                        status = l.Status,
                        escalated = l.Escalated,
                        task_keys = checkpoint.Tasks.Where(t => LaneOfTaskSession(t) == l.LaneKey).Select(t => t.TaskKey).ToList(),
                        waits = checkpoint.Tasks.Where(t => LaneOfTaskSession(t) == l.LaneKey)
                            .SelectMany(t => t.Waits.Select(w => new
                            {
                                waiting_task = t.TaskKey,
                                lane = w.LaneKey,
                                predicate = w.Predicate,
                                required_criteria = w.RequiredCriteria,
                                facts_hash = w.ObservedFactsHash
                            })).ToList()
                    }).ToList()
                    : new List<object>
                    {
                        new
                        {
                            lane_key = "main",
                            status = checkpoint.Phase,
                            escalated = false,
                            task_keys = checkpoint.Tasks.Select(t => t.TaskKey).ToList(),
                            waits = Array.Empty<object>()
                        }
                    });
            var nodes = CheckpointTaskNodes(checkpoint, run.Id.ToString(), sessionId, LaneOfTaskSession, null, run.CreatedAt) ?? events.Where(e => e.EventType is "task.assigned" or "step.result.created" or "worker.completed" or "worker.blocked" or "worker.failed")
                .Select(e =>
                {
                    var nodeId = PayloadString(e.Payload, "task_id") ?? PayloadString(e.Payload, "task_node_id") ?? "";
                    return new
                    {
                        id = nodeId,
                        graph_id = PayloadString(e.Payload, "graph_id"),
                        run_id = run.Id.ToString(),
                        session_id = sessionId,
                        title = PayloadString(e.Payload, "title") ?? "",
                        description = PayloadString(e.Payload, "description") ?? "",
                        status = e.EventType switch
                        {
                            "worker.failed" => "failed",
                            "worker.blocked" => "blocked",
                            "worker.completed" or "step.result.created" => PayloadString(e.Payload, "status") ?? "completed",
                            _ => "assigned"
                        },
                        lane_key = taskLaneById.TryGetValue(nodeId, out var nodeLane) ? nodeLane : "main",
                        priority = 1,
                        risk = "medium",
                        success_criteria = Array.Empty<string>(),
                        dependencies = Array.Empty<string>(),
                        required_capabilities = Array.Empty<string>(),
                        created_at = e.Timestamp,
                        updated_at = e.Timestamp
                    };
                })
                .Cast<object>().ToList();
            var stepResults = events.Where(e => e.EventType == "step.result.created")
                .Select(e => new
                {
                    id = PayloadString(e.Payload, "task_node_id"),
                    run_id = run.Id.ToString(),
                    task_node_id = PayloadString(e.Payload, "task_node_id"),
                    agent_id = PayloadString(e.Payload, "agent_id") ?? "",
                    status = PayloadString(e.Payload, "status") ?? "completed",
                    summary = PayloadString(e.Payload, "summary") ?? "",
                    evidence = PayloadArray(e.Payload, "evidence"),
                    created_at = e.Timestamp
                })
                .ToList();
            return Results.Json(new
            {
                run = new
                {
                    id = run.Id.ToString(),
                    session_id = sessionId,
                    user_message_id = run.TriggerMessageId.ToString(),
                    status = run.Status,
                    summary = run.Summary ?? "",
                    created_at = run.CreatedAt,
                    updated_at = run.UpdatedAt
                },
                graph = declaredGraph,
                nodes,
                lanes,
                flows = OrchestrationGraphProjection.FlowsFromCheckpoint(checkpoint, frozenRun?.Graph?.ConversationTemplateSlug),
                teammates = FullDuplexRunEngine.ProjectTeammateSnapshots(checkpoint),
                assignments = Array.Empty<object>(),
                step_results = stepResults,
                context_packs = Array.Empty<object>(),
                supervision_findings = Array.Empty<object>()
            }, options: Options);
        });

        // run_id narrows the replay to one run in the index query; limit keeps the most recent
        // rows (still in sequence order). runId is accepted for clients written before snake_case.
        app.MapGet("/api/v1/sessions/{sessionId}/tool-executions", async (string sessionId, HttpRequest request, StorageLifecycleService lifecycle, ProjectSessionStore sessions, CancellationToken ct) =>
        {
            if (!Guid.TryParse(sessionId, out var sessionGuid)) return Results.BadRequest(new { code = "INVALID_SESSION_ID" });
            var runText = request.Query["run_id"].FirstOrDefault() ?? request.Query["runId"].FirstOrDefault();
            Guid? runGuid = null;
            if (!string.IsNullOrWhiteSpace(runText))
            {
                if (!Guid.TryParse(runText, out var parsedRun)) return Results.BadRequest(new { code = "INVALID_RUN_ID" });
                runGuid = parsedRun;
            }
            int? limit = null;
            var limitText = request.Query["limit"].FirstOrDefault();
            if (!string.IsNullOrWhiteSpace(limitText))
            {
                if (!int.TryParse(limitText, out var parsedLimit) || parsedLimit < 1) return Results.BadRequest(new { code = "INVALID_LIMIT" });
                limit = Math.Min(parsedLimit, MaxToolExecutionLimit);
            }
            if (await sessions.FindAsync(sessionGuid, ct) is null) return Results.NotFound(new { code = "NOT_FOUND", message = "Session was not found." });
            var events = runGuid is { } run
                ? await lifecycle.ReplayRunEventsAsync(sessionGuid, run, ct, ToolTimelineEventTypes)
                : await lifecycle.ReplayEventsAsync(sessionGuid, 0, ct, ToolTimelineEventTypes);
            var items = BuildToolExecutionTimeline(events, sessionId);
            IReadOnlyList<object> page = limit is { } take && items.Count > take ? items.Skip(items.Count - take).ToList() : items;
            return Results.Ok(page);
        });

        app.MapGet("/api/v1/sessions/{sessionId}/task-nodes", async (string sessionId, StorageLifecycleService lifecycle, ProjectSessionStore sessions, CancellationToken ct) =>
        {
            if (!Guid.TryParse(sessionId, out var sessionGuid)) return Results.BadRequest(new { code = "INVALID_SESSION_ID" });
            if (await sessions.FindAsync(sessionGuid, ct) is null) return Results.NotFound(new { code = "NOT_FOUND", message = "Session was not found." });
            var events = await lifecycle.ReplayEventsAsync(sessionGuid, 0, ct, TaskNodeEventTypes);
            var nodes = events.Where(e => e.EventType is "task.assigned" or "step.result.created" or "worker.completed" or "worker.blocked" or "worker.failed").Select(e => new
            {
                id = PayloadString(e.Payload, "task_id") ?? PayloadString(e.Payload, "task_node_id"),
                graph_id = PayloadString(e.Payload, "graph_id") ?? "",
                run_id = PayloadString(e.Payload, "run_id") ?? "",
                session_id = sessionId,
                title = PayloadString(e.Payload, "title") ?? "",
                description = PayloadString(e.Payload, "description") ?? "",
                status = e.EventType switch
                {
                    "worker.failed" => "failed",
                    "worker.blocked" => "blocked",
                    "worker.completed" or "step.result.created" => PayloadString(e.Payload, "status") ?? "completed",
                    _ => "assigned"
                },
                priority = 1,
                risk = "medium",
                success_criteria = Array.Empty<string>(),
                dependencies = Array.Empty<string>(),
                required_capabilities = Array.Empty<string>(),
                created_at = e.Timestamp,
                updated_at = e.Timestamp
            }).ToList();
            return Results.Ok(nodes);
        });

        app.MapPost("/api/v1/runs/{runId}/control", async (string runId, RunControlRequest? request, IFullDuplexRunCoordinator coordinator, ITerminalSessionControl terminalSessions, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var runGuid)) return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });
            if (request is null || string.IsNullOrWhiteSpace(request.Action)) return Results.BadRequest(new { code = "INVALID_RUN_CONTROL", message = "Action is required." });
            try
            {
                var result = await coordinator.ControlAsync(runGuid, new RunControlCommand(request.Action, request.ClientControlId, request.ExpectedContextRevision), ct);
                // A cancelled run must not leave long-lived terminal processes behind.
                var killedSessions = 0;
                if (string.Equals(request.Action, "cancel", StringComparison.OrdinalIgnoreCase) && result.Accepted)
                {
                    killedSessions = await terminalSessions.KillForRunAsync(runGuid, ct).ConfigureAwait(false);
                }
                return Results.Ok(new { run_id = result.RunId, status = result.Status, action = result.Action, accepted = result.Accepted, killed_terminal_sessions = killedSessions });
            }
            catch (RunAdmissionException ex)
            {
                return ex.Code switch
                {
                    "RUN_NOT_ACTIVE" => Results.Conflict(new { code = ex.Code, message = ex.Message }),
                    _ => Results.BadRequest(new { code = ex.Code, message = ex.Message })
                };
            }
            catch (KeyNotFoundException ex)
            {
                return Results.NotFound(new { code = "NOT_FOUND", message = ex.Message });
            }
        });

        app.MapGet("/api/v1/runs/{runId}/teammates", async (string runId, IServiceProvider services, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var runGuid))
                return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });

            var control = services.GetService<ITeammateControlPort>()
                ?? services.GetService<IFullDuplexRunEngine>() as ITeammateControlPort;
            if (control is null)
                return Results.Json(new { code = "SERVICE_UNAVAILABLE", message = "Teammate control port is unavailable." }, statusCode: StatusCodes.Status503ServiceUnavailable);

            try
            {
                var result = await control.ListTeammatesAsync(runGuid, ct).ConfigureAwait(false);
                return Results.Json(result, Options);
            }
            catch (TeammateControlException ex)
            {
                return Results.Json(new { code = ex.Code, message = ex.Message }, statusCode: ex.StatusCode);
            }
        })
        .Produces<TeammateListResponseDto>(StatusCodes.Status200OK)
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status404NotFound);

        app.MapPost("/api/v1/runs/{runId}/teammates/{handle}/steer", async (string runId, string handle, HttpRequest httpRequest, IServiceProvider services, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var runGuid))
                return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });

            TeammateSteerRequestDto? body = null;
            try
            {
                if (httpRequest.ContentLength is null or > 0)
                {
                    body = await JsonSerializer.DeserializeAsync<TeammateSteerRequestDto>(httpRequest.Body, Options, ct).ConfigureAwait(false);
                }
            }
            catch (JsonException)
            {
                return Results.BadRequest(new { code = "INVALID_PAYLOAD", message = "Request body must be valid JSON." });
            }

            if (body is null || string.IsNullOrWhiteSpace(body.Message))
                return Results.BadRequest(new { code = "INVALID_STEER_MESSAGE", message = "Steer message is required." });

            var control = services.GetService<ITeammateControlPort>()
                ?? services.GetService<IFullDuplexRunEngine>() as ITeammateControlPort;
            if (control is null)
                return Results.Json(new { code = "SERVICE_UNAVAILABLE", message = "Teammate control port is unavailable." }, statusCode: StatusCodes.Status503ServiceUnavailable);

            try
            {
                var receipt = await control.SteerTeammateAsync(runGuid, handle, body, ct).ConfigureAwait(false);
                return Results.Json(receipt, Options);
            }
            catch (TeammateControlException ex)
            {
                return Results.Json(new { code = ex.Code, message = ex.Message }, statusCode: ex.StatusCode);
            }
        })
        .Produces<TeammateSteerReceiptDto>(StatusCodes.Status200OK)
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

        app.MapPost("/api/v1/runs/{runId}/teammates/{handle}/pause", async (string runId, string handle, HttpRequest httpRequest, IServiceProvider services, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var runGuid))
                return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });

            TeammatePauseRequestDto? body = null;
            if (httpRequest.ContentLength is > 0)
            {
                try
                {
                    body = await JsonSerializer.DeserializeAsync<TeammatePauseRequestDto>(httpRequest.Body, Options, ct).ConfigureAwait(false);
                }
                catch (JsonException)
                {
                    return Results.BadRequest(new { code = "INVALID_PAYLOAD", message = "Request body must be valid JSON." });
                }
            }

            var control = services.GetService<ITeammateControlPort>()
                ?? services.GetService<IFullDuplexRunEngine>() as ITeammateControlPort;
            if (control is null)
                return Results.Json(new { code = "SERVICE_UNAVAILABLE", message = "Teammate control port is unavailable." }, statusCode: StatusCodes.Status503ServiceUnavailable);

            try
            {
                var receipt = await control.PauseTeammateAsync(runGuid, handle, body?.Reason, ct).ConfigureAwait(false);
                return Results.Json(receipt, Options);
            }
            catch (TeammateControlException ex)
            {
                return Results.Json(new { code = ex.Code, message = ex.Message }, statusCode: ex.StatusCode);
            }
        })
        .Produces<TeammateControlReceiptDto>(StatusCodes.Status200OK)
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

        app.MapPost("/api/v1/runs/{runId}/teammates/{handle}/resume", async (string runId, string handle, IServiceProvider services, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var runGuid))
                return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });

            var control = services.GetService<ITeammateControlPort>()
                ?? services.GetService<IFullDuplexRunEngine>() as ITeammateControlPort;
            if (control is null)
                return Results.Json(new { code = "SERVICE_UNAVAILABLE", message = "Teammate control port is unavailable." }, statusCode: StatusCodes.Status503ServiceUnavailable);

            try
            {
                var receipt = await control.ResumeTeammateAsync(runGuid, handle, ct).ConfigureAwait(false);
                return Results.Json(receipt, Options);
            }
            catch (TeammateControlException ex)
            {
                return Results.Json(new { code = ex.Code, message = ex.Message }, statusCode: ex.StatusCode);
            }
        })
        .Produces<TeammateControlReceiptDto>(StatusCodes.Status200OK)
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

        app.MapPost("/api/v1/runs/{runId}/side-questions", async (string runId, HttpRequest httpRequest, SideQuestionService sideQuestions, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var parentRunGuid))
                return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });

            SideQuestionHttpRequestDto? body = null;
            try
            {
                if (httpRequest.ContentLength is null or > 0)
                {
                    body = await JsonSerializer.DeserializeAsync<SideQuestionHttpRequestDto>(httpRequest.Body, Options, ct).ConfigureAwait(false);
                }
            }
            catch (JsonException)
            {
                return Results.BadRequest(new { code = "INVALID_PAYLOAD", message = "Request body must be valid JSON." });
            }

            if (body is null || string.IsNullOrWhiteSpace(body.Question))
                return Results.BadRequest(new { code = "invalid_side_question", message = "A side question needs a question." });

            try
            {
                var result = await sideQuestions.AskAsync(
                    new SideQuestionRequest(parentRunGuid, body.Question, body.ClientMessageId),
                    ct).ConfigureAwait(false);
                var payload = new SideQuestionHttpResponseDto
                {
                    RunId = result.RunId,
                    ParentRunId = parentRunGuid,
                    TurnId = result.TurnId,
                    MessageId = result.MessageId,
                    Existing = result.Existing,
                    RunKind = SideQuestionService.RunKind
                };
                return result.Existing
                    ? Results.Json(payload, Options, statusCode: StatusCodes.Status200OK)
                    : Results.Json(payload, Options, statusCode: StatusCodes.Status202Accepted);
            }
            catch (RunAdmissionException ex)
            {
                var status = ex.Code switch
                {
                    "IDEMPOTENCY_KEY_REUSE" => StatusCodes.Status409Conflict,
                    "side_question_unavailable" or "side_question_disabled" => StatusCodes.Status409Conflict,
                    _ => StatusCodes.Status400BadRequest
                };
                return Results.Json(new { code = ex.Code, message = ex.Message }, Options, statusCode: status);
            }
            catch (KeyNotFoundException ex)
            {
                return Results.NotFound(new { code = "NOT_FOUND", message = ex.Message });
            }
        })
        .Produces<SideQuestionHttpResponseDto>(StatusCodes.Status202Accepted)
        .Produces<SideQuestionHttpResponseDto>(StatusCodes.Status200OK)
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict);

        app.MapGet("/api/v1/runs/{runId}/side-questions", async (string runId, IDbContextFactory<LifecycleDbContext> lifecycleDb, ITenantContextAccessor tenant, IConversationStore conversations, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var parentRunGuid))
                return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });

            var scope = tenant.Current;
            await using var db = await lifecycleDb.CreateDbContextAsync(ct).ConfigureAwait(false);
            var parent = await db.Runs.AsNoTracking()
                .SingleOrDefaultAsync(r => r.Id == parentRunGuid && r.TenantId == scope.TenantId && r.WorkspaceId == scope.WorkspaceId, ct)
                .ConfigureAwait(false);
            if (parent is null)
                return Results.NotFound(new { code = "NOT_FOUND", message = "Parent run was not found." });

            var children = await db.Runs.AsNoTracking()
                .Where(r => r.TenantId == scope.TenantId
                    && r.WorkspaceId == scope.WorkspaceId
                    && r.SessionId == parent.SessionId
                    && r.ParentRunId == parentRunGuid
                    && r.RunKind == SideQuestionService.RunKind)
                .OrderBy(r => r.CreatedAt)
                .ToListAsync(ct)
                .ConfigureAwait(false);

            var messages = await conversations.ListMessagesAsync(parent.SessionId, 200, ct).ConfigureAwait(false);
            var messageById = messages.ToDictionary(m => m.Id);
            var assistantByRun = messages
                .Where(m => m.RunId.HasValue && string.Equals(m.Role, "assistant", StringComparison.OrdinalIgnoreCase))
                .GroupBy(m => m.RunId!.Value)
                .ToDictionary(g => g.Key, g => g.OrderBy(m => m.Sequence).Last());

            var items = children.Select(r =>
            {
                string? question = null;
                if (messageById.TryGetValue(r.TriggerMessageId, out var qMsg))
                    question = qMsg.Content;
                assistantByRun.TryGetValue(r.Id, out var aMsg);
                return new SideQuestionItemDto
                {
                    RunId = r.Id,
                    ParentRunId = parentRunGuid,
                    Status = r.Status.ToString().ToLowerInvariant(),
                    Question = question ?? string.Empty,
                    Answer = aMsg?.Content,
                    CreatedAt = r.CreatedAt,
                    UpdatedAt = r.UpdatedAt
                };
            }).ToList();

            return Results.Json(new SideQuestionListResponseDto
            {
                ParentRunId = parentRunGuid,
                SessionId = parent.SessionId,
                Items = items
            }, Options);
        })
        .Produces<SideQuestionListResponseDto>(StatusCodes.Status200OK)
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status404NotFound);

        app.MapGet("/api/v1/runs/{runId}/orchestration", async (string runId, StorageLifecycleService lifecycle, IAgentInstanceService instances, ILifecycleManager manager, IDbContextFactory<AgentConfigurationDbContext> agentConfigFactory, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var runGuid)) return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });
            var run = await lifecycle.FindRunAsync(runGuid, ct);
            if (run is null) return Results.NotFound(new { code = "NOT_FOUND", message = "Run was not found." });

            // Current session preferences must never rewrite an admitted run's
            // declared graph or its conversation identity.
            var frozen = await manager.GetFrozenRunConfigurationAsync(runGuid.ToString(), ct);
            FrozenRunConfigurationV1? parsedFrozen = null;
            if (frozen is not null)
            {
                try { parsedFrozen = System.Text.Json.JsonSerializer.Deserialize<FrozenRunConfigurationV1>(frozen.Content, CheckpointJsonOptions); } catch { }
            }

            var declaredGraph = (object?)null;
            var conversationTemplateSlug = parsedFrozen?.Graph?.ConversationTemplateSlug;
            if (parsedFrozen?.ModeVersionId is { } modeVersionId)
            {
                await using var graphCfg = await agentConfigFactory.CreateDbContextAsync(ct);
                var snapshotJson = await graphCfg.ModeVersions.AsNoTracking()
                    .Where(x => x.Id == modeVersionId && x.TenantId == run.TenantId && x.WorkspaceId == run.WorkspaceId)
                    .Select(x => x.SnapshotJson)
                    .FirstOrDefaultAsync(ct);
                declaredGraph = ProjectFrozenGraph(parsedFrozen, snapshotJson);
            }
            var checkpointRow = await lifecycle.GetCurrentRunCheckpointAsync(runGuid, ct);
            FullDuplexCheckpointV1? checkpoint = null;
            if (checkpointRow is not null)
            {
                try { checkpoint = System.Text.Json.JsonSerializer.Deserialize<FullDuplexCheckpointV1>(checkpointRow.Content, CheckpointJsonOptions); } catch { }
            }
            static string LaneOfTask(DurableTaskNode task) =>
                string.IsNullOrWhiteSpace(task.LaneKey) ? "main" : task.LaneKey.Trim();
            var taskLaneById = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (checkpoint is not null)
            {
                foreach (var task in checkpoint.Tasks)
                {
                    taskLaneById.TryAdd(task.TaskKey, LaneOfTask(task));
                    taskLaneById.TryAdd(task.TaskId.ToString(), LaneOfTask(task));
                }
            }
            var events = await lifecycle.ReplayRunEventsAsync(run.SessionId, runGuid, ct, RunOrchestrationEventTypes);
            // Agent display names for the run's instances (plan 配置体验改造 B)：
            // 前端不再显示 role/slug/GUID 兜底。
            var agentInstanceRows = await instances.ListByRunAsync(runGuid, ct);
            Guid[] instanceDefinitionIds = agentInstanceRows.Select(a => a.AgentDefinitionId).Distinct().ToArray();
            Dictionary<Guid, string> agentDisplayNames;
            if (instanceDefinitionIds.Length > 0)
            {
                await using var agentCfg = await agentConfigFactory.CreateDbContextAsync(ct);
                var nameRows = await agentCfg.AgentDefinitions.AsNoTracking()
                    .Where(x => instanceDefinitionIds.Contains(x.Id))
                    .Select(x => new { x.Id, x.DisplayName })
                    .ToListAsync(ct);
                agentDisplayNames = nameRows.ToDictionary(x => x.Id, x => x.DisplayName);
            }
            else agentDisplayNames = new Dictionary<Guid, string>();
            string DisplayNameFor(RuntimeAgentInstance a) =>
                agentDisplayNames.TryGetValue(a.AgentDefinitionId, out var name) && !string.IsNullOrWhiteSpace(name)
                    ? name
                    : a.Role;
            var instanceNameById = agentInstanceRows.ToDictionary(a => a.Id, DisplayNameFor);
            var nodeAgentNames = agentInstanceRows.Where(a => a.TaskId is not null)
                .GroupBy(a => a.TaskId!.Value)
                .ToDictionary(g => g.Key, g => DisplayNameFor(g.First()));
            var nodes = CheckpointTaskNodes(checkpoint, runGuid.ToString(), run.SessionId.ToString(), LaneOfTask, nodeAgentNames, run.CreatedAt) ?? events.Where(e => e.EventType is "task.dispatched" or "task.assigned" or "worker.completed" or "worker.blocked" or "worker.failed" or "step.result.created").Select(e =>
            {
                var nodeId = PayloadString(e.Payload, "task_id") ?? PayloadString(e.Payload, "task_node_id") ?? "";
                var nodeAgentName = Guid.TryParse(nodeId, out var nodeGuid) && nodeAgentNames.TryGetValue(nodeGuid, out var dn) ? dn : null;
                return new
                {
                    id = nodeId,
                    graph_id = PayloadString(e.Payload, "graph_id") ?? "",
                    run_id = runGuid.ToString(),
                    session_id = run.SessionId.ToString(),
                    title = PayloadString(e.Payload, "title") ?? "",
                    description = PayloadString(e.Payload, "description") ?? "",
                    status = e.EventType switch
                    {
                        "worker.failed" => "failed",
                        "worker.blocked" => "blocked",
                        "worker.completed" or "step.result.created" => PayloadString(e.Payload, "status") ?? "completed",
                        _ => "assigned"
                    },
                    lane_key = taskLaneById.TryGetValue(nodeId, out var nodeLane) ? nodeLane : "main",
                    agent_display_name = nodeAgentName,
                    priority = 1,
                    risk = PayloadString(e.Payload, "risk") ?? "medium",
                    success_criteria = Array.Empty<string>(),
                    dependencies = PayloadArray(e.Payload, "dependencies"),
                    required_capabilities = Array.Empty<string>(),
                    created_at = e.Timestamp,
                    updated_at = e.Timestamp
                };
            }).Cast<object>().ToList();
            var lanes = checkpoint is null
                ? new List<object>()
                : (checkpoint.Lanes.Count > 0
                    ? checkpoint.Lanes.Select(l => (object)new
                    {
                        lane_key = l.LaneKey,
                        status = l.Status,
                        escalated = l.Escalated,
                        task_keys = checkpoint.Tasks.Where(t => LaneOfTask(t) == l.LaneKey).Select(t => t.TaskKey).ToList(),
                        waits = checkpoint.Tasks.Where(t => LaneOfTask(t) == l.LaneKey)
                            .SelectMany(t => t.Waits.Select(w => new
                            {
                                waiting_task = t.TaskKey,
                                lane = w.LaneKey,
                                predicate = w.Predicate,
                                required_criteria = w.RequiredCriteria,
                                facts_hash = w.ObservedFactsHash
                            })).ToList()
                    }).ToList()
                    : new List<object>
                    {
                        new
                        {
                            lane_key = "main",
                            status = checkpoint.Phase,
                            escalated = false,
                            task_keys = checkpoint.Tasks.Select(t => t.TaskKey).ToList(),
                            waits = Array.Empty<object>()
                        }
                    });
            var stepResults = events.Where(e => e.EventType is "worker.completed" or "worker.failed" or "step.result.created").Select(e => new
            {
                id = PayloadString(e.Payload, "task_id") ?? PayloadString(e.Payload, "task_node_id"),
                run_id = runGuid.ToString(),
                task_node_id = PayloadString(e.Payload, "task_id") ?? PayloadString(e.Payload, "task_node_id"),
                agent_id = PayloadString(e.Payload, "agent_instance_id") ?? PayloadString(e.Payload, "agent_id") ?? "",
                status = PayloadString(e.Payload, "status") ?? (e.EventType == "worker.failed" ? "failed" : "completed"),
                summary = PayloadString(e.Payload, "summary") ?? PayloadString(e.Payload, "decision") ?? "",
                evidence = PayloadArray(e.Payload, "evidence"),
                created_at = e.Timestamp
            }).ToList();
            var supervision = events.Where(e => e.EventType is "supervision.requested" or "supervision.completed").Select(e => new
            {
                id = e.EventId,
                run_id = runGuid.ToString(),
                decision = PayloadString(e.Payload, "decision"),
                revision_round = PayloadInt(e.Payload, "revision_round") ?? 0,
                reasons = PayloadArray(e.Payload, "reasons"),
                created_at = e.Timestamp
            }).ToList();
            var assignments = agentInstanceRows.Where(a => a.TaskId is not null).Select(a => new
            {
                task_node_id = a.TaskId!.Value,
                agent_instance_id = a.Id,
                agent_display_name = DisplayNameFor(a),
                role = a.Role,
                status = a.Status
            }).ToList();
            var agentInstancesProjection = agentInstanceRows.Select(a => new
            {
                id = a.Id,
                run_id = a.RunId,
                parent_instance_id = a.ParentInstanceId,
                task_id = a.TaskId,
                layer = a.Layer,
                role = a.Role,
                agent_display_name = DisplayNameFor(a),
                generation_depth = a.GenerationDepth,
                generated = a.Generated,
                status = a.Status,
                capabilities = a.Capabilities,
                allowed_tools = a.AllowedTools,
                created_at = a.CreatedAt,
                released_at = (DateTimeOffset?)null
            }).ToList();
            return Results.Json(new
            {
                run = new
                {
                    id = run.Id.ToString(),
                    session_id = run.SessionId.ToString(),
                    user_message_id = run.TriggerMessageId.ToString(),
                    turn_id = run.TurnId?.ToString(),
                    status = run.Status,
                    runtime_profile_id = run.RuntimeProfileId,
                    mode_version_id = parsedFrozen?.ModeVersionId,
                    config_version = run.ConfigurationVersion,
                    config_hash = run.FrozenConfigurationHash ?? run.ConfigurationHash,
                    context_revision = run.ContextRevision,
                    summary = run.Summary ?? "",
                    created_at = run.CreatedAt,
                    updated_at = run.UpdatedAt
                },
                frozen = parsedFrozen is null ? null : new
                {
                    schema_version = parsedFrozen.SchemaVersion,
                    baseline_hash = parsedFrozen.BaselineHash,
                    baseline_version = parsedFrozen.BaselineVersion,
                    runtime_profile_id = parsedFrozen.RuntimeProfileId,
                    mode_version_id = parsedFrozen.ModeVersionId,
                    permission_mode = parsedFrozen.PermissionMode,
                    config_version = parsedFrozen.BaselineVersion,
                    config_hash = parsedFrozen.ContentHash,
                    tool_manifest_hash = parsedFrozen.ToolManifestHash,
                    tool_manifest_protocol_version = parsedFrozen.ToolManifestProtocolVersion,
                    bindings = parsedFrozen.Bindings
                },
                graph = declaredGraph,
                nodes,
                lanes,
                flows = OrchestrationGraphProjection.FlowsFromCheckpoint(checkpoint, conversationTemplateSlug),
                teammates = FullDuplexRunEngine.ProjectTeammateSnapshots(checkpoint),
                assignments,
                step_results = stepResults,
                agent_instances = agentInstancesProjection,
                supervision_findings = supervision,
                context_packs = events.Where(e => e.EventType == "context.packed").Select(e => new
                {
                    id = e.EventId,
                    run_id = runGuid.ToString(),
                    lane_key = PayloadString(e.Payload, "lane_key"),
                    evidence_count = PayloadInt(e.Payload, "evidence_count") ?? 0,
                    estimated_tokens = PayloadInt(e.Payload, "estimated_tokens") ?? 0,
                    token_budget = PayloadInt(e.Payload, "token_budget") ?? 0,
                    sources = PayloadArray(e.Payload, "sources"),
                    source_tokens = PayloadShares(e.Payload, "source_tokens"),
                    dropped_sources = PayloadShares(e.Payload, "dropped_sources"),
                    created_at = e.Timestamp
                }).ToList()
            }, Options);
        })
        .Produces<RunOrchestrationResponseDto>(StatusCodes.Status200OK)
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status404NotFound);

        app.MapGet("/api/v1/runs/{runId}/agent-lineage", async (string runId, IAgentInstanceService instances, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var runGuid)) return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });
            var rows = await instances.ListByRunAsync(runGuid, ct);
            return Results.Ok(rows.Select(a => new
            {
                id = a.Id,
                run_id = a.RunId,
                parent_instance_id = a.ParentInstanceId,
                task_id = a.TaskId,
                layer = a.Layer,
                role = a.Role,
                generation_depth = a.GenerationDepth,
                generated = a.Generated,
                status = a.Status,
                capabilities = a.Capabilities,
                allowed_tools = a.AllowedTools,
                allowed_resources = a.AllowedResources,
                budget_tokens = a.BudgetTokens,
                agent_definition_id = a.AgentDefinitionId,
                agent_version_id = a.AgentVersionId,
                agent_version_content_hash = a.AgentVersionContentHash,
                created_at = a.CreatedAt,
                updated_at = a.UpdatedAt
            }));
        });

        app.MapGet("/api/v1/runs/{runId}/dossier", async (string runId, int? limit, StorageLifecycleService lifecycle, IRunDossier dossier, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var runGuid)) return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });
            var run = await lifecycle.FindRunAsync(runGuid, ct);
            if (run is null) return Results.NotFound(new { code = "NOT_FOUND", message = "Run was not found." });

            var sectionLimit = Math.Clamp(limit ?? 20, 1, CoreVirtualToolPolicy.RunDossierSectionLimit);
            var result = await dossier.BuildAsync(
                new RunDossierQuery(run.TenantId, run.WorkspaceId, run.SessionId, runGuid, sectionLimit), ct);
            return result is null
                ? Results.NotFound(new { code = "NOT_FOUND", message = "Run was not found." })
                : Results.Ok(result);
        });

        app.MapGet("/api/v1/sessions/{sessionId}/context-versions", async (string sessionId, string? run_id, string? runId, int? limit, IConversationStore conversations, ProjectSessionStore sessions, CancellationToken ct) =>
        {
            if (!Guid.TryParse(sessionId, out var sessionGuid)) return Results.BadRequest(new { code = "INVALID_SESSION_ID" });
            if (await sessions.FindAsync(sessionGuid, ct) is null) return Results.NotFound(new { code = "NOT_FOUND", message = "Session was not found." });
            Guid? runFilter = null;
            var selected = runId ?? run_id;
            if (selected is not null)
            {
                if (!Guid.TryParse(selected, out var parsed)) return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });
                runFilter = parsed;
            }
            var versions = await conversations.ListContextVersionsAsync(sessionGuid, runFilter, limit ?? 50, ct);
            return Results.Ok(versions.Select(v => new
            {
                id = v.Id,
                session_id = v.SessionId,
                run_id = v.RunId,
                revision = v.Revision,
                kind = v.Kind,
                status = v.Status,
                base_revision = v.BaseRevision,
                created_at = v.CreatedAt
            }));
        });

        app.MapPost("/api/v1/runs/{runId}/agents/spawn", async (string runId, HttpRequest request, IAgentInstanceService instances, ILifecycleManager lifecycle, IAgentRuntimeConfiguration configuration, CancellationToken ct) =>
        {
            if (!Guid.TryParse(runId, out var runGuid)) return Results.BadRequest(new { code = "INVALID_RUN_ID", message = "Run id must be a valid Guid." });
            RunState run;
            try { run = await lifecycle.GetRunStateAsync(runGuid.ToString(), ct).ConfigureAwait(false); }
            catch (KeyNotFoundException) { return Results.NotFound(new { code = "NOT_FOUND", message = "Run was not found." }); }
            if (run.Status is RunStatus.Completed or RunStatus.Failed or RunStatus.Cancelled) return Results.Conflict(new { code = "RUN_TERMINAL", message = "Run is already terminal." });
            JsonElement body;
            try { body = await JsonSerializer.DeserializeAsync<JsonElement>(request.Body, cancellationToken: ct); } catch { return Results.BadRequest(new { code = "INVALID_PAYLOAD", message = "Body must be valid JSON." }); }
            if (!body.TryGetProperty("parent_instance_id", out var pid) || !Guid.TryParse(pid.GetString(), out var parentId)) return Results.BadRequest(new { code = "INVALID_PARENT", message = "parent_instance_id is required." });
            if (!body.TryGetProperty("goal", out var goal) || string.IsNullOrWhiteSpace(goal.GetString())) return Results.BadRequest(new { code = "INVALID_GOAL", message = "goal is required." });
            var intentRaw = body.TryGetProperty("intent", out var intentEl) ? intentEl.GetString()?.Trim().ToLowerInvariant() : "temporary";
            var intent = intentRaw switch { "persistent_candidate" or "persistent" => AgentCreationIntent.PersistentCandidate, "persistent_profile" or "profile" => AgentCreationIntent.PersistentProfile, _ => AgentCreationIntent.Temporary };
            var role = body.TryGetProperty("role", out var roleEl) ? roleEl.GetString() ?? "worker" : "worker";
            var tools = body.TryGetProperty("allowed_tools", out var toolsEl) && toolsEl.ValueKind == JsonValueKind.Array ? toolsEl.EnumerateArray().Select(x => x.GetString() ?? "").Where(s => s.Length > 0).ToArray() : Array.Empty<string>();
            var resources = body.TryGetProperty("allowed_resources", out var resEl) && resEl.ValueKind == JsonValueKind.Array ? resEl.EnumerateArray().Select(x => x.GetString() ?? "").Where(s => s.Length > 0).ToArray() : Array.Empty<string>();
            var success = body.TryGetProperty("success_criteria", out var scEl) && scEl.ValueKind == JsonValueKind.Array ? scEl.EnumerateArray().Select(x => x.GetString() ?? "").Where(s => s.Length > 0).ToArray() : Array.Empty<string>();
            var selectors = body.TryGetProperty("context_selectors", out var csEl) && csEl.ValueKind == JsonValueKind.Array ? csEl.EnumerateArray().Select(x => x.GetString() ?? "").Where(s => s.Length > 0).ToArray() : Array.Empty<string>();
            var modelPurpose = body.TryGetProperty("model_route_purpose", out var mpEl) ? mpEl.GetString() : null;
            var budget = body.TryGetProperty("budget_tokens", out var bEl) && bEl.TryGetInt32(out var bv) ? bv : 0;
            try
            {
                var limits = new AgentSpawnLimits(configuration.Current.Spawn.MaxDepth, configuration.Current.Spawn.MaxAgentsPerRun, configuration.Current.Spawn.MaxParallelWorkers);
                var created = await instances.SpawnAsync(new AgentSpawnRequest(parentId, goal.GetString()!, success, selectors, modelPurpose, tools, resources, budget, null, role, limits, intent), ct);
                return Results.Created($"/api/v1/runs/{runId}/agent-lineage/{created.Id}", new { id = created.Id, run_id = created.RunId, intent = intentRaw, layer = created.Layer, role = created.Role, generated = created.Generated, status = created.Status });
            }
            catch (AgentPromotionDisabledException ex) { return Results.Conflict(new { code = "candidate_pipeline_required", message = ex.Message }); }
            catch (UnauthorizedAccessException ex) { return Results.Json(new { code = "FORBIDDEN_SPAWN", message = ex.Message }, statusCode: 403); }
            catch (InvalidOperationException ex) { return Results.Json(new { code = "SPAWN_LIMIT", message = ex.Message }, statusCode: 409); }
            catch (KeyNotFoundException ex) { return Results.NotFound(new { code = "NOT_FOUND", message = ex.Message }); }
            catch (ArgumentException ex) { return Results.BadRequest(new { code = "INVALID_SPAWN", message = ex.Message }); }
        });

        // The policy ceilings are editable only inside runtime.toml, which means the number that
        // stopped a legitimate run (two active runs, a nested spawn, a revision budget) was
        // invisible in the product. This read-only surface reports the effective values, the
        // installed baseline and which keys an operator changed, so "it is the default" and
        // "somebody lowered it" are distinguishable without opening a TOML file.
        app.MapGet("/api/v1/agent-runtime-policy", (IAgentRuntimeConfiguration configuration) =>
        {
            var current = configuration.Current;
            var diagnostic = configuration.Diagnostic;
            var comparison = AgentRuntimePolicyReport.Compare(current, AgentRuntimePolicyReport.BundledPath);
            return Results.Ok(new
            {
                revision = current.Version,
                content_hash = current.ContentHash,
                loaded_at = current.LoadedAt,
                source_path = diagnostic.SourcePath,
                document_id = "runtime",
                diagnostic = new { state = diagnostic.State, detail = diagnostic.Detail, checked_at = diagnostic.CheckedAt },
                defaults_available = comparison.DefaultsAvailable,
                // Dotted keys (`scheduling.max_active_runs_per_session`) whose effective value
                // differs from the baseline this build ships.
                deviations = comparison.Deviations,
                spawn = new
                {
                    max_depth = current.Spawn.MaxDepth,
                    max_agents_per_run = current.Spawn.MaxAgentsPerRun,
                    max_parallel_workers = current.Spawn.MaxParallelWorkers
                },
                scheduling = new
                {
                    max_active_runs_per_session = current.Scheduling.MaxActiveRunsPerSession,
                    worker_retry_limit = current.Scheduling.WorkerRetryLimit,
                    preserve_partial_results = current.Scheduling.PreservePartialResults
                },
                supervision = new
                {
                    required_before_final = current.Supervision.RequiredBeforeFinal,
                    max_revision_rounds = current.Supervision.MaxRevisionRounds
                },
                context = new
                {
                    default_token_budget = current.Context.DefaultTokenBudget,
                    // 0 disables the cumulative fuse; the effective value says what a legacy
                    // document (no task_token_budget key) actually runs with.
                    task_token_budget = current.Context.TaskTokenBudget,
                    effective_task_token_budget = current.Context.EffectiveTaskTokenBudget,
                    run_token_budget = current.Context.RunTokenBudget,
                    recent_message_limit = current.Context.RecentMessageLimit
                },
                tools = new
                {
                    max_tool_calls = current.Tools.MaxToolCalls,
                    max_tool_rounds = current.Tools.MaxToolRounds,
                    default_timeout_seconds = current.Tools.DefaultTimeoutSeconds
                }
            });
        });

        return app;
    }

    private static object? ProjectFrozenGraph(FrozenRunConfigurationV1? frozen, string? snapshotJson)
    {
        if (frozen?.Graph is not { } graph) return null;
        var published = JsonSerializer.SerializeToElement(OrchestrationGraphProjection.FromSnapshot(snapshotJson), CheckpointJsonOptions);
        var labels = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        if (published.ValueKind == JsonValueKind.Object && published.TryGetProperty("nodes", out var sourceNodes))
            foreach (var node in sourceNodes.EnumerateArray())
                if (node.TryGetProperty("node_key", out var key) && key.GetString() is { } name) labels.TryAdd(name, node);
        var definitions = frozen.OperationAgents.Concat(frozen.ExecutionAgents).ToArray();
        return new
        {
            tier = graph.Tier,
            nodes = graph.Nodes.Select(node =>
            {
                labels.TryGetValue(node.NodeKey, out var authored);
                return new
                {
                    node_key = node.NodeKey,
                    label = authored.ValueKind == JsonValueKind.Object && authored.TryGetProperty("label", out var label) ? label.GetString() : node.AgentSlug,
                    i18n = authored.ValueKind == JsonValueKind.Object && authored.TryGetProperty("i18n", out var i18n) && i18n.ValueKind == JsonValueKind.Object
                        ? i18n
                        : (JsonElement?)null,
                    layer = node.Layer,
                    agent_definition_id = definitions.FirstOrDefault(agent => agent.Id == node.AgentSlug)?.AgentDefinitionId,
                    is_conversation = node.IsConversation,
                    relationship = authored.ValueKind == JsonValueKind.Object && authored.TryGetProperty("relationship", out var relationship) ? relationship : (JsonElement?)null
                };
            }).ToArray(),
            edges = graph.Edges.Select(edge => new
            {
                edge_key = edge.EdgeKey, source_node_key = edge.SourceNodeKey,
                target_node_key = edge.TargetNodeKey, data_contract = edge.DataContract
            }).ToArray()
        };
    }

    private static async Task WriteChunkAsync(HttpContext context, long sequence, string kind, DateTimeOffset occurredAt, object chunk, CancellationToken ct)
    {
        // Envelope contract (plan §4.3 item 2): the SSE event: line carries the
        // kind, occurred_at is the durable journal timestamp, and id === seq.
        await context.Response.WriteAsync($"id: {sequence}\nevent: {kind}\ndata: {JsonSerializer.Serialize(chunk)}\n\n", ct);
    }

    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web) { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };

    /// <summary>
    /// Checkpoint and frozen-configuration bodies are persisted by the engine
    /// with web (camelCase) options, while the coordinator's admission-time
    /// checkpoint write uses bare defaults; web deserialization is
    /// case-insensitive and reads both shapes. A bare (case-sensitive) read
    /// silently dropped every camelCase property, which emptied the
    /// lanes/task_keys projection.
    /// </summary>
    private static readonly JsonSerializerOptions CheckpointJsonOptions = new(JsonSerializerDefaults.Web);

    private static JsonElement PayloadRoot(IReadOnlyDictionary<string, object?> payload)
    {
        if (payload.TryGetValue("payload", out var inner) && inner is JsonElement { ValueKind: JsonValueKind.Object } obj) return obj;
        return default;
    }

    /// <summary>
    /// The run's task plan as its checkpoint records it: one node per task with its title,
    /// description, status and priority. The event projection this replaces read a "title" from
    /// task.assigned (no longer emitted) and worker/step events (which never carry one), so the
    /// plan showed numbered blank rows, every priority 1, and a task once per event about it.
    /// Null without a checkpoint or tasks; callers then fall back to the event projection.
    /// </summary>
    private static List<object>? CheckpointTaskNodes(FullDuplexCheckpointV1? checkpoint, string runId, string sessionId,
        Func<DurableTaskNode, string> laneOf, IReadOnlyDictionary<Guid, string>? agentNames, DateTimeOffset createdAt)
    {
        if (checkpoint is null || checkpoint.Tasks.Count == 0) return null;
        return checkpoint.Tasks.Select((task, index) => (object)new
        {
            id = task.TaskId.ToString(),
            graph_id = "",
            run_id = runId,
            session_id = sessionId,
            title = string.IsNullOrWhiteSpace(task.Title) ? task.TaskKey : task.Title,
            description = task.Description ?? "",
            status = task.Status,
            lane_key = laneOf(task),
            agent_display_name = agentNames is not null && agentNames.TryGetValue(task.TaskId, out var name) ? name : null,
            // Plan order when the planner gave no priority, so rows keep the order they were planned in.
            priority = task.Priority > 0 ? task.Priority : index + 1,
            risk = task.Risk,
            success_criteria = task.SuccessCriteria,
            dependencies = task.Dependencies,
            required_capabilities = task.RequiredCapabilities,
            created_at = createdAt,
            updated_at = createdAt
        }).ToList();
    }

    private static string? PayloadString(IReadOnlyDictionary<string, object?> payload, string key)
    {
        var root = PayloadRoot(payload);
        if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String) return v.GetString();
        return null;
    }

    private static IReadOnlyList<string> PayloadArray(IReadOnlyDictionary<string, object?> payload, string key)
    {
        var root = PayloadRoot(payload);
        if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.Array)
            return v.EnumerateArray().Select(x => x.GetString() ?? "").Where(s => s.Length > 0).ToArray();
        return [];
    }

    /// <summary>
    /// Reads the <c>[{ source, tokens }]</c> rows written by <c>BudgetShares</c>, dropping a row whose
    /// shape does not match rather than guessing a price for it.
    /// <para>
    /// A malformed row would otherwise reach the surface as <c>NaN</c> or <c>undefined</c>, which is how
    /// the compression-ratio bug in this very panel read as a measurement of zero.
    /// </para>
    /// <para>
    /// An event from before these keys existed yields an empty list, which the wire cannot tell apart
    /// from "nothing was priced" — an absent key and an empty array are the same bytes once this host
    /// serialises them. The reader distinguishes the two by pairing against <c>sources</c>: a pack that
    /// names its evidence but carries no rows has no price data, while an empty list beside a priced
    /// pack is the real answer that nothing was crowded out.
    /// </para>
    /// </summary>
    private static IReadOnlyList<object> PayloadShares(IReadOnlyDictionary<string, object?> payload, string key)
    {
        var root = PayloadRoot(payload);
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty(key, out var value) || value.ValueKind != JsonValueKind.Array)
            return [];

        var shares = new List<object>();
        foreach (var item in value.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Object) continue;
            if (!item.TryGetProperty("source", out var source) || source.ValueKind != JsonValueKind.String) continue;
            if (!item.TryGetProperty("tokens", out var tokens) || tokens.ValueKind != JsonValueKind.Number || !tokens.TryGetInt32(out var price)) continue;
            shares.Add(new { source = source.GetString(), tokens = price });
        }
        return shares;
    }

    private static int? PayloadInt(IReadOnlyDictionary<string, object?> payload, string key)
    {
        var root = PayloadRoot(payload);
        if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var value))
            return value;
        return null;
    }

    private static bool? PayloadBool(IReadOnlyDictionary<string, object?> payload, string key)
    {
        var root = PayloadRoot(payload);
        if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty(key, out var v) && v.ValueKind is JsonValueKind.True or JsonValueKind.False)
            return v.GetBoolean();
        return null;
    }

    // Event kinds each projection reads, passed to the replay so the index query filters them
    // instead of every row costing a journal read. Keep each list equal to what its projection
    // matches on: a kind missing here silently disappears from the view.
    private static readonly string[] ToolTimelineEventTypes =
    [
        "step.result.created", "task.assigned",
        "tool.execution.requested", "tool.execution.completed", "tool.execution.failed", "tool.execution.outcome_unknown",
        "approval.requested", "approval.decided", "governance.permission_decided"
    ];
    private static readonly string[] TaskNodeEventTypes =
        ["task.assigned", "step.result.created", "worker.completed", "worker.blocked", "worker.failed"];
    private static readonly string[] SessionOrchestrationEventTypes = TaskNodeEventTypes;
    private static readonly string[] RunOrchestrationEventTypes =
        ["task.dispatched", .. TaskNodeEventTypes, "supervision.requested", "supervision.completed", "context.packed"];

    private static IReadOnlyList<object> BuildToolExecutionTimeline(
        IReadOnlyList<TinadecCore.Contracts.Events.EventEnvelope> events,
        string sessionId)
    {
        var relevant = events.Where(e => ToolTimelineEventTypes.Contains(e.EventType)).ToList();

        // A policy-level permission decision may only carry permission_request_id.
        // approval.requested is the durable bridge from that request to the concrete
        // tool execution, so build the correlation once before folding the timeline.
        var executionByPermission = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var e in relevant.Where(e => e.EventType == "approval.requested"))
        {
            var executionId = PayloadString(e.Payload, "execution_id");
            var permissionId = PayloadString(e.Payload, "permission_request_id");
            if (!string.IsNullOrWhiteSpace(executionId) && !string.IsNullOrWhiteSpace(permissionId))
                executionByPermission[permissionId] = executionId;
        }

        var toolRows = new Dictionary<string, ToolTimelineAccumulator>(StringComparer.OrdinalIgnoreCase);
        foreach (var e in relevant.Where(e => e.EventType is not ("step.result.created" or "task.assigned")))
        {
            var executionId = PayloadString(e.Payload, "execution_id");
            if (string.IsNullOrWhiteSpace(executionId) && e.EventType == "governance.permission_decided")
            {
                var permissionId = PayloadString(e.Payload, "permission_request_id");
                if (!string.IsNullOrWhiteSpace(permissionId)) executionByPermission.TryGetValue(permissionId, out executionId);
            }
            if (string.IsNullOrWhiteSpace(executionId)) continue;

            if (!toolRows.TryGetValue(executionId, out var row))
            {
                row = new ToolTimelineAccumulator
                {
                    Id = executionId,
                    RunId = e.RunId ?? string.Empty,
                    RequestedAt = e.Timestamp,
                    UpdatedAt = e.Timestamp,
                    RequestedSeq = EventSequence(e.Payload),
                    UpdatedSeq = EventSequence(e.Payload)
                };
                toolRows.Add(executionId, row);
            }

            row.RunId = string.IsNullOrWhiteSpace(e.RunId) ? row.RunId : e.RunId;
            row.ToolId = PayloadString(e.Payload, "tool_id") ?? row.ToolId;
            row.Risk = PayloadString(e.Payload, "risk") ?? row.Risk;
            row.RequiresApproval = row.RequiresApproval
                || PayloadBool(e.Payload, "requires_approval") == true
                || e.EventType is "approval.requested" or "approval.decided" or "governance.permission_decided";

            var approvalId = PayloadString(e.Payload, "approval_id");
            if (e.EventType == "approval.requested" && !string.IsNullOrWhiteSpace(approvalId)) row.ApprovalId = approvalId;
            else if (string.IsNullOrWhiteSpace(row.ApprovalId))
                row.ApprovalId = approvalId ?? PayloadString(e.Payload, "permission_request_id");

            var summary = EventSummary(e.Payload);
            if (!string.IsNullOrWhiteSpace(summary)) row.Summary = summary;
            row.TaskId = PayloadString(e.Payload, "task_id") ?? row.TaskId;
            row.AgentInstanceId = PayloadString(e.Payload, "agent_instance_id") ?? row.AgentInstanceId;
            if (e.EventType == "tool.execution.requested")
            {
                // Sentence data for the conversation feed: the approval evidence projection,
                // stamped onto the request event, never the raw parameters.
                row.ArgumentsSummary = PayloadString(e.Payload, "arguments_summary") ?? row.ArgumentsSummary;
                row.ResourcePath = PayloadString(e.Payload, "resource_path") ?? row.ResourcePath;
                row.Command = PayloadString(e.Payload, "command") ?? row.Command;
                row.Cwd = PayloadString(e.Payload, "cwd") ?? row.Cwd;
                row.Query = PayloadString(e.Payload, "query") ?? row.Query;
            }
            if (e.EventType is "tool.execution.failed" or "tool.execution.outcome_unknown")
                row.ErrorCategory = PayloadString(e.Payload, "error_category") ?? PayloadString(e.Payload, "category") ?? row.ErrorCategory;
            var toolSuccess = PayloadBool(e.Payload, "tool_success");
            if (toolSuccess is not null) row.ToolSuccess = toolSuccess;

            row.Status = e.EventType switch
            {
                "tool.execution.requested" => "requested",
                "approval.requested" => "waiting_approval",
                "approval.decided" => string.Equals(PayloadString(e.Payload, "decision"), "approved", StringComparison.OrdinalIgnoreCase)
                    ? "running"
                    : "failed",
                "governance.permission_decided" => string.Equals(PayloadString(e.Payload, "outcome"), "allowed", StringComparison.OrdinalIgnoreCase)
                    ? "running"
                    : "failed",
                "tool.execution.completed" => "completed",
                "tool.execution.failed" => "failed",
                "tool.execution.outcome_unknown" => "outcome_unknown",
                _ => row.Status
            };

            if (!row.EventTypes.Contains(e.EventType, StringComparer.Ordinal)) row.EventTypes.Add(e.EventType);
            var sequence = EventSequence(e.Payload);
            if (sequence > 0 && (row.RequestedSeq <= 0 || sequence < row.RequestedSeq)) row.RequestedSeq = sequence;
            if (sequence > row.UpdatedSeq) row.UpdatedSeq = sequence;
            if (e.Timestamp < row.RequestedAt) row.RequestedAt = e.Timestamp;
            if (e.Timestamp > row.UpdatedAt) row.UpdatedAt = e.Timestamp;
        }

        var projected = new List<(long Sequence, object Item)>();
        foreach (var e in relevant.Where(e => e.EventType is "step.result.created" or "task.assigned"))
        {
            var sequence = EventSequence(e.Payload);
            projected.Add((sequence, new
            {
                id = PayloadString(e.Payload, "task_node_id"),
                run_id = PayloadString(e.Payload, "run_id") ?? string.Empty,
                session_id = sessionId,
                tool_id = PayloadString(e.Payload, "tool_id") ?? string.Empty,
                tool_display_name = string.Empty,
                source = "dmaea",
                provider_layer = "execution",
                risk = "medium",
                requires_approval = false,
                status = e.EventType == "step.result.created" ? PayloadString(e.Payload, "status") ?? "completed" : "pending",
                approval_id = (string?)null,
                step_result_id = PayloadString(e.Payload, "task_node_id"),
                summary = PayloadString(e.Payload, "summary") ?? string.Empty,
                evidence = PayloadArray(e.Payload, "evidence"),
                requested_at = e.Timestamp,
                updated_at = e.Timestamp,
                duration_ms = 0L,
                requested_seq = sequence,
                updated_seq = sequence,
                event_types = new[] { e.EventType },
                checkpoint_summary = string.Empty,
                tool_success = (bool?)null
            }));
        }

        foreach (var row in toolRows.Values)
        {
            projected.Add((row.RequestedSeq, new
            {
                id = row.Id,
                run_id = row.RunId,
                session_id = sessionId,
                tool_id = row.ToolId,
                tool_display_name = string.Empty,
                source = "dmaea",
                provider_layer = "execution",
                risk = row.Risk,
                requires_approval = row.RequiresApproval,
                status = row.Status,
                approval_id = row.ApprovalId,
                step_result_id = (string?)null,
                summary = row.Summary,
                evidence = Array.Empty<string>(),
                requested_at = row.RequestedAt,
                updated_at = row.UpdatedAt,
                duration_ms = Math.Max(0L, (long)(row.UpdatedAt - row.RequestedAt).TotalMilliseconds),
                requested_seq = row.RequestedSeq,
                updated_seq = row.UpdatedSeq,
                event_types = row.EventTypes.ToArray(),
                checkpoint_summary = string.Empty,
                tool_success = row.ToolSuccess,
                task_id = row.TaskId,
                agent_instance_id = row.AgentInstanceId,
                error_category = row.ErrorCategory,
                arguments_summary = row.ArgumentsSummary,
                resource_path = row.ResourcePath,
                command = row.Command,
                cwd = row.Cwd,
                query = row.Query
            }));
        }

        return projected.OrderBy(item => item.Sequence).Select(item => item.Item).ToList();
    }

    private static long EventSequence(IReadOnlyDictionary<string, object?> payload)
    {
        if (payload.TryGetValue("sequence", out var value))
        {
            if (value is long l) return l;
            if (value is int i) return i;
            if (value is JsonElement { ValueKind: JsonValueKind.Number } json && json.TryGetInt64(out var parsed)) return parsed;
        }
        return 0L;
    }

    private static string EventSummary(IReadOnlyDictionary<string, object?> payload) =>
        payload.TryGetValue("summary", out var value)
            ? value switch
            {
                string text => text,
                JsonElement { ValueKind: JsonValueKind.String } json => json.GetString() ?? string.Empty,
                _ => string.Empty
            }
            : string.Empty;

    private sealed class ToolTimelineAccumulator
    {
        public string Id { get; init; } = string.Empty;
        public string RunId { get; set; } = string.Empty;
        public string ToolId { get; set; } = string.Empty;
        public string Risk { get; set; } = "medium";
        public bool RequiresApproval { get; set; }
        public string Status { get; set; } = "requested";
        public string? ApprovalId { get; set; }
        public string Summary { get; set; } = string.Empty;
        public bool? ToolSuccess { get; set; }
        public string? TaskId { get; set; }
        public string? AgentInstanceId { get; set; }
        public string? ErrorCategory { get; set; }
        public string? ArgumentsSummary { get; set; }
        public string? ResourcePath { get; set; }
        public string? Command { get; set; }
        public string? Cwd { get; set; }
        public string? Query { get; set; }
        public DateTimeOffset RequestedAt { get; set; }
        public DateTimeOffset UpdatedAt { get; set; }
        public long RequestedSeq { get; set; }
        public long UpdatedSeq { get; set; }
        public List<string> EventTypes { get; } = [];
    }

    public sealed class SideQuestionHttpRequestDto
    {
        public string Question { get; set; } = string.Empty;
        public string? ClientMessageId { get; set; }
    }

    public sealed class SideQuestionHttpResponseDto
    {
        public Guid RunId { get; init; }
        public Guid ParentRunId { get; init; }
        public Guid TurnId { get; init; }
        public Guid MessageId { get; init; }
        public bool Existing { get; init; }
        public string RunKind { get; init; } = SideQuestionService.RunKind;
    }

    public sealed class SideQuestionItemDto
    {
        public Guid RunId { get; init; }
        public Guid ParentRunId { get; init; }
        public string Status { get; init; } = string.Empty;
        public string Question { get; init; } = string.Empty;
        public string? Answer { get; init; }
        public DateTimeOffset CreatedAt { get; init; }
        public DateTimeOffset UpdatedAt { get; init; }
    }

    public sealed class SideQuestionListResponseDto
    {
        public Guid ParentRunId { get; init; }
        public Guid SessionId { get; init; }
        public IReadOnlyList<SideQuestionItemDto> Items { get; init; } = [];
    }
}
