using System.Text;
using System.Text.Json;
using TinadecCore.Models.Harness.Acp;

namespace TinadecCore.Harness.Tests.Acp;

public sealed class AcpRequestLifetimeTests
{
    private static readonly TimeSpan Bound = TimeSpan.FromSeconds(3);
    private static readonly TimeSpan Long = TimeSpan.FromSeconds(30);

    [Fact]
    public async Task QueuedRequestExpiresBeforeTheWriterIsReleasedAndIsNeverSent()
    {
        await using var transport = new BlockedTransport();
        var rpc = new JsonRpcConnection(transport);
        var notification = rpc.NotifyAsync("keep", AcpWire.EmptyObject);
        await transport.Writer.Started.Task.WaitAsync(Bound);
        try
        {
            var expired = rpc.RequestAsync("expired", AcpWire.EmptyObject, TimeSpan.FromMilliseconds(80), default);
            await Assert.ThrowsAsync<AcpRequestTimeoutException>(() => expired.WaitAsync(Bound));
            Assert.Equal(0, rpc.PendingCount);
        }
        finally
        {
            transport.Writer.Release.TrySetResult();
            await notification.WaitAsync(Bound);
        }
        await rpc.NotifyAsync("after", AcpWire.EmptyObject).WaitAsync(Bound);
        Assert.Equal(["keep", "after"], transport.Methods());
        Assert.Null(rpc.Fault);
    }

    [Fact]
    public async Task TimeoutAlsoBoundsAnUncooperativeTransportWriteWithoutInterleavingFrames()
    {
        await using var transport = new BlockedTransport();
        var rpc = new JsonRpcConnection(transport);
        var request = rpc.RequestAsync("started", AcpWire.EmptyObject, TimeSpan.FromMilliseconds(150), default);
        await transport.Writer.Started.Task.WaitAsync(Bound);
        try
        {
            await Assert.ThrowsAsync<AcpRequestTimeoutException>(() => request.WaitAsync(Bound));
            Assert.Equal(0, rpc.PendingCount);
            var next = rpc.NotifyAsync("after", AcpWire.EmptyObject);
            Assert.False(next.IsCompleted);
            transport.Writer.Release.TrySetResult();
            await next.WaitAsync(Bound);
            Assert.Equal(["started", "after"], transport.Methods());
        }
        finally { transport.Writer.Release.TrySetResult(); }
    }

    [Fact]
    public async Task PeerExitReleasesWaitersEvenWhenTheOutputWriterIsBlocked()
    {
        await using var transport = new BlockedTransport();
        var rpc = new JsonRpcConnection(transport);
        var request = rpc.RequestAsync("started", AcpWire.EmptyObject, Long, default);
        await transport.Writer.Started.Task.WaitAsync(Bound);
        var queued = rpc.RequestAsync("queued", AcpWire.EmptyObject, Long, default);
        transport.Kill();
        try
        {
            await Assert.ThrowsAsync<AcpHarnessExitedException>(() => request.WaitAsync(Bound));
            await Assert.ThrowsAsync<AcpHarnessExitedException>(() => queued.WaitAsync(Bound));
            Assert.Equal(0, rpc.PendingCount);
        }
        finally { transport.Writer.Release.TrySetResult(); }
    }

    [Theory]
    [InlineData("2147483648")]
    [InlineData("1.5")]
    [InlineData("1e200")]
    public async Task OutOfRangeRemoteErrorCompletesTheRequestAndKeepsThePumpAlive(string code)
    {
        await using var transport = new PipeAcpTransport();
        var (rpc, pump) = AcpTestHarness.Connect(transport);
        var request = rpc.RequestAsync("first", AcpWire.EmptyObject, Long, default);
        await NdjsonFraming.WriteFrameAsync(transport.AgentOutput,
            $$"""{"id":1,"error":{"code":{{code}},"message":"invalid code"} }""");
        var error = await Assert.ThrowsAsync<AcpRemoteException>(() => request.WaitAsync(Bound));
        Assert.Equal(0, error.Code);
        Assert.Contains("invalid code", error.Message);
        var next = rpc.RequestAsync("second", AcpWire.EmptyObject, Long, default);
        await NdjsonFraming.WriteFrameAsync(transport.AgentOutput, """{"id":2,"result":42}""");
        Assert.Equal(42, (await next.WaitAsync(Bound)).GetInt32());
        transport.AgentOutput.CompleteWrites();
        await pump.WaitAsync(Bound);
        Assert.Equal(0, rpc.PendingCount);
    }

    [Fact]
    public async Task EofRejectsNewNestedRequestsButStillAllowsTheOriginalReply()
    {
        await using var transport = new PipeAcpTransport();
        var rpc = new JsonRpcConnection(transport, dispatchRequestsConcurrently: true);
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var failure = new TaskCompletionSource<Exception?>(TaskCreationOptions.RunContinuationsAsynchronously);
        rpc.OnInputClosed = () => closed.TrySetResult();
        rpc.OnRequest = async (_, _, ct) =>
        {
            await closed.Task.WaitAsync(Bound);
            failure.TrySetResult(await Record.ExceptionAsync(() =>
                rpc.RequestAsync("nested", AcpWire.EmptyObject, Long, ct)));
            return AcpWire.EmptyObject;
        };
        await NdjsonFraming.WriteFrameAsync(transport.AgentOutput, """{"method":"initialize","id":17}""");
        transport.AgentOutput.CompleteWrites();
        await rpc.PumpAsync(default).WaitAsync(Bound);
        Assert.IsType<AcpHarnessExitedException>(await failure.Task.WaitAsync(Bound));
        transport.AgentInput.CompleteWrites();
        var replies = new List<JsonElement>();
        await foreach (var line in NdjsonFraming.ReadFramesAsync(transport.AgentInput))
            replies.Add(JsonSerializer.Deserialize<JsonElement>(line));
        var reply = Assert.Single(replies);
        Assert.Equal(17, reply.GetProperty("id").GetInt32());
        Assert.True(reply.TryGetProperty("result", out _));
    }

