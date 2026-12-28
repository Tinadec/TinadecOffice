using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using TinadecCore.Abstractions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.AgentConfiguration;
using TinadecCore.Context;
using TinadecCore.DmaEA;
using TinadecCore.Governance;
using TinadecCore.Lifecycle;
using TinadecCore.LoopGuard;
using TinadecCore.Memory;
using TinadecCore.Models;
using TinadecCore.Prompts;
using TinadecCore.Skills;
using TinadecCore.Tenancy;
using TinadecCore.AgentGraph;
using TinadecCore.Companion;
using TinadecCore.ExternalIm;
using TinadecCore.Exploration;
using TinadecCore.Peers;
using TinadecCore.Runtime.DenvBridge;
using TinadecCore.Runtime.ExternalIm;
using TinadecCore.Runtime.ProjectBoard;
using TinadecCore.Runtime.SpatialBoard;
using TinadecCore.TinaChat;
using TinadecCore.Tools;
using TinadecCore.VectorStore;

namespace TinadecCore.Runtime;

/// <summary>
/// DI extension methods for TinadecCore module registration.
/// Default: registers all Core modules. Custom hosts can register a subset.
/// </summary>
public static class TinadecCoreServiceCollectionExtensions
{
    /// <summary>
    /// Registers all TinadecCore modules (full composition).
    /// </summary>
    public static ITinadecCoreBuilder AddTinadecCore(this IServiceCollection services)
    {
        var builder = new TinadecCoreBuilder(services);

        // Register modules in dependency order.
        // Each module calls builder.RegisterModule() to declare its descriptor.
        new TenancyModuleRegistrar().Register(builder);
        new AgentConfigurationModuleRegistrar().Register(builder);
        new VectorStoreModuleRegistrar().Register(builder);
        new LifecycleModuleRegistrar().Register(builder);
        new GovernanceModuleRegistrar().Register(builder);
        new ModelsModuleRegistrar().Register(builder);
        new ContextModuleRegistrar().Register(builder);
        new PromptsModuleRegistrar().Register(builder);
        new MemoryModuleRegistrar().Register(builder);
        new SkillsModuleRegistrar().Register(builder);
        new LoopGuardModuleRegistrar().Register(builder);
        new ToolsModuleRegistrar().Register(builder);
        new DmaEAModuleRegistrar().Register(builder);
        new CompanionModuleRegistrar().Register(builder);
        services.AddSingleton<ICompanionIngressPort, CompanionIngressRuntimeAdapter>();
        services.AddSingleton<IWorkSessionIngressPort, WorkSessionIngressRuntimeAdapter>();
        services.AddSingleton<IDenvDeepLinkProvider, DenvDeepLinkRuntimeProvider>();
        new ExternalImModuleRegistrar().Register(builder);
        services.AddHostedService<ExternalImReplyRelayService>();

        new AgentGraphModuleRegistrar().Register(builder);
        new ExplorationModuleRegistrar().Register(builder);
        new PeersModuleRegistrar().Register(builder);
        // Project storage scopes mount their own SQLite database for sessions/runs, while peer_devices
        // and peer_delegation_links live in the authoritative "user" storage scope. Forward any project-scope
        // IPeerDelegationCoordinator call to the "user" scope so Coordinator runs inside workspaces see
        // paired peer nodes and persist delegation links in one canonical store.
        services.Replace(ServiceDescriptor.Singleton<IPeerDelegationCoordinator>(sp => new UserScopePeerDelegationCoordinator(sp)));
        new TinaChatModuleRegistrar().Register(builder);
        services.AddSingleton<ITinaChatIdentityBoundary, TinaChatIdentityBoundary>();
        services.AddSingleton<ITinaChatObserverAuthority, TinaChatObserverAuthority>();
        services.AddSingleton<ITinaChatRunService, TinaChatRunService>();
        services.AddSingleton<CompanionChatBridge>();
        // The companion's management tools (list/read/dispatch/create workspace) are composed here
        // because the Companion module may not reference Lifecycle, Memory or DmaEA; the module
        // only declares the port and its four tool declarations.
        services.AddSingleton<ICompanionWorkGateway, CompanionWorkGateway>();
        // Startup reconciliation: without this the bridge was a tested dead end and a companion
        // never became a TinaChat participant on a real host.
        services.AddSingleton<CompanionParticipantReconciler>();
        services.AddHostedService(sp => sp.GetRequiredService<CompanionParticipantReconciler>());
        services.AddSingleton<IExecutorMessageWakeSink, ExecutorMessageWakeSink>();
        // Governance reports use one runtime action port. The adapter checks the
        // target run's tenant/workspace/session before it reaches run control.
        services.AddSingleton<IGovernanceRunController, GovernanceRunController>();
        services.AddSingleton<IOrganizationReportActionExecutor, OrganizationReportActionExecutor>();
        // The handoff tool needs the mode catalog and the coordinator, so the composition root wraps
        // the module's gateway rather than giving the communication module a dependency that would
        // point back at itself.
        services.Replace(ServiceDescriptor.Singleton<ITinaChatToolGateway>(sp => new TinaChatHandoffGateway(
            sp.GetRequiredService<TinaChatService>(),
            sp.GetRequiredService<ITinaChatRunService>(),
            sp.GetRequiredService<ITenantContextAccessor>(),
            sp.GetRequiredService<IDbContextFactory<AgentConfigurationDbContext>>(),
            sp.GetRequiredService<GlobalAgentConfiguration>())));
        // The session as a graph (runs, instances, tasks, leases, organization members): composed here
        // because only the host reads across those modules. Serves graph_view and the topology endpoint.
        services.AddSingleton<ISessionTopology, SessionTopologyService>();
        services.AddTinadecSpatialBoard();
        services.AddTinadecProjectBoard();
        services.AddTinadecUnifiedNodeBus();
        services.AddSingleton<UiPreferencesService>();
        services.AddSingleton<IUiPreferencesService>(sp => sp.GetRequiredService<UiPreferencesService>());
        // The tinadec_* workbench tools: Tools only knows the port, Runtime owns the
        // implementation because configuration, skills, MCP and market all meet here.
        services.AddSingleton<TinadecConfigToolGateway>();
        services.AddSingleton<ITinadecConfigToolGateway>(sp => sp.GetRequiredService<TinadecConfigToolGateway>());
        services.AddSingleton<IContextAuditCatalogReader>(sp => sp.GetRequiredService<TinadecConfigToolGateway>());
        services.AddSingleton<IRunModelInvocationReader>(sp => sp.GetRequiredService<TinadecConfigToolGateway>());
        services.AddSingleton<IAcpApprovalBridge, CoreAcpApprovalBridge>();
        services.AddSingleton<ITeamBoardMcpBridge, TeamBoardMcpBridge>();
        services.AddSingleton<ILifecycleHookService, LifecycleHookService>();
        // TinaChat turns are owed by durable rows, not by this process: one singleton scheduler drains them.
        services.AddSingleton<TinaChatWakeService>();
        services.AddHostedService(sp => sp.GetRequiredService<TinaChatWakeService>());
        // Delegated approval gates (the delegate-* permission modes): one singleton asks each approval's
        // gates in order and applies the outcome; the same instance serves the gates' read side.
        services.AddOptions<ApprovalGateOptions>().BindConfiguration(ApprovalGateOptions.SectionName);
        services.AddSingleton<ApprovalGateService>();
        services.AddSingleton<IApprovalGateLedger>(sp => sp.GetRequiredService<ApprovalGateService>());
        services.AddHostedService(sp => sp.GetRequiredService<ApprovalGateService>());

        // Governance is registered before DmaEA so it can remain independently
        // packageable. The composition root replaces its fail-closed placeholder
        // with the Core-state resolver only in the full runtime.
        services.Replace(ServiceDescriptor.Singleton<IAuthorizationContextResolver, CoreAuthorizationContextResolver>());
        services.AddSingleton<GlobalAgentConfiguration>();
        services.AddSingleton<TinadecCore.Abstractions.Ports.IFormalModeResolver, FormalModeResolver>();
        services.AddSingleton<IAgentModelResolver, AgentModelResolver>();
        // The pack purge reaches the run/memory stores through this port so
        // AgentConfiguration keeps depending on Abstractions only.
        services.AddSingleton<IAgentPackResourceStore, AgentPackResourceStore>();
        services.AddSingleton<UserToolActionService>();
        services.AddSingleton<IUserToolActionService>(sp => sp.GetRequiredService<UserToolActionService>());
        services.AddSingleton<IUserToolActionRecovery>(sp => sp.GetRequiredService<UserToolActionService>());
        // Single recovery orchestration point (plan §4.3 item 5): startup orphan scan
        // + user tool action recovery in one ordered pass, one policy (RecoveryPolicy).
        services.AddSingleton<RecoveryCoordinator>();
        services.AddHostedService(sp => sp.GetRequiredService<RecoveryCoordinator>());

        // Phase 3 startup experience: model connectivity probe (60s in-memory cache,
        // consumed by the readiness receipt's model_probe item) and the unified
        // readiness receipt aggregator. Both are stateless singletons over ports.
        services.AddSingleton<ModelProbeService>();
        services.AddSingleton<ReadinessService>();

        // Rebind ToolDispatchOptions from the frozen TOML runtime profile (this factory
        // registration replaces the defaults the Tools module registered; DI resolves
        // the last registration for the type).
        services.AddSingleton(sp =>
        {
            var runtime = sp.GetRequiredService<IAgentRuntimeConfiguration>();
            var policy = runtime.Current.Tools;
            return new ToolDispatchOptions
            {
                MutationRequiresApproval = policy.MutationRequiresApproval,
                SerializeWorkspaceWrites = policy.SerializeWorkspaceWrites,
                DefaultTimeoutSeconds = policy.DefaultTimeoutSeconds,
                WorkerRetryLimit = runtime.Current.Scheduling.WorkerRetryLimit
            };
        });

        return builder;
    }

