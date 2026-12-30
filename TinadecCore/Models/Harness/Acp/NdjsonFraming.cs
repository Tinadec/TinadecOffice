using System.Runtime.CompilerServices;
using System.Text;

namespace TinadecCore.Models.Harness.Acp;

/// <summary>
/// Line-delimited JSON framing: one frame per line, split on <c>\n</c> only.
/// <para>
/// Bytes are split before anything is decoded, because a multi-byte UTF-8 sequence can straddle two
/// reads and decoding a partial frame produces replacement characters where the payload used to be.
/// Splitting at the byte level and decoding only complete frames makes reassembly correct by
/// construction rather than by retry.
/// </para>
/// <para>
/// Exactly one trailing <c>\r</c> is stripped so a <c>\r\n</c> server is tolerated without treating a
/// lone <c>\r</c> inside a payload as a terminator. Whitespace-only frames are skipped, and a
/// non-empty remainder at end of stream is flushed: servers that close without a final newline still
/// get their last frame delivered instead of losing the turn's final chunk.
/// </para>
/// </summary>
internal static class NdjsonFraming
{
    /// <summary>
    /// BOM-free UTF-8. <see cref="Encoding.UTF8"/> emits an EF-BB-BF preamble on its first write,
    /// which corrupts the first byte of the first JSON frame — a bug this repo has already paid for
    /// once in <c>TinadecToolsProcessManager</c>.
    /// </summary>
    public static readonly Encoding WireEncoding = new UTF8Encoding(false);

    private const byte LineFeed = (byte)'\n';
    private const byte CarriageReturn = (byte)'\r';
    private const int ReadSize = 8192;

    public static async IAsyncEnumerable<string> ReadFramesAsync(
        Stream input,
        [EnumeratorCancellation] CancellationToken cancellationToken = default,
        CancellationToken readToken = default)
    {
        await foreach (var frame in ReadUtf8FramesAsync(input, cancellationToken, readToken).ConfigureAwait(false))
            yield return WireEncoding.GetString(frame.Span);
    }

    /// <summary>
    /// Borrows a frame until the reader advances. Most frames are slices of the read buffer.
    /// Only a frame spanning multiple reads needs a separate assembly buffer.
    /// </summary>
    public static async IAsyncEnumerable<ReadOnlyMemory<byte>> ReadUtf8FramesAsync(
        Stream input,
        [EnumeratorCancellation] CancellationToken cancellationToken = default,
        CancellationToken readToken = default)
    {
        var buffer = new byte[ReadSize];
        var partial = Array.Empty<byte>();
        var length = 0;

        while (true)
        {
            int read;
            try
            {
                read = await input.ReadAsync(buffer.AsMemory(), readToken.CanBeCanceled ? readToken : cancellationToken)
                    .ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (readToken.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
            {
                // A headless process exited but a descendant retained its stdout.
                // Flush the last frame exactly as if its pipe had closed.
                read = 0;
            }
            if (read <= 0)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var tail = TrimFrame(partial.AsMemory(0, length));
                if (!tail.IsEmpty) yield return tail;
                yield break;
            }

            var start = 0;
            while (start < read)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var offset = buffer.AsSpan(start, read - start).IndexOf(LineFeed);
                if (offset < 0)
                {
                    Append(ref partial, ref length, buffer.AsSpan(start, read - start));
                    break;
                }

                var frame = buffer.AsMemory(start, offset);
                start += offset + 1;
                if (length > 0)
                {
                    Append(ref partial, ref length, frame.Span);
                    frame = partial.AsMemory(0, length);
                    length = 0;
                }

                var line = TrimFrame(frame);
                if (!line.IsEmpty) yield return line;
            }
        }
    }

    private static ReadOnlyMemory<byte> TrimFrame(ReadOnlyMemory<byte> frame)
    {
        if (!frame.IsEmpty && frame.Span[^1] == CarriageReturn) frame = frame[..^1];
        // Common case: JSON starts with an ASCII token. Keep the exact whitespace
        // in non-empty frames and preserve the text reader's Unicode blank check.
        foreach (var value in frame.Span)
        {
            if (value is (byte)' ' or >= 9 and <= 13) continue;
            if (value >= 128 && string.IsNullOrWhiteSpace(WireEncoding.GetString(frame.Span))) return default;
            return frame;
        }
        return default;
    }

    /// <summary>Writes one frame and flushes it. JSON-RPC over stdio is latency-sensitive; a buffered write would stall the peer's read loop.</summary>
    public static async ValueTask WriteFrameAsync(Stream output, string frame, CancellationToken cancellationToken = default)
    {
        // Write the delimiter with the payload. Cancellation between two writes
        // would concatenate the next frame with an unterminated JSON document.
        var bytes = new byte[checked(WireEncoding.GetByteCount(frame) + 1)];
        WireEncoding.GetBytes(frame, bytes);
        bytes[^1] = LineFeed;
        await output.WriteAsync(bytes, cancellationToken).ConfigureAwait(false);
        await output.FlushAsync(cancellationToken).ConfigureAwait(false);
    }

    private static void Append(ref byte[] frame, ref int length, ReadOnlySpan<byte> addition)
    {
        if (addition.IsEmpty) return;
        if (frame.Length < length + addition.Length) Array.Resize(ref frame, Math.Max(frame.Length * 2, length + addition.Length));
        addition.CopyTo(frame.AsSpan(length));
        length += addition.Length;
    }
}
