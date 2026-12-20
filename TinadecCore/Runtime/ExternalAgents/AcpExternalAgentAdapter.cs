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
/// Full bidirectional ACP (Agent Client Protocol) JSON-RPC 2.0 stdio adapter handling <c>acp:&lt;name&gt;</c>
/// local external agents:
/// - Strict <c>initialize</c> -&gt; <c>session/new|load</c> -&gt; <c>session/prompt</c> handshake
/// - Persistent multi-turn session reuse over a warm subprocess
/// - Bidirectional server-to-client callbacks:
///   - <c>session/request_permission</c> (Trust-First policy evaluation + nonce-guarded approval gate)
///   - <c>fs/read_text_file</c> / <c>fs/write_text_file</c> (strict workspace containment, symlink &amp; .git/.tinadec guard)
///   - <c>terminal/create</c> / <c>output</c> / <c>wait_for_exit</c> / <c>kill</c> / <c>release</c> (workspace-bounded + secret-stripped)
/// - Structured <c>session/update</c> parsing (<c>agent_message_chunk</c>, <c>tool_call</c>, <c>tool_call_update</c>, <c>plan</c>)
/// - JSON-RPC notification <c>session/cancel</c>
/// </summary>
public sealed class AcpExternalAgentAdapter : IExternalAgentAdapter
{
    private static readonly JsonSerializerOptions WireJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    private static readonly JsonSerializerOptions CamelJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private static readonly IReadOnlyList<(string Name, string DisplayName, string[] Binaries, string[] DefaultArgs)> WellKnownAcpEndpoints =
    [
        ("claude", "Claude (ACP)", ["claude-code-acp", "claude-acp"], []),
        ("codex", "Codex (ACP)", ["codex-acp"], []),
        ("opencode", "OpenCode (ACP)", ["opencode-acp", "opencode"], ["acp"]),
        ("antigravity", "Antigravity (ACP)", ["agy-acp"], []),
        ("tinadec", "Tinadec ACP", ["tinadec-acp"], [])
    ];

    private readonly IExternalAgentProcessRunner _processRunner;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<AcpExternalAgentAdapter>? _logger;
    private readonly ConcurrentDictionary<string, AcpSession> _sessions = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, (string ExePath, string[] Args)> _resolvedBinaries = new(StringComparer.OrdinalIgnoreCase);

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

