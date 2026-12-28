using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;

namespace TinadecCore.Runtime.ExternalIm;

/// <summary>
/// Composition-root hosted service that observes persisted <c>companion_run:*</c> outbound routes
/// registered by <c>TinadecCore.ExternalIm</c> and pushes final Companion AI replies (or failure
/// summaries) back to the originating external IM chat without coupling ExternalIm to Companion.
/// </summary>
public sealed class ExternalImReplyRelayService(
    IExternalImReplyDispatcher replyDispatcher,
    IDbContextFactory<CompanionDbContext> dbFactory,
    ILogger<ExternalImReplyRelayService> logger) : BackgroundService
{
    private const string CompanionRunPrefix = "companion_run:";
    private static readonly TimeSpan PollInterval = TimeSpan.FromMilliseconds(500);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await ProcessPendingCompanionRunsAsync(stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                logger.LogDebug(ex, "ExternalImReplyRelayService tick failed.");
            }

            try
            {
                await Task.Delay(PollInterval, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
        }
    }

    public async Task<int> ProcessPendingCompanionRunsAsync(CancellationToken cancellationToken = default)
    {
        var routes = replyDispatcher.ListOutboundRoutes(CompanionRunPrefix);
        if (routes.Count == 0)
            return 0;

        var delivered = 0;
        await using var db = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);

        foreach (var route in routes)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var rawRunId = route.RouteKey[CompanionRunPrefix.Length..];
            if (!Guid.TryParse(rawRunId, out var runId))
            {
                replyDispatcher.RemoveRoute(route.RouteKey);
                continue;
            }

            var run = await db.Runs.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == runId && x.TenantId == route.TenantId, cancellationToken)
                .ConfigureAwait(false);
            if (run is null)
            {
                // Drop stale route older than 2 minutes if run no longer exists.
                if (route.CreatedAt.HasValue && DateTimeOffset.UtcNow - route.CreatedAt.Value > TimeSpan.FromMinutes(2))
                    replyDispatcher.RemoveRoute(route.RouteKey);
                continue;
            }

            if (string.Equals(run.Status, "completed", StringComparison.OrdinalIgnoreCase))
            {
                string? replyText = null;
                if (run.ReplyMessageId is { } replyMsgId)
                {
                    var row = await db.Messages.AsNoTracking()
                        .SingleOrDefaultAsync(x => x.Id == replyMsgId && x.TenantId == route.TenantId, cancellationToken)
                        .ConfigureAwait(false);
                    replyText = row?.Body;
                }

                if (string.IsNullOrWhiteSpace(replyText))
                {
                    replyDispatcher.RemoveRoute(route.RouteKey);
                    continue;
                }

                var ok = await replyDispatcher.DeliverReplyAsync(new ExternalImOutboundReplyEvent(
                    RouteKey: route.RouteKey,
                    DeliveryId: $"companion-reply:{run.Id:D}",
                    TenantId: route.TenantId,
                    Text: replyText,
                    IsError: false,
                    Terminal: true), cancellationToken).ConfigureAwait(false);
                if (ok) delivered++;
                continue;
            }

            if (string.Equals(run.Status, "failed", StringComparison.OrdinalIgnoreCase))
            {
                var errText = string.IsNullOrWhiteSpace(run.ErrorMessage)
                    ? (string.IsNullOrWhiteSpace(run.LastError) ? "伙伴执行失败，请稍后重试。" : run.LastError)
                    : run.ErrorMessage;

                var ok = await replyDispatcher.DeliverReplyAsync(new ExternalImOutboundReplyEvent(
                    RouteKey: route.RouteKey,
                    DeliveryId: $"companion-error:{run.Id:D}",
                    TenantId: route.TenantId,
                    Text: $"执行失败：{errText}",
                    IsError: true,
                    Terminal: true), cancellationToken).ConfigureAwait(false);
                if (ok) delivered++;
            }
        }

        return delivered;
    }
}