    /// <summary>
    /// Registers a minimal subset of TinadecCore modules.
    /// Demonstrates compile-time trimming: Memory/Skills/etc. are not runtime-required.
    /// </summary>
    public static ITinadecCoreBuilder AddTinadecCoreMinimal(this IServiceCollection services)
    {
        var builder = new TinadecCoreBuilder(services);

        new TenancyModuleRegistrar().Register(builder);
        new LifecycleModuleRegistrar().Register(builder);
        new ModelsModuleRegistrar().Register(builder);
        new DmaEAModuleRegistrar().Register(builder);

        return builder;
    }

    private sealed class UserScopePeerDelegationCoordinator(IServiceProvider scopeServices) : IPeerDelegationCoordinator
    {
        private PeerDelegationService LocalService => scopeServices.GetRequiredService<PeerDelegationService>();

        private async ValueTask<(IPeerDelegationCoordinator Service, StorageRuntimeLease? Lease)> ResolveAsync(CancellationToken ct)
        {
            var locations = scopeServices.GetService<IScopeStorageLocations>();
            var registry = scopeServices.GetService<IStorageScopeRegistry>();
            if (registry is not null && locations is not null && !string.Equals(locations.StorageId, "user", StringComparison.Ordinal))
            {
                var lease = await registry.AcquireAsync("user", ct).ConfigureAwait(false);
                return (lease.Services.GetRequiredService<PeerDelegationService>(), lease);
            }

            return (LocalService, null);
        }

