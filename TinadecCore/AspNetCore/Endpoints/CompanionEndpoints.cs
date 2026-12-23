using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;
using TinadecCore.Abstractions.Ports;
using TinadecCore.AspNetCore.Auth;
using TinadecCore.Companion;
using TinadecCore.Companion.DenvBridge;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Runtime.DenvBridge;

namespace TinadecCore.AspNetCore.Endpoints;

/// <summary>
/// Companion domain HTTP surface: identity/profile, mandates, recruitments, memories, skills,
/// connections, schedules/plans/todos, settings, BYO Live2D Cubism Core SDK &amp; pure-data model assets.
/// </summary>
public static class CompanionEndpoints
{
    public static IEndpointRouteBuilder MapCompanionEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/v1/companions", ListCompanions);
        app.MapPost("/api/v1/companions", CreateCompanion);
        app.MapPost("/api/v1/companions/ensure-default", EnsureDefaultCompanion);
        app.MapGet("/api/v1/companions/browser-profiles", ListBrowserProfiles);
        app.MapGet("/api/v1/companions/{companionId:guid}", GetCompanion);
        app.MapPatch("/api/v1/companions/{companionId:guid}", PatchCompanion);
        app.MapPost("/api/v1/companions/{companionId:guid}/archive", ArchiveCompanion);
        app.MapPost("/api/v1/companions/{companionId:guid}/autonomy/tick", TickAutonomy);
        app.MapGet("/api/v1/companions/{companionId:guid}/work-sessions", ListWorkSessions);

        app.MapGet("/api/v1/companions/{companionId:guid}/mandates", ListMandates);
        app.MapPost("/api/v1/companions/{companionId:guid}/mandates/{mandateId:guid}/decision", DecideMandate);

        app.MapPost("/api/v1/companions/{companionId:guid}/emote", RecordEmote);

        app.MapGet("/api/v1/companion-recruitments", ListRecruitments);
        app.MapPost("/api/v1/companion-recruitments/{recruitmentId:guid}/decision", DecideRecruitment);

        // Autonomous recruitment & pull-in events (canonical + /api/v1 aliases)
        app.MapGet("/api/companions/conversations/{conversationId:guid}/recruitment-events", ListConversationRecruitmentEvents);
        app.MapPost("/api/companions/recruitment-events/{eventId:guid}/approve", ApproveRecruitmentEvent);
        app.MapPost("/api/companions/recruitment-events/{eventId:guid}/reject", RejectRecruitmentEvent);
        app.MapPost("/api/companions/recruitment-events/{eventId:guid}/undo", UndoRecruitmentEvent);

        app.MapGet("/api/v1/companion-conversations/{conversationId:guid}/recruitment-events", ListConversationRecruitmentEvents);
        app.MapPost("/api/v1/companion-recruitment-events/{eventId:guid}/approve", ApproveRecruitmentEvent);
        app.MapPost("/api/v1/companion-recruitment-events/{eventId:guid}/reject", RejectRecruitmentEvent);
        app.MapPost("/api/v1/companion-recruitment-events/{eventId:guid}/undo", UndoRecruitmentEvent);

        app.MapGet("/api/v1/companions/{companionId:guid}/memories", ListMemories);
        app.MapPost("/api/v1/companions/{companionId:guid}/memories", CreateMemory);
        app.MapPatch("/api/v1/companions/{companionId:guid}/memories/{memoryId:guid}", PatchMemory);
        app.MapDelete("/api/v1/companions/{companionId:guid}/memories/{memoryId:guid}", DeleteMemory);

        app.MapGet("/api/v1/companions/{companionId:guid}/skills", ListSkills);
        app.MapPost("/api/v1/companions/{companionId:guid}/skills", CreateSkill);
        app.MapPatch("/api/v1/companions/{companionId:guid}/skills/{bindingId:guid}", PatchSkill);
        app.MapDelete("/api/v1/companions/{companionId:guid}/skills/{bindingId:guid}", DeleteSkill);

        app.MapGet("/api/v1/companions/{companionId:guid}/connections", ListConnections);
        app.MapPost("/api/v1/companions/{companionId:guid}/connections", CreateConnection);
        app.MapPatch("/api/v1/companions/{companionId:guid}/connections/{bindingId:guid}", PatchConnection);
        app.MapDelete("/api/v1/companions/{companionId:guid}/connections/{bindingId:guid}", DeleteConnection);

        app.MapGet("/api/v1/companions/{companionId:guid}/schedules", ListSchedules);
        app.MapPost("/api/v1/companions/{companionId:guid}/schedules", CreateSchedule);
        app.MapPatch("/api/v1/companions/{companionId:guid}/schedules/{scheduleId:guid}", PatchSchedule);
        app.MapDelete("/api/v1/companions/{companionId:guid}/schedules/{scheduleId:guid}", DeleteSchedule);
        app.MapPost("/api/v1/companions/{companionId:guid}/schedules/{scheduleId:guid}/trigger", TriggerSchedule);

