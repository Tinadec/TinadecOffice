using System.Text.Json;
using System.Text.Json.Serialization;
using TinadecTools.Abstractions;
using TinadecTools.Runtime;
using TinadecTools.Runtime.Sandbox;

namespace TinadecTools.Tools.Command;

// ── shell 工具：agent 终端执行入口 ────────────────────────────────────────────

/// <summary>
/// Registers the agent-facing <c>shell</c> tool and the reserved
/// <c>#terminal</c> session-control tool (stdin / kill / status).
///
/// The shell tool streams output to Core as wire events while the call is in
/// flight (the Core read loop routes them by call id), which is why it needs
/// the raw request instead of the source-generated typed wrapper.
/// </summary>
internal static class ShellToolRegistration
{
    internal const string ShellToolId = "shell";
    internal const string TerminalControlToolId = "#terminal";

    private const string ShellInputSchema =
        "{\"type\":\"object\",\"properties\":{\"command\":{\"type\":\"string\"}," +
        "\"cwd\":{\"type\":\"string\"},\"timeout_ms\":{\"type\":\"integer\"}," +
        "\"long_lived\":{\"type\":\"boolean\"}},\"required\":[\"command\"],\"additionalProperties\":false}";

    private const string TerminalControlInputSchema =
        "{\"type\":\"object\",\"properties\":{\"action\":{\"type\":\"string\",\"enum\":[\"write\",\"kill\",\"status\",\"replay\"]}," +
        "\"terminal_session_id\":{\"type\":\"string\"},\"data\":{\"type\":\"string\"}}," +
        "\"required\":[\"action\"],\"additionalProperties\":false}";

    public static void Register()
    {
        ToolRegistry.Register(
            ShellToolId,
            HandleShellAsync,
            requiresApproval: true,
            description: "Run a shell command with the run workspace as its working directory; cwd must be an absolute path inside the workspace. Uses cmd.exe (/d /s /c) by default on Windows and /bin/bash (-lc) on Linux/macOS (do not send PowerShell-only syntax such as '& \"exe\"' unless running powershell.exe/pwsh explicitly). Output streams to the conversation terminal; pass long_lived=true for dev-server style commands that must keep running. Approval-gated.",
            inputSchemaJson: ShellInputSchema,
            risk: "high",
            mutatesWorkspace: true,
            retrySafety: "unsafe");

        ToolRegistry.Register(
            TerminalControlToolId,
            HandleTerminalControlAsync,
            requiresApproval: false,
            description: "Reserved transport control for terminal sessions (stdin, kill, status, replay).",
            inputSchemaJson: TerminalControlInputSchema,
            risk: "low",
            mutatesWorkspace: false,
            retrySafety: "safe");
    }

