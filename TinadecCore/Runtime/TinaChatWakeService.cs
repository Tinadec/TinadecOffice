using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using TinadecCore.Abstractions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Lifecycle;
using TinadecCore.TinaChat;

namespace TinadecCore.Runtime;

/// <summary>
/// Runs the two TinaChat follow-ups a host owes: the wake queue a committed message leaves behind,
/// and the outcome announcement an admitted handoff leaves behind. Both are durable rows, so this
/// loop is only a scheduler — a host that stops mid-turn resumes the work after restart, and a
/// disabled drain leaves the queues intact rather than dropping them.
///
/// Uses <see cref="ITinaChatWakeSignal"/> for millisecond event-driven wakes and subscribes to
/// <see cref="IRunTerminalPublicationSource"/> / <see cref="IRunStreamPublicationSource"/> so
/// terminal run outcomes are collected immediately; the configured interval acts only as a
/// crash-recovery and delayed-wake (<c>DueAtUnixMs</c>) fallback.
/// </summary>
public sealed class TinaChatWakeService : BackgroundService
{
    private static readonly TimeSpan MinDueDelay = TimeSpan.FromMilliseconds(15);

    private readonly IServiceProvider _services;
    private readonly TinaChatWakeOptions _options;
    private readonly ILogger<TinaChatWakeService> _logger;
    private readonly ITinaChatWakeSignal? _wakeSignal;

    public TinaChatWakeService(
        IServiceProvider services,
        ILogger<TinaChatWakeService> logger,
        IOptions<TinaChatWakeOptions>? options = null,
        ITinaChatWakeSignal? wakeSignal = null)
    {
        _services = services;
        _logger = logger;
        _options = options?.Value ?? new TinaChatWakeOptions();
        _wakeSignal = wakeSignal;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_options.WakeDrainEnabled)
        {
            _logger.TryLogInformation("TinaChat turn drain is disabled; owed turns and outcomes stay queued.");
            return;
        }
        var signal = _wakeSignal ?? _services.GetService<ITinaChatWakeSignal>();
        var fallbackInterval = TimeSpan.FromSeconds(Math.Clamp(_options.WakeIntervalSeconds, 1, 3600));
        var batch = Math.Clamp(_options.WakeBatchSize, 1, 20);

        using var subscriptions = SubscribeRunNotifications(signal);

