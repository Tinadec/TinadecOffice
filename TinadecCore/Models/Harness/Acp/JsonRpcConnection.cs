using System.Collections.Concurrent;
using System.Text.Json;
using System.Threading.Channels;
using Microsoft.Extensions.Logging;

namespace TinadecCore.Models.Harness.Acp;

/// <summary>
/// JSON-RPC 2.0 correlation over an ACP transport: outgoing requests get sequential integer ids,
/// incoming frames are dispatched, and an agent that asks the client something is answered under the
/// id it used.
/// <para>
/// Frame classification order is not stylistic. A frame with <c>method</c> AND <c>id</c> is an
/// agent→client request; a frame with an <c>id</c> that matches a pending entry is a response;
/// anything else is a notification. Testing <c>id</c> first would make
/// <c>session/request_permission</c> look like a response to a request nobody sent, and the
/// permission the agent is waiting on would be dropped silently — the session then hangs until its
/// idle timeout fires, with no trace pointing at the cause.
/// </para>
/// <para>
/// Nothing here inspects the <c>jsonrpc</c> field. Frames that omit it (some vendor protocols do)
/// classify the same way, so no per-dialect switch is needed.
/// </para>
/// </summary>
internal sealed class JsonRpcConnection
{
    public const int MethodNotFoundError = -32601;
    public const int InvalidParamsError = -32602;
    public const int InternalError = -32603;

    private readonly IAcpTransport _transport;
    private readonly SemaphoreSlim _writeGate = new(1, 1);
    private readonly ConcurrentDictionary<long, PendingRequest> _pending = new();
    private readonly ConcurrentDictionary<long, Task> _inFlightRequests = new();
    private readonly Action<string>? _onDiagnostic;
    private readonly ILogger? _logger;
    private readonly bool _dispatchRequestsConcurrently;
    private long _nextId;
    private long _nextInFlightKey;
    // EOF ends outgoing calls immediately. Server replies already in progress can
    // still drain before the write side of the connection is closed.
    private readonly CancellationTokenSource _requestsClosed = new();
    private Exception? _requestFault;
    private Exception? _fault;

    /// <summary>
    /// Handler for agent→client (or client→server) requests. Returning a value sends it as the result; throwing
    /// <see cref="AcpMethodNotFoundException"/> sends a -32601 error, <see cref="AcpInvalidParamsException"/>
    /// sends a -32602 error, and <see cref="AcpRpcErrorException"/> sends its explicit JSON-RPC error code.
    /// </summary>
    public Func<string, JsonElement, CancellationToken, Task<JsonElement>>? OnRequest { get; set; }

    /// <summary>Handler for <c>session/update</c> and every other notification. Exceptions are logged, never allowed to end the read loop.</summary>
    public Action<JsonElement>? OnNotification { get; set; }

    /// <summary>Handler for notifications carrying both method name and parameters (e.g. <c>session/cancel</c>).</summary>
    public Action<string, JsonElement>? OnMethodNotification { get; set; }

    /// <summary>Invoked when the peer closes its output stream (EOF) before draining any in-flight request handlers.</summary>
    public Action? OnInputClosed { get; set; }

    /// <summary>The error every pending request turned into, once the peer went away. Null while the peer is live.</summary>
    public Exception? Fault => Volatile.Read(ref _fault);

    public int PendingCount => _pending.Count;

    public Task Exited => _transport.Exited;

    public JsonRpcConnection(
        IAcpTransport transport,
        Action<string>? onDiagnostic = null,
        ILogger? logger = null,
        bool dispatchRequestsConcurrently = false)
    {
        _transport = transport;
        _onDiagnostic = onDiagnostic;
        _logger = logger;
        _dispatchRequestsConcurrently = dispatchRequestsConcurrently;

        // A child that dies while its stdout handle stays inherited by a grandchild never produces
        // EOF, so end-of-stream alone cannot be the liveness signal.
        _ = _transport.Exited.ContinueWith(
            _ => BeginOutputDrain(new AcpHarnessExitedException(_transport.Description)),
            CancellationToken.None,
            TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);
    }

