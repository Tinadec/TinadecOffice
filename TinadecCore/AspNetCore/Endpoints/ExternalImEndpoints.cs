using TinadecCore.Abstractions.Ports;
using TinadecCore.ExternalIm;

namespace TinadecCore.AspNetCore.Endpoints;

/// <summary>
/// Thin HTTP surface for the standalone decoupled <c>TinadecCore.ExternalIm</c> module.
/// Covers 8 external IM platforms (local direct long-connection + WeChat iLink QR login)
/// and inbound pairing approval queue.
/// </summary>
public static class ExternalImEndpoints
{
    public static IEndpointRouteBuilder MapExternalImEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/v1/external-im/platforms", () =>
            Results.Ok(new { items = ExternalImPlatforms.All }));

        app.MapGet("/api/v1/external-im/connections", (
            ITenantContextAccessor tenant,
            ExternalImManager manager) =>
            Results.Ok(new { items = manager.ListConnections(tenant.Current.TenantId) }));

        app.MapPost("/api/v1/external-im/connections", async (
            ExternalImUpsertRequest req,
            ITenantContextAccessor tenant,
            ExternalImManager manager,
            CancellationToken ct) =>
        {
            var dto = await manager.UpsertConnectionAsync(tenant.Current.TenantId, null, req, ct).ConfigureAwait(false);
            return Results.Created($"/api/v1/external-im/connections/{dto.Id}", dto);
        });

        app.MapPut("/api/v1/external-im/connections/{connectionId}", async (
            string connectionId,
            ExternalImUpsertRequest req,
            ITenantContextAccessor tenant,
            ExternalImManager manager,
            CancellationToken ct) =>
        {
            try
            {
                var dto = await manager.UpsertConnectionAsync(tenant.Current.TenantId, connectionId, req, ct).ConfigureAwait(false);
                return Results.Ok(dto);
            }
            catch (KeyNotFoundException)
            {
                return Results.NotFound(new { code = "external_im_connection_not_found" });
            }
        });

        app.MapDelete("/api/v1/external-im/connections/{connectionId}", async (
            string connectionId,
            ITenantContextAccessor tenant,
            ExternalImManager manager,
            CancellationToken ct) =>
        {
            var removed = await manager.DeleteConnectionAsync(tenant.Current.TenantId, connectionId, ct).ConfigureAwait(false);
            return removed ? Results.Ok(new { ok = true }) : Results.NotFound(new { code = "external_im_connection_not_found" });
        });

        app.MapPost("/api/v1/external-im/connections/{connectionId}/reconnect", async (
            string connectionId,
            ITenantContextAccessor tenant,
            ExternalImManager manager) =>
        {
            try
            {
                var dto = await manager.ReconnectAsync(tenant.Current.TenantId, connectionId).ConfigureAwait(false);
                return Results.Ok(dto);
            }
            catch (KeyNotFoundException)
            {
                return Results.NotFound(new { code = "external_im_connection_not_found" });
            }
        });

        app.MapPost("/api/v1/external-im/connections/{connectionId}/test", async (
            string connectionId,
            TestSendBody body,
            ITenantContextAccessor tenant,
            ExternalImManager manager,
            CancellationToken ct) =>
        {
            var ok = await manager.SendTestMessageAsync(
                tenant.Current.TenantId,
                connectionId,
                body.ExternalChatId ?? string.Empty,
                string.IsNullOrWhiteSpace(body.Text) ? "TinadecOffice 外部 IM 连通性测试成功。" : body.Text,
                ct).ConfigureAwait(false);
            return Results.Ok(new { ok });
        });

        app.MapGet("/api/v1/external-im/pairing-requests", (
            string? status,
            ITenantContextAccessor tenant,
            ExternalImManager manager) =>
            Results.Ok(new { items = manager.ListPairingRequests(tenant.Current.TenantId, status) }));

        app.MapPost("/api/v1/external-im/pairing-requests/{requestId}/decide", (
            string requestId,
            ExternalImPairingDecisionRequest body,
            ITenantContextAccessor tenant,
            ExternalImManager manager) =>
        {
            var approve = string.Equals(body.Decision, "approve", StringComparison.OrdinalIgnoreCase);
            var updated = manager.DecidePairing(tenant.Current.TenantId, requestId, approve);
            return updated is null
                ? Results.NotFound(new { code = "pairing_request_not_found" })
                : Results.Ok(updated);
        });

        app.MapPost("/api/v1/external-im/weixin/qr/start", async (
            ExternalImManager manager,
            IHttpClientFactory? httpFactory,
            CancellationToken ct) =>
        {
            var client = httpFactory?.CreateClient() ?? new HttpClient();
            var started = await manager.WeixinQrAdapter.StartQrLoginAsync(client, ct).ConfigureAwait(false);
            return Results.Ok(started);
        });

        app.MapGet("/api/v1/external-im/weixin/qr/{loginId}/status", async (
            string loginId,
            string? targetKind,
            string? targetId,
            ITenantContextAccessor tenant,
            ExternalImManager manager,
            IHttpClientFactory? httpFactory,
            CancellationToken ct) =>
        {
            var client = httpFactory?.CreateClient() ?? new HttpClient();
            var res = await manager.WeixinQrAdapter.PollQrStatusAsync(
                loginId,
                client,
                async (baseUrl, botToken, botId, ownerId) =>
                {
                    var created = await manager.UpsertConnectionAsync(tenant.Current.TenantId, null, new ExternalImUpsertRequest(
                        Platform: ExternalImPlatforms.Weixin,
                        DisplayName: string.IsNullOrWhiteSpace(botId) ? "个人微信" : $"微信 ({botId})",
                        Enabled: true,
                        TargetKind: targetKind ?? "companion",
                        TargetId: targetId ?? string.Empty,
                        RequirePairing: true,
                        AllowedUserIds: string.IsNullOrWhiteSpace(ownerId) ? [] : [ownerId],
                        Settings: new Dictionary<string, string> { ["base_url"] = baseUrl, ["bot_id"] = botId },
                        Secrets: new Dictionary<string, string> { ["token"] = botToken }), ct).ConfigureAwait(false);
                    return created.Id;
                },
                ct).ConfigureAwait(false);
            return Results.Ok(res);
        });

        return app;
    }

    public sealed record TestSendBody(string? ExternalChatId, string? Text);
}