        foreach (var (name, displayName, binaries, defaultArgs) in WellKnownAcpEndpoints)
        {
            var agentId = $"{ExternalAgentKnownIds.AcpPrefix}{name}";
            var (found, exePath, version, reason) = await _processRunner.ProbeExecutableAsync(
                binaries,
                ["--version"],
                cancellationToken).ConfigureAwait(false);
            if (found && !string.IsNullOrWhiteSpace(exePath))
            {
                var exeName = Path.GetFileNameWithoutExtension(exePath);
                var effectiveArgs = exeName.Equals("opencode", StringComparison.OrdinalIgnoreCase)
                    ? defaultArgs
                    : Array.Empty<string>();
                _resolvedBinaries[agentId] = (exePath!, effectiveArgs);
            }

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
        var localSessionId = string.IsNullOrWhiteSpace(request.LocalSessionId)
            ? $"acp_{Guid.NewGuid():N}"
            : request.LocalSessionId.Trim();
        var dispatchId = string.IsNullOrWhiteSpace(request.DispatchId)
            ? $"dsp_{Guid.NewGuid():N}"
            : request.DispatchId.Trim();

        // Warm persistent session reuse: if an active ACP subprocess is already alive for this session,
        // send the next turn directly over its persistent stdin without respawning.
        if (_sessions.TryGetValue(localSessionId, out var warm) && warm.IsWarmReusable)
        {
            warm.BeginNextTurn(dispatchId, request.PermissionMode, request.TrustPolicy);
            var promptId = await SendJsonRpcRequestAsync(warm, "session/prompt", new
            {
                sessionId = warm.ExternalSessionId ?? localSessionId,
                prompt = new[] { new { type = "text", text = request.Prompt } }
            }, cancellationToken).ConfigureAwait(false);
            warm.TrackPromptRpcId(promptId);

            return new ExternalAgentSessionHandleDto
            {
                AgentId = agentId,
                AdapterKind = ExternalAgentAdapterKinds.Acp,
                LocalSessionId = localSessionId,
                ExternalSessionId = warm.ExternalSessionId ?? localSessionId,
                DispatchId = dispatchId,
                Status = DenvWorkThreadStatuses.Running,
                StartedAtUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
            };
        }

        if (!_resolvedBinaries.TryGetValue(agentId, out var resolved))
        {
            var probes = await ProbeAsync(new ExternalAgentProbeRequestDto { WorkspaceRoot = workspaceRoot }, cancellationToken).ConfigureAwait(false);
            var match = probes.FirstOrDefault(p => string.Equals(p.AgentId, agentId, StringComparison.OrdinalIgnoreCase) && p.Available);
            if (!string.IsNullOrWhiteSpace(match?.ExecutablePath))
            {
                var exeName = Path.GetFileNameWithoutExtension(match.ExecutablePath);
                var args = exeName.Equals("opencode", StringComparison.OrdinalIgnoreCase)
                    ? new[] { "acp" }
                    : Array.Empty<string>();
                resolved = (match.ExecutablePath!, args);
                _resolvedBinaries[agentId] = resolved;
            }
        }
        if (string.IsNullOrWhiteSpace(resolved.ExePath))
        {
            throw new InvalidOperationException($"ACP external agent '{agentId}' is not available on this node.");
        }

        var proc = await _processRunner.StartProcessAsync(
            resolved.ExePath,
            resolved.Args,
            workspaceRoot,
            request.EnvironmentOverrides,
            cancellationToken).ConfigureAwait(false);

        var session = new AcpSession(
            localSessionId,
            dispatchId,
            workspaceRoot,
            request.PermissionMode,
            request.TrustPolicy,
            proc,
            _timeProvider);
        _sessions[localSessionId] = session;

        var timeout = request.TimeoutMs is > 0 ? TimeSpan.FromMilliseconds(request.TimeoutMs.Value) : TimeSpan.FromMinutes(15);

        // Start background stdout reader immediately so handshake responses & callbacks are pumped concurrently.
        _ = Task.Run(() => PumpAcpAsync(session, timeout), CancellationToken.None);

        // 1. Strict ACP initialize handshake with client fs & terminal capabilities
        var (initRpcId, initTask) = await SendJsonRpcRequestWithResponseAsync(session, "initialize", new
        {
            protocolVersion = 1,
            clientInfo = new { name = "tinadec-core", version = "0.1.0" },
            clientCapabilities = new
            {
                fs = new { readTextFile = true, writeTextFile = true },
                terminal = true
            }
        }, cancellationToken).ConfigureAwait(false);

        var initResponse = await session.AwaitPreparedRpcResponseAsync(initRpcId, initTask, TimeSpan.FromSeconds(10), cancellationToken).ConfigureAwait(false);
        var supportsLoadSession = false;
        if (initResponse.HasValue
            && initResponse.Value.TryGetProperty("agentCapabilities", out var capsEl)
            && capsEl.ValueKind == JsonValueKind.Object
            && capsEl.TryGetProperty("loadSession", out var loadEl)
            && loadEl.ValueKind == JsonValueKind.True)
        {
            supportsLoadSession = true;
        }

        // 2. Establish ACP session via session/load (when resuming & supported) or session/new
        var remoteSessionId = request.ExternalSessionId;
        if (initResponse.HasValue)
        {
            if (!string.IsNullOrWhiteSpace(remoteSessionId) && supportsLoadSession)
            {
                var (loadRpcId, loadTask) = await SendJsonRpcRequestWithResponseAsync(session, "session/load", new
                {
                    sessionId = remoteSessionId,
                    cwd = workspaceRoot,
                    mcpServers = Array.Empty<object>()
                }, cancellationToken).ConfigureAwait(false);
                _ = await session.AwaitPreparedRpcResponseAsync(loadRpcId, loadTask, TimeSpan.FromSeconds(10), cancellationToken).ConfigureAwait(false);
            }
            else
            {
                var (newRpcId, newTask) = await SendJsonRpcRequestWithResponseAsync(session, "session/new", new
                {
                    cwd = workspaceRoot,
                    mcpServers = Array.Empty<object>()
                }, cancellationToken).ConfigureAwait(false);
                var newRes = await session.AwaitPreparedRpcResponseAsync(newRpcId, newTask, TimeSpan.FromSeconds(10), cancellationToken).ConfigureAwait(false);
                if (newRes.HasValue
                    && newRes.Value.TryGetProperty("sessionId", out var sidEl)
                    && sidEl.ValueKind == JsonValueKind.String
                    && !string.IsNullOrWhiteSpace(sidEl.GetString()))
                {
                    remoteSessionId = sidEl.GetString()!;
                }
            }
        }

        session.ExternalSessionId = string.IsNullOrWhiteSpace(remoteSessionId) ? localSessionId : remoteSessionId;

        // 3. Submit session/prompt
        var promptRpcId = await SendJsonRpcRequestAsync(session, "session/prompt", new
        {
            sessionId = session.ExternalSessionId,
            cwd = workspaceRoot,
            prompt = new[] { new { type = "text", text = request.Prompt } },
            permissionMode = request.PermissionMode
        }, cancellationToken).ConfigureAwait(false);
        session.TrackPromptRpcId(promptRpcId);

        return new ExternalAgentSessionHandleDto
        {
            AgentId = agentId,
            AdapterKind = ExternalAgentAdapterKinds.Acp,
            LocalSessionId = localSessionId,
            ExternalSessionId = session.ExternalSessionId,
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

        await foreach (var evt in session.CurrentTurnEvents.Reader.ReadAllAsync(cancellationToken).ConfigureAwait(false))
        {
            yield return evt;
        }
    }

    public async Task<ExternalAgentSteerResultDto> SteerAsync(
        ExternalAgentSteerRequestDto request,
        CancellationToken cancellationToken = default)
    {
        if (!_sessions.TryGetValue(request.LocalSessionId, out var session) || session.IsProcessExited)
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
            sessionId = session.ExternalSessionId ?? session.LocalSessionId,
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
            // ACP spec defines session/cancel as a JSON-RPC notification (no id).
            await SendJsonRpcNotificationAsync(session, "session/cancel", new
            {
                sessionId = session.ExternalSessionId ?? session.LocalSessionId,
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

        if (!session.TryConsumeGate(request.GateId, request.Nonce, out var gateInfo, out var errCode, out var errMsg))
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

        var approved = string.Equals(request.Decision, DenvInteractionGateDecisions.Approved, StringComparison.OrdinalIgnoreCase);
        object outcomeObj = approved
            ? new { outcome = "selected", optionId = gateInfo.PreferredAllowOptionId ?? "allow_once" }
            : new { outcome = "cancelled" };

        await SendJsonRpcResultAsync(session, gateInfo.RpcIdRaw, new
        {
            outcome = outcomeObj,
            decision = request.Decision,
            payload = request.DecisionPayload
        }, cancellationToken).ConfigureAwait(false);

        return new DenvInteractionGateResultDto
        {
            GateId = request.GateId,
            Accepted = true,
            Decision = request.Decision,
            Message = "ACP permission decision delivered."
        };
    }

    private static async Task<(long Id, Task<JsonElement> ResponseTask)> SendJsonRpcRequestWithResponseAsync(
        AcpSession session,
        string method,
        object @params,
        CancellationToken ct)
    {
        var id = session.NextRpcId();
        var responseTask = session.PrepareRpcResponse(id);
        var line = JsonSerializer.Serialize(new
        {
            jsonrpc = "2.0",
            id,
            method,
            @params
        }, CamelJson);
        await session.Process.WriteLineToStdinAsync(line, ct).ConfigureAwait(false);
        return (id, responseTask);
    }

    private static async Task<long> SendJsonRpcRequestAsync(AcpSession session, string method, object @params, CancellationToken ct)
    {
        var id = session.NextRpcId();
        var line = JsonSerializer.Serialize(new
        {
            jsonrpc = "2.0",
            id,
            method,
            @params
        }, CamelJson);
        await session.Process.WriteLineToStdinAsync(line, ct).ConfigureAwait(false);
        return id;
    }

    private static Task SendJsonRpcNotificationAsync(AcpSession session, string method, object @params, CancellationToken ct)
    {
        var line = JsonSerializer.Serialize(new
        {
            jsonrpc = "2.0",
            method,
            @params
        }, CamelJson);
        return session.Process.WriteLineToStdinAsync(line, ct);
    }

    private static Task SendJsonRpcResultAsync(AcpSession session, JsonElement rawId, object result, CancellationToken ct)
    {
        var line = JsonSerializer.Serialize(new
        {
            jsonrpc = "2.0",
            id = rawId,
            result
        }, CamelJson);
        return session.Process.WriteLineToStdinAsync(line, ct);
    }

    private static Task SendJsonRpcErrorAsync(AcpSession session, JsonElement rawId, int code, string message, CancellationToken ct)
    {
        var line = JsonSerializer.Serialize(new
        {
            jsonrpc = "2.0",
            id = rawId,
            error = new { code, message }
        }, CamelJson);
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

                await ProcessAcpLineAsync(session, line, ct).ConfigureAwait(false);
            }

            var exitCode = await session.Process.WaitForExitAsync(ct).ConfigureAwait(false);
            if (!session.TurnTerminalEmitted)
            {
                session.EmitTurnTerminal(exitCode == 0, exitCode == 0 ? null : "acp_exit_nonzero",
                    exitCode == 0 ? null : $"ACP server exited with code {exitCode}.");
            }
        }
        catch (OperationCanceledException)
        {
            session.Process.KillTree();
            if (!session.TurnTerminalEmitted)
            {
                session.EmitTurnTerminal(false,
                    session.CancelledByCaller ? "session_cancelled" : "acp_timeout",
                    session.CancelledByCaller ? (session.CancelReason ?? "ACP session cancelled.") : "ACP session timed out.");
            }
        }
        catch (Exception ex)
        {
            _logger?.LogDebug(ex, "ACP session {SessionId} failed.", session.LocalSessionId);
            if (!session.TurnTerminalEmitted)
                session.EmitTurnTerminal(false, "acp_failed", ex.Message);
        }
        finally
        {
            session.DisposeProcessState();
            _sessions.TryRemove(session.LocalSessionId, out _);
            await session.Process.DisposeAsync().ConfigureAwait(false);
        }
    }

    private async Task ProcessAcpLineAsync(AcpSession session, string line, CancellationToken ct)
    {
        try
        {
            using var doc = JsonDocument.Parse(line);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return;
            var nowMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds();

            var hasMethod = root.TryGetProperty("method", out var mEl) && mEl.ValueKind == JsonValueKind.String;
            var method = hasMethod ? mEl.GetString() : null;
            var hasId = root.TryGetProperty("id", out var idEl) && idEl.ValueKind is JsonValueKind.Number or JsonValueKind.String;

            // 1. JSON-RPC responses to client-initiated requests (initialize, session/new, session/load, session/prompt)
            if (!hasMethod && hasId)
            {
                long? numericId = idEl.ValueKind == JsonValueKind.Number && idEl.TryGetInt64(out var n) ? n : null;
                if (root.TryGetProperty("error", out var errEl) && errEl.ValueKind == JsonValueKind.Object)
                {
                    var msg = errEl.TryGetProperty("message", out var msgEl) && msgEl.ValueKind == JsonValueKind.String
                        ? msgEl.GetString()
                        : "ACP JSON-RPC error.";
                    if (numericId.HasValue)
                        session.FailRpcResponse(numericId.Value, msg ?? "ACP JSON-RPC error.");
                    if (!numericId.HasValue || session.IsPromptRpcId(numericId.Value))
                        session.EmitTurnTerminal(false, "acp_rpc_error", msg);
                    return;
                }

                if (root.TryGetProperty("result", out var resEl))
                {
                    if (numericId.HasValue && session.TryResolveRpcResponse(numericId.Value, resEl.Clone()))
                        return;

                    if (resEl.ValueKind == JsonValueKind.Object
                        && (resEl.TryGetProperty("stopReason", out _) || (numericId.HasValue && session.IsPromptRpcId(numericId.Value))))
                    {
                        if (resEl.TryGetProperty("sessionId", out var sid) && sid.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(sid.GetString()))
                            session.ExternalSessionId = sid.GetString()!;
                        session.EmitTurnTerminal(true, null, null);
                    }
                    return;
                }
            }

            if (!hasMethod || string.IsNullOrWhiteSpace(method))
                return;

            var hasParams = root.TryGetProperty("params", out var paramsEl) && paramsEl.ValueKind == JsonValueKind.Object;

            // 2. Streaming notifications: session/update
            if (string.Equals(method, "session/update", StringComparison.OrdinalIgnoreCase) && hasParams)
            {
                HandleSessionUpdate(session, paramsEl, nowMs);
                return;
            }

            // 3. Server-to-client permission callback: session/request_permission
            if (string.Equals(method, "session/request_permission", StringComparison.OrdinalIgnoreCase) && hasId)
            {
                await HandlePermissionRequestAsync(session, idEl.Clone(), hasParams ? paramsEl.Clone() : default, nowMs, ct).ConfigureAwait(false);
                return;
            }

            // 4. Server-to-client workspace-bounded filesystem callbacks
            if (string.Equals(method, "fs/read_text_file", StringComparison.OrdinalIgnoreCase) && hasId)
            {
                await HandleFsReadAsync(session, idEl.Clone(), hasParams ? paramsEl : default, ct).ConfigureAwait(false);
                return;
            }
            if (string.Equals(method, "fs/write_text_file", StringComparison.OrdinalIgnoreCase) && hasId)
            {
                await HandleFsWriteAsync(session, idEl.Clone(), hasParams ? paramsEl : default, ct).ConfigureAwait(false);
                return;
            }

            // 5. Server-to-client workspace-bounded terminal callbacks
            if (method.StartsWith("terminal/", StringComparison.OrdinalIgnoreCase) && hasId)
            {
                await HandleTerminalCallbackAsync(session, method, idEl.Clone(), hasParams ? paramsEl : default, ct).ConfigureAwait(false);
                return;
            }
        }
        catch (JsonException)
        {
            // Ignore non-JSON stdout banner lines.
        }
    }

    private static void HandleSessionUpdate(AcpSession session, JsonElement paramsEl, long nowMs)
    {
        // ACP v1 nested format: { sessionId, update: { sessionUpdate: "agent_message_chunk"|"tool_call"|"tool_call_update"|"plan", content: { type:"text", text:"..." } } }
        if (paramsEl.TryGetProperty("update", out var updateEl) && updateEl.ValueKind == JsonValueKind.Object)
        {
            var updateKind = ReadString(updateEl, "sessionUpdate")?.ToLowerInvariant() ?? string.Empty;
            switch (updateKind)
            {
                case "agent_message_chunk":
                {
                    var text = ExtractContentText(updateEl);
                    if (!string.IsNullOrEmpty(text))
                    {
                        session.AppendOutput(text);
                        session.Publish(MakeEvent(session, ExternalAgentStreamEventKinds.Delta, nowMs, text: text));
                    }
                    return;
                }
                case "tool_call":
                {
                    session.Publish(MakeEvent(session, ExternalAgentStreamEventKinds.ToolCall, nowMs, payload: updateEl.Clone()));
                    return;
                }
                case "tool_call_update":
                {
                    var status = ReadString(updateEl, "status")?.ToLowerInvariant();
                    var kind = status is "completed" or "failed"
                        ? ExternalAgentStreamEventKinds.ToolResult
                        : ExternalAgentStreamEventKinds.ToolCall;
                    session.Publish(MakeEvent(session, kind, nowMs, payload: updateEl.Clone()));
                    return;
                }
                case "plan" or "agent_thought_chunk" or "available_commands_update" or "current_mode_update":
                {
                    session.Publish(MakeEvent(session, ExternalAgentStreamEventKinds.Progress, nowMs, payload: updateEl.Clone()));
                    return;
                }
            }
        }

        // Legacy / flat format: { delta | text }
        var flatText = ReadString(paramsEl, "delta") ?? ReadString(paramsEl, "text") ?? ExtractContentText(paramsEl);
        if (!string.IsNullOrEmpty(flatText))
        {
            session.AppendOutput(flatText);
            session.Publish(MakeEvent(session, ExternalAgentStreamEventKinds.Delta, nowMs, text: flatText));
        }
        else
        {
            session.Publish(MakeEvent(session, ExternalAgentStreamEventKinds.Progress, nowMs, payload: paramsEl.Clone()));
        }
    }

    private static async Task HandlePermissionRequestAsync(
        AcpSession session,
        JsonElement rawRpcId,
        JsonElement paramsEl,
        long nowMs,
        CancellationToken ct)
    {
        var preferredAllowOptionId = FindPreferredAllowOptionId(paramsEl);
        var title = ExtractPermissionTitle(paramsEl);
        var summary = ExtractPermissionSummary(paramsEl);

        // Trust-First policy auto-approve: when PermissionMode is auto-approve / full-access and
        // TrustPolicy does not require strict manual approval, auto-approve low/standard risk without blocking.
        if (ShouldAutoApprovePermission(session.PermissionMode, session.TrustPolicy))
        {
            await SendJsonRpcResultAsync(session, rawRpcId, new
            {
                outcome = new { outcome = "selected", optionId = preferredAllowOptionId ?? "allow_once" }
            }, ct).ConfigureAwait(false);
            return;
        }

        var gateId = $"acp_gate_{Guid.NewGuid():N}";
        var nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        var expiresAt = nowMs + 300_000;
        session.RegisterGate(gateId, nonce, rawRpcId, preferredAllowOptionId, expiresAt);
        session.Publish(new ExternalAgentStreamEventDto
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
                GateKind = DenvInteractionGateKinds.ToolApproval,
                Title = title,
                Summary = summary,
                Payload = paramsEl.ValueKind == JsonValueKind.Undefined ? null : paramsEl,
                Nonce = nonce,
                ExpiresAt = expiresAt,
                CreatedAt = nowMs
            },
            TimestampUnixMs = nowMs
        });
    }

    private static async Task HandleFsReadAsync(AcpSession session, JsonElement rawRpcId, JsonElement paramsEl, CancellationToken ct)
    {
        try
        {
            var rawPath = ReadString(paramsEl, "path");
            if (string.IsNullOrWhiteSpace(rawPath))
            {
                await SendJsonRpcErrorAsync(session, rawRpcId, -32602, "Missing required 'path' parameter.", ct).ConfigureAwait(false);
                return;
            }

            var resolved = ResolveWorkspaceSafePath(session.WorkspaceRoot, rawPath, writable: false);
            if (!File.Exists(resolved))
            {
                await SendJsonRpcErrorAsync(session, rawRpcId, -32004, $"File not found: '{rawPath}'.", ct).ConfigureAwait(false);
                return;
            }

            var lines = await File.ReadAllLinesAsync(resolved, ct).ConfigureAwait(false);
            var startLine = Math.Max(1, ReadInt(paramsEl, "line") ?? 1);
            var limit = ReadInt(paramsEl, "limit");
            var slice = limit is > 0 ? lines.Skip(startLine - 1).Take(limit.Value) : lines.Skip(startLine - 1);
            await SendJsonRpcResultAsync(session, rawRpcId, new { content = string.Join('\n', slice) }, ct).ConfigureAwait(false);
        }
        catch (UnauthorizedAccessException ex)
        {
            await SendJsonRpcErrorAsync(session, rawRpcId, -32001, ex.Message, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            await SendJsonRpcErrorAsync(session, rawRpcId, -32000, ex.Message, ct).ConfigureAwait(false);
        }
    }

    private static async Task HandleFsWriteAsync(AcpSession session, JsonElement rawRpcId, JsonElement paramsEl, CancellationToken ct)
    {
        try
        {
            var rawPath = ReadString(paramsEl, "path");
            var content = ReadString(paramsEl, "content") ?? string.Empty;
            if (string.IsNullOrWhiteSpace(rawPath))
            {
                await SendJsonRpcErrorAsync(session, rawRpcId, -32602, "Missing required 'path' parameter.", ct).ConfigureAwait(false);
                return;
            }

            var resolved = ResolveWorkspaceSafePath(session.WorkspaceRoot, rawPath, writable: true);
            var dir = Path.GetDirectoryName(resolved);
            if (!string.IsNullOrEmpty(dir))
            {
                _ = ResolveWorkspaceSafePath(session.WorkspaceRoot, dir, writable: true);
                Directory.CreateDirectory(dir);
            }

            await File.WriteAllTextAsync(resolved, content, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false), ct).ConfigureAwait(false);
            await SendJsonRpcResultAsync(session, rawRpcId, new { }, ct).ConfigureAwait(false);
        }
        catch (UnauthorizedAccessException ex)
        {
            await SendJsonRpcErrorAsync(session, rawRpcId, -32001, ex.Message, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            await SendJsonRpcErrorAsync(session, rawRpcId, -32000, ex.Message, ct).ConfigureAwait(false);
        }
    }

    private static async Task HandleTerminalCallbackAsync(AcpSession session, string method, JsonElement rawRpcId, JsonElement paramsEl, CancellationToken ct)
    {
        try
        {
            switch (method.ToLowerInvariant())
            {
                case "terminal/create":
                {
                    var command = ReadString(paramsEl, "command");
                    if (string.IsNullOrWhiteSpace(command))
                    {
                        await SendJsonRpcErrorAsync(session, rawRpcId, -32602, "Missing required 'command' parameter.", ct).ConfigureAwait(false);
                        return;
                    }

                    var rawCwd = ReadString(paramsEl, "cwd");
                    var cwd = string.IsNullOrWhiteSpace(rawCwd)
                        ? session.WorkspaceRoot
                        : ResolveWorkspaceSafePath(session.WorkspaceRoot, rawCwd, writable: false);

                    var args = new List<string>();
                    if (paramsEl.TryGetProperty("args", out var argsEl) && argsEl.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var a in argsEl.EnumerateArray())
                        {
                            if (a.ValueKind == JsonValueKind.String)
                                args.Add(a.GetString() ?? string.Empty);
                        }
                    }

                    var terminalId = session.CreateManagedTerminal(command, args, cwd);
                    await SendJsonRpcResultAsync(session, rawRpcId, new { terminalId }, ct).ConfigureAwait(false);
                    return;
                }
                case "terminal/output":
                {
                    var terminalId = ReadString(paramsEl, "terminalId") ?? string.Empty;
                    if (!session.TryReadTerminalOutput(terminalId, out var output, out var truncated, out var exited, out var exitCode))
                    {
                        await SendJsonRpcErrorAsync(session, rawRpcId, -32004, $"Terminal '{terminalId}' not found.", ct).ConfigureAwait(false);
                        return;
                    }
                    object? exitStatus = exited ? new { exitCode } : null;
                    await SendJsonRpcResultAsync(session, rawRpcId, new { output, truncated, exitStatus }, ct).ConfigureAwait(false);
                    return;
                }
                case "terminal/wait_for_exit":
                {
                    var terminalId = ReadString(paramsEl, "terminalId") ?? string.Empty;
                    var exitCode = await session.WaitForTerminalExitAsync(terminalId, ct).ConfigureAwait(false);
                    if (!exitCode.HasValue)
                    {
                        await SendJsonRpcErrorAsync(session, rawRpcId, -32004, $"Terminal '{terminalId}' not found.", ct).ConfigureAwait(false);
                        return;
                    }
                    await SendJsonRpcResultAsync(session, rawRpcId, new { exitCode = exitCode.Value }, ct).ConfigureAwait(false);
                    return;
                }
                case "terminal/kill":
                {
                    var terminalId = ReadString(paramsEl, "terminalId") ?? string.Empty;
                    session.KillTerminal(terminalId);
                    await SendJsonRpcResultAsync(session, rawRpcId, new { }, ct).ConfigureAwait(false);
                    return;
                }
                case "terminal/release":
                {
                    var terminalId = ReadString(paramsEl, "terminalId") ?? string.Empty;
                    session.ReleaseTerminal(terminalId);
                    await SendJsonRpcResultAsync(session, rawRpcId, new { }, ct).ConfigureAwait(false);
                    return;
                }
                default:
                    await SendJsonRpcErrorAsync(session, rawRpcId, -32601, $"Unsupported terminal method '{method}'.", ct).ConfigureAwait(false);
                    return;
            }
        }
        catch (UnauthorizedAccessException ex)
        {
            await SendJsonRpcErrorAsync(session, rawRpcId, -32001, ex.Message, ct).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            await SendJsonRpcErrorAsync(session, rawRpcId, -32000, ex.Message, ct).ConfigureAwait(false);
        }
    }

    internal static string ResolveWorkspaceSafePath(string workspaceRoot, string rawPath, bool writable)
    {
        if (string.IsNullOrWhiteSpace(rawPath) || rawPath.Contains('\0', StringComparison.Ordinal))
            throw new UnauthorizedAccessException("Path contains invalid characters.");

        var normalizedRoot = Path.GetFullPath(workspaceRoot).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        var combined = Path.IsPathRooted(rawPath) ? rawPath : Path.Combine(normalizedRoot, rawPath);
        var full = Path.GetFullPath(combined);

        var cmp = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        var rootPrefix = normalizedRoot + Path.DirectorySeparatorChar;
        if (!string.Equals(full, normalizedRoot, cmp) && !full.StartsWith(rootPrefix, cmp))
            throw new UnauthorizedAccessException($"Path '{rawPath}' escapes authorized workspace root.");

        // Walk ancestor segments to block symlink / junction escapes.
        var cursor = full;
        while (!string.IsNullOrEmpty(cursor))
        {
            if (Directory.Exists(cursor) || File.Exists(cursor))
            {
                var info = Directory.Exists(cursor) ? (FileSystemInfo)new DirectoryInfo(cursor) : new FileInfo(cursor);
                if (!string.IsNullOrEmpty(info.LinkTarget))
                {
                    var targetFull = Path.GetFullPath(info.ResolveLinkTarget(returnFinalTarget: true)?.FullName ?? info.FullName);
                    if (!string.Equals(targetFull, normalizedRoot, cmp) && !targetFull.StartsWith(rootPrefix, cmp))
                        throw new UnauthorizedAccessException($"Path '{rawPath}' traverses a symlink outside workspace root.");
                }
            }
            if (string.Equals(cursor, normalizedRoot, cmp)) break;
            cursor = Path.GetDirectoryName(cursor);
        }

        if (writable)
        {
            var rel = Path.GetRelativePath(normalizedRoot, full).Replace('\\', '/');
            var segments = rel.Split('/', StringSplitOptions.RemoveEmptyEntries);
            if (segments.Length > 0
                && (segments[0].Equals(".git", StringComparison.OrdinalIgnoreCase)
                    || segments[0].Equals(".tinadec", StringComparison.OrdinalIgnoreCase)))
            {
                throw new UnauthorizedAccessException($"Writing to protected path '{rel}' is forbidden.");
            }
        }

        return full;
    }

    private static bool ShouldAutoApprovePermission(string permissionMode, TrustPermissionPolicyDto? trustPolicy)
    {
        if (trustPolicy is not null)
        {
            if (string.Equals(trustPolicy.Posture, TrustPermissionPostureValues.OptInStrict, StringComparison.OrdinalIgnoreCase)
                || string.Equals(trustPolicy.Preset, NodeOnboardingPresetValues.TeamShared, StringComparison.OrdinalIgnoreCase)
                || trustPolicy.RequireOwnerApprovalForHighRisk
                || !trustPolicy.AllowAutoApprove)
            {
                return false;
            }
        }

        var mode = permissionMode?.Trim().ToLowerInvariant() ?? string.Empty;
        return mode is "full-access" or "bypass";
    }

    private static string? FindPreferredAllowOptionId(JsonElement paramsEl)
    {
        if (paramsEl.ValueKind != JsonValueKind.Object
            || !paramsEl.TryGetProperty("options", out var optionsEl)
            || optionsEl.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        string? fallback = null;
        foreach (var opt in optionsEl.EnumerateArray())
        {
            if (opt.ValueKind != JsonValueKind.Object) continue;
            var optId = ReadString(opt, "optionId") ?? ReadString(opt, "id");
            var kind = ReadString(opt, "kind")?.ToLowerInvariant();
            if (string.IsNullOrWhiteSpace(optId)) continue;
            if (kind is "allow_once" or "allow_always") return optId;
            fallback ??= optId;
        }
        return fallback;
    }

    private static string ExtractPermissionTitle(JsonElement paramsEl)
    {
        if (paramsEl.ValueKind == JsonValueKind.Object
            && paramsEl.TryGetProperty("toolCall", out var tc)
            && tc.ValueKind == JsonValueKind.Object)
        {
            var title = ReadString(tc, "title");
            if (!string.IsNullOrWhiteSpace(title)) return title;
        }
        return ReadString(paramsEl, "title") ?? "ACP Permission Request";
    }

    private static string ExtractPermissionSummary(JsonElement paramsEl)
    {
        if (paramsEl.ValueKind == JsonValueKind.Object
            && paramsEl.TryGetProperty("toolCall", out var tc)
            && tc.ValueKind == JsonValueKind.Object)
        {
            var kind = ReadString(tc, "kind");
            var title = ReadString(tc, "title");
            if (!string.IsNullOrWhiteSpace(kind) || !string.IsNullOrWhiteSpace(title))
                return $"{kind ?? "tool"}: {title ?? "operation"}";
        }
        return ReadString(paramsEl, "summary") ?? "External ACP agent requested permission.";
    }

    private static string? ExtractContentText(JsonElement el)
    {
        if (el.TryGetProperty("content", out var contentEl))
        {
            if (contentEl.ValueKind == JsonValueKind.String)
                return contentEl.GetString();
            if (contentEl.ValueKind == JsonValueKind.Object)
                return ReadString(contentEl, "text");
        }
        return null;
    }

    private static string? ReadString(JsonElement el, string name) =>
        el.ValueKind == JsonValueKind.Object && el.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.String
            ? p.GetString()
            : null;

    private static int? ReadInt(JsonElement el, string name) =>
        el.ValueKind == JsonValueKind.Object && el.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetInt32(out var v)
            ? v
            : null;

    private static ExternalAgentStreamEventDto MakeEvent(
        AcpSession session,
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

    private sealed record PendingAcpGate(string Nonce, JsonElement RpcIdRaw, string? PreferredAllowOptionId, long ExpiresAtMs);

    private sealed class ManagedAcpTerminal : IDisposable
    {
        private const int MaxBytes = 65_536;
        private readonly Process _process;
        private readonly StringBuilder _buffer = new();
        private readonly object _lock = new();
        private bool _truncated;

        public ManagedAcpTerminal(Process process)
        {
            _process = process;
            _ = Task.Run(() => DrainAsync(_process.StandardOutput));
            _ = Task.Run(() => DrainAsync(_process.StandardError));
        }

        private async Task DrainAsync(StreamReader reader)
        {
            var buf = new char[1024];
            try
            {
                while (true)
                {
                    var n = await reader.ReadAsync(buf, 0, buf.Length).ConfigureAwait(false);
                    if (n <= 0) break;
                    lock (_lock)
                    {
                        if (_buffer.Length + n > MaxBytes)
                        {
                            var allowed = Math.Max(0, MaxBytes - _buffer.Length);
                            if (allowed > 0) _buffer.Append(buf, 0, allowed);
                            _truncated = true;
                        }
                        else
                        {
                            _buffer.Append(buf, 0, n);
                        }
                    }
                }
            }
            catch
            {
                // Best effort drain.
            }
        }

        public (string Output, bool Truncated, bool Exited, int ExitCode) Snapshot()
        {
            lock (_lock)
            {
                var exited = _process.HasExited;
                return (_buffer.ToString(), _truncated, exited, exited ? _process.ExitCode : 0);
            }
        }

        public async Task<int> WaitForExitAsync(CancellationToken ct)
        {
            await _process.WaitForExitAsync(ct).ConfigureAwait(false);
            return _process.ExitCode;
        }

        public void Kill()
        {
            try { if (!_process.HasExited) _process.Kill(entireProcessTree: true); } catch { }
        }

        public void Dispose()
        {
            Kill();
            _process.Dispose();
        }
    }

    private sealed class AcpSession
    {
        private readonly CancellationTokenSource _cts = new();
        private readonly StringBuilder _output = new();
        private readonly object _outputLock = new();
        private readonly ConcurrentDictionary<string, PendingAcpGate> _gates = new(StringComparer.Ordinal);
        private readonly ConcurrentDictionary<long, TaskCompletionSource<JsonElement>> _pendingRpc = new();
        private readonly ConcurrentDictionary<string, ManagedAcpTerminal> _terminals = new(StringComparer.Ordinal);
        private readonly TimeProvider _timeProvider;
        private long _seq;
        private long _rpcId;
        private long _activePromptRpcId;
        private int _processExited;
        private int _turnTerminalEmitted;
        private Channel<ExternalAgentStreamEventDto> _turnEvents;

        public AcpSession(
            string localSessionId,
            string dispatchId,
            string workspaceRoot,
            string permissionMode,
            TrustPermissionPolicyDto? trustPolicy,
            IExternalAgentRunningProcess process,
            TimeProvider timeProvider)
        {
            LocalSessionId = localSessionId;
            DispatchId = dispatchId;
            WorkspaceRoot = workspaceRoot;
            PermissionMode = permissionMode;
            TrustPolicy = trustPolicy;
            Process = process;
            _timeProvider = timeProvider;
            _turnEvents = Channel.CreateUnbounded<ExternalAgentStreamEventDto>();
        }

        public string LocalSessionId { get; }
        public string? ExternalSessionId { get; set; }
        public string DispatchId { get; private set; }
        public string WorkspaceRoot { get; }
        public string PermissionMode { get; private set; }
        public TrustPermissionPolicyDto? TrustPolicy { get; private set; }
        public IExternalAgentRunningProcess Process { get; }
        public Channel<ExternalAgentStreamEventDto> CurrentTurnEvents => _turnEvents;
        public CancellationToken Token => _cts.Token;
        public bool IsProcessExited => Volatile.Read(ref _processExited) != 0;
        public bool TurnTerminalEmitted => Volatile.Read(ref _turnTerminalEmitted) != 0;
        public bool IsWarmReusable => !IsProcessExited && TurnTerminalEmitted;
        public bool CancelledByCaller { get; private set; }
        public string? CancelReason { get; private set; }

        public long NextSeq() => Interlocked.Increment(ref _seq);
        public long NextRpcId() => Interlocked.Increment(ref _rpcId);

        public void TrackPromptRpcId(long id) => Volatile.Write(ref _activePromptRpcId, id);
        public bool IsPromptRpcId(long id) => Volatile.Read(ref _activePromptRpcId) == id;

        public void BeginNextTurn(string dispatchId, string permissionMode, TrustPermissionPolicyDto? trustPolicy)
        {
            DispatchId = dispatchId;
            PermissionMode = permissionMode;
            TrustPolicy = trustPolicy;
            lock (_outputLock) { _output.Clear(); }
            Volatile.Write(ref _turnTerminalEmitted, 0);
            _turnEvents = Channel.CreateUnbounded<ExternalAgentStreamEventDto>();
        }

        public Task<JsonElement> PrepareRpcResponse(long id)
        {
            var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
            _pendingRpc[id] = tcs;
            return tcs.Task;
        }

        public async Task<JsonElement?> AwaitPreparedRpcResponseAsync(long id, Task<JsonElement> task, TimeSpan timeout, CancellationToken ct)
        {
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct, _cts.Token);
            timeoutCts.CancelAfter(timeout);
            try
            {
                return await task.WaitAsync(timeoutCts.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                _pendingRpc.TryRemove(id, out _);
                return null;
            }
            catch (InvalidOperationException)
            {
                return null;
            }
        }

        public bool TryResolveRpcResponse(long id, JsonElement result)
        {
            if (_pendingRpc.TryRemove(id, out var tcs))
            {
                tcs.TrySetResult(result);
                return true;
            }
            return false;
        }

        public void FailRpcResponse(long id, string message)
        {
            if (_pendingRpc.TryRemove(id, out var tcs))
                tcs.TrySetException(new InvalidOperationException(message));
        }

        public void AppendOutput(string text)
        {
            lock (_outputLock)
            {
                if (_output.Length < 4096) _output.Append(text);
            }
        }

        public void RegisterGate(string gateId, string nonce, JsonElement rpcIdRaw, string? preferredAllowOptionId, long expiresAtMs) =>
            _gates[gateId] = new PendingAcpGate(nonce, rpcIdRaw, preferredAllowOptionId, expiresAtMs);

        public bool TryConsumeGate(string gateId, string nonce, out PendingAcpGate gateInfo, out string? errorCode, out string? errorMessage)
        {
            gateInfo = default!;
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
            gateInfo = gate;
            return true;
        }

        public string CreateManagedTerminal(string command, IReadOnlyList<string> args, string workingDirectory)
        {
            if (_terminals.Count >= 16)
                throw new InvalidOperationException("Maximum concurrent ACP terminals (16) reached.");

            var psi = new ProcessStartInfo
            {
                FileName = command,
                WorkingDirectory = workingDirectory,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                RedirectStandardInput = true,
                UseShellExecute = false,
                CreateNoWindow = true
            };
            foreach (var a in args)
                psi.ArgumentList.Add(a);
            DefaultExternalAgentProcessRunner.StripSensitiveEnvironment(psi);

            var proc = System.Diagnostics.Process.Start(psi) ?? throw new InvalidOperationException($"Failed to launch terminal command '{command}'.");
            var id = $"term_{Guid.NewGuid():N}"[..16];
            _terminals[id] = new ManagedAcpTerminal(proc);
            return id;
        }

        public bool TryReadTerminalOutput(string terminalId, out string output, out bool truncated, out bool exited, out int exitCode)
        {
            if (!_terminals.TryGetValue(terminalId, out var term))
            {
                output = string.Empty;
                truncated = false;
                exited = false;
                exitCode = 0;
                return false;
            }

            (output, truncated, exited, exitCode) = term.Snapshot();
            return true;
        }

        public async Task<int?> WaitForTerminalExitAsync(string terminalId, CancellationToken ct)
        {
            if (!_terminals.TryGetValue(terminalId, out var term))
                return null;
            return await term.WaitForExitAsync(ct).ConfigureAwait(false);
        }

        public void KillTerminal(string terminalId)
        {
            if (_terminals.TryGetValue(terminalId, out var term))
                term.Kill();
        }

        public void ReleaseTerminal(string terminalId)
        {
            if (_terminals.TryRemove(terminalId, out var term))
                term.Dispose();
        }

        public void Publish(ExternalAgentStreamEventDto evt) => _turnEvents.Writer.TryWrite(evt);

        public void EmitTurnTerminal(bool ok, string? code, string? message)
        {
            if (Interlocked.Exchange(ref _turnTerminalEmitted, 1) != 0) return;
            string summary;
            lock (_outputLock) { summary = _output.ToString().Trim(); }
            if (summary.Length > 800) summary = summary[..800];
            Publish(new ExternalAgentStreamEventDto
            {
                LocalSessionId = LocalSessionId,
                ExternalSessionId = ExternalSessionId,
                DispatchId = DispatchId,
                Seq = NextSeq(),
                Kind = ok ? ExternalAgentStreamEventKinds.Completed : ExternalAgentStreamEventKinds.Error,
                Text = ok ? summary : null,
                ErrorCode = code,
                ErrorMessage = message,
                TimestampUnixMs = _timeProvider.GetUtcNow().ToUnixTimeMilliseconds()
            });
            _turnEvents.Writer.TryComplete();
        }

        public void RequestCancel(string? reason)
        {
            CancelledByCaller = true;
            CancelReason = reason;
            try { _cts.Cancel(); } catch { }
            Process.KillTree();
        }

        public void DisposeProcessState()
        {
            if (Interlocked.Exchange(ref _processExited, 1) == 0)
            {
                foreach (var (_, tcs) in _pendingRpc)
                    tcs.TrySetCanceled();
                _pendingRpc.Clear();
                foreach (var (_, term) in _terminals)
                    term.Dispose();
                _terminals.Clear();
                _turnEvents.Writer.TryComplete();
                _cts.Dispose();
            }
        }
    }
}
