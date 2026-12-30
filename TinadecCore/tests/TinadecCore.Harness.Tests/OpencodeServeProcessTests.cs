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

    private static OpencodeServeProcessManager Manager() =>
        new(NullLogger<OpencodeServeProcessManager>.Instance);

    private static string LogPath(OpencodeServeEndpoint endpoint) =>
        Path.Combine(Path.GetTempPath(), "tinadec-opencode-serve",
            $"opencode-serve-{Environment.ProcessId}-{new Uri(endpoint.ServerUrl).Port}.log");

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
