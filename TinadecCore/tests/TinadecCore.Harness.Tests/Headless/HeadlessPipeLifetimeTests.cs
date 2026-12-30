using TinadecCore.Harness.Tests.Acp;
using TinadecCore.Models.Harness.Headless;

namespace TinadecCore.Harness.Tests.Headless;

public sealed class HeadlessPipeLifetimeTests
{
    private const string KeepOutputOpen = """
        const child = require('node:child_process').spawn(process.execPath,
          ['-e', 'setTimeout(() => {}, 6500)'],
          {stdio: ['ignore', 'inherit', 'inherit']});
        child.unref();
        process.stderr.write("last diagnostic");
        """ + "\n";

    private static Task<HarnessTurnOutcome> RunAsync(string script, IHeadlessEnvelope envelope,
        string? input = null, Action<string>? publish = null, CancellationToken cancellationToken = default)
        => new ProcessHeadlessHarnessRunner().RunAsync(
            new HarnessTurnRequest(RequiresNodeFactAttribute.FindNode()!, ["-e", script],
                Path.GetTempPath(), null, input),
            envelope, publish, cancellationToken);

    [RequiresNodeFact]
    public async Task ExitedParentFlushesItsLastUnterminatedFrameDespiteInheritedOutput()
    {
        var envelope = new ClaudeFamilyEnvelope();
        var outcome = await RunAsync(KeepOutputOpen + """
            process.stdout.write(JSON.stringify({type: 'result', result: '最后一帧'}));
            """, envelope).WaitAsync(TimeSpan.FromSeconds(4));
        Assert.Equal(0, outcome.ExitCode);
        Assert.Equal("最后一帧", envelope.Answer);
        Assert.Equal("last diagnostic", outcome.Stderr);
    }

    [RequiresNodeFact]
    public async Task WholeDocumentAlsoFinishesWhenOnlyADescendantKeepsPipesOpen()
    {
        var envelope = new ZcodeDocumentEnvelope();
        var outcome = await RunAsync(KeepOutputOpen + """
            process.stdout.write(JSON.stringify({response: 'whole document'}, null, 2));
            """, envelope).WaitAsync(TimeSpan.FromSeconds(4));
        Assert.Equal(0, outcome.ExitCode);
        Assert.Equal("whole document", envelope.Answer);
        Assert.Equal("last diagnostic", outcome.Stderr);
    }

    [RequiresNodeFact]
    public async Task OutputFaultInterruptsBlockedInputWithTheOriginalFailure()
    {
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(6));
        var fault = new InvalidOperationException("receiver closed");
        var turn = RunAsync("""
            process.stdout.write(JSON.stringify({type:'final',text:'one'})+'\n');
            setTimeout(() => {}, 9000);
            """, new DshFinalEnvelope(), new string('x', 4 * 1024 * 1024), _ => throw fault, stop.Token);
        Assert.Same(fault, await Assert.ThrowsAsync<InvalidOperationException>(
            () => turn.WaitAsync(TimeSpan.FromSeconds(4))));
    }

    [RequiresNodeFact]
    public async Task ConcurrentInputAndBothOutputsDoNotBlockOrCorruptUtf8()
    {
        var envelope = new ClaudeFamilyEnvelope();
        var input = "测试🙂" + new string('x', 384 * 1024) + "最后";
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var outcome = await RunAsync("""
            process.stderr.write('z'.repeat(512 * 1024));
            let text = '';
            process.stdin.setEncoding('utf8');
            process.stdin.on('data', chunk => text += chunk);
            process.stdin.on('end', () => process.stdout.write(JSON.stringify({type:'result', result:text})));
            """, envelope, input, cancellationToken: stop.Token);
        Assert.Equal(0, outcome.ExitCode);
        Assert.Equal(input, envelope.Answer);
        Assert.Equal(new string('z', 4000), outcome.Stderr);
    }

    [RequiresNodeFact]
    public async Task CancellationKillsTheRunningChildAndDoesNotFlushATruncatedAnswer()
    {
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var started = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        var envelope = new ClaudeFamilyEnvelope();
        var turn = RunAsync("""
            process.stdout.write(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:String(process.pid)}]}})+'\n');
            process.stdout.write(JSON.stringify({type:'result', result:'unfinished'}));
            setTimeout(() => {}, 15000);
            """, envelope, publish: pid => started.TrySetResult(int.Parse(pid)), cancellationToken: stop.Token);
        using var child = System.Diagnostics.Process.GetProcessById(await started.Task.WaitAsync(TimeSpan.FromSeconds(5)));
        await stop.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => turn.WaitAsync(TimeSpan.FromSeconds(4)));
        Assert.True(child.HasExited);
        Assert.Null(envelope.Answer);
    }

    [Fact]
    public async Task CancellationBeforeStartDoesNotAttemptToLaunch()
    {
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            new ProcessHeadlessHarnessRunner().RunAsync(
                new HarnessTurnRequest("tinadec-missing-executable", [], Path.GetTempPath(), null, null),
                new DshFinalEnvelope(), null, new CancellationToken(true)));
    }
}
