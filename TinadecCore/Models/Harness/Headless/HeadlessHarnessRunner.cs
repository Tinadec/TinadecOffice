using System.ComponentModel;
using System.Diagnostics;
using System.Text;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Models.Harness.Acp;

namespace TinadecCore.Models.Harness.Headless;

/// <summary>
/// How to start one headless turn of a harness process. <c>StdinPayload</c> is written to the child's
/// standard input before it is closed; <c>null</c> leaves stdin unused.
/// </summary>
internal sealed record HarnessTurnRequest(
    string FileName,
    IReadOnlyList<string> ArgumentList,
    string WorkingDirectory,
    IReadOnlyDictionary<string, string?>? Environment,
    string? StdinPayload);

internal sealed record HarnessTurnOutcome(int? ExitCode, string Stderr);

/// <summary>
/// Seam that owns the process, so the envelope parsing and the fail-closed rules can be tested with
/// recorded vendor frames instead of a live harness.
/// </summary>
internal interface IHeadlessHarnessRunner
{
    Task<HarnessTurnOutcome> RunAsync(
        HarnessTurnRequest request,
        IHeadlessEnvelope envelope,
        Action<string>? textDelta,
        CancellationToken cancellationToken);
}

/// <summary>
/// Starts the harness as a child process and feeds its stdout to the envelope.
/// <para>
/// The launch shape is the one <see cref="ProcessAcpTransport"/> uses and for the same reasons:
/// arguments go through <see cref="ProcessStartInfo.ArgumentList"/> so a prompt never becomes a
/// command line, and stdout is read as bytes because the framing decides where a payload ends.
/// </para>
/// </summary>
internal sealed class ProcessHeadlessHarnessRunner : IHeadlessHarnessRunner
{
    /// <summary>
    /// stderr is kept only to explain a failed turn, so it is capped: a chatty vendor that dumps a
    /// stack trace per retry must not grow the response for a reason nobody reads.
    /// </summary>
    private const int StderrLimit = 4_000;
    private static readonly TimeSpan ExitGrace = TimeSpan.FromMilliseconds(750);
    private static readonly TimeSpan ShutdownBudget = TimeSpan.FromSeconds(2);

