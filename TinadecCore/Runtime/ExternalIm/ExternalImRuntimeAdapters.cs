using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Companion.DenvBridge;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Runtime.ExternalIm;

/// <summary>
/// Composition-root bridge wiring <c>TinadecCore.ExternalIm</c>'s <see cref="ICompanionIngressPort"/>
/// to <see cref="ICompanionChannel"/> without letting ExternalIm reference Companion directly.
/// </summary>
public sealed class CompanionIngressRuntimeAdapter(
    ICompanionChannel channel,
    IDbContextFactory<CompanionDbContext> dbFactory,
    CompanionService companionService) : ICompanionIngressPort
{
    public async Task<ExternalImIngressReply> HandleMessageAsync(
        ExternalImIngressMessage message,
        CancellationToken cancellationToken = default)
    {
        try
        {
            Guid? targetCompanionId = null;
            if (Guid.TryParse(message.TargetId, out var parsedTarget))
                targetCompanionId = parsedTarget;

            Guid convId;
            if (message.TargetKind == ExternalImTargetKind.CompanionGroup && targetCompanionId.HasValue)
            {
                convId = targetCompanionId.Value;
            }
            else
            {
                if (!targetCompanionId.HasValue)
                {
                    var active = await companionService.ListActiveCompanionsCoreAsync(message.TenantId, cancellationToken).ConfigureAwait(false);
                    targetCompanionId = active.FirstOrDefault()?.Id;
                }
                if (!targetCompanionId.HasValue)
                    return new ExternalImIngressReply(false, Error: "No active companion available.");

                await using var db = await dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
                var existing = await (
                    from conversation in db.Conversations.AsNoTracking()
                    join member in db.ConversationMembers.AsNoTracking() on conversation.Id equals member.ConversationId
                    where conversation.TenantId == message.TenantId && conversation.Kind == "private"
                        && member.TenantId == message.TenantId && member.MemberKind == "companion"
                        && member.CompanionId == targetCompanionId.Value && member.Status == "active"
                    select conversation.Id).FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);

                if (existing != Guid.Empty)
                {
                    convId = existing;
                }
                else
                {
                    var now = DateTimeOffset.UtcNow;
                    convId = Guid.NewGuid();
                    db.Conversations.Add(new CompanionConversationRecord
                    {
                        Id = convId,
                        TenantId = message.TenantId,
                        Kind = "private",
                        Origin = "user",
                        Title = null,
                        AutonomyPaused = false,
                        TurnBudget = 6,
                        Revision = 1,
                        CreatedAt = now
                    });
                    db.ConversationMembers.Add(new CompanionConversationMemberRecord
                    {
                        Id = Guid.NewGuid(),
                        TenantId = message.TenantId,
                        ConversationId = convId,
                        MemberKind = "user",
                        CompanionId = null,
                        Status = "active",
                        JoinedAt = now
                    });
                    db.ConversationMembers.Add(new CompanionConversationMemberRecord
                    {
                        Id = Guid.NewGuid(),
                        TenantId = message.TenantId,
                        ConversationId = convId,
                        MemberKind = "companion",
                        CompanionId = targetCompanionId.Value,
                        Status = "active",
                        JoinedAt = now
                    });
                    await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
                }
            }

            var env = new CompanionEnvelope(
                ChannelKind: $"external_im:{message.Platform}",
                ThreadKey: message.ThreadKey ?? $"{message.ConnectionId}:{message.ExternalChatId}",
                ConversationId: convId,
                AuthorKind: "user",
                AuthorCompanionId: null,
                Body: message.Text,
                AddressedTo: targetCompanionId.HasValue && message.TargetKind == ExternalImTargetKind.Companion
                    ? [targetCompanionId.Value]
                    : null,
                IdempotencyKey: $"extim:{message.ConnectionId}:{message.ExternalMessageId}");

            var posted = await channel.OnInboundMessageAsync(message.TenantId, env, cancellationToken).ConfigureAwait(false);
            return new ExternalImIngressReply(
                Accepted: true,
                ReplyText: posted.Duplicate ? "该消息已处理过。" : $"已交由伙伴处理（运行 {posted.RunIds.Count} 个任务）。",
                RunOrSessionId: posted.RunIds.FirstOrDefault().ToString());
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return new ExternalImIngressReply(false, Error: ex.Message);
        }
    }
}

