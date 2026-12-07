using Microsoft.Extensions.DependencyInjection;

namespace TinadecCore.Companion.DenvBridge;

/// <summary>
/// DI registration extension for the TinadecOffice ↔ TinadecDenv Deep Office Node Bridge.
/// Call <c>builder.Services.AddDenvBridge();</c> from <see cref="CompanionModuleRegistrar"/>.
/// </summary>
public static class DenvBridgeServiceRegistration
{
    public static IServiceCollection AddDenvBridge(this IServiceCollection services)
    {
        services.AddSingleton<DenvBridgeBindingStore>();
        services.AddSingleton<DenvBridgeConnectionManager>();
        services.AddHostedService(sp => sp.GetRequiredService<DenvBridgeConnectionManager>());
        return services;
    }
}