        app.MapGet("/api/v1/companions/{companionId:guid}/plans", ListPlans);
        app.MapPost("/api/v1/companions/{companionId:guid}/plans", CreatePlan);
        app.MapPatch("/api/v1/companions/{companionId:guid}/plans/{planId:guid}", PatchPlan);
        app.MapDelete("/api/v1/companions/{companionId:guid}/plans/{planId:guid}", DeletePlan);

        app.MapGet("/api/v1/companions/{companionId:guid}/todos", ListTodos);
        app.MapPost("/api/v1/companions/{companionId:guid}/todos", CreateTodo);
        app.MapPatch("/api/v1/companions/{companionId:guid}/todos/{todoId:guid}", PatchTodo);
        app.MapDelete("/api/v1/companions/{companionId:guid}/todos/{todoId:guid}", DeleteTodo);

        app.MapGet("/api/v1/companion-settings", GetSettings);
        app.MapPatch("/api/v1/companion-settings", PatchSettings);

        // BYO Live2D Cubism Core SDK & model registry (static routes registered before {avatarId:guid}).
        app.MapGet("/api/v1/companion-avatars/sdk", GetCompanionAvatarSdk);
        app.MapPost("/api/v1/companion-avatars/sdk", ImportCompanionAvatarSdk);
        app.MapPost("/api/v1/companion-avatars/sdk/import", ImportCompanionAvatarSdk);
        app.MapDelete("/api/v1/companion-avatars/sdk", DeleteCompanionAvatarSdk);
        app.MapGet("/api/v1/companion-avatars/sdk/{asset}", ServeCompanionAvatarSdkAsset);

        // Custom raster companion avatar images (static prefix before {avatarId:guid}).
        app.MapPost("/api/v1/companion-avatars/images", UploadCompanionAvatarImage);
        app.MapGet("/api/v1/companion-avatars/images/{imageId:guid}", ServeCompanionAvatarImage);
        app.MapDelete("/api/v1/companion-avatars/images/{imageId:guid}", DeleteCompanionAvatarImage);

        app.MapGet("/api/v1/companion-avatars", ListCompanionAvatars);
        app.MapPost("/api/v1/companion-avatars/import", ImportCompanionAvatar);
        app.MapGet("/api/v1/companion-avatars/{avatarId:guid}/assets/{**relativePath}", ServeCompanionAvatarAsset);
        app.MapDelete("/api/v1/companion-avatars/{avatarId:guid}", DeleteCompanionAvatar);

        app.MapCompanionConversationEndpoints();
        app.MapCompanionEventEndpoints();

