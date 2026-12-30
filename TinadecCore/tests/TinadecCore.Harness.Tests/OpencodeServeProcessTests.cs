using System.Text;
using Microsoft.Extensions.Logging.Abstractions;
using TinadecCore.Harness.Tests.Acp;
using TinadecCore.Models.Harness;

namespace TinadecCore.Harness.Tests;

public sealed class OpencodeServeProcessTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("tinadec-serve-").FullName;

    private OpencodeServeConfig Child(string script, string name = "serve")
    {
        var path = Path.Combine(_root, name + ".cjs");
        File.WriteAllText(path, script);
        return new(RequiresNodeFactAttribute.FindNode()!, $"\"{path}\" {{port}}");
    }

    private OpencodeServeProcessManager Manager() =>
        new(NullLogger<OpencodeServeProcessManager>.Instance, TimeSpan.FromSeconds(5), _root);

    private string LogPath(OpencodeServeEndpoint endpoint) =>
        Path.Combine(_root,
            $"opencode-serve-{Environment.ProcessId}-{new Uri(endpoint.ServerUrl).Port}.log");

    private const string ServeScript = """
        require('node:fs').appendFileSync(__filename + '.pids', process.pid + '\n');
        require('node:http').createServer((req, res) => res.end(process.env.HOME))
          .listen(+process.argv[2], '127.0.0.1');
        """;
    private const string StallScript = """
        require('node:fs').writeFileSync(__filename + '.pids', String(process.pid));
        setInterval(() => {}, 60000);
        """;

    private async Task WaitForSpawnAsync(string name)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        while (!File.Exists(Path.Combine(_root, name + ".cjs.pids")))
            await Task.Delay(25, timeout.Token);
    }

    [RequiresNodeFact]
    public async Task StalledLaunchDoesNotHoldOtherProfilesAndConcurrentDuplicatesShareOneProcess()
    {
        await using var manager = Manager();
        using var stopping = new CancellationTokenSource();
        var stalled = manager.EnsureRunningAsync(Child(StallScript, "stall"), stopping.Token);
        try
        {
            await WaitForSpawnAsync("stall");
            var fast = Child(ServeScript);
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(8));
            var calls = Enumerable.Range(0, 8).Select(_ => manager.EnsureRunningAsync(fast, deadline.Token));
            var endpoints = await Task.WhenAll(calls);
            Assert.Single(endpoints.Distinct());
            Assert.Single(File.ReadAllLines(Path.Combine(_root, "serve.cjs.pids")));
        }
        finally
        {
            await stopping.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => stalled);
        }
    }

    [RequiresNodeFact]
    public async Task SameBinaryAndArgumentsDoNotMixDifferentHomeDirectories()
    {
        await using var manager = Manager();
        var first = Child(ServeScript) with { HomePath = Path.Combine(_root, "one") };
        var second = first with { HomePath = Path.Combine(_root, "two") };
        Directory.CreateDirectory(first.HomePath!);
        Directory.CreateDirectory(second.HomePath!);
        var one = await manager.EnsureRunningAsync(first);
        var two = await manager.EnsureRunningAsync(second);

        Assert.NotEqual(one, two);
        using var http = new HttpClient(new SocketsHttpHandler { UseProxy = false });
        Assert.Equal(first.HomePath, await http.GetStringAsync(one.ServerUrl));
        Assert.Equal(second.HomePath, await http.GetStringAsync(two.ServerUrl));
        Assert.Equal(one, await manager.EnsureRunningAsync(first));
    }

    [RequiresNodeFact]
    public async Task ShutdownCancelsInProgressLaunchAndRefusesNewWork()
    {
        var manager = Manager();
        using var stopping = new CancellationTokenSource();
        var config = Child(StallScript, "stall");
        var owner = manager.EnsureRunningAsync(config, stopping.Token);
        var waiter = manager.EnsureRunningAsync(config, stopping.Token);
        try
        {
            await WaitForSpawnAsync("stall");
            await manager.DisposeAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(6));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => owner);
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiter);
            await Assert.ThrowsAsync<ObjectDisposedException>(() => manager.EnsureRunningAsync(config));
        }
        finally
        {
            await stopping.CancelAsync();
            await manager.DisposeAsync();
        }
    }

    [RequiresNodeFact]
    public async Task CancelingAWaiterDoesNotStopTheOwnerAndCancelingTheOwnerAllowsRetry()
    {
        await using var manager = Manager();
        var config = Child("""
            const fs = require('node:fs');
            const first = !fs.existsSync(__filename + '.pids');
            fs.appendFileSync(__filename + '.pids', process.pid + '\n');
            if (first) setInterval(() => {}, 60000);
            else require('node:http').createServer((req, res) => res.end()).listen(+process.argv[2], '127.0.0.1');
            """);
        using var startup = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var owner = manager.EnsureRunningAsync(config, startup.Token);
        await WaitForSpawnAsync("serve");
        using var cancel = new CancellationTokenSource();
        var departing = manager.EnsureRunningAsync(config, cancel.Token);
        await cancel.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => departing);
        Assert.False(owner.IsCompleted);

        var remaining = manager.EnsureRunningAsync(config);
        await startup.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => owner);
        var retried = await remaining.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal(retried, await manager.EnsureRunningAsync(config));
        Assert.Equal(2, File.ReadAllLines(Path.Combine(_root, "serve.cjs.pids")).Length);
    }

    [RequiresNodeFact]
    public async Task BothPipesCanFloodBeforeReadinessWithoutLosingTheLogTail()
    {
        var config = Child("""
            const { once } = require('node:events');
            async function pump(pipe, tag) {
              for (let i = 0; i < 512; i++) {
                if (!pipe.write(tag + '-' + i + ':' + 'x'.repeat(2048) + '\n')) await once(pipe, 'drain');
              }
              await new Promise(resolve => pipe.write(tag + '-done\n', resolve));
            }
            Promise.all([pump(process.stdout, 'out'), pump(process.stderr, 'err')]).then(() => {
              require('node:http').createServer((req, res) => res.end()).listen(+process.argv[2], '127.0.0.1');
            });
            """);

        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        OpencodeServeEndpoint endpoint;
        await using (var manager = Manager())
            endpoint = await manager.EnsureRunningAsync(config, deadline.Token);

        var path = LogPath(endpoint);
        try
        {
            var lines = await File.ReadAllLinesAsync(path);
            foreach (var tag in new[] { "out", "err" })
            {
                var records = lines.Where(line => line.StartsWith(tag + "-", StringComparison.Ordinal)).ToArray();
                Assert.Equal(513, records.Length);
                Assert.Equal(tag + "-done", records[^1]);
                for (var i = 0; i < 512; i++)
                    Assert.Equal($"{tag}-{i}:" + new string('x', 2048), records[i]);
            }
        }
        finally { File.Delete(path); }
    }

    [Fact]
    public async Task BufferedOutputFlushesAtIdleInsteadOfOnEveryLine()
    {
        const int lines = 4096;
        var text = string.Concat(Enumerable.Repeat("message\n", lines));
        using var sink = new DiagnosticStream();
        using var output = new StringReader(text);
        using var error = new StringReader(text);
        await using var manager = Manager();

        await manager.DrainAsync(output, error, new StreamWriter(sink, Encoding.UTF8, 4096, leaveOpen: true), "memory");

        Assert.Equal(lines * 2, Encoding.UTF8.GetString(sink.ToArray()).Count(c => c == '\n'));
        Assert.InRange(sink.Flushes, 1, 4);
    }

    [Fact]
    public async Task LogWriteFailureStillDrainsBothPipesToEof()
    {
        var text = string.Concat(Enumerable.Repeat("line\n", 8192));
        using var output = new StringReader(text);
        using var error = new StringReader(text);
        using var sink = new DiagnosticStream(fail: true);
        await using var manager = Manager();

        await manager.DrainAsync(output, error, new StreamWriter(sink, Encoding.UTF8, 256, leaveOpen: true), "full");

        Assert.True(sink.Failed);
        Assert.Equal(-1, output.Peek());
        Assert.Equal(-1, error.Peek());
    }

    private sealed class DiagnosticStream(bool fail = false) : MemoryStream
    {
        public int Flushes { get; private set; }
        public bool Failed { get; private set; }

        public override Task FlushAsync(CancellationToken cancellationToken)
        {
            Flushes++;
            return base.FlushAsync(cancellationToken);
        }

        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
        {
            if (!fail) return base.WriteAsync(buffer, cancellationToken);
            Failed = true;
            return ValueTask.FromException(new IOException("Disk is full"));
        }
    }

    public void Dispose() => Directory.Delete(_root, recursive: true);
}