    private static async ValueTask<ToolCallResponse<JsonElement>> HandleShellAsync(
        ToolCallRequest<JsonElement> request,
        CancellationToken cancellationToken)
    {
        if (!request.Approved)
        {
            return NotApproved(request.ToolCallId);
        }

        string command;
        string? cwd = null;
        // A build, test, or install run on a real repository routinely outlives two
        // minutes, and the tool's own deadline is what ends the command. The former
        // 120s default cut those commands off and reported a timeout for work that
        // was still progressing. This stays in step with Core's frozen
        // `tools.default_timeout_seconds` (600), and Core's wire budget adds its own
        // margin on top, so the tool always gets to report the outcome its own way.
        var timeoutMs = 600_000;
        var longLived = false;
        try
        {
            if (request.Params is { ValueKind: JsonValueKind.Object } parameters)
            {
                command = parameters.TryGetProperty("command", out var commandElement) && commandElement.ValueKind == JsonValueKind.String
                    ? commandElement.GetString() ?? string.Empty
                    : string.Empty;
                if (parameters.TryGetProperty("cwd", out var cwdElement) && cwdElement.ValueKind == JsonValueKind.String)
                    cwd = cwdElement.GetString();
                if (parameters.TryGetProperty("timeout_ms", out var timeoutElement) && timeoutElement.TryGetInt32(out var parsedTimeout))
                    timeoutMs = Math.Clamp(parsedTimeout, 1, 1_800_000);
                if (parameters.TryGetProperty("long_lived", out var longLivedElement) && longLivedElement.ValueKind == JsonValueKind.True)
                    longLived = true;
            }
            else
            {
                command = string.Empty;
            }
        }
        catch (JsonException)
        {
            command = string.Empty;
        }

        if (string.IsNullOrWhiteSpace(command))
        {
            return Fail(request.ToolCallId, "Shell tool requires a non-empty 'command' parameter.");
        }

        if (ToolExecutionContext.Current is { } executionContext)
        {
            timeoutMs = Math.Min(timeoutMs, executionContext.Integer("shell", "max_timeout_ms", 1_800_000, 1, 1_800_000));
            if (longLived && !executionContext.Boolean("shell", "allow_long_lived", true))
                return Fail(request.ToolCallId, "Long-lived shell sessions are disabled by the frozen execution context.");
        }

        var branchGuard = ProtectedBranchGuard.EvaluateShellCommand(command);
        if (!branchGuard.Allowed)
        {
            return Fail(request.ToolCallId,
                $"Blocked by protected-branch policy [{branchGuard.ReasonCode}]: {branchGuard.Detail}");
        }

        var workingDirectory = ResolveWorkingDirectory(cwd);
        if (workingDirectory is null || !Directory.Exists(workingDirectory))
        {
            return Fail(request.ToolCallId, $"Working directory '{cwd}' does not exist.");
        }

        try
        {
            if (longLived)
            {
                var (streamFileName, streamArguments, streamArgumentString) = ResolveSandboxCommand(command);
                var streamPermissions = CommandSandboxRuntime.MergeWithPolicy(
                    CommandSandboxRuntime.BuildPermissions(null, null, null));
                var streamingSandbox = await CommandSandboxRuntime.StartStreamingAsync(
                    streamFileName, streamArguments, workingDirectory, timeoutMs, streamPermissions, cancellationToken,
                    streamArgumentString).ConfigureAwait(false);
                var streamed = await TerminalSessionRunner.RunSandboxedStreamingAsync(
                    streamingSandbox, workingDirectory, command, request.ToolCallId, cancellationToken).ConfigureAwait(false);
                return Ok(request.ToolCallId, streamed);
            }

            var (fileName, arguments, argumentString) = ResolveSandboxCommand(command);
            var permissions = CommandSandboxRuntime.MergeWithPolicy(
                CommandSandboxRuntime.BuildPermissions(null, null, null));
            var sandbox = await CommandSandboxRuntime.ExecuteSandboxedAsync(
                fileName, arguments, workingDirectory, stdin: null, timeoutMs, permissions,
                persistGrants: false, cancellationToken, argumentString).ConfigureAwait(false);
            if (sandbox.TimedOut)
                return Fail(request.ToolCallId, sandbox.Error ?? $"Command timed out after {timeoutMs}ms and was terminated.");
            var result = new ShellToolResult(
                sandbox.Success,
                $"sandbox-{request.ToolCallId}",
                command,
                "completed",
                sandbox.ExitCode,
                sandbox.Stdout,
                sandbox.Stderr,
                sandbox.StdoutTruncated,
                sandbox.StderrTruncated,
                sandbox.TimedOut,
                sandbox.DurationMs,
                sandbox.Error);
            return Ok(request.ToolCallId, result);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            return Fail(request.ToolCallId, ex.Message);
        }
    }

