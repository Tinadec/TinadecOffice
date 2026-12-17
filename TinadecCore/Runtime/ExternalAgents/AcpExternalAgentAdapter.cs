using System.Collections.Concurrent;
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
/// Built-in ACP (Agent Client Protocol) JSON-RPC 2.0 stdio adapter handling <c>acp:&lt;name&gt;</c>
/// local external agents without any dynamic plugin loader.
/// </summary>
public sealed class AcpExternalAgentAdapter : IExternalAgentAdapter
{
    private static readonly JsonSerializerOptions WireJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    private static readonly IReadOnlyList<(string Name, string DisplayName, string[] Binaries)> WellKnownAcpEndpoints =
    [
        ("claude", "Claude (ACP)", ["claude-code-acp", "claude-acp"]),
        ("codex", "Codex (ACP)", ["codex-acp"]),
        ("opencode", "OpenCode (ACP)", ["opencode-acp"]),
        ("tinadec", "Tinadec ACP", ["tinadec-acp"])
    ];

    private readonly IExternalAgentProcessRunner _processRunner;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<AcpExternalAgentAdapter>? _logger;
    private readonly ConcurrentDictionary<string, AcpSession> _sessions = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, string> _resolvedBinaries = new(StringComparer.OrdinalIgnoreCase);

    public AcpExternalAgentAdapter(
        IExternalAgentProcessRunner? processRunner = null,
        TimeProvider? timeProvider = null,
        ILogger<AcpExternalAgentAdapter>? logger = null)
    {
        _processRunner = processRunner ?? new DefaultExternalAgentProcessRunner();
        _timeProvider = timeProvider ?? TimeProvider.System;
        _logger = logger;
    }

    public string AdapterId => ExternalAgentAdapterKinds.Acp;
    public string AdapterKind => ExternalAgentAdapterKinds.Acp;
    public string DisplayName => "Agent Client Protocol (ACP)";

    public async Task<IReadOnlyList<ExternalAgentProbeResultDto>> ProbeAsync(
        ExternalAgentProbeRequestDto? request = null,
        CancellationToken cancellationToken = default)
    {
        var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();
        var results = new List<ExternalAgentProbeResultDto>(WellKnownAcpEndpoints.Count);

        foreach (var (name, displayName, binaries) in WellKnownAcpEndpoints)
        {
            var agentId = $"{ExternalAgentKnownIds.AcpPrefix}{name}";
            var (found, exePath, version, reason) = await _processRunner.ProbeExecutableAsync(
                binaries,
                ["--version"],
                cancellationToken).ConfigureAwait(false);
            if (found && !string.IsNullOrWhiteSpace(exePath))
                _resolvedBinaries[agentId] = exePath!;

            results.Add(new ExternalAgentProbeResultDto
            {
                AgentId = agentId,
                AdapterKind = ExternalAgentAdapterKinds.Acp,
                DisplayName = displayName,
                Version = version,
                ExecutablePath = exePath,
                Available = found,
                Capabilities =
                [
                    ExternalAgentCapabilities.Streaming,
                    ExternalAgentCapabilities.Steer,
                    ExternalAgentCapabilities.Cancel,
                    ExternalAgentCapabilities.ToolApproval,
                    ExternalAgentCapabilities.SessionResume
                ],
                StatusReason = reason,
                ProbedAtUnixMs = nowMs
            });
        }

        return results;
    }