        public int ResolveCurrentHopDepth(Guid? sessionId, Guid? runId, string? sessionOrigin = null) =>
            LocalService.ResolveCurrentHopDepth(sessionId, runId, sessionOrigin);

        public async Task<PeerNodeListResultDto> ListNodesAsync(CancellationToken cancellationToken = default)
        {
            var (service, lease) = await ResolveAsync(cancellationToken).ConfigureAwait(false);
            await using var _ = lease;
            return await service.ListNodesAsync(cancellationToken).ConfigureAwait(false);
        }

        public async Task<PeerDelegationLinkDto> DelegateTaskAsync(PeerDelegateTaskCommand command, CancellationToken cancellationToken = default)
        {
            var (service, lease) = await ResolveAsync(cancellationToken).ConfigureAwait(false);
            await using var _ = lease;
            return await service.DelegateTaskAsync(command, cancellationToken).ConfigureAwait(false);
        }

        public async Task<PeerDelegationTaskStatusDto> ReadTaskAsync(string delegationId, CancellationToken cancellationToken = default)
        {
            var (service, lease) = await ResolveAsync(cancellationToken).ConfigureAwait(false);
            await using var _ = lease;
            return await service.ReadTaskAsync(delegationId, cancellationToken).ConfigureAwait(false);
        }

        public async Task<PeerWaitTasksResultDto> WaitTasksAsync(PeerWaitTasksCommand command, CancellationToken cancellationToken = default)
        {
            var (service, lease) = await ResolveAsync(cancellationToken).ConfigureAwait(false);
            await using var _ = lease;
            return await service.WaitTasksAsync(command, cancellationToken).ConfigureAwait(false);
        }

        public async Task<PeerDelegationTaskStatusDto> CancelTaskAsync(string delegationId, string? reason = null, CancellationToken cancellationToken = default)
        {
            var (service, lease) = await ResolveAsync(cancellationToken).ConfigureAwait(false);
            await using var _ = lease;
            return await service.CancelTaskAsync(delegationId, reason, cancellationToken).ConfigureAwait(false);
        }

        public async Task<IReadOnlyList<PeerDelegationLinkDto>> ListRunDelegationsAsync(Guid parentRunId, bool refreshActive = false, CancellationToken cancellationToken = default)
        {
            var (service, lease) = await ResolveAsync(cancellationToken).ConfigureAwait(false);
            await using var _ = lease;
            return await service.ListRunDelegationsAsync(parentRunId, refreshActive, cancellationToken).ConfigureAwait(false);
        }

        public async Task<PeerRemoteApprovalDecisionResultDto> DecideRemoteApprovalAsync(string delegationId, Guid approvalId, bool approve, string? reason = null, CancellationToken cancellationToken = default)
        {
            var (service, lease) = await ResolveAsync(cancellationToken).ConfigureAwait(false);
            await using var _ = lease;
            return await service.DecideRemoteApprovalAsync(delegationId, approvalId, approve, reason, cancellationToken).ConfigureAwait(false);
        }
    }
}
