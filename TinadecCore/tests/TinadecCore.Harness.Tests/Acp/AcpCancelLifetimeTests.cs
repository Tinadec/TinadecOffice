using System.Text;
using TinadecCore.Models.Harness.Acp;

namespace TinadecCore.Harness.Tests.Acp;

public sealed class AcpCancelLifetimeTests
{
    private static readonly TimeSpan Bound = TimeSpan.FromSeconds(4);

    [Fact]
    public async Task GraceIncludesABlockedCancellationWrite()
    {
        var (peer, agent) = AcpTestHarness.Create();
        await using var transport = new StalledCancelTransport(peer);
        var request = AcpSessionTestSupport.Request(AcpSessionTestSupport.ScratchRoot("cancel-write"));
        var options = AcpSessionTestSupport.FastOptions() with
        {
            TurnIdleTimeout = TimeSpan.FromSeconds(30), PromptHardCeiling = TimeSpan.FromSeconds(60)
        };
        await using var session = new AcpSession(request, options, _ => transport, new RefusingAcpInteractionRouter("test"));
        await session.OpenAsync(default);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        agent.OnPrompt = async (_, _) => { await release.Task; return new { stopReason = "cancelled" }; };
        try
        {
            var prompt = session.PromptAsync("hi", new RecordingAcpTurnObserver(), default);
            await AcpSessionTestSupport.WaitAsync(() => agent.Prompts == 1);
            var cancel = session.CancelTurnAsync(default);
            await transport.Writer.Entered.Task.WaitAsync(Bound);
            var result = await prompt.WaitAsync(Bound);
            await cancel.WaitAsync(Bound);
            Assert.Equal(AcpTurnCompletion.Cancelled, result.Completion);
            Assert.True(peer.WasKilled);
            Assert.IsType<AcpTurnCancelledStuckException>(session.Fault);
        }
        finally
        {
            transport.Writer.Release.TrySetResult();
            release.TrySetResult();
        }
    }

    [Fact]
    public async Task CancelledTurnCannotKillThePromptThatImmediatelyFollowsIt()
    {
        var pool = new FakeAcpGenerationPool();
        var options = AcpSessionTestSupport.FastOptions() with
        {
            CancelGrace = TimeSpan.FromMilliseconds(180), TurnIdleTimeout = TimeSpan.FromSeconds(10)
        };
        await using var session = AcpSessionTestSupport.Session(
            AcpSessionTestSupport.Request(AcpSessionTestSupport.ScratchRoot("cancel-next")), pool, options);
        await session.OpenAsync(default);
        var peer = pool.Latest;
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        peer.OnPrompt = async (_, _) => { await release.Task; return new { stopReason = "cancelled" }; };
        var first = session.PromptAsync("first", new RecordingAcpTurnObserver(), default);
        await AcpSessionTestSupport.WaitAsync(() => peer.Prompts == 1);
        await session.CancelTurnAsync(default);
        await session.CancelTurnAsync(default);
        release.TrySetResult();
        Assert.Equal(AcpTurnCompletion.Cancelled, (await first.WaitAsync(Bound)).Completion);
        peer.OnPrompt = async (self, _) =>
        {
            // The second prompt stays active past the first prompt's deadline.
            await Task.Delay(options.CancelGrace + TimeSpan.FromMilliseconds(120));
            await self.SendSessionUpdateAsync(new { sessionUpdate = "agent_message_chunk", content = new { type = "text", text = "next" } });
            return new { stopReason = "end_turn" };
        };
        var result = await session.PromptAsync("next", new RecordingAcpTurnObserver(), default).WaitAsync(Bound);
        Assert.Equal("next", result.Answer);
        Assert.Equal(1, peer.Cancels);
        Assert.False(pool.TransportAt(0).WasKilled);
        Assert.Null(session.Fault);
    }

    private sealed class StalledCancelTransport(PipeAcpTransport peer) : IAcpTransport
    {
        public StalledCancelStream Writer { get; } = new(peer.Stdin);
        public Stream Stdin => Writer;
        public Stream Stdout => peer.Stdout;
        public Task Exited => peer.Exited;
        public string Description => peer.Description;
        public void Kill() => peer.Kill();
        public ValueTask DisposeAsync() => peer.DisposeAsync();
    }

    private sealed class StalledCancelStream(Stream peer) : MemoryStream
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public override async ValueTask WriteAsync(ReadOnlyMemory<byte> bytes, CancellationToken cancellationToken = default)
        {
            if (Encoding.UTF8.GetString(bytes.Span).Contains("session/cancel", StringComparison.Ordinal))
            {
                Entered.TrySetResult();
                await Release.Task;
                return;
            }
            await peer.WriteAsync(bytes, cancellationToken);
        }
    }
}
