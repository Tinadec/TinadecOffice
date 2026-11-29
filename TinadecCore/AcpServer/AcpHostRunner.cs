using System.Runtime.InteropServices;

namespace TinadecCore.AcpServer;

/// <summary>
/// CLI entrypoint for <c>TinadecCore.Api --acp</c>.
/// <para>
/// Enforces the 100% pure <c>stdout</c> invariant: raw <c>stdin</c> and <c>stdout</c> streams are captured
/// first, <see cref="Console.Out"/> is immediately redirected to <see cref="Console.Error"/>, no Kestrel
/// HTTP listener or startup banner is started, and <c>stdin</c> EOF / <c>SIGTERM</c> / <c>SIGINT</c>
/// gracefully cancels active turns and exits with code <c>0</c>.
/// </para>
/// </summary>
public static class AcpHostRunner
{
    public static async Task<int> RunFromCliAsync(string[] args)
    {
        await using var rawStdin = Console.OpenStandardInput();
        await using var rawStdout = Console.OpenStandardOutput();
        var originalOut = Console.Out;
        Console.SetOut(Console.Error);

        try
        {
            return await RunWithStreamsAsync(args, rawStdin, rawStdout, CancellationToken.None).ConfigureAwait(false);
        }
        finally
        {
            try
            {
                await rawStdout.FlushAsync().ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is IOException or ObjectDisposedException or NotSupportedException)
            {
            }

            Console.SetOut(originalOut);
        }
    }

    internal static async Task<int> RunWithStreamsAsync(
        string[] args,
        Stream rawStdin,
        Stream rawStdout,
        CancellationToken externalCancellationToken,
        Action<Microsoft.Extensions.Hosting.HostApplicationBuilder>? configureEmbeddedBuilder = null)
    {
        AcpCliOptions options;
        try
        {
            options = AcpCliOptions.Parse(args);
        }
        catch (ArgumentException ex)
        {
            await Console.Error.WriteLineAsync($"[tinadec-acp] Invalid CLI arguments: {ex.Message}").ConfigureAwait(false);
            return 2;
        }

        using var shutdownCts = CancellationTokenSource.CreateLinkedTokenSource(externalCancellationToken);
        ConsoleCancelEventHandler cancelHandler = (_, eventArgs) =>
        {
            eventArgs.Cancel = true;
            try { shutdownCts.Cancel(); } catch (ObjectDisposedException) { }
        };
        Console.CancelKeyPress += cancelHandler;

        using var sigtermReg = TryRegisterPosixSignal(PosixSignal.SIGTERM, shutdownCts);
        using var sigintReg = TryRegisterPosixSignal(PosixSignal.SIGINT, shutdownCts);

        IAcpCoreBackend? backend = null;
        try
        {
            if (options.IsRemoteAttachMode)
            {
                backend = new RemoteHttpAcpCoreBackend(options.CoreUrl!, options.HostToken);
            }
            else
            {
                EmbeddedAcpCoreBackend.VerifyUserStorageLockAvailable(options);
                backend = await EmbeddedAcpCoreBackend.StartAsync(options, configureEmbeddedBuilder, shutdownCts.Token).ConfigureAwait(false);
            }

            await using var transport = new StdioServerAcpTransport(rawStdin, rawStdout, leaveOpen: true);
            var server = new AcpAgentServer(
                transport,
                backend,
                logger: null,
                onDiagnostic: line => Console.Error.WriteLine($"[tinadec-acp] Ignored non-JSON stdin frame ({line.Length} chars)."));

            try
            {
                await server.RunAsync(shutdownCts.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (shutdownCts.IsCancellationRequested)
            {
                // Graceful SIGTERM / CancelKeyPress / external cancellation.
            }

            await server.CancelAllActiveTurnsAsync(CancellationToken.None).ConfigureAwait(false);
            await rawStdout.FlushAsync(CancellationToken.None).ConfigureAwait(false);
            return 0;
        }
        catch (OperationCanceledException) when (shutdownCts.IsCancellationRequested)
        {
            return 0;
        }
        catch (Exception ex)
        {
            await Console.Error.WriteLineAsync($"[tinadec-acp] Fatal error: {ex.Message}").ConfigureAwait(false);
            return 1;
        }
        finally
        {
            Console.CancelKeyPress -= cancelHandler;
            if (backend is not null)
            {
                try
                {
                    await backend.DisposeAsync().ConfigureAwait(false);
                }
                catch (Exception ex)
                {
                    await Console.Error.WriteLineAsync($"[tinadec-acp] Shutdown cleanup warning: {ex.Message}").ConfigureAwait(false);
                }
            }
        }
    }

    private static IDisposable? TryRegisterPosixSignal(PosixSignal signal, CancellationTokenSource cts)
    {
        try
        {
            return PosixSignalRegistration.Create(signal, context =>
            {
                context.Cancel = true;
                try { cts.Cancel(); } catch (ObjectDisposedException) { }
            });
        }
        catch (PlatformNotSupportedException)
        {
            return null;
        }
    }

}