        // TinadecDenv Office Bridge endpoints
        app.MapGet("/api/companions/denv-bridge/discover", (DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Ok(await mgr.DiscoverAsync(tenant.Current.TenantId, ct).ConfigureAwait(false))));
        app.MapGet("/api/companions/denv-bridge/bindings", (DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Ok(new { items = await mgr.ListBindingsAsync(tenant.Current.TenantId, ct).ConfigureAwait(false) })));
        app.MapGet("/api/companions/denv-bridge/networks", (
            HttpContext http,
            DenvBridgeConnectionManager mgr,
            OidcSessionStore oidcStore,
            OidcClient oidcClient,
            IOptions<TinadecOidcOptions> oidcOptions,
            ITenantContextAccessor tenant,
            CancellationToken ct) =>
            Run(async () =>
            {
                var sessionToken = http.Request.Headers["X-Tinadec-Session"].ToString();
                var session = string.IsNullOrWhiteSpace(sessionToken)
                    ? null
                    : await OidcSessionRefresh.EnsureFreshAsync(oidcStore, oidcClient, sessionToken, ct).ConfigureAwait(false);
                if (session is null || string.IsNullOrWhiteSpace(session.AccessToken))
                {
                    return Results.Json(new { code = "account_required", message = "Sign in with your Lincube account to browse Denv networks." }, JsonOptions, statusCode: 401);
                }
                await mgr.SetActiveAccountAsync(session.Identity.Subject, oidcOptions.Value.ClientId, ct).ConfigureAwait(false);
                var hubUrl = string.IsNullOrWhiteSpace(oidcOptions.Value.DenvNetworkHubUrl)
                    ? "https://denv.lincube.top"
                    : oidcOptions.Value.DenvNetworkHubUrl;
                var dir = await mgr.ListNetworksAsync(tenant.Current.TenantId, hubUrl, session.Identity.Subject, session.AccessToken, ct).ConfigureAwait(false);
                return Ok(dir);
            }));
        app.MapPost("/api/companions/denv-bridge/connect-network", (
            HttpContext http,
            DenvConnectNetworkRequest req,
            DenvBridgeConnectionManager mgr,
            OidcSessionStore oidcStore,
            OidcClient oidcClient,
            IOptions<TinadecOidcOptions> oidcOptions,
            ITenantContextAccessor tenant,
            CancellationToken ct) =>
            Run(async () =>
            {
                var sessionToken = http.Request.Headers["X-Tinadec-Session"].ToString();
                var session = string.IsNullOrWhiteSpace(sessionToken)
                    ? null
                    : await OidcSessionRefresh.EnsureFreshAsync(oidcStore, oidcClient, sessionToken, ct).ConfigureAwait(false);
                if (session is null || string.IsNullOrWhiteSpace(session.AccessToken))
                {
                    return Results.Json(new { code = "account_required", message = "Sign in with your Lincube account to connect a Denv network." }, JsonOptions, statusCode: 401);
                }
                var hubUrl = string.IsNullOrWhiteSpace(oidcOptions.Value.DenvNetworkHubUrl)
                    ? "https://denv.lincube.top"
                    : oidcOptions.Value.DenvNetworkHubUrl;
                var binding = await mgr.ConnectNetworkAsync(
                    tenant.Current.TenantId,
                    hubUrl,
                    session.Identity.Subject,
                    oidcOptions.Value.ClientId,
                    session.AccessToken,
                    req,
                    ct).ConfigureAwait(false);
                return Results.Json(new { binding }, JsonOptions, statusCode: 201);
            }));
        app.MapPost("/api/companions/denv-bridge/pair", (DenvBridgePairRequest req, DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Results.Json(new { binding = await mgr.PairAsync(tenant.Current.TenantId, req, ct).ConfigureAwait(false) }, JsonOptions, statusCode: 201)));
        app.MapPost("/api/companions/denv-bridge/bindings/{bindingId}/reconnect", (string bindingId, DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Ok(new { binding = await mgr.ReconnectAsync(tenant.Current.TenantId, bindingId, ct).ConfigureAwait(false) })));
        app.MapDelete("/api/companions/denv-bridge/bindings/{bindingId}", (string bindingId, DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => await mgr.UnbindAsync(tenant.Current.TenantId, bindingId, ct).ConfigureAwait(false)
                ? Ok(new { ok = true, binding_id = bindingId })
                : NotFound("denv_binding_not_found", "Denv bridge binding not found.")));
        app.MapGet("/api/companions/denv-bridge/companions/{companionId:guid}/sync", (Guid companionId, DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Ok(new { companion_id = companionId, items = await mgr.GetCompanionSyncStatesAsync(tenant.Current.TenantId, companionId, ct).ConfigureAwait(false) })));
        app.MapPut("/api/companions/denv-bridge/companions/{companionId:guid}/sync/{bindingId}", (Guid companionId, string bindingId, DenvBridgeCompanionSyncUpdateRequest req, DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Ok(new { companion_id = companionId, binding_id = bindingId, sync_enabled = await mgr.SetCompanionSyncAsync(tenant.Current.TenantId, companionId, bindingId, req.SyncEnabled, ct).ConfigureAwait(false) })));
        app.MapPatch("/api/companions/denv-bridge/companions/{companionId:guid}/sync/{bindingId}", (Guid companionId, string bindingId, DenvBridgeCompanionSyncUpdateRequest req, DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Ok(new { companion_id = companionId, binding_id = bindingId, sync_enabled = await mgr.SetCompanionSyncAsync(tenant.Current.TenantId, companionId, bindingId, req.SyncEnabled, ct).ConfigureAwait(false) })));

        // Unified Node Bus catalog & local External Agent CLI discovery endpoints
        app.MapGet("/api/v1/denv-bridge/node-catalog", GetUnifiedNodeCatalog);
        app.MapGet("/api/companions/denv-bridge/node-catalog", GetUnifiedNodeCatalog);
        app.MapGet("/api/v1/external-agents", ListExternalAgents);
        app.MapGet("/api/v1/denv-bridge/external-agents", ListExternalAgents);
        app.MapPost("/api/v1/external-agents/probe", ProbeExternalAgents);
        app.MapPost("/api/v1/denv-bridge/external-agents/probe", ProbeExternalAgents);

        // Bidirectional Local Partner Group <-> Denv Channel bridge & opt-in Live2D bundle sync
        app.MapGet("/api/v1/denv-bridge/channel-bridges", (DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Ok(new { items = await mgr.ListChannelBridgesAsync(tenant.Current.TenantId, ct).ConfigureAwait(false) })));
        app.MapPost("/api/v1/denv-bridge/channel-bridges", (DenvChannelBridgeCreateRequest req, DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Results.Json(await mgr.CreateChannelBridgeAsync(tenant.Current.TenantId, req, ct).ConfigureAwait(false), JsonOptions, statusCode: 201)));
        app.MapDelete("/api/v1/denv-bridge/channel-bridges/{bridgeId}", (string bridgeId, DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => await mgr.DeleteChannelBridgeAsync(tenant.Current.TenantId, bridgeId, ct).ConfigureAwait(false)
                ? Ok(new { ok = true, bridge_id = bridgeId })
                : NotFound("denv_channel_bridge_not_found", "Denv channel bridge not found.")));
        app.MapPost("/api/v1/denv-bridge/channel-bridges/messages", (DenvChannelBridgeMessageRequest req, DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Ok(await mgr.SendChannelBridgeMessageAsync(tenant.Current.TenantId, req, ct).ConfigureAwait(false))));
        app.MapPost("/api/v1/companions/{companionId:guid}/denv-live2d-sync", (Guid companionId, CompanionLive2dSyncRequest req, DenvBridgeConnectionManager mgr, ITenantContextAccessor tenant, CancellationToken ct) =>
            Run(async () => Ok(await mgr.SyncCompanionLive2dBundleAsync(tenant.Current.TenantId, companionId, req, ct).ConfigureAwait(false))));

