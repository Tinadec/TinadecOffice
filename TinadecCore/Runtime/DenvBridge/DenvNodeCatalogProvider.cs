using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Companion.DenvBridge;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Memory;
using TinadecCore.Models;
using TinadecCore.Runtime.ExternalAgents;

namespace TinadecCore.Runtime.DenvBridge;

/// <summary>
/// Host-level implementation of <see cref="IDenvNodeCatalogProvider"/> in <c>TinadecCore.Runtime</c>.
/// Assembles this TinadecOffice node's <c>node.manifest_sync</c> capability snapshot:
/// <c>ring="office"</c>, hardware &amp; toolchain probe, authorized workspaces, published formal modes,
/// locally discovered external agent CLIs/ACP servers, companions, hand tools, and <c>ProviderProxy</c> status.
/// </summary>
public sealed class DenvNodeCatalogProvider : IDenvNodeCatalogProvider
{
    private static readonly (string Name, string[] Executables)[] KnownToolchains =
    [
        ("dotnet", ["dotnet"]),
        ("git", ["git"]),
        ("node", ["node"]),
        ("bun", ["bun"]),
        ("python", ["python3", "python"]),
        ("go", ["go"]),
        ("cargo", ["cargo"])
    ];

    private readonly IServiceProvider _services;
    private readonly IExternalAgentAdapterRegistry _externalAgents;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<DenvNodeCatalogProvider>? _logger;

    private readonly SemaphoreSlim _probeLock = new(1, 1);
    private DenvNodeProbeDto? _cachedProbe;
    private readonly List<Channel<DenvNodeCatalogChangeEventDto>> _watchers = [];
    private readonly object _watchersLock = new();

    public DenvNodeCatalogProvider(
        IServiceProvider services,
        IExternalAgentAdapterRegistry externalAgents,
        TimeProvider? timeProvider = null,
        ILogger<DenvNodeCatalogProvider>? logger = null)
    {
        _services = services ?? throw new ArgumentNullException(nameof(services));
        _externalAgents = externalAgents ?? throw new ArgumentNullException(nameof(externalAgents));
        _timeProvider = timeProvider ?? TimeProvider.System;
        _logger = logger;
    }

    public DenvNodeRing Ring => DenvNodeRing.Office;

    public async Task<DenvNodeManifestSnapshotDto> GetManifestSnapshotAsync(
        DenvNodeCatalogQuery? query = null,
        CancellationToken cancellationToken = default)
    {
        var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        var nodeId = await ResolveLocalNodeIdAsync(query?.BindingId, cancellationToken).ConfigureAwait(false);
        var spaceId = query?.SpaceId ?? string.Empty;

        var probeTask = ProbeEnvironmentAsync(query?.ForceRefreshProbe == true, cancellationToken);
        var workspacesTask = ListAuthorizedWorkspacesAsync(query?.BindingId, query?.SpaceId, cancellationToken);
        var modesTask = ListPublishedModesAsync(query?.SpaceId, cancellationToken);
        var externalAgentsTask = ListExternalAgentsAsync(
            query?.SpaceId,
            query?.IncludeUnavailableExternalAgents == true,
            cancellationToken);
        var proxyTask = GetProviderProxyStatusAsync(cancellationToken);
        var companionsTask = ListCompanionsAsync(query?.BindingId, cancellationToken);
        var toolsHandTask = ListHandToolsAsync(cancellationToken);

        await Task.WhenAll(probeTask, workspacesTask, modesTask, externalAgentsTask, proxyTask, companionsTask, toolsHandTask)
            .ConfigureAwait(false);

        return new DenvNodeManifestSnapshotDto
        {
            NodeId = nodeId,
            Ring = DenvNodeRings.ToWire(Ring),
            Probe = await probeTask.ConfigureAwait(false),
            ToolsHand = await toolsHandTask.ConfigureAwait(false),
            Workspaces = await workspacesTask.ConfigureAwait(false),
            Modes = await modesTask.ConfigureAwait(false),
            ExternalAgents = await externalAgentsTask.ConfigureAwait(false),
            Companions = await companionsTask.ConfigureAwait(false),
            ProviderProxy = await proxyTask.ConfigureAwait(false),
            UpdatedAt = nowMs
        };
    }

