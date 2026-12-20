using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Microsoft.Extensions.Logging;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;

namespace TinadecCore.Runtime.ExternalAgents;

/// <summary>
/// Declarative descriptor for a compile-time built-in CLI external agent adapter
/// (Claude Code, Codex, OpenCode, Gemini CLI, etc.).
/// </summary>
public sealed record CliExternalAgentDescriptor(
    string AgentId,
    string DisplayName,
    IReadOnlyList<string> ExecutableNames,
    IReadOnlyList<string> VersionArguments,
    Func<ExternalAgentSessionStartRequestDto, IReadOnlyList<string>> BuildRunArguments,
    IReadOnlyList<string> Capabilities);

/// <summary>
/// Optional process abstraction allowing deterministic testing without spawning real external CLIs.
/// </summary>
public interface IExternalAgentProcessRunner
{
    Task<(bool Found, string? ExecutablePath, string Version, string? StatusReason)> ProbeExecutableAsync(
        IReadOnlyList<string> executableNames,
        IReadOnlyList<string> versionArguments,
        CancellationToken cancellationToken = default);

    Task<IExternalAgentRunningProcess> StartProcessAsync(
        string executablePath,
        IReadOnlyList<string> arguments,
        string workingDirectory,
        IReadOnlyDictionary<string, string>? environmentOverrides,
        CancellationToken cancellationToken = default);
}

public interface IExternalAgentRunningProcess : IAsyncDisposable
{
    int? ProcessId { get; }
    StreamReader StandardOutput { get; }
    StreamReader StandardError { get; }
    Task WriteLineToStdinAsync(string line, CancellationToken cancellationToken = default);
    Task<int> WaitForExitAsync(CancellationToken cancellationToken = default);
    void KillTree();
}

/// <summary>
/// Default cross-platform process runner that locates executables on PATH and strips sensitive host secrets
/// from child process environments.
/// </summary>
public sealed class DefaultExternalAgentProcessRunner : IExternalAgentProcessRunner
{
    private static readonly string[] SensitiveEnvPrefixes =
    [
        "TINADEC_HOST_CONTROL",
        "TINADEC_DENV_TOKEN",
        "TINADEC_NODE_TOKEN",
        "DENV_NODE_TOKEN",
        "TINADEC_SECRET"
    ];

    public async Task<(bool Found, string? ExecutablePath, string Version, string? StatusReason)> ProbeExecutableAsync(
        IReadOnlyList<string> executableNames,
        IReadOnlyList<string> versionArguments,
        CancellationToken cancellationToken = default)
    {
        var resolved = ResolveExecutableOnPath(executableNames);
        if (resolved is null)
        {
            return (false, null, string.Empty, $"Executable not found on PATH ({string.Join(", ", executableNames)}).");
        }

        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            cts.CancelAfter(TimeSpan.FromSeconds(2));

            var psi = new ProcessStartInfo
            {
                FileName = resolved,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true
            };
            foreach (var arg in versionArguments)
                psi.ArgumentList.Add(arg);
            StripSensitiveEnvironment(psi);

            using var proc = Process.Start(psi);
            if (proc is null)
                return (true, resolved, "unknown", null);

            var stdoutTask = proc.StandardOutput.ReadToEndAsync(cts.Token);
            var stderrTask = proc.StandardError.ReadToEndAsync(cts.Token);
            await proc.WaitForExitAsync(cts.Token).ConfigureAwait(false);
            var stdout = (await stdoutTask.ConfigureAwait(false)).Trim();
            var stderr = (await stderrTask.ConfigureAwait(false)).Trim();
            var rawVersion = !string.IsNullOrWhiteSpace(stdout) ? stdout : stderr;
            var firstLine = rawVersion.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries).FirstOrDefault()?.Trim() ?? "unknown";
            if (firstLine.Length > 120) firstLine = firstLine[..120];
            return (true, resolved, firstLine, null);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return (true, resolved, "unknown", "Version probe timed out.");
        }
        catch (Exception ex)
        {
            return (true, resolved, "unknown", ex.Message);
        }
    }

    public Task<IExternalAgentRunningProcess> StartProcessAsync(
        string executablePath,
        IReadOnlyList<string> arguments,
        string workingDirectory,
        IReadOnlyDictionary<string, string>? environmentOverrides,
        CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var psi = new ProcessStartInfo
        {
            FileName = executablePath,
            WorkingDirectory = workingDirectory,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        foreach (var arg in arguments)
            psi.ArgumentList.Add(arg);

        StripSensitiveEnvironment(psi);
        if (environmentOverrides is not null)
        {
            foreach (var (key, value) in environmentOverrides)
            {
                if (string.IsNullOrWhiteSpace(key)) continue;
                if (IsSensitiveEnvName(key)) continue;
                psi.Environment[key.Trim()] = value ?? string.Empty;
            }
        }

        var proc = Process.Start(psi)
            ?? throw new InvalidOperationException($"Failed to start external agent process '{executablePath}'.");
        return Task.FromResult<IExternalAgentRunningProcess>(new OsRunningProcess(proc));
    }

    public static string? ResolveExecutableOnPath(IReadOnlyList<string> names)
    {
        var pathVar = Environment.GetEnvironmentVariable("PATH");
        if (string.IsNullOrWhiteSpace(pathVar)) return null;

        var dirs = pathVar.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        string[] extensions = OperatingSystem.IsWindows()
            ? [".exe", ".cmd", ".bat", ""]
            : [""];

        foreach (var name in names)
        {
            if (string.IsNullOrWhiteSpace(name)) continue;
            var trimmed = name.Trim();
            if (Path.IsPathRooted(trimmed) && File.Exists(trimmed))
                return trimmed;

            foreach (var dir in dirs)
            {
                if (string.IsNullOrWhiteSpace(dir)) continue;
                foreach (var ext in extensions)
                {
                    var candidate = trimmed.EndsWith(ext, StringComparison.OrdinalIgnoreCase)
                        ? Path.Combine(dir, trimmed)
                        : Path.Combine(dir, trimmed + ext);
                    if (File.Exists(candidate))
                        return candidate;
                }
            }
        }
        return null;
    }

    internal static void StripSensitiveEnvironment(ProcessStartInfo psi)
    {
        foreach (var key in psi.Environment.Keys.ToList())
        {
            if (IsSensitiveEnvName(key))
                psi.Environment.Remove(key);
        }
    }

    internal static bool IsSensitiveEnvName(string key) =>
        SensitiveEnvPrefixes.Any(prefix => key.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));

    private sealed class OsRunningProcess(Process process) : IExternalAgentRunningProcess
    {
        private readonly SemaphoreSlim _stdinLock = new(1, 1);

        public int? ProcessId => process.HasExited ? null : process.Id;
        public StreamReader StandardOutput => process.StandardOutput;
        public StreamReader StandardError => process.StandardError;

        public async Task WriteLineToStdinAsync(string line, CancellationToken cancellationToken = default)
        {
            await _stdinLock.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                await process.StandardInput.WriteLineAsync(line.AsMemory(), cancellationToken).ConfigureAwait(false);
                await process.StandardInput.FlushAsync(cancellationToken).ConfigureAwait(false);
            }
            finally
            {
                _stdinLock.Release();
            }
        }

        public async Task<int> WaitForExitAsync(CancellationToken cancellationToken = default)
        {
            await process.WaitForExitAsync(cancellationToken).ConfigureAwait(false);
            return process.ExitCode;
        }

        public void KillTree()
        {
            try
            {
                if (!process.HasExited)
                    process.Kill(entireProcessTree: true);
            }
            catch
            {
                // Best-effort process tree termination.
            }
        }

        public ValueTask DisposeAsync()
        {
            _stdinLock.Dispose();
            process.Dispose();
            return ValueTask.CompletedTask;
        }
    }
}