    // Internal for tests: the cmd.exe quoting rule is the regression surface.
    internal static (string FileName, List<string> Arguments, string? ArgumentString) ResolveSandboxCommand(string command)
    {
        var configured = ToolExecutionContext.Current?.String("shell", "shell") ?? "auto";
        switch (configured)
        {
            case "powershell":
                if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("Windows PowerShell is unavailable on this platform.");
                return ("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], null);
            case "pwsh":
                return (OperatingSystem.IsWindows() ? "pwsh.exe" : "pwsh", ["-NoProfile", "-NonInteractive", "-Command", command], null);
            case "bash":
                return (OperatingSystem.IsWindows() ? "bash.exe" : "/bin/bash", ["-lc", command], null);
            case "cmd" when !OperatingSystem.IsWindows():
                throw new PlatformNotSupportedException("cmd is unavailable on this platform.");
            case "auto" or "cmd": break;
            default: throw new InvalidOperationException($"Unknown configured shell '{configured}'.");
        }
        if (OperatingSystem.IsWindows())
            // cmd has no backslash escaping, and .NET escapes ArgumentList entries with
            // MSVCRT rules (" -> \"), so the command cannot travel as an argv entry
            // without every quoted argument arriving corrupted. Under /d /s /c cmd
            // strips exactly the outermost quote pair and runs the rest verbatim, so the
            // whole command goes as the raw tail instead and inner quotes survive.
            return ("cmd.exe", [], $"/d /s /c \"{command}\"");
        // bash takes the command string as one argv entry and parses it itself, which is
        // already the correct shape; no raw tail is needed or allowed here.
        return ("/bin/bash", ["-lc", command], null);
    }

    private static string? ResolveWorkingDirectory(string? requested)
    {
        var root = TinadecTools.Tools.FileRW.WorkspacePathResolver.WorkspaceRoot;
        if (string.IsNullOrWhiteSpace(requested)) return root;
        // An explicit cwd goes through the same boundary as every other tool path:
        // the workspace root set, segment-aware, with the actionable out-of-bounds
        // message. A shell can write whatever it reaches, so it resolves against the
        // WRITABLE root only (a read-only root is not a command home). The pre-fix
        // version compared a raw prefix, which let 'C:\ws-other' pass as inside
        // 'C:\ws' and skipped the link-traversal check.
        try
        {
            return TinadecTools.Tools.FileRW.WorkspacePathResolver.ResolveDirectory(requested, writable: true);
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or DirectoryNotFoundException or ArgumentException)
        {
            return null;
        }
    }

    private static async ValueTask<ToolCallResponse<JsonElement>> HandleTerminalControlAsync(
        ToolCallRequest<JsonElement> request,
        CancellationToken cancellationToken)
    {
        string action = "status";
        string? terminalSessionId = null;
        string? data = null;
        try
        {
            if (request.Params is { ValueKind: JsonValueKind.Object } parameters)
            {
                if (parameters.TryGetProperty("action", out var actionElement) && actionElement.ValueKind == JsonValueKind.String)
                    action = actionElement.GetString() ?? "status";
                if (parameters.TryGetProperty("terminal_session_id", out var sessionElement) && sessionElement.ValueKind == JsonValueKind.String)
                    terminalSessionId = sessionElement.GetString();
                if (parameters.TryGetProperty("data", out var dataElement) && dataElement.ValueKind == JsonValueKind.String)
                    data = dataElement.GetString();
            }
        }
        catch (JsonException)
        {
            // Fall through to status default.
        }

        switch (action.ToLowerInvariant())
        {
            case "write":
                if (terminalSessionId is null || data is null)
                    return Fail(request.ToolCallId, "write requires terminal_session_id and data.");
                return Ok(request.ToolCallId, new TerminalControlResult(
                    TerminalSessionHost.TryWriteStdin(terminalSessionId, data), terminalSessionId, null));
            case "kill":
                if (terminalSessionId is null)
                    return Fail(request.ToolCallId, "kill requires terminal_session_id.");
                return Ok(request.ToolCallId, new TerminalControlResult(
                    TerminalSessionHost.TryKill(terminalSessionId), terminalSessionId, null));
            case "replay":
                if (terminalSessionId is null)
                    return Fail(request.ToolCallId, "replay requires terminal_session_id.");
                return Ok(request.ToolCallId, new TerminalControlResult(true, terminalSessionId, null));
            default:
                // Serialize with the source-generated context; this host disables
                // reflection-based serialization.
                var sessions = TerminalSessionHost.ListSnapshots()
                    .Select(snapshot => JsonSerializer.SerializeToElement(
                        snapshot, ShellToolJsonContext.Default.TerminalSessionSnapshot))
                    .ToList();
                return Ok(request.ToolCallId, new TerminalControlResult(true, terminalSessionId, sessions));
        }
    }

    private static ToolCallResponse<JsonElement> Ok(long callId, ShellToolResult result) => new()
    {
        CallId = callId,
        IsSuccess = true,
        Response = JsonSerializer.SerializeToElement(result, ShellToolJsonContext.Default.ShellToolResult)
    };

    private static ToolCallResponse<JsonElement> Ok(long callId, TerminalControlResult result) => new()
    {
        CallId = callId,
        IsSuccess = true,
        Response = JsonSerializer.SerializeToElement(result, ShellToolJsonContext.Default.TerminalControlResult)
    };

    private static ToolCallResponse<JsonElement> NotApproved(long callId) => new()
    {
        CallId = callId,
        IsSuccess = false,
        Response = JsonSerializer.SerializeToElement(NotApprovedResponse.MESSAGE, ToolCallJsonContext.Default.String)
    };

    // The tool could not execute at all (no command, blocked, bad cwd, spawn/timeout
    // failure): this is a wire-level failure so Core records it as failed in state
    // and audit. Same encoding as the registry's NotApproved path (success=false +
    // string message). A command that really ran but exited non-zero is NOT this —
    // it returns wire success with an embedded success=false + exit_code result so
    // the model can read stderr and correct itself.
    private static ToolCallResponse<JsonElement> Fail(long callId, string message) => new()
    {
        CallId = callId,
        IsSuccess = false,
        Response = JsonSerializer.SerializeToElement(message, ToolCallJsonContext.Default.String)
    };
}

/// <summary>Response payload of the reserved <c>#terminal</c> control tool.</summary>
public sealed record TerminalControlResult(
    bool Success,
    string? TerminalSessionId,
    List<JsonElement>? Sessions);

// Wire format is snake_case, matching the manually emitted terminal.stdout /
// terminal.exit events and Core's RecordTerminalSession reader.
[JsonSourceGenerationOptions(WriteIndented = false, PropertyNamingPolicy = JsonKnownNamingPolicy.SnakeCaseLower)]
[JsonSerializable(typeof(ShellToolResult))]
[JsonSerializable(typeof(TerminalControlResult))]
[JsonSerializable(typeof(TerminalSessionSnapshot))]
internal partial class ShellToolJsonContext : JsonSerializerContext { }