    public async Task<HarnessTurnOutcome> RunAsync(
        HarnessTurnRequest request,
        IHeadlessEnvelope envelope,
        Action<string>? textDelta,
        CancellationToken cancellationToken)
    {
        var startInfo = new ProcessStartInfo
        {
            // Resolved below via HarnessProcessCommand.Apply.
            WorkingDirectory = request.WorkingDirectory,
            RedirectStandardInput = request.StdinPayload is not null,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            StandardInputEncoding = request.StdinPayload is null ? null : NdjsonFraming.WireEncoding,
            StandardOutputEncoding = NdjsonFraming.WireEncoding,
            StandardErrorEncoding = NdjsonFraming.WireEncoding
        };
        HarnessProcessCommand.Apply(startInfo, request.FileName, request.ArgumentList);
        if (request.Environment is { } overrides)
        {
            foreach (var (key, value) in overrides)
            {
                if (value is null) startInfo.Environment.Remove(key);
                else startInfo.Environment[key] = value;
            }
        }

        startInfo.Environment.Remove("TINADEC_HOST_CONTROL_TOKEN");
        cancellationToken.ThrowIfCancellationRequested();
        using var process = Start(startInfo, request.FileName);
        using var pipes = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        using var registration = cancellationToken.Register(
            static state => KillQuietly((Process)state!),
            process);

        var stderr = new StringBuilder();
        var diagnostics = DrainAsync(process.StandardError, stderr, StderrLimit, pipes.Token, cancellationToken);
        var output = ReadStdoutAsync(process, envelope, textDelta, pipes.Token, cancellationToken);
        var input = request.StdinPayload is { } payload
            ? WriteStdinAsync(process.StandardInput, payload, pipes.Token)
            : Task.CompletedTask;
        var io = Task.WhenAll(output, diagnostics, input);
        ObserveQuietly(io);

        try
        {
            // A stalled stdin must not hide a failed output handler (or vice versa).
            // Waiting on WhenAll alone would strand the other ends of those pipes.
            var exit = process.WaitForExitAsync(cancellationToken);
            var pending = new List<Task> { exit, output, diagnostics, input };
            while (!exit.IsCompleted)
            {
                var first = await Task.WhenAny(pending).ConfigureAwait(false);
                await first.ConfigureAwait(false);
                pending.Remove(first);
            }
            await exit.ConfigureAwait(false);

            // A descendant may have inherited all three handles. Give the parent's
            // buffered bytes a chance to drain, then treat the output boundary as EOF.
            if (!io.IsCompleted) pipes.CancelAfter(ExitGrace);
            await io.WaitAsync(ShutdownBudget, cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            return new HarnessTurnOutcome(process.ExitCode, stderr.ToString());
        }
        catch (Exception ex) when (cancellationToken.IsCancellationRequested && ex is not OperationCanceledException)
        {
            throw new OperationCanceledException("Headless harness turn cancelled.", ex, cancellationToken);
        }
        finally
        {
            if (!process.HasExited) KillQuietly(process);
            if (!io.IsCompleted)
            {
                await pipes.CancelAsync().ConfigureAwait(false);
                // Cleanup must neither mask the first failure nor wait forever for
                // an OS pipe that does not support cancelling a pending read.
                await Task.WhenAny(io, Task.Delay(ShutdownBudget)).ConfigureAwait(false);
            }
            DisposeRedirectedStreams(process);
            await WaitForExitQuietlyAsync(process).ConfigureAwait(false);
        }
    }

    private static async Task WriteStdinAsync(StreamWriter writer, string payload, CancellationToken cancellationToken)
    {
        try
        {
            await writer.WriteAsync(payload.AsMemory(), cancellationToken).ConfigureAwait(false);
            await writer.FlushAsync(cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            // Do not implicitly flush a failed or cancelled payload a second time.
            writer.BaseStream.Dispose();
        }
    }

    private static async Task ReadStdoutAsync(
        Process process,
        IHeadlessEnvelope envelope,
        Action<string>? textDelta,
        CancellationToken readToken,
        CancellationToken cancellationToken)
    {
        if (envelope.WholeDocument)
        {
            // Preserve multiline documents even if an inherited pipe never signals EOF.
            var document = new StringBuilder();
            await DrainAsync(process.StandardOutput, document, int.MaxValue, readToken, cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            envelope.Feed(document.ToString(), textDelta);
            return;
        }

        await foreach (var frame in NdjsonFraming.ReadFramesAsync(
            process.StandardOutput.BaseStream, cancellationToken, readToken).ConfigureAwait(false))
        {
            envelope.Feed(frame, textDelta);
        }
    }

    private static async Task DrainAsync(
        StreamReader reader,
        StringBuilder sink,
        int limit,
        CancellationToken readToken,
        CancellationToken cancellationToken)
    {
        var buffer = new char[4096];
        try
        {
            while (true)
            {
                var read = await reader.ReadAsync(buffer.AsMemory(), readToken).ConfigureAwait(false);
                if (read <= 0) return;
                if (sink.Length < limit) sink.Append(buffer, 0, Math.Min(read, limit - sink.Length));
            }
        }
        catch (OperationCanceledException) when (readToken.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
        {
            // Only the post-exit grace period expired. Keep the bytes already read.
        }
    }

    private static Process Start(ProcessStartInfo startInfo, string fileName)
    {
        try
        {
            return Process.Start(startInfo)
                ?? throw new InvalidOperationException($"Starting '{fileName}' produced no process handle.");
        }
        catch (Exception ex) when (ex is Win32Exception or InvalidOperationException)
        {
            throw new InvalidOperationException(
                $"Core could not start the harness '{fileName}' for a headless turn: {ex.Message}", ex);
        }
    }

    /// <summary>
    /// Kills the whole tree: an npm-installed harness is a shim that spawns the real agent, and killing
    /// only the shim would leave the agent running against a stdout nobody reads.
    /// </summary>
    private static void KillQuietly(Process process)
    {
        try
        {
            if (process.HasExited) return;

            if (OperatingSystem.IsWindows())
            {
                // Process.Kill(entireProcessTree:true) returns after the root handle is signalled, but
                // Windows may still have a shim/grandchild holding the redirected pipe or cwd. taskkill
                // /T is the synchronous OS tree operation; waiting for its completion closes the race
                // between cancellation and the caller deleting the governed working directory.
                using var taskkill = new Process
                {
                    StartInfo = new ProcessStartInfo
                    {
                        FileName = "taskkill.exe",
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true
                    }
                };
                taskkill.StartInfo.ArgumentList.Add("/PID");
                taskkill.StartInfo.ArgumentList.Add(process.Id.ToString());
                taskkill.StartInfo.ArgumentList.Add("/T");
                taskkill.StartInfo.ArgumentList.Add("/F");
                if (taskkill.Start()) taskkill.WaitForExit(10_000);
                if (!process.HasExited) process.Kill(entireProcessTree: true);
                return;
            }

            process.Kill(entireProcessTree: true);
        }
        catch (Exception ex) when (ex is InvalidOperationException or Win32Exception or NotSupportedException)
        {
            // The caller is already cancelled; a child that refuses to die here is not a new error to report.
            _ = ex;
        }
    }

    private static void ObserveQuietly(Task task) => _ = task.ContinueWith(
        static faulted => _ = faulted.Exception,
        CancellationToken.None,
        TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously,
        TaskScheduler.Default);

    private static async Task WaitForExitQuietlyAsync(Process process)
    {
        try
        {
            await process.WaitForExitAsync(CancellationToken.None)
                .WaitAsync(TimeSpan.FromSeconds(10))
                .ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is OperationCanceledException or TimeoutException or InvalidOperationException or System.ComponentModel.Win32Exception) { }
    }

    private static void DisposeRedirectedStreams(Process process)
    {
        try { process.StandardInput.Dispose(); } catch (Exception ex) when (ex is InvalidOperationException or ObjectDisposedException) { }
        try { process.StandardOutput.Dispose(); } catch (Exception ex) when (ex is InvalidOperationException or ObjectDisposedException) { }
        try { process.StandardError.Dispose(); } catch (Exception ex) when (ex is InvalidOperationException or ObjectDisposedException) { }
    }
}