        return app;
    }

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never
    };

    static long IfMatch(HttpRequest request) =>
        long.TryParse(request.Headers.IfMatch.FirstOrDefault()?.Trim('"', 'W', '/', ' '), out var value) ? value : -1;

    static IResult Ok(object body) => Results.Json(body, JsonOptions);

    static IResult NotFound(string code = "companion_not_found", string message = "Companion not found.") =>
        Results.NotFound(new { code, message });

    static IResult Error(CompanionException error) =>
        Results.Json(new { code = error.Code, message = error.Message }, statusCode: error.StatusCode);

    static async Task<IResult> Run(Func<Task<IResult>> action)
    {
        try
        {
            return await action().ConfigureAwait(false);
        }
        catch (CompanionException error)
        {
            return Error(error);
        }
        catch (KeyNotFoundException error)
        {
            return NotFound("companion_not_found", error.Message);
        }
    }

    static Task<IResult> ListCompanions(
        CompanionService service,
        bool? include_archived = null,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await service.ListAsync(include_archived ?? false, cancellationToken).ConfigureAwait(false)));

    static Task<IResult> CreateCompanion(
        CompanionCreateRequest? input,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A companion body is required.", 400);
            return Ok(await service.CreateAsync(input, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> EnsureDefaultCompanion(
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await service.EnsureDefaultCompanionAsync(cancellationToken).ConfigureAwait(false)));

    static Task<IResult> GetCompanion(
        Guid companionId,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var body = await service.GetAsync(companionId, cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound() : Ok(body);
        });

    static Task<IResult> PatchCompanion(
        Guid companionId,
        CompanionPatchRequest? input,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A companion body is required.", 400);
            var body = await service.PatchAsync(companionId, IfMatch(request), input, cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound() : Ok(body);
        });

    static Task<IResult> ArchiveCompanion(
        Guid companionId,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var body = await service.ArchiveAsync(companionId, IfMatch(request), cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound() : Ok(body);
        });

    static Task<IResult> TickAutonomy(
        Guid companionId,
        CompanionAutonomyService service,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await service.TickAsync(companionId, cancellationToken).ConfigureAwait(false)));

    static IResult ListBrowserProfiles(CompanionService service) =>
        Ok(service.DiscoverBrowserProfiles());

    static Task<IResult> ListWorkSessions(
        Guid companionId,
        CompanionService service,
        Guid? project_id = null,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await service.ListWorkSessionsAsync(companionId, project_id, cancellationToken).ConfigureAwait(false)));

    static Task<IResult> RecordEmote(
        Guid companionId,
        CompanionEmoteRequest? input,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "An emote body is required.", 400);
            return Ok(await service.RecordEmoteAsync(companionId, input.Emote, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> ListRecruitments(
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await service.ListRecruitmentsAsync(cancellationToken).ConfigureAwait(false)));

    static Task<IResult> DecideRecruitment(
        Guid recruitmentId,
        CompanionMandateDecisionRequest? input,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A decision body is required.", 400);
            var body = await service.DecideRecruitmentAsync(
                recruitmentId, IfMatch(request), input.Decision, cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound() : Ok(body);
        });

    static Task<IResult> ListConversationRecruitmentEvents(
        Guid conversationId,
        CompanionRecruitmentService recruitment,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await recruitment.ListForConversationAsync(conversationId, cancellationToken).ConfigureAwait(false)));

    static int? OptionalIfMatchInt(HttpRequest request)
    {
        var raw = IfMatch(request);
        return raw >= 0 && raw <= int.MaxValue ? (int)raw : null;
    }

    static async Task<CompanionRecruitmentDecisionRequest?> ReadOptionalDecisionBodyAsync(HttpRequest request, CancellationToken cancellationToken)
    {
        if (request.ContentLength is > 0 || request.HasJsonContentType())
        {
            try
            {
                return await request.ReadFromJsonAsync<CompanionRecruitmentDecisionRequest>(JsonOptions, cancellationToken).ConfigureAwait(false);
            }
            catch (JsonException)
            {
                return null;
            }
        }
        return null;
    }

    static Task<IResult> ApproveRecruitmentEvent(
        Guid eventId,
        HttpRequest request,
        CompanionRecruitmentService recruitment,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var input = await ReadOptionalDecisionBodyAsync(request, cancellationToken).ConfigureAwait(false);
            var expectedRevision = input?.ExpectedRevision ?? input?.Revision ?? OptionalIfMatchInt(request);
            var body = await recruitment.ApproveAsync(eventId, expectedRevision, cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound("recruitment_event_not_found", "Recruitment event not found.") : Ok(body);
        });

    static Task<IResult> RejectRecruitmentEvent(
        Guid eventId,
        HttpRequest request,
        CompanionRecruitmentService recruitment,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var input = await ReadOptionalDecisionBodyAsync(request, cancellationToken).ConfigureAwait(false);
            var expectedRevision = input?.ExpectedRevision ?? input?.Revision ?? OptionalIfMatchInt(request);
            var body = await recruitment.RejectAsync(eventId, expectedRevision, cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound("recruitment_event_not_found", "Recruitment event not found.") : Ok(body);
        });

    static Task<IResult> UndoRecruitmentEvent(
        Guid eventId,
        HttpRequest request,
        CompanionRecruitmentService recruitment,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var archiveCompanion = false;
            int? expectedRevision = null;
            if (request.ContentLength is > 0 || request.HasJsonContentType())
            {
                try
                {
                    var input = await request.ReadFromJsonAsync<CompanionRecruitmentUndoRequest>(JsonOptions, cancellationToken).ConfigureAwait(false);
                    archiveCompanion = input?.ArchiveCompanion ?? false;
                    expectedRevision = input?.ExpectedRevision ?? input?.Revision;
                }
                catch (JsonException)
                {
                    // Allow empty or non-JSON body on undo POST.
                }
            }
            expectedRevision ??= OptionalIfMatchInt(request);
            var body = await recruitment.UndoAsync(eventId, archiveCompanion, expectedRevision, cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound("recruitment_event_not_found", "Recruitment event not found.") : Ok(body);
        });

    static Task<IResult> ListMandates(
        Guid companionId,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await service.ListMandatesAsync(companionId, cancellationToken).ConfigureAwait(false)));

    static Task<IResult> DecideMandate(
        Guid companionId,
        Guid mandateId,
        CompanionMandateDecisionRequest? input,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A decision body is required.", 400);
            var body = await service.DecideMandateAsync(
                companionId, mandateId, IfMatch(request), input.Decision, cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound() : Ok(body);
        });

    static Task<IResult> ListMemories(
        Guid companionId,
        CompanionService service,
        string? q = null,
        int? limit = null,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await service.ListMemoriesAsync(companionId, q, limit, cancellationToken).ConfigureAwait(false)));

    static Task<IResult> CreateMemory(
        Guid companionId,
        CompanionMemoryCreateRequest? input,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A memory body is required.", 400);
            return Ok(await service.CreateMemoryAsync(companionId, input, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> PatchMemory(
        Guid companionId,
        Guid memoryId,
        CompanionMemoryPatchRequest? input,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A memory body is required.", 400);
            var body = await service.PatchMemoryAsync(companionId, memoryId, IfMatch(request), input, cancellationToken).ConfigureAwait(false);
            return Ok(body);
        });

    static Task<IResult> DeleteMemory(
        Guid companionId,
        Guid memoryId,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var deleted = await service.DeleteMemoryAsync(companionId, memoryId, IfMatch(request), cancellationToken).ConfigureAwait(false);
            return deleted ? Results.NoContent() : NotFound();
        });

    static Task<IResult> ListSkills(
        Guid companionId,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await service.ListSkillsAsync(companionId, cancellationToken).ConfigureAwait(false)));

    static Task<IResult> CreateSkill(
        Guid companionId,
        CompanionSkillCreateRequest? input,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A skill body is required.", 400);
            return Ok(await service.CreateSkillAsync(companionId, input, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> PatchSkill(
        Guid companionId,
        Guid bindingId,
        CompanionSkillPatchRequest? input,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A skill body is required.", 400);
            var body = await service.PatchSkillAsync(companionId, bindingId, IfMatch(request), input, cancellationToken).ConfigureAwait(false);
            return Ok(body);
        });

    static Task<IResult> DeleteSkill(
        Guid companionId,
        Guid bindingId,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var deleted = await service.DeleteSkillAsync(companionId, bindingId, IfMatch(request), cancellationToken).ConfigureAwait(false);
            return deleted ? Results.NoContent() : NotFound();
        });

    static Task<IResult> ListConnections(
        Guid companionId,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await service.ListConnectionsAsync(companionId, cancellationToken).ConfigureAwait(false)));

    static Task<IResult> CreateConnection(
        Guid companionId,
        CompanionConnectionCreateRequest? input,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A connection body is required.", 400);
            return Ok(await service.CreateConnectionAsync(companionId, input, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> PatchConnection(
        Guid companionId,
        Guid bindingId,
        CompanionConnectionPatchRequest? input,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A connection body is required.", 400);
            var body = await service.PatchConnectionAsync(companionId, bindingId, IfMatch(request), input, cancellationToken).ConfigureAwait(false);
            return Ok(body);
        });

    static Task<IResult> DeleteConnection(
        Guid companionId,
        Guid bindingId,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var deleted = await service.DeleteConnectionAsync(companionId, bindingId, IfMatch(request), cancellationToken).ConfigureAwait(false);
            return deleted ? Results.NoContent() : NotFound();
        });

    // ── schedules / plans / todos ──

    static Task<IResult> ListSchedules(
        Guid companionId,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await planning.ListSchedulesAsync(companionId, cancellationToken).ConfigureAwait(false)));

    static Task<IResult> CreateSchedule(
        Guid companionId,
        CompanionScheduleCreateRequest? input,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A schedule body is required.", 400);
            return Ok(await planning.CreateScheduleAsync(companionId, input, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> PatchSchedule(
        Guid companionId,
        Guid scheduleId,
        CompanionSchedulePatchRequest? input,
        HttpRequest request,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A schedule body is required.", 400);
            var body = await planning.PatchScheduleAsync(companionId, scheduleId, IfMatch(request), input, cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound("companion_schedule_not_found", "Schedule not found.") : Ok(body);
        });

    static Task<IResult> DeleteSchedule(
        Guid companionId,
        Guid scheduleId,
        HttpRequest request,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var deleted = await planning.DeleteScheduleAsync(companionId, scheduleId, IfMatch(request), cancellationToken).ConfigureAwait(false);
            return deleted ? Results.NoContent() : NotFound("companion_schedule_not_found", "Schedule not found.");
        });

    static Task<IResult> TriggerSchedule(
        Guid companionId,
        Guid scheduleId,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await planning.TriggerScheduleAsync(companionId, scheduleId, cancellationToken).ConfigureAwait(false)));

    static Task<IResult> ListPlans(
        Guid companionId,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await planning.ListPlansAsync(companionId, cancellationToken).ConfigureAwait(false)));

    static Task<IResult> CreatePlan(
        Guid companionId,
        CompanionPlanCreateRequest? input,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A plan body is required.", 400);
            return Ok(await planning.CreatePlanAsync(companionId, input, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> PatchPlan(
        Guid companionId,
        Guid planId,
        CompanionPlanPatchRequest? input,
        HttpRequest request,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A plan body is required.", 400);
            var body = await planning.PatchPlanAsync(companionId, planId, IfMatch(request), input, cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound("companion_plan_not_found", "Plan not found.") : Ok(body);
        });

    static Task<IResult> DeletePlan(
        Guid companionId,
        Guid planId,
        HttpRequest request,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var deleted = await planning.DeletePlanAsync(companionId, planId, IfMatch(request), cancellationToken).ConfigureAwait(false);
            return deleted ? Results.NoContent() : NotFound("companion_plan_not_found", "Plan not found.");
        });

    static Task<IResult> ListTodos(
        Guid companionId,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await planning.ListTodosAsync(companionId, cancellationToken).ConfigureAwait(false)));

    static Task<IResult> CreateTodo(
        Guid companionId,
        CompanionTodoCreateRequest? input,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A todo body is required.", 400);
            return Ok(await planning.CreateTodoAsync(companionId, input, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> PatchTodo(
        Guid companionId,
        Guid todoId,
        CompanionTodoPatchRequest? input,
        HttpRequest request,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null) throw new CompanionException("invalid_request", "A todo body is required.", 400);
            var body = await planning.PatchTodoAsync(companionId, todoId, IfMatch(request), input, cancellationToken).ConfigureAwait(false);
            return body is null ? NotFound("companion_todo_not_found", "Todo not found.") : Ok(body);
        });

    static Task<IResult> DeleteTodo(
        Guid companionId,
        Guid todoId,
        HttpRequest request,
        CompanionPlanningService planning,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var deleted = await planning.DeleteTodoAsync(companionId, todoId, IfMatch(request), cancellationToken).ConfigureAwait(false);
            return deleted ? Results.NoContent() : NotFound("companion_todo_not_found", "Todo not found.");
        });

    // ── settings & BYO Live2D SDK/avatars ──

    static Task<IResult> GetSettings(
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await service.GetSettingsAsync(cancellationToken).ConfigureAwait(false)));

    static Task<IResult> PatchSettings(
        JsonElement input,
        HttpRequest request,
        CompanionService service,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input.ValueKind != JsonValueKind.Object)
                throw new CompanionException("invalid_request", "A settings object is required.", 400);

            if (input.TryGetProperty("buddy_companion_id", out _))
                throw new CompanionException("invalid_request", "buddy_companion_id has been removed; Buddy role is no longer supported.", 400);

            var mainSpecified = input.TryGetProperty("main_companion_id", out var mainElement);
            Guid? mainCompanionId = null;
            if (mainSpecified && mainElement.ValueKind != JsonValueKind.Null)
            {
                if (!mainElement.TryGetGuid(out var parsed))
                    throw new CompanionException("invalid_request", "main_companion_id must be a uuid.", 400);
                mainCompanionId = parsed;
            }

            int? recruitLimit = null;
            if (input.TryGetProperty("recruit_limit", out var limitElement) && limitElement.ValueKind != JsonValueKind.Null)
            {
                if (!limitElement.TryGetInt32(out var parsedLimit))
                    throw new CompanionException("invalid_request", "recruit_limit must be an integer.", 400);
                recruitLimit = parsedLimit;
            }

            int? maxBotHopDepth = null;
            if (input.TryGetProperty("max_bot_hop_depth", out var hopElement) && hopElement.ValueKind != JsonValueKind.Null)
            {
                if (!hopElement.TryGetInt32(out var parsedHop))
                    throw new CompanionException("invalid_request", "max_bot_hop_depth must be an integer between 0 and 10.", 400);
                maxBotHopDepth = parsedHop;
            }

            bool? autonomyPaused = null;
            if (input.TryGetProperty("autonomy_paused", out var pausedElement) && pausedElement.ValueKind is JsonValueKind.True or JsonValueKind.False)
                autonomyPaused = pausedElement.GetBoolean();

            var body = await service.PatchSettingsAsync(
                IfMatch(request), mainSpecified, mainCompanionId, recruitLimit, maxBotHopDepth, autonomyPaused, cancellationToken)
                .ConfigureAwait(false);
            return Ok(body);
        });

    static Task<IResult> GetCompanionAvatarSdk(
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await store.GetSdkStatusAsync(cancellationToken).ConfigureAwait(false)));

    static Task<IResult> ImportCompanionAvatarSdk(
        CompanionSdkImportRequest? input,
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null)
                throw new CompanionException("sdk_input_required", "A Cubism Core SDK import body is required.", 400);
            return Ok(await store.ImportSdkAsync(input, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> DeleteCompanionAvatarSdk(
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            await store.DeleteSdkAsync(cancellationToken).ConfigureAwait(false);
            return Results.NoContent();
        });

    static Task<IResult> ServeCompanionAvatarSdkAsset(
        string asset,
        HttpContext context,
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var served = await store.OpenSdkAssetAsync(asset, cancellationToken).ConfigureAwait(false);
            if (served is null)
                return Results.NotFound(new { code = "sdk_asset_not_found", message = "Cubism Core SDK asset is not installed." });
            context.Response.Headers["X-Content-Type-Options"] = "nosniff";
            context.Response.Headers.CacheControl = "private, no-cache";
            context.Response.Headers.ETag = served.ETag;
            return Results.Stream(served.Stream, contentType: served.ContentType);
        });

    static Task<IResult> UploadCompanionAvatarImage(
        CompanionAvatarImageUploadRequest? input,
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null || string.IsNullOrWhiteSpace(input.ContentBase64))
                throw new CompanionException("avatar_image_required", "An avatar image payload is required.", 400);
            return Ok(await store.UploadImageAsync(input, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> ServeCompanionAvatarImage(
        Guid imageId,
        HttpContext context,
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var served = await store.OpenImageAsync(imageId, cancellationToken).ConfigureAwait(false);
            if (served is null)
                return Results.NotFound(new { code = "companion_avatar_image_not_found", message = "Avatar image not found." });
            context.Response.Headers["X-Content-Type-Options"] = "nosniff";
            context.Response.Headers.CacheControl = "private, max-age=86400";
            context.Response.Headers.ETag = served.ETag;
            return Results.Stream(served.Stream, contentType: served.ContentType);
        });

    static Task<IResult> DeleteCompanionAvatarImage(
        Guid imageId,
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var deleted = await store.DeleteImageAsync(imageId, cancellationToken).ConfigureAwait(false);
            return deleted
                ? Results.NoContent()
                : Results.Json(new { code = "companion_avatar_image_not_found", message = "Avatar image not found." }, statusCode: 404);
        });

    static Task<IResult> ListCompanionAvatars(
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () => Ok(await store.ListAsync(cancellationToken).ConfigureAwait(false)));

    static Task<IResult> ImportCompanionAvatar(
        CompanionAvatarImportRequest? input,
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            if (input is null || string.IsNullOrWhiteSpace(input.Path))
                throw new CompanionException("avatar_path_required", "A model directory path is required.", 400);
            return Ok(await store.ImportAsync(input.Path, cancellationToken).ConfigureAwait(false));
        });

    static Task<IResult> ServeCompanionAvatarAsset(
        Guid avatarId,
        string? relativePath,
        HttpContext context,
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var served = await store.OpenAssetAsync(avatarId, relativePath, cancellationToken).ConfigureAwait(false);
            if (served is null)
                return Results.NotFound(new { code = "companion_avatar_asset_not_found", message = "Avatar asset not found." });
            context.Response.Headers["X-Content-Type-Options"] = "nosniff";
            context.Response.Headers.CacheControl = "private, max-age=3600";
            context.Response.Headers.ETag = served.ETag;
            return Results.Stream(served.Stream, contentType: served.ContentType);
        });

    static Task<IResult> DeleteCompanionAvatar(
        Guid avatarId,
        CompanionAvatarStore store,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var deleted = await store.DeleteAsync(avatarId, cancellationToken).ConfigureAwait(false);
            return deleted
                ? Results.NoContent()
                : Results.Json(new { code = "companion_avatar_not_found", message = "Companion avatar not found." }, statusCode: 404);
        });

    // ── Unified Node Bus catalog & local External Agent CLI discovery ──

    static Task<IResult> GetUnifiedNodeCatalog(
        HttpContext httpContext,
        string? binding_id = null,
        string? space_id = null,
        bool? refresh = null,
        bool? include_unavailable = null,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var provider = httpContext.RequestServices.GetService<IDenvNodeCatalogProvider>();
            if (provider is null)
            {
                return Ok(new DenvNodeManifestSnapshotDto
                {
                    NodeId = $"office:{Environment.MachineName}",
                    Ring = DenvNodeRings.Office,
                    UpdatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                });
            }

            var snapshot = await provider.GetManifestSnapshotAsync(
                new DenvNodeCatalogQuery
                {
                    BindingId = binding_id,
                    SpaceId = space_id,
                    ForceRefreshProbe = refresh == true,
                    IncludeUnavailableExternalAgents = include_unavailable ?? true
                },
                cancellationToken).ConfigureAwait(false);
            return Ok(snapshot);
        });

    static Task<IResult> ListExternalAgents(
        HttpContext httpContext,
        string? workspace_root = null,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var registry = httpContext.RequestServices.GetService<IExternalAgentAdapterRegistry>();
            if (registry is null)
                return Ok(new { items = Array.Empty<ExternalAgentProbeResultDto>(), external_agents = Array.Empty<ExternalAgentProbeResultDto>() });

            var probes = await registry.ProbeAllAsync(
                new ExternalAgentProbeRequestDto
                {
                    WorkspaceRoot = workspace_root,
                    ForceRefresh = false
                },
                cancellationToken).ConfigureAwait(false);
            return Ok(new { items = probes, external_agents = probes });
        });

    static Task<IResult> ProbeExternalAgents(
        HttpContext httpContext,
        CancellationToken cancellationToken = default) =>
        Run(async () =>
        {
            var registry = httpContext.RequestServices.GetService<IExternalAgentAdapterRegistry>();
            if (registry is null)
                return Ok(new { items = Array.Empty<ExternalAgentProbeResultDto>(), external_agents = Array.Empty<ExternalAgentProbeResultDto>() });

            var forceRefresh = true;
            string? workspaceRoot = null;
            IReadOnlyList<string>? adapterIds = null;

            if (httpContext.Request.ContentLength is > 0 || httpContext.Request.HasJsonContentType())
            {
                try
                {
                    using var doc = await JsonDocument.ParseAsync(httpContext.Request.Body, cancellationToken: cancellationToken).ConfigureAwait(false);
                    if (doc.RootElement.ValueKind == JsonValueKind.Object)
                    {
                        var root = doc.RootElement;
                        if ((root.TryGetProperty("refresh", out var rEl) || root.TryGetProperty("force_refresh", out rEl) || root.TryGetProperty("forceRefresh", out rEl))
                            && rEl.ValueKind is JsonValueKind.True or JsonValueKind.False)
                        {
                            forceRefresh = rEl.GetBoolean();
                        }
                        if ((root.TryGetProperty("workspace_root", out var wEl) || root.TryGetProperty("workspaceRoot", out wEl))
                            && wEl.ValueKind == JsonValueKind.String)
                        {
                            workspaceRoot = wEl.GetString();
                        }
                        if ((root.TryGetProperty("adapter_ids", out var aEl) || root.TryGetProperty("adapterIds", out aEl))
                            && aEl.ValueKind == JsonValueKind.Array)
                        {
                            adapterIds = aEl.EnumerateArray()
                                .Where(x => x.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(x.GetString()))
                                .Select(x => x.GetString()!.Trim())
                                .ToList();
                        }
                    }
                }
                catch (JsonException)
                {
                    // Treat empty/malformed optional probe body as default refresh=true.
                }
            }

            var probes = await registry.ProbeAllAsync(
                new ExternalAgentProbeRequestDto
                {
                    WorkspaceRoot = workspaceRoot,
                    ForceRefresh = forceRefresh,
                    AdapterIds = adapterIds
                },
                cancellationToken).ConfigureAwait(false);

            if (httpContext.RequestServices.GetService<IDenvNodeCatalogProvider>() is DenvNodeCatalogProvider concreteCatalog)
            {
                try
                {
                    await concreteCatalog.NotifyCatalogChangedAsync("external_agents_probed", cancellationToken: cancellationToken).ConfigureAwait(false);
                }
                catch
                {
                    // Best-effort catalog watcher notification.
                }
            }

            return Ok(new { items = probes, external_agents = probes });
        });
}