/// <summary>
/// Built-in stdio CLI adapter for locally installed external agents (<c>claude</c>, <c>codex</c>,
/// <c>opencode</c>, <c>gemini</c>). Reuses the user's local CLI login (zero extra LLM key needed)
/// while enforcing workspace-root boundary checks and streaming normalized events.
/// </summary>
public sealed class CliStdioExternalAgentAdapter : IExternalAgentAdapter
{
    private static readonly JsonSerializerOptions WireJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    private readonly CliExternalAgentDescriptor _descriptor;
    private readonly IExternalAgentProcessRunner _processRunner;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<CliStdioExternalAgentAdapter>? _logger;
    private readonly ConcurrentDictionary<string, ManagedCliSession> _sessions = new(StringComparer.Ordinal);
    private ExternalAgentProbeResultDto? _cachedProbe;

    public CliStdioExternalAgentAdapter(
        CliExternalAgentDescriptor descriptor,
        IExternalAgentProcessRunner? processRunner = null,
        TimeProvider? timeProvider = null,
        ILogger<CliStdioExternalAgentAdapter>? logger = null)
    {
        _descriptor = descriptor ?? throw new ArgumentNullException(nameof(descriptor));
        _processRunner = processRunner ?? new DefaultExternalAgentProcessRunner();
        _timeProvider = timeProvider ?? TimeProvider.System;
        _logger = logger;
    }

    public string AdapterId => _descriptor.AgentId;
    public string AdapterKind => ExternalAgentAdapterKinds.CliStdio;
    public string DisplayName => _descriptor.DisplayName;

    public async Task<IReadOnlyList<ExternalAgentProbeResultDto>> ProbeAsync(
        ExternalAgentProbeRequestDto? request = null,
        CancellationToken cancellationToken = default)
    {
        var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        if (request?.ForceRefresh != true
            && _cachedProbe is { } cached
            && nowMs - cached.ProbedAtUnixMs < 60_000)
        {
            return [cached];
        }

        var (found, exePath, version, reason) = await _processRunner.ProbeExecutableAsync(
            _descriptor.ExecutableNames,
            _descriptor.VersionArguments,
            cancellationToken).ConfigureAwait(false);

        var result = new ExternalAgentProbeResultDto
        {
            AgentId = _descriptor.AgentId,
            AdapterKind = AdapterKind,
            DisplayName = _descriptor.DisplayName,
            Version = version,
            ExecutablePath = exePath,
            Available = found,
            Capabilities = _descriptor.Capabilities,
            StatusReason = reason,
            ProbedAtUnixMs = nowMs
        };
        _cachedProbe = result;
        return [result];
    }