    public async Task<ExternalAgentSessionHandleDto> StartOrResumeAsync(
        ExternalAgentSessionStartRequestDto request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var workspaceRoot = CliStdioExternalAgentAdapter.ValidateWorkspaceRoot(request.WorkspaceRoot);
        var agentId = string.IsNullOrWhiteSpace(request.AgentId) ? "acp:tinadec" : request.AgentId.Trim();

        if (!_resolvedBinaries.TryGetValue(agentId, out var exePath))
        {
            var probes = await ProbeAsync(new ExternalAgentProbeRequestDto { WorkspaceRoot = workspaceRoot }, cancellationToken).ConfigureAwait(false);
            exePath = probes.FirstOrDefault(p => string.Equals(p.AgentId, agentId, StringComparison.OrdinalIgnoreCase) && p.Available)?.ExecutablePath;
        }
        if (string.IsNullOrWhiteSpace(exePath))
        {
            throw new InvalidOperationException($"ACP external agent '{agentId}' is not available on this node.");
        }

        var localSessionId = string.IsNullOrWhiteSpace(request.LocalSessionId)
            ? $"acp_{Guid.NewGuid():N}"
            : request.LocalSessionId.Trim();
        var dispatchId = string.IsNullOrWhiteSpace(request.DispatchId)
            ? $"dsp_{Guid.NewGuid():N}"
            : request.DispatchId.Trim();

        var proc = await _processRunner.StartProcessAsync(
            exePath!,
            [],
            workspaceRoot,
            request.EnvironmentOverrides,
            cancellationToken).ConfigureAwait(false);

        var session = new AcpSession(localSessionId, dispatchId, proc, _timeProvider);
        _sessions[localSessionId] = session;

        // Send JSON-RPC 2.0 ACP handshake + session/prompt
        await SendJsonRpcRequestAsync(session, "initialize", new { protocolVersion = 1 }, cancellationToken).ConfigureAwait(false);
        await SendJsonRpcRequestAsync(session, "session/prompt", new
        {
            sessionId = request.ExternalSessionId ?? localSessionId,
            cwd = workspaceRoot,
            prompt = request.Prompt,
            permissionMode = request.PermissionMode
        }, cancellationToken).ConfigureAwait(false);

        var timeout = request.TimeoutMs is > 0 ? TimeSpan.FromMilliseconds(request.TimeoutMs.Value) : TimeSpan.FromMinutes(15);
        _ = Task.Run(() => PumpAcpAsync(session, timeout), CancellationToken.None);

        return new ExternalAgentSessionHandleDto
        {
            AgentId = agentId,
            AdapterKind = ExternalAgentAdapterKinds.Acp,
            LocalSessionId = localSessionId,
            ExternalSessionId = request.ExternalSessionId ?? localSessionId,
            DispatchId = dispatchId,
            Status = DenvWorkThreadStatuses.Running,
            StartedAtUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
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
                ErrorMessage = $"ACP session '{localSessionId}' was not found.",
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
        if (!_sessions.TryGetValue(request.LocalSessionId, out var session) || session.IsCompleted)
        {
            return new ExternalAgentSteerResultDto
            {
                Accepted = false,
                Status = "not_found",
                ErrorCode = "external_session_not_found",
                ErrorMessage = $"Active ACP session '{request.LocalSessionId}' was not found."
            };
        }

        await SendJsonRpcRequestAsync(session, "session/steer", new
        {
            sessionId = session.LocalSessionId,
            guidance = request.Guidance
        }, cancellationToken).ConfigureAwait(false);

        return new ExternalAgentSteerResultDto { Accepted = true, Status = DenvWorkThreadStatuses.Running };
    }

    public async Task<ExternalAgentCancelResultDto> CancelAsync(
        ExternalAgentCancelRequestDto request,
        CancellationToken cancellationToken = default)
    {
        if (!_sessions.TryGetValue(request.LocalSessionId, out var session))
        {
            return new ExternalAgentCancelResultDto
            {
                Cancelled = false,
                Status = "not_found",
                ErrorCode = "external_session_not_found",
                ErrorMessage = $"ACP session '{request.LocalSessionId}' was not found."
            };
        }

        try
        {
            await SendJsonRpcRequestAsync(session, "session/cancel", new
            {
                sessionId = session.LocalSessionId,
                reason = request.Reason
            }, cancellationToken).ConfigureAwait(false);
        }
        catch
        {
            // Fall through to hard kill.
        }

        session.RequestCancel(request.Reason);
        return new ExternalAgentCancelResultDto { Cancelled = true, Status = "cancelled" };
    }

    public async Task<DenvInteractionGateResultDto> SubmitGateDecisionAsync(
        ExternalAgentGateDecisionRequestDto request,
        CancellationToken cancellationToken = default)
    {
        if (!_sessions.TryGetValue(request.LocalSessionId, out var session))
        {
            return new DenvInteractionGateResultDto
            {
                GateId = request.GateId,
                Accepted = false,
                Decision = DenvInteractionGateDecisions.Pending,
                Code = "external_session_not_found",
                Message = $"ACP session '{request.LocalSessionId}' was not found."
            };
        }

        if (!session.TryConsumeGate(request.GateId, request.Nonce, out var rpcId, out var errCode, out var errMsg))
        {
            return new DenvInteractionGateResultDto
            {
                GateId = request.GateId,
                Accepted = false,
                Decision = DenvInteractionGateDecisions.Pending,
                Code = errCode,
                Message = errMsg
            };
        }

        var rpcResponse = JsonSerializer.Serialize(new
        {
            jsonrpc = "2.0",
            id = rpcId,
            result = new
            {
                outcome = request.Decision,
                payload = request.DecisionPayload
            }
        }, WireJson);
        await session.Process.WriteLineToStdinAsync(rpcResponse, cancellationToken).ConfigureAwait(false);

        return new DenvInteractionGateResultDto
        {
            GateId = request.GateId,
            Accepted = true,
            Decision = request.Decision,
            Message = "ACP permission decision delivered."
        };
    }

    private static Task SendJsonRpcRequestAsync(AcpSession session, string method, object @params, CancellationToken ct)
    {
        var id = session.NextRpcId();
        var line = JsonSerializer.Serialize(new
        {
            jsonrpc = "2.0",
            id,
            method,
            @params
        }, WireJson);
        return session.Process.WriteLineToStdinAsync(line, ct);
    }

    private async Task PumpAcpAsync(AcpSession session, TimeSpan timeout)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(session.Token);
        cts.CancelAfter(timeout);
        var ct = cts.Token;

        try
        {
            while (!ct.IsCancellationRequested)
            {
                var line = await session.Process.StandardOutput.ReadLineAsync(ct).ConfigureAwait(false);
                if (line is null) break;
                if (string.IsNullOrWhiteSpace(line)) continue;

                ProcessAcpLine(session, line);
            }

            var exitCode = await session.Process.WaitForExitAsync(ct).ConfigureAwait(false);
            if (!session.TerminalEmitted)
            {
                session.EmitTerminal(exitCode == 0, exitCode == 0 ? null : "acp_exit_nonzero",
                    exitCode == 0 ? null : $"ACP server exited with code {exitCode}.");
            }
        }
        catch (OperationCanceledException)
        {
            session.Process.KillTree();
            if (!session.TerminalEmitted)
            {
                session.EmitTerminal(false,
                    session.CancelledByCaller ? "session_cancelled" : "acp_timeout",
                    session.CancelledByCaller ? (session.CancelReason ?? "ACP session cancelled.") : "ACP session timed out.");
            }
        }
        catch (Exception ex)
        {
            _logger?.LogDebug(ex, "ACP session {SessionId} failed.", session.LocalSessionId);
            if (!session.TerminalEmitted)
                session.EmitTerminal(false, "acp_failed", ex.Message);
        }
        finally
        {
            session.Complete();
            await session.Process.DisposeAsync().ConfigureAwait(false);
        }
    }