        while (!stoppingToken.IsCancellationRequested)
        {
            var handled = await RunPassAsync(batch, stoppingToken).ConfigureAwait(false);
            if (handled >= batch)
            {
                // Backlog remains: drain the next batch immediately without waiting for the fallback delay.
                continue;
            }

            var waitDelay = await ComputeFallbackDelayAsync(fallbackInterval, stoppingToken).ConfigureAwait(false);
            try
            {
                await WaitForSignalOrDelayAsync(signal, waitDelay, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
        }
    }

    private CompositeDisposable SubscribeRunNotifications(ITinaChatWakeSignal? signal)
    {
        var disposables = new CompositeDisposable();
        if (signal is null) return disposables;

        var terminalSource = _services.GetService<IRunTerminalPublicationSource>()
            ?? _services.GetService<ILifecycleManager>() as IRunTerminalPublicationSource
            ?? _services.GetService<StorageLifecycleService>();

        if (terminalSource is not null)
        {
            disposables.Add(terminalSource.SubscribeRunTerminal((_, status) =>
            {
                if (status is RunStatus.Completed or RunStatus.Failed or RunStatus.Cancelled)
                {
                    signal.NotifyOutcome();
                }
            }));
        }

        // Secondary hook for hosts or fakes that publish terminal run_stream frames without IRunTerminalPublicationSource.
        var streamSource = _services.GetService<IRunStreamPublicationSource>()
            ?? _services.GetService<ILifecycleManager>() as IRunStreamPublicationSource
            ?? _services.GetService<StorageLifecycleService>();

        if (streamSource is not null && !ReferenceEquals(streamSource, terminalSource))
        {
            disposables.Add(streamSource.SubscribeRunStream((_, chunk) =>
            {
                if (chunk.Kind is "done" or "error")
                {
                    signal.NotifyOutcome();
                }
            }));
        }

        return disposables;
    }

    private async Task<TimeSpan> ComputeFallbackDelayAsync(TimeSpan fallbackInterval, CancellationToken ct)
    {
        if (_services.GetService<ITinaChatWakeProcessor>() is not { } wakes)
            return fallbackInterval;

        try
        {
            var nextDueMs = await wakes.GetNextPendingWakeDueUnixMsAsync(ct).ConfigureAwait(false);
            if (nextDueMs is null) return fallbackInterval;

            var deltaMs = nextDueMs.Value - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (deltaMs <= 0) return MinDueDelay;

            var dueDelay = TimeSpan.FromMilliseconds(deltaMs);
            if (dueDelay < MinDueDelay) return MinDueDelay;
            return dueDelay < fallbackInterval ? dueDelay : fallbackInterval;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _logger.TryLogDebug(ex, "Could not inspect next pending TinaChat wake due timestamp.");
            return fallbackInterval;
        }
    }

    private static async Task WaitForSignalOrDelayAsync(
        ITinaChatWakeSignal? signal,
        TimeSpan delay,
        CancellationToken stoppingToken)
    {
        if (signal is null)
        {
            await Task.Delay(delay, stoppingToken).ConfigureAwait(false);
            return;
        }

        using var waitCts = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
        var wakeTask = signal.WaitWakeAsync(waitCts.Token).AsTask();
        var outcomeTask = signal.WaitOutcomeAsync(waitCts.Token).AsTask();
        var delayTask = Task.Delay(delay, waitCts.Token);

        await Task.WhenAny(wakeTask, outcomeTask, delayTask).ConfigureAwait(false);
        await waitCts.CancelAsync().ConfigureAwait(false);
        await ObserveCancelledAsync(wakeTask).ConfigureAwait(false);
        await ObserveCancelledAsync(outcomeTask).ConfigureAwait(false);
        await ObserveCancelledAsync(delayTask).ConfigureAwait(false);

        stoppingToken.ThrowIfCancellationRequested();
    }

    private static async Task ObserveCancelledAsync(Task task)
    {
        try
        {
            await task.ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
        }
    }

    /// <summary>Public for deterministic tests: one drain pass, both follow-ups, failures contained.</summary>
    public async Task<int> RunPassAsync(int batch, CancellationToken ct = default)
    {
        var handled = 0;
        try
        {
            if (_services.GetService<ITinaChatWakeProcessor>() is { } wakes)
                handled += await wakes.ProcessPendingWakesAsync(batch, ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _logger.TryLogWarning(ex, "TinaChat wake drain pass failed.");
        }
        try
        {
            handled += await CollectExecutionOutcomesAsync(batch, ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _logger.TryLogWarning(ex, "TinaChat execution outcome pass failed.");
        }
        return handled;
    }

    /// <summary>
    /// Posts an outcome only once its run is genuinely terminal. A run still waiting on a human
    /// decision is not late, it is parked, so it is left alone rather than announced.
    /// </summary>
    private async Task<int> CollectExecutionOutcomesAsync(int batch, CancellationToken ct)
    {
        if (_services.GetService<ITinaChatExecutionResults>() is not { } results) return 0;
        if (_services.GetService<ILifecycleManager>() is not { } lifecycle) return 0;
        var posted = 0;
        foreach (var execution in await results.ListOpenExecutionsAsync(batch, ct).ConfigureAwait(false))
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                var state = await lifecycle.GetRunStateAsync(execution.RunId.ToString("N"), ct).ConfigureAwait(false);
                var terminal = state.Status switch
                {
                    RunStatus.Completed => "completed",
                    RunStatus.Failed => "failed",
                    RunStatus.Cancelled => "cancelled",
                    _ => null
                };
                if (terminal is null) continue;
                var outcome = new TinaChatRunOutcome(terminal, state.Summary, state.TerminalErrorCategory);
                if (await results.RecordResultAsync(execution.Id, outcome, ct).ConfigureAwait(false) == TinaChatExecutionResultOutcome.Posted) posted++;
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                _logger.TryLogWarning(ex, "Could not report the outcome of TinaChat execution {ExecutionId}.", execution.Id);
            }
        }
        return posted;
    }

    private sealed class CompositeDisposable : IDisposable
    {
        private readonly List<IDisposable> _items = [];

        public void Add(IDisposable item) => _items.Add(item);

        public void Dispose()
        {
            foreach (var item in _items)
            {
                try { item.Dispose(); } catch { }
            }
            _items.Clear();
        }
    }
}