    public async Task<ExternalAgentSessionHandleDto> StartOrResumeAsync(
        ExternalAgentSessionStartRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (string.IsNullOrWhiteSpace(request.WorkspaceRoot))
            throw new ArgumentException("workspace_root is required.", nameof(request));
        if (string.IsNullOrWhiteSpace(request.Prompt))
            throw new ArgumentException("prompt is required.", nameof(request));

        var workspaceRoot = ValidateWorkspaceRoot(request.WorkspaceRoot);
        var probes = await ProbeAsync(new ExternalAgentProbeRequestDto { WorkspaceRoot = workspaceRoot }, cancellationToken).ConfigureAwait(false);
        var probe = probes.FirstOrDefault();
        if (probe is null || !probe.Available || string.IsNullOrWhiteSpace(probe.ExecutablePath))
        {
            throw new InvalidOperationException($"External agent '{_descriptor.AgentId}' is not available on this node.");
        }

        var localSessionId = string.IsNullOrWhiteSpace(request.LocalSessionId)
            ? $"ext_{_descriptor.AgentId}_{Guid.NewGuid():N}"
            : request.LocalSessionId.Trim();
        var dispatchId = string.IsNullOrWhiteSpace(request.DispatchId)
            ? $"dsp_{Guid.NewGuid():N}"
            : request.DispatchId.Trim();
        var args = _descriptor.BuildRunArguments(request);
        var process = await _processRunner.StartProcessAsync(
            probe.ExecutablePath!,
            args,
            workspaceRoot,
            request.EnvironmentOverrides,
            cancellationToken).ConfigureAwait(false);

        var startedAt = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        var session = new ManagedCliSession(
            localSessionId,
            dispatchId,
            process,
            _timeProvider);
        _sessions[localSessionId] = session;

        var timeout = request.TimeoutMs is > 0 ? TimeSpan.FromMilliseconds(request.TimeoutMs.Value) : TimeSpan.FromMinutes(15);
        _ = Task.Run(() => PumpProcessAsync(session, timeout), CancellationToken.None);

        return new ExternalAgentSessionHandleDto
        {
            AgentId = _descriptor.AgentId,
            AdapterKind = AdapterKind,
            LocalSessionId = localSessionId,
            ExternalSessionId = request.ExternalSessionId,
            DispatchId = dispatchId,
            Status = DenvWorkThreadStatuses.Running,
            StartedAtUnixMs = startedAt
        };
    }

    public async IAsyncEnumerable<ExternalAgentStreamEventDto> StreamSessionAsync(
        string localSessionId,
        [EnumeratorCancellation] CancellationToken cancellationToken = default)
    {
        if (!_sessions.TryGetValue(localSessionId, out var session))
        {
            yield return new ExternalAgentStreamEventDto
            {
                LocalSessionId = localSessionId,
                DispatchId = string.Empty,
                Seq = 1,
                Kind = ExternalAgentStreamEventKinds.Error,
                ErrorCode = "external_session_not_found",
                ErrorMessage = $"External agent session '{localSessionId}' was not found.",
                TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
            };
            yield break;
        }

        await foreach (var evt in session.Events.Reader.ReadAllAsync(cancellationToken).ConfigureAwait(false))
        {
            yield return evt;
        }
    }

    public async Task<ExternalAgentSteerResultDto> SteerAsync(
        ExternalAgentSteerRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (!_sessions.TryGetValue(request.LocalSessionId, out var session))
        {
            return new ExternalAgentSteerResultDto
            {
                Accepted = false,
                Status = "not_found",
                ErrorCode = "external_session_not_found",
                ErrorMessage = $"External agent session '{request.LocalSessionId}' was not found."
            };
        }

        if (session.IsCompleted)
        {
            return new ExternalAgentSteerResultDto
            {
                Accepted = false,
                Status = DenvWorkThreadStatuses.Completed,
                ErrorCode = "session_already_completed",
                ErrorMessage = "Cannot steer a completed external agent session."
            };
        }

        try
        {
            await session.Process.WriteLineToStdinAsync(request.Guidance, cancellationToken).ConfigureAwait(false);
            return new ExternalAgentSteerResultDto
            {
                Accepted = true,
                Status = DenvWorkThreadStatuses.Running
            };
        }
        catch (Exception ex)
        {
            return new ExternalAgentSteerResultDto
            {
                Accepted = false,
                Status = DenvWorkThreadStatuses.Failed,
                ErrorCode = "steer_failed",
                ErrorMessage = ex.Message
            };
        }
    }

    public Task<ExternalAgentCancelResultDto> CancelAsync(
        ExternalAgentCancelRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (!_sessions.TryGetValue(request.LocalSessionId, out var session))
        {
            return Task.FromResult(new ExternalAgentCancelResultDto
            {
                Cancelled = false,
                Status = "not_found",
                ErrorCode = "external_session_not_found",
                ErrorMessage = $"External agent session '{request.LocalSessionId}' was not found."
            });
        }

        session.RequestCancel(request.Reason);
        return Task.FromResult(new ExternalAgentCancelResultDto
        {
            Cancelled = true,
            Status = "cancelled"
        });
    }