    private void ProcessAcpLine(AcpSession session, string line)
    {
        try
        {
            using var doc = JsonDocument.Parse(line);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return;
            var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();

            var method = root.TryGetProperty("method", out var mEl) && mEl.ValueKind == JsonValueKind.String
                ? mEl.GetString()
                : null;

            if (string.Equals(method, "session/update", StringComparison.OrdinalIgnoreCase)
                && root.TryGetProperty("params", out var paramsEl)
                && paramsEl.ValueKind == JsonValueKind.Object)
            {
                var text = paramsEl.TryGetProperty("delta", out var d) && d.ValueKind == JsonValueKind.String ? d.GetString()
                    : paramsEl.TryGetProperty("text", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString()
                    : null;
                if (!string.IsNullOrEmpty(text))
                {
                    session.AppendOutput(text);
                    session.Publish(new ExternalAgentStreamEventDto
                    {
                        LocalSessionId = session.LocalSessionId,
                        DispatchId = session.DispatchId,
                        Seq = session.NextSeq(),
                        Kind = ExternalAgentStreamEventKinds.Delta,
                        Text = text,
                        TimestampUnixMs = nowMs
                    });
                }
                else
                {
                    session.Publish(new ExternalAgentStreamEventDto
                    {
                        LocalSessionId = session.LocalSessionId,
                        DispatchId = session.DispatchId,
                        Seq = session.NextSeq(),
                        Kind = ExternalAgentStreamEventKinds.Progress,
                        Payload = paramsEl.Clone(),
                        TimestampUnixMs = nowMs
                    });
                }
            }
            else if (string.Equals(method, "session/request_permission", StringComparison.OrdinalIgnoreCase))
            {
                var rpcId = root.TryGetProperty("id", out var idEl) ? idEl.ToString() : Guid.NewGuid().ToString("N");
                var gateId = $"acp_gate_{Guid.NewGuid():N}";
                var nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
                var expiresAt = nowMs + 300_000;
                session.RegisterGate(gateId, nonce, rpcId, expiresAt);
                session.Publish(new ExternalAgentStreamEventDto
                {
                    LocalSessionId = session.LocalSessionId,
                    DispatchId = session.DispatchId,
                    Seq = session.NextSeq(),
                    Kind = ExternalAgentStreamEventKinds.GateRequested,
                    GateRequest = new DenvInteractionGateRequestDto
                    {
                        GateId = gateId,
                        DispatchId = session.DispatchId,
                        OfficeSessionId = session.LocalSessionId,
                        GateKind = DenvInteractionGateKinds.ToolApproval,
                        Title = "ACP Permission Request",
                        Summary = "External ACP agent requested permission.",
                        Payload = root.TryGetProperty("params", out var p) ? p.Clone() : null,
                        Nonce = nonce,
                        ExpiresAt = expiresAt,
                        CreatedAt = nowMs
                    },
                    TimestampUnixMs = nowMs
                });
            }
            else if (root.TryGetProperty("error", out var errEl) && errEl.ValueKind == JsonValueKind.Object)
            {
                var msg = errEl.TryGetProperty("message", out var msgEl) && msgEl.ValueKind == JsonValueKind.String
                    ? msgEl.GetString()
                    : "ACP JSON-RPC error.";
                session.EmitTerminal(false, "acp_rpc_error", msg);
            }
            else if (root.TryGetProperty("result", out var resEl) && resEl.ValueKind == JsonValueKind.Object
                && resEl.TryGetProperty("stopReason", out _))
            {
                session.EmitTerminal(true, null, null);
            }
        }
        catch (JsonException)
        {
            // Ignore non-JSON stdout banner lines.
        }
    }

    private sealed class AcpSession
    {
        private readonly CancellationTokenSource _cts = new();
        private readonly StringBuilder _output = new();
        private readonly object _outputLock = new();
        private readonly ConcurrentDictionary<string, (string Nonce, string RpcId, long ExpiresAtMs)> _gates = new(StringComparer.Ordinal);
        private readonly TimeProvider _timeProvider;
        private long _seq;
        private long _rpcId;
        private int _completed;
        private int _terminalEmitted;

        public AcpSession(string localSessionId, string dispatchId, IExternalAgentRunningProcess process, TimeProvider timeProvider)
        {
            LocalSessionId = localSessionId;
            DispatchId = dispatchId;
            Process = process;
            _timeProvider = timeProvider;
            Events = Channel.CreateUnbounded<ExternalAgentStreamEventDto>();
        }

        public string LocalSessionId { get; }
        public string DispatchId { get; }
        public IExternalAgentRunningProcess Process { get; }
        public Channel<ExternalAgentStreamEventDto> Events { get; }
        public CancellationToken Token => _cts.Token;
        public bool IsCompleted => Volatile.Read(ref _completed) != 0;
        public bool TerminalEmitted => Volatile.Read(ref _terminalEmitted) != 0;
        public bool CancelledByCaller { get; private set; }
        public string? CancelReason { get; private set; }

        public long NextSeq() => Interlocked.Increment(ref _seq);
        public long NextRpcId() => Interlocked.Increment(ref _rpcId);

        public void AppendOutput(string text)
        {
            lock (_outputLock)
            {
                if (_output.Length < 4096) _output.Append(text);
            }
        }

        public void RegisterGate(string gateId, string nonce, string rpcId, long expiresAtMs) =>
            _gates[gateId] = (nonce, rpcId, expiresAtMs);

        public bool TryConsumeGate(string gateId, string nonce, out string rpcId, out string? errorCode, out string? errorMessage)
        {
            rpcId = string.Empty;
            errorCode = null;
            errorMessage = null;
            if (!_gates.TryGetValue(gateId, out var gate))
            {
                errorCode = "gate_not_found";
                errorMessage = $"No pending ACP gate '{gateId}'.";
                return false;
            }
            if (_timeProvider.GetUtcNow().ToUnixTimeMilliseconds() > gate.ExpiresAtMs)
            {
                _gates.TryRemove(gateId, out _);
                errorCode = "gate_expired";
                errorMessage = $"ACP gate '{gateId}' expired.";
                return false;
            }
            if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(gate.Nonce), Encoding.UTF8.GetBytes(nonce ?? string.Empty)))
            {
                errorCode = "gate_nonce_mismatch";
                errorMessage = "ACP gate nonce mismatch.";
                return false;
            }
            _gates.TryRemove(gateId, out _);
            rpcId = gate.RpcId;
            return true;
        }

        public void Publish(ExternalAgentStreamEventDto evt) => Events.Writer.TryWrite(evt);

        public void EmitTerminal(bool ok, string? code, string? message)
        {
            if (Interlocked.Exchange(ref _terminalEmitted, 1) != 0) return;
            string summary;
            lock (_outputLock) { summary = _output.ToString().Trim(); }
            if (summary.Length > 800) summary = summary[..800];
            Publish(new ExternalAgentStreamEventDto
            {
                LocalSessionId = LocalSessionId,
                DispatchId = DispatchId,
                Seq = NextSeq(),
                Kind = ok ? ExternalAgentStreamEventKinds.Completed : ExternalAgentStreamEventKinds.Error,
                Text = ok ? summary : null,
                ErrorCode = code,
                ErrorMessage = message,
                TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
            });
        }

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
