using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Abstractions.Ports;

/// <summary>
/// Optional scoping parameters when querying the local node's Unified Node Bus catalog.
/// </summary>
public sealed record DenvNodeCatalogQuery(
    string? BindingId = null,
    string? SpaceId = null,
    bool ForceRefreshProbe = false,
    bool IncludeUnavailableExternalAgents = false);

/// <summary>
/// Frozen port exposing this node's Unified Node Bus capability catalog for <c>node.manifest_sync</c>:
/// ring (<c>hand | brain | office</c>), hardware/CLI probe, authorized workspaces, published formal modes,
/// locally discovered external agents, companions, remote-hand tools, and ProviderProxy status.
/// </summary>
/// <remarks>
/// Implemented in <c>TinadecCore.Runtime</c> (composition root) and consumed by the host-level
/// <c>DenvBridge</c> without introducing reverse dependencies from <c>Companion</c> into <c>DmaEA</c>
/// or <c>Lifecycle</c>.
/// </remarks>
public interface IDenvNodeCatalogProvider
{
    /// <summary>Capability ring advertised by this node (<see cref="DenvNodeRing"/>).</summary>
    DenvNodeRing Ring { get; }

    /// <summary>Assembles a full <c>node.manifest_sync</c> capability snapshot for the requested binding/space.</summary>
    Task<DenvNodeManifestSnapshotDto> GetManifestSnapshotAsync(
        DenvNodeCatalogQuery? query = null,
        CancellationToken cancellationToken = default);

    /// <summary>Returns the cached or freshly probed hardware, OS/arch, GPU, and toolchain snapshot.</summary>
    Task<DenvNodeProbeDto> ProbeEnvironmentAsync(
        bool forceRefresh = false,
        CancellationToken cancellationToken = default);

    /// <summary>Lists project workspaces authorized for synchronization/execution on the given binding/space.</summary>
    Task<IReadOnlyList<DenvNodeWorkspaceDto>> ListAuthorizedWorkspacesAsync(
        string? bindingId = null,
        string? spaceId = null,
        CancellationToken cancellationToken = default);

    /// <summary>Lists published Tinadec formal modes (<c>Solo</c>, <c>Plan</c>, <c>Team</c>, <c>Spec</c>, <c>Review</c>, <c>Correction</c>, <c>ArtEx</c>, etc.).</summary>
    Task<IReadOnlyList<DenvNodeModeDto>> ListPublishedModesAsync(
        string? spaceId = null,
        CancellationToken cancellationToken = default);

    /// <summary>Lists locally discovered external agent CLIs / ACP adapters available on this node.</summary>
    Task<IReadOnlyList<DenvNodeExternalAgentDto>> ListExternalAgentsAsync(
        string? spaceId = null,
        bool includeUnavailable = false,
        CancellationToken cancellationToken = default);

    /// <summary>Reports whether this node serves or consumes zero-key <c>ProviderProxy</c> model routing.</summary>
    Task<DenvProviderProxyStatusDto> GetProviderProxyStatusAsync(
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Optional change feed emitted whenever workspaces, published modes, external agents, or ProviderProxy
    /// availability change so the node bridge can push an incremental <c>node.manifest_sync</c>.
    /// </summary>
    IAsyncEnumerable<DenvNodeCatalogChangeEventDto> WatchCatalogChangesAsync(
        CancellationToken cancellationToken = default) =>
        EmptyAsyncEnumerable<DenvNodeCatalogChangeEventDto>.Instance;
}

internal sealed class EmptyAsyncEnumerable<T> : IAsyncEnumerable<T>, IAsyncEnumerator<T>
{
    public static readonly EmptyAsyncEnumerable<T> Instance = new();
    public T Current => default!;
    public IAsyncEnumerator<T> GetAsyncEnumerator(CancellationToken cancellationToken = default) => this;
    public ValueTask<bool> MoveNextAsync() => ValueTask.FromResult(false);
    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}
