using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Abstractions.Ports;

/// <summary>
/// Plugin-ready adapter interface for locally installed external agent CLIs and ACP servers
/// (ACP, Claude Code, Codex, OpenCode, Gemini CLI, etc.).
/// </summary>
/// <remarks>
/// Follows the "plugin-ready interface, compile-time registry, no dynamic plugin loader" discipline
/// (04-tinadecterminal-and-network §三 &amp; 06-denv-project-management-and-scm-workflow §二.3).
/// Built-in adapters are registered in <see cref="IExternalAgentAdapterRegistry"/> without business-layer
/// provider switch statements.
/// </remarks>
public interface IExternalAgentAdapter
{
    /// <summary>Unique adapter identifier (e.g., <c>acp</c>, <c>claude_code</c>, <c>codex</c>, <c>opencode</c>).</summary>
    string AdapterId { get; }

    /// <summary>Protocol kind from <see cref="ExternalAgentAdapterKinds"/> (<c>acp</c> | <c>cli_stdio</c>).</summary>
    string AdapterKind { get; }

    /// <summary>Human-readable adapter display name.</summary>
    string DisplayName { get; }

    /// <summary>Probes the local machine for available CLI binaries / ACP endpoints handled by this adapter.</summary>
    Task<IReadOnlyList<ExternalAgentProbeResultDto>> ProbeAsync(
        ExternalAgentProbeRequestDto? request = null,
        CancellationToken cancellationToken = default);

    /// <summary>Starts a new external agent session or resumes an existing one inside an authorized workspace root.</summary>
    Task<ExternalAgentSessionHandleDto> StartOrResumeAsync(
        ExternalAgentSessionStartRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Streams normalized events (<c>delta</c>, <c>tool_call</c>, <c>gate_requested</c>, <c>artifact</c>, <c>completed</c>, <c>error</c>) for an active session.</summary>
    IAsyncEnumerable<ExternalAgentStreamEventDto> StreamSessionAsync(
        string localSessionId,
        CancellationToken cancellationToken = default);

    /// <summary>Injects mid-flight steering guidance into a running external agent session.</summary>
    Task<ExternalAgentSteerResultDto> SteerAsync(
        ExternalAgentSteerRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Cancels/terminates an active external agent session.</summary>
    Task<ExternalAgentCancelResultDto> CancelAsync(
        ExternalAgentCancelRequestDto request,
        CancellationToken cancellationToken = default);

    /// <summary>Forwards a human interaction-gate decision back to a paused external agent session.</summary>
    Task<DenvInteractionGateResultDto> SubmitGateDecisionAsync(
        ExternalAgentGateDecisionRequestDto request,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// Compile-time registry aggregating built-in <see cref="IExternalAgentAdapter"/> implementations
/// for discovery (<c>node.manifest_sync</c>) and <c>external_cli</c> session routing.
/// </summary>
public interface IExternalAgentAdapterRegistry
{
    /// <summary>All registered external agent adapters.</summary>
    IReadOnlyList<IExternalAgentAdapter> ListAdapters();

    /// <summary>Resolves the adapter owning an <c>agent_id</c> (including <c>acp:&lt;name&gt;</c>) or <c>adapter_id</c>.</summary>
    IExternalAgentAdapter? FindAdapter(string agentIdOrAdapterId);

    /// <summary>Runs local discovery probes across all registered adapters.</summary>
    Task<IReadOnlyList<ExternalAgentProbeResultDto>> ProbeAllAsync(
        ExternalAgentProbeRequestDto? request = null,
        CancellationToken cancellationToken = default);
}
