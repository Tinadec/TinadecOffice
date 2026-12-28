using TinadecCore.AspNetCore.Auth;
using TinadecCore.AspNetCore.Endpoints;

namespace TinadecCore.AspNetCore;

/// <summary>
/// Mounts the complete TinadecCore <c>/api/v1</c> route surface onto any
/// ASP.NET Core endpoint route builder. The route surface is identical to the
/// standalone Api host, so embedders get the same contract without rebuilding it.
/// </summary>
public static class TinadecCoreEndpointRouteBuilderExtensions
{
    public static IEndpointRouteBuilder MapTinadecCore(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapCoreDiagnosticsEndpoints();
        if (endpoints.ServiceProvider.GetService<TinadecCore.Runtime.IStorageScopeRegistry>() is not null)
            endpoints.MapStorageScopeEndpoints();
        endpoints.MapStorageEndpoints();
        endpoints.MapAttachmentEndpoints();
        endpoints.MapDmaeaEndpoints();
        endpoints.MapLiveExplainerEndpoints();
        endpoints.MapSessionPlanEndpoints();
        endpoints.MapSpatialBoardEndpoints();
        endpoints.MapCorrectionEndpoints();
        endpoints.MapAgentConfigurationEndpoints();
        endpoints.MapCompanionEndpoints();
        endpoints.MapExternalImEndpoints();
        endpoints.MapModelAgentControlEndpoints();
        endpoints.MapAgentPackEndpoints();
        endpoints.MapInteractionsEndpoints();
        endpoints.MapControlPlaneEndpoints();
        endpoints.MapGovernanceEndpoints();
        endpoints.MapMemoryReviewEndpoints();
        endpoints.MapContextMemoryEndpoints();
        endpoints.MapContextDiagnosticsEndpoints();
        endpoints.MapEvolutionEndpoints();
        endpoints.MapAgentEvaluationEndpoints();
        endpoints.MapRunReplayEndpoints();
        endpoints.MapWorkspaceSnapshotEndpoints();
        endpoints.MapUserToolActionEndpoints();
        endpoints.MapDirectToolEndpoints();
        endpoints.MapTerminalEndpoints();
        endpoints.MapToolExecutionPreviewEndpoints();
        endpoints.MapMcpEndpoints();
        endpoints.MapTinadecMcpServerEndpoints();
        endpoints.MapLifecycleHooksEndpoints();
        endpoints.MapToolSettingsEndpoints();
        endpoints.MapToolSkillEndpoints();
        endpoints.MapTinaChatEndpoints();
        endpoints.MapOrganizationEndpoints();
        endpoints.MapEnvironmentEndpoints();
        endpoints.MapFilesystemBrowseEndpoints();
        endpoints.MapApprovalRuleEndpoints();
        endpoints.MapProjectOverviewEndpoints();
        endpoints.MapProjectBoardEndpoints();
        endpoints.MapUiPreferencesEndpoints();
        endpoints.MapPeerDeviceEndpoints();
        endpoints.MapPeerProviderProxyEndpoints();
        endpoints.MapStubEndpoints();
        endpoints.MapAuthEndpoints();
        return endpoints;
    }
}