    public async Task<DenvInteractionGateResultDto> SubmitGateDecisionAsync(
        ExternalAgentGateDecisionRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (!_sessions.TryGetValue(request.LocalSessionId, out var session))
        {
            return new DenvInteractionGateResultDto
            {
                GateId = request.GateId,
                Accepted = false,
                Decision = DenvInteractionGateDecisions.Pending,
                Code = "external_session_not_found",
                Message = $"External agent session '{request.LocalSessionId}' was not found."
            };
        }

        if (!session.TryConsumeGate(request.GateId, request.Nonce, out var errorCode, out var errorMessage))
        {
            return new DenvInteractionGateResultDto
            {
                GateId = request.GateId,
                Accepted = false,
                Decision = DenvInteractionGateDecisions.Pending,
                Code = errorCode,
                Message = errorMessage
            };
        }

        var responseLine = JsonSerializer.Serialize(new
        {
            type = "gate_decision",
            gate_id = request.GateId,
            decision = request.Decision,
            decision_payload = request.DecisionPayload
        }, WireJson);
        try
        {
            await session.Process.WriteLineToStdinAsync(responseLine, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            _logger?.LogDebug(ex, "Failed writing gate decision to external CLI stdin for session {SessionId}.", request.LocalSessionId);
        }

        return new DenvInteractionGateResultDto
        {
            GateId = request.GateId,
            Accepted = true,
            Decision = request.Decision,
            Message = "Gate decision forwarded to external CLI session."
        };
    }

    private async Task PumpProcessAsync(ManagedCliSession session, TimeSpan timeout)
    {
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(session.Token);
        timeoutCts.CancelAfter(timeout);
        var ct = timeoutCts.Token;

        try
        {
            var stdoutTask = ReadLinesAsync(session, session.Process.StandardOutput, isStdErr: false, ct);
            var stderrTask = ReadLinesAsync(session, session.Process.StandardError, isStdErr: true, ct);
            await Task.WhenAll(stdoutTask, stderrTask).ConfigureAwait(false);
            var exitCode = await session.Process.WaitForExitAsync(ct).ConfigureAwait(false);

            if (session.CancelledByCaller)
            {
                session.Publish(new ExternalAgentStreamEventDto
                {
                    LocalSessionId = session.LocalSessionId,
                    DispatchId = session.DispatchId,
                    Seq = session.NextSeq(),
                    Kind = ExternalAgentStreamEventKinds.Error,
                    ErrorCode = "session_cancelled",
                    ErrorMessage = session.CancelReason ?? "External agent session cancelled.",
                    TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
                });
            }
            else if (exitCode == 0)
            {
                session.Publish(new ExternalAgentStreamEventDto
                {
                    LocalSessionId = session.LocalSessionId,
                    ExternalSessionId = session.ExternalSessionId,
                    DispatchId = session.DispatchId,
                    Seq = session.NextSeq(),
                    Kind = ExternalAgentStreamEventKinds.Completed,
                    Text = session.BuildSummary(),
                    TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
                });
            }
            else
            {
                session.Publish(new ExternalAgentStreamEventDto
                {
                    LocalSessionId = session.LocalSessionId,
                    DispatchId = session.DispatchId,
                    Seq = session.NextSeq(),
                    Kind = ExternalAgentStreamEventKinds.Error,
                    ErrorCode = "external_cli_exit_nonzero",
                    ErrorMessage = $"External agent '{_descriptor.AgentId}' exited with code {exitCode}.",
                    TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
                });
            }
        }
        catch (OperationCanceledException)
        {
            session.Process.KillTree();
            var code = session.CancelledByCaller ? "session_cancelled" : "external_cli_timeout";
            var msg = session.CancelledByCaller
                ? (session.CancelReason ?? "External agent session cancelled.")
                : $"External agent '{_descriptor.AgentId}' timed out.";
            session.Publish(new ExternalAgentStreamEventDto
            {
                LocalSessionId = session.LocalSessionId,
                DispatchId = session.DispatchId,
                Seq = session.NextSeq(),
                Kind = ExternalAgentStreamEventKinds.Error,
                ErrorCode = code,
                ErrorMessage = msg,
                TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
            });
        }
        catch (Exception ex)
        {
            session.Publish(new ExternalAgentStreamEventDto
            {
                LocalSessionId = session.LocalSessionId,
                DispatchId = session.DispatchId,
                Seq = session.NextSeq(),
                Kind = ExternalAgentStreamEventKinds.Error,
                ErrorCode = "external_cli_failed",
                ErrorMessage = ex.Message,
                TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
            });
        }
        finally
        {
            session.Complete();
            await session.Process.DisposeAsync().ConfigureAwait(false);
        }
    }

    private async Task ReadLinesAsync(ManagedCliSession session, StreamReader reader, bool isStdErr, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            var line = await reader.ReadLineAsync(ct).ConfigureAwait(false);
            if (line is null) break;
            if (string.IsNullOrEmpty(line)) continue;

            if (isStdErr)
            {
                session.Publish(new ExternalAgentStreamEventDto
                {
                    LocalSessionId = session.LocalSessionId,
                    DispatchId = session.DispatchId,
                    Seq = session.NextSeq(),
                    Kind = ExternalAgentStreamEventKinds.Stderr,
                    Text = line,
                    TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
                });
                continue;
            }

            if (TryParseStructuredLine(session, line, out var structuredEvents))
            {
                foreach (var structured in structuredEvents)
                    session.Publish(structured);
            }
            else
            {
                session.AppendOutput(line);
                session.Publish(new ExternalAgentStreamEventDto
                {
                    LocalSessionId = session.LocalSessionId,
                    ExternalSessionId = session.ExternalSessionId,
                    DispatchId = session.DispatchId,
                    Seq = session.NextSeq(),
                    Kind = ExternalAgentStreamEventKinds.Delta,
                    Text = line + "\n",
                    TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
                });
            }
        }
    }

    private bool TryParseStructuredLine(ManagedCliSession session, string line, out List<ExternalAgentStreamEventDto> events)
    {
        events = [];
        if (line.Length < 2 || line[0] != '{') return false;
        try
        {
            using var doc = JsonDocument.Parse(line);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return false;

            var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();

            // 1. Capture real external session/thread/conversation ID from any vendor frame
            var discoveredSessionId =
                ReadStringField(root, "session_id")
                ?? ReadStringField(root, "thread_id")
                ?? ReadStringField(root, "conversation_id")
                ?? ReadStringField(root, "sessionId")
                ?? ReadStringField(root, "sessionID");
            if (string.IsNullOrWhiteSpace(discoveredSessionId)
                && root.TryGetProperty("data", out var dataElForSession)
                && dataElForSession.ValueKind == JsonValueKind.Object)
            {
                discoveredSessionId =
                    ReadStringField(dataElForSession, "sessionId")
                    ?? ReadStringField(dataElForSession, "session_id")
                    ?? ReadStringField(dataElForSession, "conversation_id");
            }
            if (!string.IsNullOrWhiteSpace(discoveredSessionId))
                session.SetExternalSessionId(discoveredSessionId);

            // 2. Antigravity (`agy --output-format stream-json`) step updates (no top-level "type")
            if (!root.TryGetProperty("type", out var typeEl) || typeEl.ValueKind != JsonValueKind.String)
            {
                if (root.TryGetProperty("text_delta", out _)
                    || root.TryGetProperty("tool_info", out _)
                    || root.TryGetProperty("step_type", out _)
                    || root.TryGetProperty("conversation_id", out _))
                {
                    var textDelta = ReadStringField(root, "text_delta");
                    if (!string.IsNullOrEmpty(textDelta))
                    {
                        session.AppendOutput(textDelta);
                        events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Delta, nowMs, text: textDelta));
                    }

                    if (root.TryGetProperty("tool_info", out var toolInfo) && toolInfo.ValueKind == JsonValueKind.Object)
                    {
                        var hasOutput = toolInfo.TryGetProperty("output", out _) || toolInfo.TryGetProperty("error", out _);
                        events.Add(MakeEvent(
                            session,
                            hasOutput ? ExternalAgentStreamEventKinds.ToolResult : ExternalAgentStreamEventKinds.ToolCall,
                            nowMs,
                            payload: root.Clone()));
                    }
                    else if (string.IsNullOrEmpty(textDelta) && root.TryGetProperty("step_type", out _))
                    {
                        events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Progress, nowMs, payload: root.Clone()));
                    }

