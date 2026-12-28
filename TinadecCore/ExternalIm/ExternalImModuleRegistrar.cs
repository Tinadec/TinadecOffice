using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using TinadecCore.Abstractions;

namespace TinadecCore.ExternalIm;

/// <summary>
/// Registers the standalone decoupled ExternalIm module without referencing Companion or DmaEA.
/// Host/Runtime composition root supplies <see cref="TinadecCore.Abstractions.Ports.ICompanionIngressPort"/>
/// and <see cref="TinadecCore.Abstractions.Ports.IWorkSessionIngressPort"/>.
/// </summary>
public sealed class ExternalImModuleRegistrar : IModuleRegistrar
{
    public string ModuleId => "external_im";

    public void Register(ITinadecCoreBuilder builder)
    {
        builder.Services.TryAddSingleton<ExternalImStore>();
        builder.Services.TryAddSingleton<ExternalImManager>();
        builder.Services.AddHostedService(sp => sp.GetRequiredService<ExternalImManager>());
        builder.RegisterModule(new ModuleDescriptor
        {
            ModuleId = ModuleId,
            Version = "1.0.0",
            Dependencies = ["abstractions", "persistence"],
            Capabilities =
            [
                "external_im_long_conn",
                "external_im_pairing",
                "external_im_weixin_qr",
                "external_im_dual_target"
            ]
        });
    }
}
