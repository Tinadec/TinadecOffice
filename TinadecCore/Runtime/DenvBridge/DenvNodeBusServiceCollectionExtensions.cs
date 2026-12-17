using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Companion.DenvBridge;
using TinadecCore.Runtime.ExternalAgents;

namespace TinadecCore.Runtime.DenvBridge;

/// <summary>
/// Composition-root DI registration for the Unified Node Bus, External Agent CLI adapters,
/// Remote <see cref="IToolProvider"/> client, P2P data-plane signaling coordinator, and
/// Session ↔ Companion unified memory backflow.
/// </summary>
public static class DenvNodeBusServiceCollectionExtensions
{
    public static IServiceCollection AddTinadecUnifiedNodeBus(this IServiceCollection services)
    {
        services.TryAddSingleton<IExternalAgentProcessRunner, DefaultExternalAgentProcessRunner>();
        services.TryAddSingleton<IExternalAgentAdapterRegistry>(sp =>
            ExternalAgentAdapterRegistry.CreateBuiltIn(
                sp.GetService<IExternalAgentProcessRunner>(),
                sp.GetService<TimeProvider>()));

        // Decorate ICompanionSessionBackflow with unified Session <-> Companion memory fusion
        // without introducing any Companion -> Memory/DmaEA dependency.
        services.TryAddSingleton<CompanionSessionBackflowService>();
        services.AddSingleton<UnifiedSessionMemoryBackflowService>(sp =>
            new UnifiedSessionMemoryBackflowService(
                sp.GetRequiredService<CompanionSessionBackflowService>(),
                sp.GetService<IContextMemoryService>(),
                sp.GetService<Microsoft.EntityFrameworkCore.IDbContextFactory<CompanionDbContext>>(),
                sp.GetService<Microsoft.Extensions.Logging.ILogger<UnifiedSessionMemoryBackflowService>>()));
        services.Replace(ServiceDescriptor.Singleton<ICompanionSessionBackflow>(sp =>
            sp.GetRequiredService<UnifiedSessionMemoryBackflowService>()));

        services.TryAddSingleton<IDenvNodeCatalogProvider, DenvNodeCatalogProvider>();
        services.TryAddSingleton<IDenvWorkSessionGateway, DenvWorkSessionGateway>();
        services.TryAddSingleton<DenvInboundRemoteToolExecutor>();
        services.TryAddSingleton<DenvP2pSignalCoordinator>();
        services.TryAddSingleton<IRemoteToolProviderClient, DenvRemoteToolProviderClient>();

        return services;
    }

    /// <summary>
    /// Attaches composition-root Unified Node Bus gateways and handlers onto <see cref="DenvBridgeConnectionManager"/>
    /// while keeping <c>TinadecCore.Companion</c> completely free of reverse dependencies.
    /// </summary>
    public static void AttachUnifiedNodeBusHandlers(this DenvBridgeConnectionManager bridge, IServiceProvider services)
    {
        ArgumentNullException.ThrowIfNull(bridge);
        ArgumentNullException.ThrowIfNull(services);

        if (services.GetService<IDenvNodeCatalogProvider>() is { } catalog)
            bridge.SetNodeCatalogProvider(catalog);
        if (services.GetService<IDenvWorkSessionGateway>() is { } gateway)
            bridge.SetWorkSessionGateway(gateway);
        if (services.GetService<DenvInboundRemoteToolExecutor>() is { } remoteTools)
            bridge.SetInboundRemoteToolHandlers(remoteTools.HandleInvokeAsync, remoteTools.HandleCancelAsync);
        if (services.GetService<DenvP2pSignalCoordinator>() is { } p2p)
            bridge.SetP2pSignalHandler(p2p.HandleIncomingSignalAsync);
    }
}