    [Fact]
    public async Task InvalidDeadlineDoesNotLeakACorrelationEntry()
    {
        await using var transport = new PipeAcpTransport();
        var rpc = new JsonRpcConnection(transport);
        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() =>
            rpc.RequestAsync("invalid", AcpWire.EmptyObject, TimeSpan.FromSeconds(-2), default));
        Assert.Equal(0, rpc.PendingCount);
    }

    [Fact]
    public async Task FinalUnterminatedResponseWinsOverEof()
    {
        await using var transport = new PipeAcpTransport();
        var rpc = new JsonRpcConnection(transport);
        var submitted = rpc.RequestAsync("last", AcpWire.EmptyObject, Long, default);
        await transport.AgentOutput.WriteAsync("""{"id":1,"result":17}"""u8.ToArray());
        transport.AgentOutput.CompleteWrites();
        await rpc.PumpAsync(default).WaitAsync(Bound);
        Assert.Equal(17, (await submitted.WaitAsync(Bound)).GetInt32());
    }

    [Fact]
    public async Task BufferedRepliesSurviveExitBeforeTheReaderRuns()
    {
        await using var transport = new PipeAcpTransport();
        var rpc = new JsonRpcConnection(transport);
        var result = rpc.RequestAsync("last", AcpWire.EmptyObject, Long, default);
        var failed = rpc.RequestAsync("bad", AcpWire.EmptyObject, Long, default);
        var missing = rpc.RequestAsync("missing", AcpWire.EmptyObject, Long, default);
        using var limit = new CancellationTokenSource(Bound);
        await using var input = NdjsonFraming.ReadFramesAsync(transport.AgentInput, limit.Token).GetAsyncEnumerator();
        for (var i = 0; i < 3; i++) Assert.True(await input.MoveNextAsync());
        await NdjsonFraming.WriteFrameAsync(transport.AgentOutput, """{"id":1,"result":17}""");
        await transport.AgentOutput.WriteAsync("""{"id":2,"error":{"code":-32602,"message":"bad parameter"}}"""u8.ToArray());

        // The process wait can finish while its final stdout is still buffered.
        transport.SimulatePeerExit();
        await AcpTestHarness.WaitForAsync(() => rpc.Fault is not null);
        await Assert.ThrowsAsync<AcpHarnessExitedException>(() =>
            rpc.RequestAsync("too late", AcpWire.EmptyObject, Long, default));
        await rpc.PumpAsync(default).WaitAsync(Bound);
        Assert.Equal(17, (await result.WaitAsync(Bound)).GetInt32());
        var error = await Assert.ThrowsAsync<AcpRemoteException>(() => failed.WaitAsync(Bound));
        Assert.Contains("bad parameter", error.Message, StringComparison.Ordinal);
        await Assert.ThrowsAsync<AcpHarnessExitedException>(() => missing.WaitAsync(Bound));
        Assert.Equal(0, rpc.PendingCount);
    }

    [Fact]
    public async Task CallerCancellationIsNotReportedAsTimeout()
    {
        await using var transport = new BlockedTransport();
        using var cts = new CancellationTokenSource();
        var rpc = new JsonRpcConnection(transport);
        var request = rpc.RequestAsync("started", AcpWire.EmptyObject, Long, cts.Token);
        await transport.Writer.Started.Task.WaitAsync(Bound);
        cts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => request.WaitAsync(Bound));
        Assert.Equal(0, rpc.PendingCount);
        Assert.Null(rpc.Fault);
    }

    [Fact]
    public async Task InvalidErrorTextDoesNotOrphanThePendingRequest()
    {
        await using var transport = new PipeAcpTransport();
        var (rpc, pump) = AcpTestHarness.Connect(transport);
        var request = rpc.RequestAsync("bad-error", AcpWire.EmptyObject, Long, default);
        await NdjsonFraming.WriteFrameAsync(transport.AgentOutput,
            """{"id":1,"error":{"code":-32603,"message":"\ud800"}}""");
        var error = await Assert.ThrowsAsync<AcpRemoteException>(() => request.WaitAsync(Bound));
        Assert.Equal(-32603, error.Code);
        Assert.Equal(0, rpc.PendingCount);
        transport.AgentOutput.CompleteWrites();
        await pump.WaitAsync(Bound);
    }

    private sealed class BlockedTransport : IAcpTransport
    {
        private readonly TaskCompletionSource _exit = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public DelayedStream Writer { get; } = new();
        public Stream Stdin => Writer;
        public Stream Stdout => Stream.Null;
        public Task Exited => _exit.Task;
        public void Kill() => _exit.TrySetResult();
        public string Description => "blocked writer";
        public string[] Methods() => Encoding.UTF8.GetString(Writer.ToArray()).Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(line => JsonSerializer.Deserialize<JsonElement>(line).GetProperty("method").GetString()!).ToArray();
        public ValueTask DisposeAsync()
        {
            Kill();
            Writer.Release.TrySetResult();
            return ValueTask.CompletedTask;
        }
    }

    private sealed class DelayedStream : MemoryStream
    {
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public override async ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
        {
            Started.TrySetResult();
            await Release.Task;
            // This transport cannot cancel an already-issued write.
            await base.WriteAsync(buffer, CancellationToken.None);
        }
    }
}
