using System.ComponentModel;
using System.Diagnostics;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging;

namespace TinadecCore.Models.Harness;

/// <summary>
/// What the caller knows about an <c>opencode serve</c> runtime: the binary, the argv that starts the
/// server, and the URL to try reusing before starting anything. There is no driver field because this
/// host serves exactly one harness shape; every other local agent goes through the ACP session host.
/// </summary>
public sealed record OpencodeServeConfig(
    string BinaryPath,
    string? LaunchArgs = null,
    string? ServerUrl = null,
    string? HomePath = null);

/// <summary>A reachable opencode serve endpoint. Carries no token: opencode serve issues none, and
/// scraping stdout for a secret is how a credential ends up in a log file.</summary>
public sealed record OpencodeServeEndpoint(string ServerUrl);

/// <summary>
/// Hosts one <c>opencode serve</c> process per (binary, argv, HOME) profile. Reuses an already-running server on
/// <see cref="OpencodeServeConfig.ServerUrl"/> when it answers; otherwise spawns the binary on a free
/// port and polls HTTP readiness. Spawned processes are killed on host disposal so no orphaned agent
/// server survives shutdown.
/// </summary>
public interface IOpencodeServeProcessManager
{
    Task<OpencodeServeEndpoint> EnsureRunningAsync(OpencodeServeConfig config, CancellationToken cancellationToken = default);
}

internal sealed class OpencodeServeProcessManager : IOpencodeServeProcessManager, IAsyncDisposable
{
    private const string PortPlaceholder = "{port}";
    private static readonly TimeSpan ProbeTimeout = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan StartTimeout = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan DrainTimeout = TimeSpan.FromSeconds(5);
    private static readonly Regex ExplicitPort = new(@"--port\s+(?<port>\d+)", RegexOptions.IgnoreCase);

    private readonly record struct Profile(string Binary, string Arguments, string? Home);

    private sealed class Slot
    {
        public readonly SemaphoreSlim Gate = new(1, 1);
        public int Callers;
        public HostedServe? Hosted;
    }

    // The dictionary lock only protects membership and lifetime. Each profile
    // owns its own startup gate so a slow child cannot block a different one.
    private readonly Dictionary<Profile, Slot> _profiles = [];
    private readonly CancellationTokenSource _stopping = new();
    private Task? _shutdown;
    private readonly TimeSpan _probeTimeout;
    private readonly HttpClient _http;
    private readonly string _logDirectory;
    private readonly ILogger<OpencodeServeProcessManager> _logger;

    public OpencodeServeProcessManager(ILogger<OpencodeServeProcessManager> logger)
        : this(logger, ProbeTimeout)
    {
    }

    internal OpencodeServeProcessManager(ILogger<OpencodeServeProcessManager> logger, TimeSpan probeTimeout, string? logDirectory = null)
    {
        _probeTimeout = probeTimeout > TimeSpan.Zero ? probeTimeout : ProbeTimeout;
        _http = new HttpClient(new SocketsHttpHandler { UseProxy = false }) { Timeout = Timeout.InfiniteTimeSpan };
        _logDirectory = logDirectory ?? Path.Combine(Path.GetTempPath(), "tinadec-opencode-serve");
        Directory.CreateDirectory(_logDirectory);
        _logger = logger;
    }