    public async Task<DenvNodeProbeDto> ProbeEnvironmentAsync(
        bool forceRefresh = false,
        CancellationToken cancellationToken = default)
    {
        var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        if (!forceRefresh && _cachedProbe is { } cached && nowMs - cached.ProbedAtUnixMs < 60_000)
            return cached;

        await _probeLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
            if (!forceRefresh && _cachedProbe is { } cachedLocked && nowMs - cachedLocked.ProbedAtUnixMs < 60_000)
                return cachedLocked;

            var toolchains = new List<DenvNodeToolchainProbeDto>(KnownToolchains.Length);
            foreach (var (name, exes) in KnownToolchains)
            {
                var found = DefaultExternalAgentProcessRunner.ResolveExecutableOnPath(exes);
                if (found is not null)
                {
                    toolchains.Add(new DenvNodeToolchainProbeDto
                    {
                        Name = name,
                        Version = "installed",
                        Available = true
                    });
                }
            }

            var totalMemMb = Math.Max(0, GC.GetGCMemoryInfo().TotalAvailableMemoryBytes / (1024L * 1024L));
            var probe = new DenvNodeProbeDto
            {
                Os = DetectOs(),
                Arch = DetectArch(),
                Hostname = Environment.MachineName,
                CpuCores = Environment.ProcessorCount,
                MemoryMb = totalMemMb,
                Gpus = [],
                Toolchains = toolchains,
                ProbedAtUnixMs = nowMs
            };
            _cachedProbe = probe;
            return probe;
        }
        finally
        {
            _probeLock.Release();
        }
    }

    public async Task<IReadOnlyList<DenvNodeWorkspaceDto>> ListAuthorizedWorkspacesAsync(
        string? bindingId = null,
        string? spaceId = null,
        CancellationToken cancellationToken = default)
    {
        var nodeId = await ResolveLocalNodeIdAsync(bindingId, cancellationToken).ConfigureAwait(false);
        var policy = await TryGetBindingPolicyAsync(bindingId, cancellationToken).ConfigureAwait(false);
        var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();

        var results = new List<DenvNodeWorkspaceDto>();
        var seenIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        // Reuse cross-scope project lookup when multi-scope storage is active.
        if (_services.GetService<IStorageScopeRegistry>() is { } registry)
        {
            foreach (var scope in registry.List())
            {
                try
                {
                    await using var lease = await registry.AcquireAsync(scope.StorageId, cancellationToken).ConfigureAwait(false);
                    var store = lease.Services.GetService<ProjectSessionStore>();
                    if (store is null) continue;
                    var projects = await store.ListProjectsAsync(LifecycleStatuses.Active, cancellationToken).ConfigureAwait(false);
                    AppendAuthorizedProjects(projects, nodeId, spaceId ?? string.Empty, policy, nowMs, seenIds, results);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    _logger?.LogDebug(ex, "Skipping workspace scope {ScopeId} during catalog enumeration.", scope.StorageId);
                }
            }
        }
        else if (_services.GetService<ProjectSessionStore>() is { } directStore)
        {
            var projects = await directStore.ListProjectsAsync(LifecycleStatuses.Active, cancellationToken).ConfigureAwait(false);
            AppendAuthorizedProjects(projects, nodeId, spaceId ?? string.Empty, policy, nowMs, seenIds, results);
        }

        return results;
    }

    public async Task<IReadOnlyList<DenvNodeModeDto>> ListPublishedModesAsync(
        string? spaceId = null,
        CancellationToken cancellationToken = default)
    {
        var nodeId = await ResolveLocalNodeIdAsync(null, cancellationToken).ConfigureAwait(false);
        var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        var results = new List<DenvNodeModeDto>();

        if (_services.GetService<ICompanionWorkGateway>() is { } workGateway)
        {
            try
            {
                var modesRes = await workGateway.ListModesAsync(companionId: null, cancellationToken).ConfigureAwait(false);
                if (modesRes.IsSuccess && modesRes.Value is { Count: > 0 } modes)
                {
                    foreach (var m in modes)
                    {
                        results.Add(new DenvNodeModeDto
                        {
                            NodeId = nodeId,
                            ModeVersionId = m.ModeVersionId.ToString("D"),
                            SpaceId = spaceId ?? string.Empty,
                            Slug = m.Slug,
                            DisplayName = m.DisplayName,
                            RuntimePolicy = m.OrchestrationTier ?? string.Empty,
                            Capabilities = ["work_session", "streaming", "gates"],
                            UpdatedAt = nowMs
                        });
                    }
                    return results;
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger?.LogDebug(ex, "CompanionWorkGateway.ListModesAsync failed during catalog snapshot.");
            }
        }

        return results;
    }

    public async Task<IReadOnlyList<DenvNodeExternalAgentDto>> ListExternalAgentsAsync(
        string? spaceId = null,
        bool includeUnavailable = false,
        CancellationToken cancellationToken = default)
    {
        var nodeId = await ResolveLocalNodeIdAsync(null, cancellationToken).ConfigureAwait(false);
        var probes = await _externalAgents.ProbeAllAsync(
            new ExternalAgentProbeRequestDto { ForceRefresh = false },
            cancellationToken).ConfigureAwait(false);

        return probes
            .Where(p => includeUnavailable || p.Available)
            .Select(p => new DenvNodeExternalAgentDto
            {
                NodeId = nodeId,
                AgentId = p.AgentId,
                SpaceId = spaceId ?? string.Empty,
                AdapterKind = p.AdapterKind,
                DisplayName = p.DisplayName,
                Version = p.Version,
                Capabilities = p.Capabilities,
                Available = p.Available,
                UpdatedAt = p.ProbedAtUnixMs
            })
            .ToList();
    }

    public async Task<DenvProviderProxyStatusDto> GetProviderProxyStatusAsync(
        CancellationToken cancellationToken = default)
    {
        var nodeId = await ResolveLocalNodeIdAsync(null, cancellationToken).ConfigureAwait(false);
        var profiles = new List<string>();
        var enabled = false;

        try
        {
            if (_services.GetService<IChatResolver>() is { } chatResolver)
            {
                var resolved = await chatResolver.ResolveChatAsync("chat", cancellationToken).ConfigureAwait(false);
                if (resolved.IsAvailable && !string.IsNullOrWhiteSpace(resolved.Model))
                {
                    enabled = true;
                    profiles.Add(resolved.Model.Trim());
                }
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger?.LogDebug(ex, "ProviderProxy chat resolution probe skipped.");
        }

        return new DenvProviderProxyStatusDto
        {
            Enabled = enabled,
            PrimaryNodeId = enabled ? nodeId : null,
            AvailableProfiles = profiles,
            RequiresLocalKey = false,
            EndpointHint = enabled ? "/api/v1/peers/internal/provider-proxy/completions" : null
        };
    }

    public async IAsyncEnumerable<DenvNodeCatalogChangeEventDto> WatchCatalogChangesAsync(
        [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        var channel = Channel.CreateBounded<DenvNodeCatalogChangeEventDto>(new BoundedChannelOptions(16)
        {
            FullMode = BoundedChannelFullMode.DropOldest,
            SingleReader = true,
            SingleWriter = false
        });
        lock (_watchersLock) _watchers.Add(channel);
        try
        {
            await foreach (var evt in channel.Reader.ReadAllAsync(cancellationToken).ConfigureAwait(false))
            {
                yield return evt;
            }
        }
        finally
        {
            lock (_watchersLock) _watchers.Remove(channel);
            channel.Writer.TryComplete();
        }
    }

    /// <summary>Notifies watchers to push an incremental <c>node.manifest_sync</c>.</summary>
    public async Task NotifyCatalogChangedAsync(string changeKind = "manifest_updated", DenvNodeCatalogQuery? query = null, CancellationToken cancellationToken = default)
    {
        List<Channel<DenvNodeCatalogChangeEventDto>> snapshotWatchers;
        lock (_watchersLock)
        {
            if (_watchers.Count == 0) return;
            snapshotWatchers = [.. _watchers];
        }

        var manifest = await GetManifestSnapshotAsync(query, cancellationToken).ConfigureAwait(false);
        var evt = new DenvNodeCatalogChangeEventDto
        {
            ChangeKind = changeKind,
            Manifest = manifest,
            ChangedAtUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
        };
        foreach (var ch in snapshotWatchers)
            ch.Writer.TryWrite(evt);
    }

    private async Task<IReadOnlyList<DenvNodeCompanionDto>> ListCompanionsAsync(string? bindingId, CancellationToken ct)
    {
        var companionSvc = _services.GetService<CompanionService>();
        if (companionSvc is null) return [];

        var tenantId = _services.GetService<ITenantContextAccessor>()?.Current.TenantId ?? Guid.Empty;
        var active = await companionSvc.ListActiveCompanionsCoreAsync(tenantId, ct).ConfigureAwait(false);
        var bindingStore = _services.GetService<DenvBridgeBindingStore>();
        var policy = await TryGetBindingPolicyAsync(bindingId, ct).ConfigureAwait(false);
        var bridgeMgr = _services.GetService<DenvBridgeConnectionManager>();
        var binding = !string.IsNullOrWhiteSpace(bindingId) ? bindingStore?.GetById(bindingId!) : null;
        var paused = binding?.Paused == true;

        var items = new List<DenvNodeCompanionDto>(active.Count);
        foreach (var comp in active)
        {
            var syncEnabled = !string.IsNullOrWhiteSpace(bindingId) && bridgeMgr is not null
                ? bridgeMgr.ResolveEffectiveCompanionSync(bindingId!, comp.Id, policy)
                : true;
            items.Add(new DenvNodeCompanionDto
            {
                CompanionId = comp.Id.ToString("D"),
                Name = comp.Name,
                Avatar = comp.AvatarKey ?? string.Empty,
                RoleSummary = comp.Tagline ?? string.Empty,
                Capabilities = [],
                Online = !paused && syncEnabled && comp.Status == "active",
                Paused = comp.Status == "paused",
                RecruitmentMode = string.IsNullOrWhiteSpace(comp.RecruitmentMode) ? "manual" : comp.RecruitmentMode.Trim().ToLowerInvariant(),
                SyncEnabled = syncEnabled
            });
        }
        return items;
    }

    private async Task<IReadOnlyList<DenvNodeHandToolDto>> ListHandToolsAsync(CancellationToken ct)
    {
        if (_services.GetService<IToolRegistry>() is not { } toolRegistry)
            return [];

        try
        {
            var tools = await toolRegistry.ListToolsAsync(null, ct).ConfigureAwait(false);
            return tools.Select(t => new DenvNodeHandToolDto
            {
                ToolId = t.Id,
                Description = t.Description,
                Risk = t.Risk,
                MutatesWorkspace = t.MutatesWorkspace,
                RequiresApproval = t.RequiresApproval
            }).ToList();
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger?.LogDebug(ex, "Hand tool catalog read skipped.");
            return [];
        }
    }

    private async Task<string> ResolveLocalNodeIdAsync(string? bindingId, CancellationToken ct)
    {
        if (!string.IsNullOrWhiteSpace(bindingId)
            && _services.GetService<DenvBridgeBindingStore>()?.GetById(bindingId!) is { NodeId.Length: > 0 } binding)
        {
            return binding.NodeId;
        }

        if (_services.GetService<IPeerIdentityService>() is { } peerIdentity)
        {
            try
            {
                var snap = await peerIdentity.EnsureLocalIdentityAsync(ct).ConfigureAwait(false);
                if (!string.IsNullOrWhiteSpace(snap.LocalDeviceId))
                    return snap.LocalDeviceId;
            }
            catch
            {
                // Fallback to machine name.
            }
        }

        return $"office:{Environment.MachineName}";
    }

    private async Task<PeerAccessPolicyDto?> TryGetBindingPolicyAsync(string? bindingId, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(bindingId)) return null;
        try
        {
            var controllerId = DenvBridgeConnectionManager.FormatPeerDeviceId(bindingId!);
            if (_services.GetService<IPeerPolicyService>() is { } policySvc)
                return await policySvc.GetPolicyAsync(controllerId, ct).ConfigureAwait(false);
        }
        catch
        {
            // Optional policy lookup.
        }
        return null;
    }

    private static void AppendAuthorizedProjects(
        IReadOnlyList<ProjectRecord> projects,
        string nodeId,
        string spaceId,
        PeerAccessPolicyDto? policy,
        long nowMs,
        HashSet<string> seenIds,
        List<DenvNodeWorkspaceDto> destination)
    {
        var restrictToSelected = policy is not null
            && string.Equals(policy.WorkspaceMode, "selected", StringComparison.OrdinalIgnoreCase);
        var allowedSet = restrictToSelected
            ? new HashSet<string>(policy!.WorkspaceIds, StringComparer.OrdinalIgnoreCase)
            : null;

        foreach (var project in projects)
        {
            var pid = project.Id.ToString("D");
            if (!seenIds.Add(pid)) continue;
            if (restrictToSelected && !allowedSet!.Contains(pid)) continue;

            var leafSummary = string.IsNullOrWhiteSpace(project.RootPath)
                ? string.Empty
                : Path.GetFileName(project.RootPath.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));

            destination.Add(new DenvNodeWorkspaceDto
            {
                NodeId = nodeId,
                ProjectId = pid,
                SpaceId = spaceId,
                Name = project.Name,
                RootSummary = leafSummary,
                SyncEnabled = true,
                UpdatedAt = nowMs
            });
        }
    }

    private static string DetectOs()
    {
        if (OperatingSystem.IsWindows()) return "windows";
        if (OperatingSystem.IsMacOS()) return "macos";
        if (OperatingSystem.IsLinux()) return "linux";
        return "unknown";
    }

    private static string DetectArch() => RuntimeInformation.OSArchitecture switch
    {
        Architecture.X64 => "amd64",
        Architecture.Arm64 => "arm64",
        Architecture.X86 => "386",
        Architecture.Arm => "arm",
        var other => other.ToString().ToLowerInvariant()
    };
}