    /// <summary>
    /// Sends a request and awaits its response. The timeout fails the request and forgets the
    /// correlation entry; whether a timed-out session is still worth talking to is a decision for the
    /// caller, which is why it is not made here.
    /// </summary>
    public async Task<JsonElement> RequestAsync(string method, JsonElement @params, TimeSpan timeout, CancellationToken cancellationToken)
    {
        if (Volatile.Read(ref _requestFault) is { } fault) throw fault;
        cancellationToken.ThrowIfCancellationRequested();
        // Validate the timeout before publishing the correlation entry.
        using var timeoutSource = new CancellationTokenSource(timeout);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken, timeoutSource.Token, _requestsClosed.Token);
        var id = Interlocked.Increment(ref _nextId);
        var pending = new PendingRequest(method, new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously));
        _pending[id] = pending;

        try
        {
            // A peer can stop reading stdin. Include gate acquisition and transport
            // I/O in the deadline. An uninterruptible write keeps the gate until
            // it finishes, even when the caller has stopped waiting for it.
            var write = WriteAsync(new AcpEnvelope("2.0", id, method, @params, null, null), linked.Token);
            await write.WaitAsync(linked.Token).ConfigureAwait(false);
            return await pending.Completion.Task.WaitAsync(linked.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (_requestsClosed.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
        {
            // A final response may be the last line before EOF. Its completion
            // can be queued for dispatch when the reader closes the input.
            if (pending.Completion.Task.IsCompleted)
                return await pending.Completion.Task.ConfigureAwait(false);
            throw Volatile.Read(ref _requestFault)!;
        }
        catch (OperationCanceledException) when (timeoutSource.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
        {
            throw new AcpRequestTimeoutException(method, timeout, _transport.Description);
        }
        finally
        {
            _pending.TryRemove(id, out _);
        }
    }

    /// <summary>
    /// Sends a notification: a frame with a method and <em>no</em> <c>id</c> key, and no response is
    /// awaited. <c>session/cancel</c> must go out this way — sending it as a request makes the agent
    /// wait for an answer to its own cancellation while the in-flight <c>session/prompt</c> is the
    /// thing that would have carried it. Awaiting the write (not a reply) keeps frame ordering: the
    /// cancel cannot overtake a notification queued ahead of it.
    /// </summary>
    public async Task NotifyAsync(string method, JsonElement @params, CancellationToken cancellationToken = default)
    {
        if (Fault is { } fault) throw fault;
        await WriteAsync(new AcpEnvelope("2.0", null, method, @params, null, null), cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Reads frames until the peer closes its output. Terminates on EOF or a stream error.</summary>
    public async Task PumpAsync(CancellationToken cancellationToken)
    {
        try
        {
            await foreach (var frame in NdjsonFraming.ReadUtf8FramesAsync(_transport.Stdout, cancellationToken))
            {
                await DispatchAsync(frame, cancellationToken).ConfigureAwait(false);
            }

            // Fail outgoing requests waiting on a peer that already closed its output, notify the
            // server so active turns can cancel, and drain in-flight request handlers BEFORE setting
            // the connection-wide fault so fast piped requests still flush their replies cleanly.
            CloseRequests(new AcpHarnessExitedException(_transport.Description));
            InvokeInputClosed();
            await DrainInFlightRequestsAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            FailAllPending(new AcpHarnessExitedException(_transport.Description));
            await DrainInFlightRequestsAsync(CancellationToken.None).ConfigureAwait(false);
            throw;
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or NotSupportedException)
        {
            CloseRequests(new AcpHarnessExitedException(_transport.Description, ex.Message));
            InvokeInputClosed();
            await DrainInFlightRequestsAsync(CancellationToken.None).ConfigureAwait(false);
        }
        finally
        {
            // Unexpected dispatch failures also terminate the only response reader.
            FailAllPending(Volatile.Read(ref _requestFault) ?? new AcpHarnessExitedException(_transport.Description));
        }
    }

    private async Task DispatchAsync(ReadOnlyMemory<byte> line, CancellationToken cancellationToken)
    {
        JsonDocument document;
        try
        {
            // The framing buffer is borrowed until the next MoveNext. Everything
            // passed beyond this dispatch owns its data, including queued requests.
            // Preserve replacement characters on malformed peer output.
            document = System.Text.Unicode.Utf8.IsValid(line.Span)
                ? JsonDocument.Parse(line)
                : JsonDocument.Parse(NdjsonFraming.WireEncoding.GetString(line.Span));
        }
        catch (JsonException)
        {
            // A harness that prints a npm warning banner before its first JSON frame must not lose
            // its session for it. Anything unparseable is a diagnostic, not a fault.
            _onDiagnostic?.Invoke(NdjsonFraming.WireEncoding.GetString(line.Span));
            return;
        }

        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                _onDiagnostic?.Invoke(NdjsonFraming.WireEncoding.GetString(line.Span));
                return;
            }

            if (!TryReadHeader(root, out var method, out var id))
            {
                _onDiagnostic?.Invoke("Ignored malformed ACP method or id.");
                return;
            }

            // 1. method AND id: the peer is asking us something and needs an answer.
            if (method is not null && id is { } requestId)
            {
                var @params = root.TryGetProperty("params", out var parameters) ? parameters.Clone() : AcpWire.EmptyObject;
                if (_dispatchRequestsConcurrently)
                {
                    var key = Interlocked.Increment(ref _nextInFlightKey);
                    var task = RunInFlightRequestAsync(key, method, requestId, @params, cancellationToken);
                    if (!task.IsCompleted)
                    {
                        _inFlightRequests[key] = task;
                        _ = task.ContinueWith(
                            static (completed, state) =>
                            {
                                var (self, inFlightKey) = ((JsonRpcConnection, long))state!;
                                self._inFlightRequests.TryRemove(inFlightKey, out _);
                            },
                            (this, key),
                            CancellationToken.None,
                            TaskContinuationOptions.ExecuteSynchronously,
                            TaskScheduler.Default);
                    }
                    return;
                }

                await HandleIncomingRequestAsync(method, requestId, @params, cancellationToken).ConfigureAwait(false);
                return;
            }

            // 2. method only: a notification, e.g. session/update or session/cancel.
            if (method is not null)
            {
                DeliverNotification(method, root);
                return;
            }

            // 3. id only: a response to one of our requests.
            if (id is { } responseId)
            {
                DeliverResponse(root, responseId);
                return;
            }

            _onDiagnostic?.Invoke(NdjsonFraming.WireEncoding.GetString(line.Span));
        }
    }

    private async Task RunInFlightRequestAsync(
        long key,
        string method,
        long id,
        JsonElement @params,
        CancellationToken cancellationToken)
    {
        try
        {
            await Task.Yield();
            await HandleIncomingRequestAsync(method, id, @params, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            _inFlightRequests.TryRemove(key, out _);
        }
    }

    private async Task DrainInFlightRequestsAsync(CancellationToken cancellationToken)
    {
        while (true)
        {
            var active = _inFlightRequests.Values.Where(t => !t.IsCompleted).ToArray();
            if (active.Length == 0) return;
            await Task.WhenAll(active).WaitAsync(cancellationToken).ConfigureAwait(false);
        }
    }

    private void InvokeInputClosed()
    {
        try
        {
            OnInputClosed?.Invoke();
        }
        catch (Exception ex)
        {
            _logger?.LogWarning(ex, "ACP input-closed callback failed.");
        }
    }

    private async Task HandleIncomingRequestAsync(string method, long id, JsonElement @params, CancellationToken cancellationToken)
    {
        var handler = OnRequest;

        if (handler is null)
        {
            await ReplyAsync(id, result: null, error: new AcpRemoteError(MethodNotFoundError, $"No handler for ACP method '{method}'.")).ConfigureAwait(false);
            return;
        }

        try
        {
            var result = await handler(method, @params, cancellationToken).ConfigureAwait(false);
            await ReplyAsync(id, result, error: null).ConfigureAwait(false);
        }
        catch (AcpMethodNotFoundException ex)
        {
            _logger?.LogInformation("ACP peer requested unsupported method {Method}; answered -32601.", ex.Method);
            await ReplyAsync(id, result: null, error: new AcpRemoteError(MethodNotFoundError, ex.Message)).ConfigureAwait(false);
        }
        catch (AcpInvalidParamsException ex)
        {
            _logger?.LogInformation("ACP request {Method} had invalid parameters: {Detail}; answered -32602.", method, ex.Message);
            await ReplyAsync(id, result: null, error: new AcpRemoteError(InvalidParamsError, ex.Message)).ConfigureAwait(false);
        }
        catch (AcpRpcErrorException ex)
        {
            _logger?.LogInformation("ACP request {Method} answered with RPC error {Code}: {Detail}.", method, ex.Code, ex.Message);
            await ReplyAsync(id, result: null, error: new AcpRemoteError(ex.Code, ex.Message, ex.ErrorData)).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger?.LogWarning(ex, "ACP request handler for {Method} failed.", method);
            await ReplyAsync(id, result: null, error: new AcpRemoteError(InternalError, ex.Message)).ConfigureAwait(false);
        }
    }

    private void DeliverNotification(string method, JsonElement root)
    {
        if (OnNotification is null && OnMethodNotification is null) return;
        var hasParams = root.TryGetProperty("params", out var parameters);
        var cloned = hasParams ? parameters.Clone() : AcpWire.EmptyObject;

        if (OnNotification is { } handler && hasParams)
        {
            try
            {
                handler(cloned);
            }
            catch (Exception ex)
            {
                // A notification handler that throws must not end the read loop: the turn's remaining
                // chunks would stop arriving and the answer would look truncated rather than broken.
                _logger?.LogWarning(ex, "ACP notification handler failed for {Method}.", method);
            }
        }

        if (OnMethodNotification is { } methodHandler)
        {
            try
            {
                methodHandler(method, cloned);
            }
            catch (Exception ex)
            {
                _logger?.LogWarning(ex, "ACP method notification handler failed for {Method}.", method);
            }
        }
    }

    private void DeliverResponse(JsonElement root, long id)
    {
        if (!_pending.TryRemove(id, out var pending))
        {
            _onDiagnostic?.Invoke($"unmatched ACP response id {id}");
            return;
        }

        if (root.TryGetProperty("error", out var error) && error.ValueKind == JsonValueKind.Object)
        {
            var code = error.TryGetProperty("code", out var codeElement) && codeElement.ValueKind == JsonValueKind.Number
                && codeElement.TryGetInt32(out var parsed) ? parsed : 0;
            var message = "unknown error";
            if (error.TryGetProperty("message", out var messageElement) && messageElement.ValueKind == JsonValueKind.String)
            {
                // JsonDocument can contain an unpaired surrogate. Never strand an
                // already removed request or stop dispatching subsequent frames.
                try { message = messageElement.GetString() ?? message; }
                catch (InvalidOperationException) { }
            }
            pending.TrySetException(new AcpRemoteException(pending.Method, code, message));
            return;
        }

        var result = root.TryGetProperty("result", out var resultElement) ? resultElement.Clone() : AcpWire.EmptyObject;
        pending.TrySetResult(result);
    }

    private async Task ReplyAsync(long id, JsonElement? result, AcpRemoteError? error)
    {
        await WriteAsync(new AcpEnvelope("2.0", id, null, null, result, error), CancellationToken.None).ConfigureAwait(false);
    }

    private async Task WriteAsync(AcpEnvelope envelope, CancellationToken cancellationToken)
    {
        if (Fault is { } fault) throw fault;

        // Compact, so one frame is one line and a payload containing a newline cannot be mistaken
        // for a frame boundary.
        cancellationToken.ThrowIfCancellationRequested();
        await _writeGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (Fault is { } closed) throw closed;
            var line = JsonSerializer.Serialize(envelope, AcpWire.Options);
            cancellationToken.ThrowIfCancellationRequested();
            await NdjsonFraming.WriteFrameAsync(_transport.Stdin, line, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or NotSupportedException or ChannelClosedException)
        {
            // A broken stdin can also precede the last buffered stdout frame.
            var dead = new AcpHarnessExitedException(_transport.Description, ex.Message);
            BeginOutputDrain(dead);
            throw dead;
        }
        finally
        {
            _writeGate.Release();
        }
    }

    private void BeginOutputDrain(Exception fault)
    {
        // Stop writes now. The process wait and pipe reader are scheduled
        // independently, so an already written result can still be in stdout.
        // EOF settles unanswered calls immediately. One deadline per connection
        // bounds that drain even if a grandchild keeps the pipe open.
        Interlocked.CompareExchange(ref _fault, fault, null);
        if (Interlocked.CompareExchange(ref _requestFault, fault, null) is null)
            _requestsClosed.CancelAfter(TimeSpan.FromMilliseconds(250));
    }

    private void CloseRequests(Exception fault)
    {
        Interlocked.CompareExchange(ref _requestFault, fault, null);
        _requestsClosed.Cancel();
    }

    private void FailAllPending(Exception fault)
    {
        Interlocked.CompareExchange(ref _fault, fault, null);
        CloseRequests(fault);
    }

    private static bool TryReadHeader(JsonElement root, out string? method, out long? id)
    {
        method = null;
        id = null;
        // Invalid fields are not absent fields. In particular, dropping a bad
        // request id would turn the request into an unsolicited notification.
        if (root.TryGetProperty("id", out var idElement))
        {
            if (idElement.ValueKind != JsonValueKind.Number || !idElement.TryGetInt64(out var parsed)) return false;
            id = parsed;
        }
        if (!root.TryGetProperty("method", out var name)) return true;
        if (name.ValueKind != JsonValueKind.String) return false;
        try
        {
            method = name.ValueEquals("session/update"u8) ? "session/update" : name.GetString();
            return !string.IsNullOrEmpty(method);
        }
        catch (InvalidOperationException)
        {
            // A syntactically valid JSON string can still contain an unpaired
            // surrogate. Ignore this envelope and keep reading the peer.
            return false;
        }
    }

    private sealed record PendingRequest(string Method, TaskCompletionSource<JsonElement> Completion)
    {
        public void TrySetResult(JsonElement value) => Completion.TrySetResult(value);

        public void TrySetException(Exception exception) => Completion.TrySetException(exception);
    }
}

/// <summary>An agent→client or client→server method this build does not implement. Answered as -32601.</summary>
internal sealed class AcpMethodNotFoundException : InvalidOperationException
{
    public string Method { get; }

    public AcpMethodNotFoundException(string method) : base($"ACP method '{method}' is not implemented.")
        => Method = method;
}

/// <summary>Malformed or out-of-range ACP request parameters. Answered with JSON-RPC -32602 (Invalid params).</summary>
internal sealed class AcpInvalidParamsException : ArgumentException
{
    public AcpInvalidParamsException(string message) : base(message)
    {
    }
}

/// <summary>Explicit JSON-RPC error response surfaced from an ACP request handler.</summary>
internal sealed class AcpRpcErrorException : InvalidOperationException
{
    public int Code { get; }

    public JsonElement? ErrorData { get; }

    public AcpRpcErrorException(int code, string message, JsonElement? errorData = null) : base(message)
    {
        Code = code;
        ErrorData = errorData;
    }
}

/// <summary>The harness process went away while a request was outstanding. Callers use this to suppress retry loops.</summary>
internal sealed class AcpHarnessExitedException : InvalidOperationException
{
    public AcpHarnessExitedException(string description, string? detail = null)
        : base($"ACP harness exited ({description}){(detail is null ? "" : $": {detail}")}.")
    {
    }
}

/// <summary>An outstanding request was not answered within its bound.</summary>
internal sealed class AcpRequestTimeoutException : TimeoutException
{
    public string Method { get; }

    public AcpRequestTimeoutException(string method, TimeSpan timeout, string description)
        : base($"ACP request '{method}' timed out after {timeout.TotalSeconds}s ({description}).")
        => Method = method;
}

/// <summary>The agent answered a request with a JSON-RPC error object.</summary>
internal sealed class AcpRemoteException : InvalidOperationException
{
    public string Method { get; }

    public int Code { get; }

    public AcpRemoteException(string method, int code, string message)
        : base($"ACP request '{method}' failed: agent returned error {code}: {message}")
    {
        Method = method;
        Code = code;
    }
}