                    return true;
                }

                return false;
            }

            var type = typeEl.GetString()?.Trim().ToLowerInvariant();
            if (string.IsNullOrWhiteSpace(type)) return false;

            switch (type)
            {
                // System / Session init frames (Claude `system`, Codex `thread.started`, Gemini `init`, Copilot `session.start`)
                case "system" or "init" or "thread.started" or "session.start" or "step_start" or "step_finish" or "turn.started" or "turn.completed":
                {
                    events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Progress, nowMs, payload: root.Clone()));
                    return true;
                }

                // Claude `assistant` message with nested `message.content[]` blocks, or simple `delta`/`text`
                case "delta" or "assistant" or "text" or "message":
                {
                    var role = ReadStringField(root, "role");
                    if (string.Equals(role, "user", StringComparison.OrdinalIgnoreCase))
                        return true;

                    // Claude stream-json: {"type":"assistant","message":{"content":[{"type":"text","text":"..."},{"type":"tool_use",...}]}}
                    if (root.TryGetProperty("message", out var msgEl)
                        && msgEl.ValueKind == JsonValueKind.Object
                        && msgEl.TryGetProperty("content", out var contentArr)
                        && contentArr.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var block in contentArr.EnumerateArray())
                        {
                            if (block.ValueKind != JsonValueKind.Object) continue;
                            var bType = ReadStringField(block, "type")?.ToLowerInvariant();
                            if (bType == "text")
                            {
                                var bt = ReadStringField(block, "text");
                                if (!string.IsNullOrEmpty(bt))
                                {
                                    session.AppendOutput(bt);
                                    events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Delta, nowMs, text: bt));
                                }
                            }
                            else if (bType == "tool_use")
                            {
                                events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.ToolCall, nowMs, payload: block.Clone()));
                            }
                        }
                        return events.Count > 0;
                    }

                    // OpenCode: {"type":"text","part":{"text":"..."}}
                    if (root.TryGetProperty("part", out var partEl) && partEl.ValueKind == JsonValueKind.Object)
                    {
                        var pt = ReadStringField(partEl, "text");
                        if (!string.IsNullOrEmpty(pt))
                        {
                            session.AppendOutput(pt);
                            events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Delta, nowMs, text: pt));
                            return true;
                        }
                    }

                    var text = ReadTextField(root);
                    if (string.IsNullOrEmpty(text)) return false;
                    session.AppendOutput(text);
                    events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Delta, nowMs, text: text));
                    return true;
                }

                // Claude content_block_delta / stream_event
                case "content_block_delta":
                {
                    if (root.TryGetProperty("delta", out var deltaObj) && deltaObj.ValueKind == JsonValueKind.Object)
                    {
                        var dt = ReadStringField(deltaObj, "text");
                        if (!string.IsNullOrEmpty(dt))
                        {
                            session.AppendOutput(dt);
                            events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Delta, nowMs, text: dt));
                            return true;
                        }
                    }
                    return true;
                }

                // Copilot JSONL events (`assistant.message_delta`, `assistant.message`, `tool.execution_complete`)
                case "assistant.message_delta" or "assistant.message":
                {
                    if (root.TryGetProperty("data", out var dataEl) && dataEl.ValueKind == JsonValueKind.Object)
                    {
                        var text = ReadStringField(dataEl, "deltaContent") ?? ReadStringField(dataEl, "content");
                        if (!string.IsNullOrEmpty(text))
                        {
                            session.AppendOutput(text);
                            events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Delta, nowMs, text: text));
                        }
                    }
                    return true;
                }

                case "tool.execution_complete":
                {
                    events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.ToolResult, nowMs, payload: root.Clone()));
                    return true;
                }

                // Codex `item.started` / `item.completed` (agent_message, command_execution, file_change, reasoning)
                case "item.started" or "item.completed":
                {
                    if (root.TryGetProperty("item", out var itemEl) && itemEl.ValueKind == JsonValueKind.Object)
                    {
                        var itemType = ReadStringField(itemEl, "type")?.ToLowerInvariant();
                        if (itemType == "agent_message" && type == "item.completed")
                        {
                            var text = ReadStringField(itemEl, "text");
                            if (!string.IsNullOrEmpty(text))
                            {
                                session.AppendOutput(text);
                                events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Delta, nowMs, text: text));
                            }
                        }
                        else if (itemType == "command_execution")
                        {
                            events.Add(MakeEvent(
                                session,
                                type == "item.completed" ? ExternalAgentStreamEventKinds.ToolResult : ExternalAgentStreamEventKinds.ToolCall,
                                nowMs,
                                payload: itemEl.Clone()));
                        }
                        else if (itemType == "file_change")
                        {
                            events.Add(MakeEvent(
                                session,
                                type == "item.completed" ? ExternalAgentStreamEventKinds.ToolResult : ExternalAgentStreamEventKinds.ToolCall,
                                nowMs,
                                payload: itemEl.Clone()));

                            if (type == "item.completed"
                                && itemEl.TryGetProperty("changes", out var changesEl)
                                && changesEl.ValueKind == JsonValueKind.Array)
                            {
                                foreach (var ch in changesEl.EnumerateArray())
                                {
                                    var path = ReadStringField(ch, "path");
                                    if (!string.IsNullOrWhiteSpace(path))
                                    {
                                        events.Add(new ExternalAgentStreamEventDto
                                        {
                                            LocalSessionId = session.LocalSessionId,
                                            ExternalSessionId = session.ExternalSessionId,
                                            DispatchId = session.DispatchId,
                                            Seq = session.NextSeq(),
                                            Kind = ExternalAgentStreamEventKinds.Artifact,
                                            Artifact = new DenvSessionArtifactDto
                                            {
                                                ArtifactId = $"art_{Guid.NewGuid():N}",
                                                Kind = DenvSessionArtifactKinds.File,
                                                Title = Path.GetFileName(path),
                                                UriOrBlobId = path
                                            },
                                            TimestampUnixMs = nowMs
                                        });
                                    }
                                }
                            }
                        }
                        else
                        {
                            events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Progress, nowMs, payload: itemEl.Clone()));
                        }
                    }
                    return true;
                }

                // Claude/Gemini/Cursor `result` terminal frame
                case "result":
                {
                    var isError = root.TryGetProperty("is_error", out var ie) && ie.ValueKind == JsonValueKind.True;
                    var resultText = ReadStringField(root, "result") ?? ReadStringField(root, "response");
                    if (!string.IsNullOrEmpty(resultText))
                    {
                        session.SetFinalResult(resultText);
                        if (!isError && !session.HasOutput)
                        {
                            session.AppendOutput(resultText);
                            events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Delta, nowMs, text: resultText));
                        }
                    }
                    events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Progress, nowMs, payload: root.Clone()));
                    return true;
                }

                // Claude `user` frame containing tool_result blocks
                case "user":
                {
                    if (root.TryGetProperty("message", out var uMsg)
                        && uMsg.ValueKind == JsonValueKind.Object
                        && uMsg.TryGetProperty("content", out var uContent)
                        && uContent.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var block in uContent.EnumerateArray())
                        {
                            if (block.ValueKind == JsonValueKind.Object
                                && string.Equals(ReadStringField(block, "type"), "tool_result", StringComparison.OrdinalIgnoreCase))
                            {
                                events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.ToolResult, nowMs, payload: block.Clone()));
                            }
                        }
                    }
                    return true;
                }

                case "tool_call" or "tool_use":
                {
                    events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.ToolCall, nowMs, payload: root.Clone()));
                    return true;
                }

                case "tool_result":
                {
                    events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.ToolResult, nowMs, payload: root.Clone()));
                    return true;
                }

                case "progress":
                {
                    events.Add(MakeEvent(session, ExternalAgentStreamEventKinds.Progress, nowMs, payload: root.Clone()));
                    return true;
                }

                case "artifact":
                {
                    var uri = ReadStringField(root, "uri_or_blob_id") ?? ReadStringField(root, "path") ?? string.Empty;
                    var title = ReadStringField(root, "title") ?? (string.IsNullOrEmpty(uri) ? "artifact" : Path.GetFileName(uri));
                    var kind = ReadStringField(root, "kind") ?? DenvSessionArtifactKinds.File;
                    events.Add(new ExternalAgentStreamEventDto
                    {
                        LocalSessionId = session.LocalSessionId,
                        ExternalSessionId = session.ExternalSessionId,
                        DispatchId = session.DispatchId,
                        Seq = session.NextSeq(),
                        Kind = ExternalAgentStreamEventKinds.Artifact,
                        Artifact = new DenvSessionArtifactDto
                        {
                            ArtifactId = ReadStringField(root, "artifact_id") ?? $"art_{Guid.NewGuid():N}",
                            Kind = kind,
                            Title = title,
                            UriOrBlobId = uri
                        },
                        TimestampUnixMs = nowMs
                    });
                    return true;
                }

                case "gate_requested" or "approval_request":
                {
                    var gateId = ReadStringField(root, "gate_id") ?? $"gate_{Guid.NewGuid():N}";
                    var nonce = ReadStringField(root, "nonce") ?? Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
                    var title = ReadStringField(root, "title") ?? $"{_descriptor.DisplayName} requests approval";
                    var summary = ReadStringField(root, "summary") ?? string.Empty;
                    var gateKind = ReadStringField(root, "gate_kind") ?? DenvInteractionGateKinds.ToolApproval;
                    var expiresAt = nowMs + 300_000;
                    session.RegisterGate(gateId, nonce, expiresAt);
                    events.Add(new ExternalAgentStreamEventDto
                    {
                        LocalSessionId = session.LocalSessionId,
                        ExternalSessionId = session.ExternalSessionId,
                        DispatchId = session.DispatchId,
                        Seq = session.NextSeq(),
                        Kind = ExternalAgentStreamEventKinds.GateRequested,
                        GateRequest = new DenvInteractionGateRequestDto
                        {
                            GateId = gateId,
                            DispatchId = session.DispatchId,
                            OfficeSessionId = session.LocalSessionId,
                            GateKind = gateKind,
                            Title = title,
                            Summary = summary,
                            Payload = root.Clone(),
                            Nonce = nonce,
                            ExpiresAt = expiresAt,
                            CreatedAt = nowMs
                        },
                        TimestampUnixMs = nowMs
                    });
                    return true;
                }

                case "error" or "turn.failed" or "session.error":
                {
                    var msg = ReadStringField(root, "message")
                        ?? (root.TryGetProperty("error", out var errObj) && errObj.ValueKind == JsonValueKind.Object ? ReadStringField(errObj, "message") : null)
                        ?? (root.TryGetProperty("data", out var errData) && errData.ValueKind == JsonValueKind.Object ? ReadStringField(errData, "message") : null)
                        ?? "External agent reported an error.";
                    events.Add(new ExternalAgentStreamEventDto
                    {
                        LocalSessionId = session.LocalSessionId,
                        ExternalSessionId = session.ExternalSessionId,
                        DispatchId = session.DispatchId,
                        Seq = session.NextSeq(),
                        Kind = ExternalAgentStreamEventKinds.Stderr,
                        Text = msg,
                        TimestampUnixMs = nowMs
                    });
                    return true;
                }

                default:
                    return false;
            }
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static ExternalAgentStreamEventDto MakeEvent(
        ManagedCliSession session,
        string kind,
        long nowMs,
        string? text = null,
        JsonElement? payload = null) =>
        new()
        {
            LocalSessionId = session.LocalSessionId,
            ExternalSessionId = session.ExternalSessionId,
            DispatchId = session.DispatchId,
            Seq = session.NextSeq(),
            Kind = kind,
            Text = text,
            Payload = payload,
            TimestampUnixMs = nowMs
        };

    private static string? ReadTextField(JsonElement root) =>
        ReadStringField(root, "delta") ?? ReadStringField(root, "text") ?? ReadStringField(root, "content");

    private static string? ReadStringField(JsonElement root, string name) =>
        root.TryGetProperty(name, out var el) && el.ValueKind == JsonValueKind.String ? el.GetString() : null;

    internal static string ValidateWorkspaceRoot(string workspaceRoot)
    {
        if (workspaceRoot.Contains('\0', StringComparison.Ordinal))
            throw new UnauthorizedAccessException("Workspace root contains invalid characters.");
        var full = Path.GetFullPath(workspaceRoot);
        if (!Directory.Exists(full))
            throw new DirectoryNotFoundException($"Authorized workspace root does not exist: '{full}'.");
        return full;
    }

    public static IReadOnlyList<CliExternalAgentDescriptor> BuiltInDescriptors { get; } =
    [
        new CliExternalAgentDescriptor(
            AgentId: ExternalAgentKnownIds.Antigravity,
            DisplayName: "Antigravity CLI",
            ExecutableNames: ["agy"],
            VersionArguments: ["--version"],
            BuildRunArguments: req =>
            {
                var args = new List<string>
                {
                    "-p", req.Prompt,
                    "--output-format", "stream-json",
                    "--dangerously-skip-permissions"
                };
                if (!string.IsNullOrWhiteSpace(req.ExternalSessionId))
                {
                    args.Add("--conversation");
                    args.Add(req.ExternalSessionId);
                }
                return args;
            },
            Capabilities:
            [
                ExternalAgentCapabilities.Streaming,
                ExternalAgentCapabilities.Cancel,
                ExternalAgentCapabilities.SessionResume,
                ExternalAgentCapabilities.Multimodal
            ]),
        new CliExternalAgentDescriptor(
            AgentId: ExternalAgentKnownIds.ClaudeCode,
            DisplayName: "Claude Code",
            ExecutableNames: ["claude"],
            VersionArguments: ["--version"],
            BuildRunArguments: req =>
            {
                var args = new List<string> { "-p", req.Prompt, "--output-format", "stream-json", "--verbose" };
                if (!string.IsNullOrWhiteSpace(req.ExternalSessionId))
                {
                    args.Add("--resume");
                    args.Add(req.ExternalSessionId);
                }
                return args;
            },
            Capabilities:
            [
                ExternalAgentCapabilities.Streaming,
                ExternalAgentCapabilities.Cancel,
                ExternalAgentCapabilities.SessionResume,
                ExternalAgentCapabilities.Worktree
            ]),
        new CliExternalAgentDescriptor(
            AgentId: ExternalAgentKnownIds.Codex,
            DisplayName: "Codex CLI",
            ExecutableNames: ["codex"],
            VersionArguments: ["--version"],
            BuildRunArguments: req =>
            {
                if (!string.IsNullOrWhiteSpace(req.ExternalSessionId))
                    return ["exec", "resume", "--json", req.ExternalSessionId, req.Prompt];
                return ["exec", "--json", "--cd", req.WorkspaceRoot, req.Prompt];
            },
            Capabilities:
            [
                ExternalAgentCapabilities.Streaming,
                ExternalAgentCapabilities.Cancel,
                ExternalAgentCapabilities.SessionResume,
                ExternalAgentCapabilities.Worktree
            ]),
        new CliExternalAgentDescriptor(
            AgentId: ExternalAgentKnownIds.OpenCode,
            DisplayName: "OpenCode",
            ExecutableNames: ["opencode"],
            VersionArguments: ["--version"],
            BuildRunArguments: req =>
            {
                var args = new List<string> { "run", "--format", "json" };
                if (!string.IsNullOrWhiteSpace(req.ExternalSessionId))
                {
                    args.Add("-s");
                    args.Add(req.ExternalSessionId);
                }
                args.Add(req.Prompt);
                return args;
            },
            Capabilities:
            [
                ExternalAgentCapabilities.Streaming,
                ExternalAgentCapabilities.Cancel,
                ExternalAgentCapabilities.SessionResume
            ]),
        new CliExternalAgentDescriptor(
            AgentId: ExternalAgentKnownIds.GeminiCli,
            DisplayName: "Gemini CLI",
            ExecutableNames: ["gemini"],
            VersionArguments: ["--version"],
            BuildRunArguments: req =>
            {
                var args = new List<string> { "-p", req.Prompt, "-o", "stream-json" };
                if (!string.IsNullOrWhiteSpace(req.ExternalSessionId))
                {
                    args.Add("-r");
                    args.Add(req.ExternalSessionId);
                }
                return args;
            },
            Capabilities:
            [
                ExternalAgentCapabilities.Streaming,
                ExternalAgentCapabilities.Cancel,
                ExternalAgentCapabilities.SessionResume
            ]),
        new CliExternalAgentDescriptor(
            AgentId: ExternalAgentKnownIds.Cursor,
            DisplayName: "Cursor Agent CLI",
            ExecutableNames: ["cursor-agent", "agent"],
            VersionArguments: ["--version"],
            BuildRunArguments: req =>
            {
                var args = new List<string> { "-p", "--output-format", "stream-json", "--force" };
                if (!string.IsNullOrWhiteSpace(req.ExternalSessionId))
                {
                    args.Add("--resume");
                    args.Add(req.ExternalSessionId);
                }
                args.Add(req.Prompt);
                return args;
            },
            Capabilities:
            [
                ExternalAgentCapabilities.Streaming,
                ExternalAgentCapabilities.Cancel,
                ExternalAgentCapabilities.SessionResume
            ]),
        new CliExternalAgentDescriptor(
            AgentId: ExternalAgentKnownIds.Copilot,
            DisplayName: "GitHub Copilot CLI",
            ExecutableNames: ["copilot"],
            VersionArguments: ["--version"],
            BuildRunArguments: req =>
            {
                var args = new List<string> { "--output-format", "json", "--allow-all", "--no-ask-user" };
                if (!string.IsNullOrWhiteSpace(req.ExternalSessionId))
                {
                    args.Add("--resume");
                    args.Add(req.ExternalSessionId);
                }
                args.Add("-p");
                args.Add(req.Prompt);
                return args;
            },
            Capabilities:
            [
                ExternalAgentCapabilities.Streaming,
                ExternalAgentCapabilities.Cancel,
                ExternalAgentCapabilities.SessionResume
            ])
    ];

    private sealed class ManagedCliSession
    {
        private readonly CancellationTokenSource _cts = new();
        private readonly StringBuilder _output = new();
        private readonly object _outputLock = new();
        private readonly ConcurrentDictionary<string, (string Nonce, long ExpiresAtMs)> _pendingGates = new(StringComparer.Ordinal);
        private readonly TimeProvider _timeProvider;
        private long _seq;
        private int _completed;

        public ManagedCliSession(
            string localSessionId,
            string dispatchId,
            IExternalAgentRunningProcess process,
            TimeProvider timeProvider)
        {
            LocalSessionId = localSessionId;
            DispatchId = dispatchId;
            Process = process;
            _timeProvider = timeProvider;
            Events = Channel.CreateUnbounded<ExternalAgentStreamEventDto>(new UnboundedChannelOptions
            {
                SingleReader = false,
                SingleWriter = false
            });
        }

        private string? _externalSessionId;
        private string? _finalResultText;

        public string LocalSessionId { get; }
        public string? ExternalSessionId => Volatile.Read(ref _externalSessionId);
        public string DispatchId { get; }
        public IExternalAgentRunningProcess Process { get; }
        public Channel<ExternalAgentStreamEventDto> Events { get; }
        public CancellationToken Token => _cts.Token;
        public bool IsCompleted => Volatile.Read(ref _completed) != 0;
        public bool CancelledByCaller { get; private set; }
        public string? CancelReason { get; private set; }
        public bool HasOutput { get { lock (_outputLock) return _output.Length > 0; } }

        public long NextSeq() => Interlocked.Increment(ref _seq);

        public void SetExternalSessionId(string? id)
        {
            if (!string.IsNullOrWhiteSpace(id))
                Volatile.Write(ref _externalSessionId, id.Trim());
        }

        public void SetFinalResult(string? text)
        {
            if (!string.IsNullOrWhiteSpace(text))
                Volatile.Write(ref _finalResultText, text);
        }

        public void AppendOutput(string text)
        {
            lock (_outputLock)
            {
                if (_output.Length < 4096)
                    _output.AppendLine(text);
            }
        }

        public string BuildSummary()
        {
            var finalResult = Volatile.Read(ref _finalResultText);
            if (!string.IsNullOrWhiteSpace(finalResult))
                return finalResult.Length <= 800 ? finalResult.Trim() : finalResult.Trim()[..800];
            lock (_outputLock)
            {
                var raw = _output.ToString().Trim();
                return raw.Length <= 800 ? raw : raw[..800];
            }
        }

        public void RegisterGate(string gateId, string nonce, long expiresAtMs) =>
            _pendingGates[gateId] = (nonce, expiresAtMs);

        public bool TryConsumeGate(string gateId, string nonce, out string? errorCode, out string? errorMessage)
        {
            errorCode = null;
            errorMessage = null;
            if (!_pendingGates.TryGetValue(gateId, out var gate))
            {
                errorCode = "gate_not_found";
                errorMessage = $"No pending gate '{gateId}' for session '{LocalSessionId}'.";
                return false;
            }
            if (_timeProvider.GetUtcNow().ToUnixTimeMilliseconds() > gate.ExpiresAtMs)
            {
                _pendingGates.TryRemove(gateId, out _);
                errorCode = "gate_expired";
                errorMessage = $"Gate '{gateId}' has expired.";
                return false;
            }
            if (!CryptographicOperations.FixedTimeEquals(
                    Encoding.UTF8.GetBytes(gate.Nonce),
                    Encoding.UTF8.GetBytes(nonce ?? string.Empty)))
            {
                errorCode = "gate_nonce_mismatch";
                errorMessage = "Gate decision nonce does not match the active challenge.";
                return false;
            }
            _pendingGates.TryRemove(gateId, out _);
            return true;
        }

        public void Publish(ExternalAgentStreamEventDto evt) => Events.Writer.TryWrite(evt);

        public void RequestCancel(string? reason)
        {
            CancelledByCaller = true;
            CancelReason = reason;
            try { _cts.Cancel(); } catch { }
            Process.KillTree();
        }

        public void Complete()
        {
            if (Interlocked.Exchange(ref _completed, 1) == 0)
            {
                Events.Writer.TryComplete();
                _cts.Dispose();
            }
        }
    }
}