/// <summary>
/// Composition-root bridge wiring <c>TinadecCore.ExternalIm</c>'s <see cref="IWorkSessionIngressPort"/>
/// directly to <see cref="IDenvWorkSessionGateway"/> (DmaEA + external CLI sessions), and pumping
/// completion/error summaries back through <see cref="IExternalImReplyDispatcher"/>.
/// Resolves <see cref="IExternalImReplyDispatcher"/> lazily from <see cref="IServiceProvider"/> to avoid
/// a constructor cycle with <c>ExternalImManager</c>.
/// </summary>
public sealed class WorkSessionIngressRuntimeAdapter(
    IDenvWorkSessionGateway workSessionGateway,
    IServiceProvider services) : IWorkSessionIngressPort
{
    public async Task<ExternalImIngressReply> HandleMessageAsync(
        ExternalImIngressMessage message,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var dispatchId = $"extim_{Guid.NewGuid():N}";
            var res = await workSessionGateway.DispatchAsync(new DenvWorkSessionDispatchRequestDto
            {
                DispatchId = dispatchId,
                ThreadId = message.ThreadKey ?? $"{message.ConnectionId}:{message.ExternalChatId}",
                ConversationId = $"{message.Platform}:{message.ExternalChatId}",
                OfficeSessionId = string.IsNullOrWhiteSpace(message.TargetId) ? null : message.TargetId,
                Text = message.Text,
                SenderUserId = message.ExternalUserId,
                IdempotencyKey = $"extim:{message.ConnectionId}:{message.ExternalMessageId}"
            }, cancellationToken).ConfigureAwait(false);

            if (res.Accepted && !string.IsNullOrWhiteSpace(res.OfficeSessionId))
            {
                var routeKey = $"work_session:{res.OfficeSessionId}";
                _ = Task.Run(() => PumpWorkSessionReplyAsync(
                    message.TenantId, routeKey, dispatchId, res.OfficeSessionId!), CancellationToken.None);
            }

            return new ExternalImIngressReply(
                Accepted: res.Accepted,
                ReplyText: res.Accepted ? $"已提交到工作会话 {res.OfficeSessionId}。" : res.ErrorMessage,
                RunOrSessionId: res.OfficeSessionId,
                Error: res.ErrorMessage);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return new ExternalImIngressReply(false, Error: ex.Message);
        }
    }

    private async Task PumpWorkSessionReplyAsync(Guid tenantId, string routeKey, string dispatchId, string officeSessionId)
    {
        var replyDispatcher = services.GetService<IExternalImReplyDispatcher>();
        if (replyDispatcher is null) return;
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromMinutes(30));
            var textBuf = new System.Text.StringBuilder();
            await foreach (var ev in workSessionGateway.StreamEventsAsync(new DenvWorkSessionStreamRequestDto
            {
                DispatchId = dispatchId,
                OfficeSessionId = officeSessionId
            }, cts.Token).ConfigureAwait(false))
            {
                if (!string.IsNullOrEmpty(ev.Delta))
                    textBuf.Append(ev.Delta);
                if (string.Equals(ev.EventType, DenvNodeBusFrameTypes.SessionComplete, StringComparison.OrdinalIgnoreCase))
                {
                    var finalBody = !string.IsNullOrWhiteSpace(ev.Summary) ? ev.Summary :
                        textBuf.Length > 0 ? textBuf.ToString() : $"工作会话 {officeSessionId} 已完成。";
                    await replyDispatcher.DeliverReplyAsync(new ExternalImOutboundReplyEvent(
                        RouteKey: routeKey,
                        DeliveryId: $"work-reply:{dispatchId}",
                        TenantId: tenantId,
                        Text: finalBody,
                        IsError: false,
                        Terminal: true), cts.Token).ConfigureAwait(false);
                    return;
                }
                if (string.Equals(ev.EventType, DenvNodeBusFrameTypes.SessionError, StringComparison.OrdinalIgnoreCase))
                {
                    await replyDispatcher.DeliverReplyAsync(new ExternalImOutboundReplyEvent(
                        RouteKey: routeKey,
                        DeliveryId: $"work-error:{dispatchId}",
                        TenantId: tenantId,
                        Text: $"工作会话执行异常：{ev.Message ?? ev.Code ?? "unknown_error"}",
                        IsError: true,
                        Terminal: true), cts.Token).ConfigureAwait(false);
                    return;
                }
            }
        }
        catch
        {
            // Non-fatal background relay pump; connection errors are logged inside ExternalImManager.
        }
    }

    public async Task<ExternalImIngressReply> SteerAsync(
        Guid tenantId,
        string sessionId,
        string text,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var res = await workSessionGateway.SteerAsync(new DenvWorkSessionSteerRequestDto
            {
                DispatchId = $"steer_{Guid.NewGuid():N}",
                OfficeSessionId = sessionId,
                Guidance = text
            }, cancellationToken).ConfigureAwait(false);
            return new ExternalImIngressReply(res.Accepted, res.Accepted ? "已向当前工作会话注入补充指导。" : res.ErrorMessage, RunOrSessionId: sessionId, Error: res.ErrorMessage);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return new ExternalImIngressReply(false, Error: ex.Message);
        }
    }

    public async Task<ExternalImIngressReply> StopAsync(
        Guid tenantId,
        string sessionId,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var res = await workSessionGateway.CancelAsync(new DenvWorkSessionCancelRequestDto
            {
                DispatchId = $"stop_{Guid.NewGuid():N}",
                OfficeSessionId = sessionId,
                Reason = "Stopped from external IM"
            }, cancellationToken).ConfigureAwait(false);
            return new ExternalImIngressReply(res.Cancelled, res.Cancelled ? $"已停止工作会话 {sessionId}。" : "未找到可停止的运行中任务。", RunOrSessionId: sessionId);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return new ExternalImIngressReply(false, Error: ex.Message);
        }
    }
}

/// <summary>
/// Optional deep-link generator: attaches Denv links when a user has connected a Denv server,
/// and silently returns <c>null</c> in pure zero-account local mode.
/// </summary>
public sealed class DenvDeepLinkRuntimeProvider(DenvBridgeBindingStore bindingStore) : IDenvDeepLinkProvider
{
    public string? TryBuildDeepLink(Guid tenantId, string? targetKind, string? targetId, string? focusId = null)
    {
        if (bindingStore.IsStoreCorrupt) return null;
        var binding = bindingStore.ListForTenant(tenantId).FirstOrDefault(b => !b.Paused && !string.IsNullOrWhiteSpace(b.ServerUrl));
        if (binding is null) return null;
        var baseUrl = binding.ServerUrl.TrimEnd('/');
        var url = $"{baseUrl}/s/{Uri.EscapeDataString(binding.SpaceId)}";
        if (!string.IsNullOrWhiteSpace(focusId))
            url += $"?focus={Uri.EscapeDataString(focusId)}";
        return url;
    }
}