    public async Task<OpencodeServeEndpoint> EnsureRunningAsync(OpencodeServeConfig config, CancellationToken cancellationToken = default)
    {
        using var lifetime = LinkLifetime(cancellationToken);
        cancellationToken = lifetime.Token;
        cancellationToken.ThrowIfCancellationRequested();
        if (!string.IsNullOrWhiteSpace(config.ServerUrl))
        {
            var probe = await ProbeUrlAsync(config.ServerUrl, cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            if (probe == ProbeOutcome.Reachable)
            {
                return new OpencodeServeEndpoint(config.ServerUrl!);
            }
            if (probe == ProbeOutcome.TimedOut)
            {
                throw new InvalidOperationException(
                    $"opencode serve probe for '{config.ServerUrl}' timed out after {_probeTimeout.TotalSeconds:0.##}s without an HTTP response.");
            }
        }

        if (string.IsNullOrWhiteSpace(config.BinaryPath))
            throw new InvalidOperationException(
                $"opencode serve has no binary_path and its server_url {(string.IsNullOrWhiteSpace(config.ServerUrl) ? "is not set" : $"'{config.ServerUrl}' is not reachable")}.");

        var key = new Profile(config.BinaryPath, config.LaunchArgs ?? "",
            string.IsNullOrWhiteSpace(config.HomePath) ? null : config.HomePath);
        Slot slot;
        lock (_profiles)
        {
            cancellationToken.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_shutdown is not null, this);
            if (!_profiles.TryGetValue(key, out slot!)) _profiles.Add(key, slot = new Slot());
            slot.Callers++;
        }

        try
        {
            await slot.Gate.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (slot.Hosted is { } previous)
                {
                    if (previous.IsAlive) return previous.Endpoint;
                    slot.Hosted = null;
                    await StopAsync(previous.Process, previous.Drainer).ConfigureAwait(false);
                }

                slot.Hosted = await SpawnAsync(config, cancellationToken).ConfigureAwait(false);
                cancellationToken.ThrowIfCancellationRequested();
                return slot.Hosted.Endpoint;
            }
            finally { slot.Gate.Release(); }
        }
        finally
        {
            lock (_profiles)
            {
                // A canceled waiter must not retire the active owner's gate.
                if (--slot.Callers == 0 && slot.Hosted is null && _shutdown is null)
                {
                    _profiles.Remove(key);
                    slot.Gate.Dispose();
                }
            }
        }
    }

    private CancellationTokenSource LinkLifetime(CancellationToken caller)
    {
        lock (_profiles)
        {
            ObjectDisposedException.ThrowIf(_shutdown is not null, this);
            return CancellationTokenSource.CreateLinkedTokenSource(caller, _stopping.Token);
        }
    }

    public ValueTask DisposeAsync()
    {
        lock (_profiles)
        {
            if (_shutdown is null)
            {
                var slots = _profiles.Values.ToArray();
                _profiles.Clear();
                _shutdown = ShutdownAsync(slots);
            }
            return new ValueTask(_shutdown);
        }
    }

    private async Task ShutdownAsync(Slot[] slots)
    {
        try
        {
            await _stopping.CancelAsync().ConfigureAwait(false);
            await Task.WhenAll(slots.Select(StopSlotAsync)).ConfigureAwait(false);
        }
        finally
        {
            _http.Dispose();
            _stopping.Dispose();
        }
    }

    private async Task StopSlotAsync(Slot slot)
    {
        // An interrupted startup owns its child until its cleanup has completed.
        await slot.Gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (slot.Hosted is not { } hosted) return;
            slot.Hosted = null;
            await StopAsync(hosted.Process, hosted.Drainer).ConfigureAwait(false);
        }
        finally { slot.Gate.Release(); }
    }

    private async Task<HostedServe> SpawnAsync(OpencodeServeConfig config, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var (serverUrl, launchArgs) = Plan(config.LaunchArgs);
        var port = new Uri(serverUrl).Port;

        var psi = new ProcessStartInfo(config.BinaryPath, launchArgs)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        if (!string.IsNullOrWhiteSpace(config.HomePath)) psi.Environment["HOME"] = config.HomePath;
        psi.Environment.Remove("TINADEC_HOST_CONTROL_TOKEN");

        var logPath = Path.Combine(_logDirectory, $"opencode-serve-{Environment.ProcessId}-{port}.log");
        // A failure opening the diagnostic log must not strand an unregistered child.
        var log = new StreamWriter(logPath, append: false, new UTF8Encoding(false), bufferSize: 16 * 1024);
        var process = new Process { StartInfo = psi };
        try
        {
            process.Start();
        }
        catch (Exception ex)
        {
            process.Dispose();
            log.Dispose();
            if (ex is Win32Exception)
                throw new InvalidOperationException($"opencode serve binary '{config.BinaryPath}' could not be started: {ex.Message}", ex);
            throw;
        }

        // Once the process owns pipes, the startup caller can no longer cancel
        // the drain. StopAsync kills the child and waits for the readers.
        var drainer = DrainAsync(process.StandardOutput, process.StandardError, log, logPath);

        var deadline = DateTime.UtcNow + StartTimeout;
        try
        {
            while (true)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (process.HasExited)
                    throw new InvalidOperationException($"opencode serve exited during startup (code {process.ExitCode}). See {logPath}");

                if (await IsReachableAsync(serverUrl, cancellationToken).ConfigureAwait(false))
                {
                    _logger.LogInformation("opencode serve running at {ServerUrl} (log {LogPath}).", serverUrl, logPath);
                    return new HostedServe(process, drainer, new OpencodeServeEndpoint(serverUrl));
                }

                if (DateTime.UtcNow >= deadline)
                    throw new InvalidOperationException($"opencode serve did not become reachable at {serverUrl} within {StartTimeout.TotalSeconds}s. See {logPath}");

                await Task.Delay(200, cancellationToken).ConfigureAwait(false);
            }
        }
        catch (Exception)
        {
            await StopAsync(process, drainer).ConfigureAwait(false);
            throw;
        }
    }

    /// <summary>
    /// A child left running because its server never answered is worse than a slow failure. The host's
    /// registry only ever records successes, so an unregistered process holding a loopback port, its
    /// own credentials, and two redirected pipes is invisible to every later shutdown path — including
    /// disposal, which is how a test run ended up with an orphan outliving its host.
    /// </summary>
    private async Task StopAsync(Process process, Task drainer)
    {
        try
        {
            process.Kill(entireProcessTree: true);
        }
        catch (Exception ex) when (ex is InvalidOperationException or NotSupportedException)
        {
            _logger.LogDebug(ex, "opencode serve child had already exited.");
        }
        catch (Win32Exception ex)
        {
            _logger.LogWarning(ex, "Failed to stop opencode serve child {ProcessId}.", process.Id);
        }

        try { await CliDrainShutdown.AwaitQuietlyAsync(drainer, DrainTimeout, _logger).ConfigureAwait(false); }
        finally { process.Dispose(); }
    }

    /// <summary>
    /// Decides the port before spawning and never revises it from the child's stdout. The old host
    /// started with <c>--port 0</c> and scraped the printed port back out of the log, which meant a
    /// harness that changed its banner format stopped being reachable — and the same regexes were
    /// harvesting a bearer token out of the output.
    /// </summary>
    private static (string ServerUrl, string LaunchArgs) Plan(string? launchArgs)
    {
        var args = string.IsNullOrWhiteSpace(launchArgs) ? "serve" : launchArgs!;
        var explicitPort = ExplicitPort.Match(args);
        var port = explicitPort.Success ? int.Parse(explicitPort.Groups["port"].Value, System.Globalization.CultureInfo.InvariantCulture) : FreePort();

        if (args.Contains(PortPlaceholder, StringComparison.Ordinal))
            args = args.Replace(PortPlaceholder, port.ToString(System.Globalization.CultureInfo.InvariantCulture));
        else if (!explicitPort.Success)
            args = $"{args} --port {port}";

        return ($"http://127.0.0.1:{port}", args.Trim());
    }

    internal async Task DrainAsync(TextReader output, TextReader error, StreamWriter log, string logPath)
    {
        // Both pipes must be read concurrently. StreamWriter permits only one
        // in-flight write, including a flush. Read one line ahead per pipe so
        // bursts use its buffer, then flush on idle for live diagnostics.
        using var writer = new SemaphoreSlim(1, 1);
        var logFailed = false;
        try
        {
            await Task.WhenAll(DrainStreamAsync(output), DrainStreamAsync(error)).ConfigureAwait(false);
        }
        finally
        {
            try { await log.DisposeAsync().ConfigureAwait(false); }
            catch (IOException ex) { ReportLogFailure(ex); }
        }

        void ReportLogFailure(Exception ex)
        {
            if (logFailed) return;
            logFailed = true;
            _logger.LogWarning(ex, "Cannot write opencode log {LogPath}; continuing to drain process output.", logPath);
        }

        async Task DrainStreamAsync(TextReader stream)
        {
            try
            {
                var next = stream.ReadLineAsync();
                while (await next.ConfigureAwait(false) is { } line)
                {
                    next = stream.ReadLineAsync();
                    await writer.WaitAsync().ConfigureAwait(false);
                    try
                    {
                        if (logFailed) continue;
                        await log.WriteLineAsync(line).ConfigureAwait(false);
                        if (!next.IsCompleted) await log.FlushAsync().ConfigureAwait(false);
                    }
                    catch (Exception ex) when (ex is IOException or ObjectDisposedException)
                    {
                        ReportLogFailure(ex);
                    }
                    finally { writer.Release(); }
                }
            }
            catch (Exception ex) when (ex is IOException or ObjectDisposedException)
            {
                _logger.LogDebug(ex, "opencode serve output drain ended for {LogPath}.", logPath);
            }
        }
    }

    private enum ProbeOutcome
    {
        Reachable,
        NotListening,
        TimedOut
    }

    private async Task<ProbeOutcome> ProbeUrlAsync(string url, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeoutCts.CancelAfter(_probeTimeout);
        try
        {
            using var response = await _http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, timeoutCts.Token).ConfigureAwait(false);
            // Any HTTP answer means a server is listening; the status is the harness's business, and a
            // 404 from the root path is still a running server.
            return ProbeOutcome.Reachable;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (ex is TaskCanceledException or OperationCanceledException or TimeoutException)
        {
            return ProbeOutcome.TimedOut;
        }
        catch (Exception ex) when (ex is HttpRequestException or SocketException)
        {
            return ProbeOutcome.NotListening;
        }
    }

    private async Task<bool> IsReachableAsync(string url, CancellationToken cancellationToken) =>
        await ProbeUrlAsync(url, cancellationToken).ConfigureAwait(false) == ProbeOutcome.Reachable;

    private static int FreePort()
    {
        using var listener = new TcpListener(System.Net.IPAddress.Loopback, 0);
        listener.Start();
        var port = ((System.Net.IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    private sealed record HostedServe(Process Process, Task Drainer, OpencodeServeEndpoint Endpoint)
    {
        public bool IsAlive => !Process.HasExited;
    }
}
