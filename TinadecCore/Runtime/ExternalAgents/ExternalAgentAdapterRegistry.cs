using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Runtime.ExternalAgents;

/// <summary>
/// Compile-time registry aggregating built-in <see cref="IExternalAgentAdapter"/> implementations
/// (Claude Code, Codex, OpenCode, Gemini CLI, and ACP stdio servers) with zero dynamic plugin loading.
/// </summary>
public sealed class ExternalAgentAdapterRegistry : IExternalAgentAdapterRegistry
{
    private readonly IReadOnlyList<IExternalAgentAdapter> _adapters;
    private readonly Dictionary<string, IExternalAgentAdapter> _byId;

    public ExternalAgentAdapterRegistry(IEnumerable<IExternalAgentAdapter> adapters)
    {
        ArgumentNullException.ThrowIfNull(adapters);
        var list = adapters.ToList();
        _adapters = list;
        _byId = new Dictionary<string, IExternalAgentAdapter>(StringComparer.OrdinalIgnoreCase);
        foreach (var adapter in list)
        {
            if (!string.IsNullOrWhiteSpace(adapter.AdapterId))
                _byId[adapter.AdapterId.Trim()] = adapter;
        }
    }

    public static ExternalAgentAdapterRegistry CreateBuiltIn(
        IExternalAgentProcessRunner? processRunner = null,
        TimeProvider? timeProvider = null)
    {
        var runner = processRunner ?? new DefaultExternalAgentProcessRunner();
        var clock = timeProvider ?? TimeProvider.System;
        var builtIns = new List<IExternalAgentAdapter>();
        foreach (var desc in CliStdioExternalAgentAdapter.BuiltInDescriptors)
        {
            builtIns.Add(new CliStdioExternalAgentAdapter(desc, runner, clock));
        }
        builtIns.Add(new AcpExternalAgentAdapter(runner, clock));
        return new ExternalAgentAdapterRegistry(builtIns);
    }

    public IReadOnlyList<IExternalAgentAdapter> ListAdapters() => _adapters;

    public IExternalAgentAdapter? FindAdapter(string agentIdOrAdapterId)
    {
        if (string.IsNullOrWhiteSpace(agentIdOrAdapterId)) return null;
        var key = agentIdOrAdapterId.Trim();
        if (_byId.TryGetValue(key, out var exact))
            return exact;

        if (key.StartsWith(ExternalAgentKnownIds.AcpPrefix, StringComparison.OrdinalIgnoreCase)
            && _byId.TryGetValue(ExternalAgentAdapterKinds.Acp, out var acp))
        {
            return acp;
        }

        // Alias normalization (e.g. "agy" -> "antigravity", "claude" -> "claude_code", "gemini" -> "gemini_cli")
        var normalizedAlias = key.ToLowerInvariant() switch
        {
            "agy" or "antigravity-cli" => ExternalAgentKnownIds.Antigravity,
            "claude" or "claude-code" => ExternalAgentKnownIds.ClaudeCode,
            "codex-cli" => ExternalAgentKnownIds.Codex,
            "open-code" => ExternalAgentKnownIds.OpenCode,
            "gemini" or "gemini-cli" => ExternalAgentKnownIds.GeminiCli,
            "cursor-agent" or "cursor-cli" => ExternalAgentKnownIds.Cursor,
            "gh-copilot" or "github-copilot" or "copilot-cli" => ExternalAgentKnownIds.Copilot,
            _ => null
        };
        if (normalizedAlias is not null && _byId.TryGetValue(normalizedAlias, out var aliased))
            return aliased;

        return null;
    }

    public async Task<IReadOnlyList<ExternalAgentProbeResultDto>> ProbeAllAsync(
        ExternalAgentProbeRequestDto? request = null,
        CancellationToken cancellationToken = default)
    {
        var filter = request?.AdapterIds is { Count: > 0 } ids
            ? new HashSet<string>(ids.Where(x => !string.IsNullOrWhiteSpace(x)).Select(x => x.Trim()), StringComparer.OrdinalIgnoreCase)
            : null;

        var selected = filter is null
            ? _adapters
            : _adapters.Where(a => filter.Contains(a.AdapterId) || filter.Contains(a.AdapterKind)).ToList();

        var tasks = selected.Select(adapter => ProbeSafelyAsync(adapter, request, cancellationToken)).ToArray();
        var batches = await Task.WhenAll(tasks).ConfigureAwait(false);
        return batches.SelectMany(x => x).ToList();
    }

    private static async Task<IReadOnlyList<ExternalAgentProbeResultDto>> ProbeSafelyAsync(
        IExternalAgentAdapter adapter,
        ExternalAgentProbeRequestDto? request,
        CancellationToken ct)
    {
        try
        {
            return await adapter.ProbeAsync(request, ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            return [];
        }
    }
}
