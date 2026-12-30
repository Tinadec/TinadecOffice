using System.Net;

using Microsoft.Extensions.AI;

using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;
using TinadecCore.DmaEA;

namespace TinadecCore.Harness.Tests;

/// <summary>
/// The engine's failure reporter surfaces the message for InvalidOperationException
/// and replaces every other exception type with "Unexpected runtime failure." That
/// masking is how a plain provider 429 reached the user as an unactionable string
/// while the model invocation row next to it already said "rate limit was reached".
/// These tests pin the contract that must hold for the durable run to carry the real
/// cause: the exhausted-candidate exception IS an InvalidOperationException, and its
/// message is the classifier's curated text.
/// </summary>
public sealed class ModelInvocationFailureTests
{
    [Fact]
    public async Task StreamingRetryKeepsEachAttemptSeparate_AndDoesNotCommitFailedText()
    {
        var frames = new List<ModelOutputFrame>();
        var (factory, resolver) = FactoryWithClient([Resolution(true)], new PartialFailureClient(),
            (frame, _) => { frames.Add(frame); return Task.CompletedTask; });
        var response = await CallAsync(factory);
        Assert.Equal("Answer", response.Text);
        Assert.Equal(2, frames.Where(frame => frame.Kind == "started").Select(frame => frame.ResponseId).Distinct().Count());
        Assert.Single(frames, frame => frame.Kind == "failed");
        Assert.Single(frames, frame => frame.Kind == "completed");
        Assert.DoesNotContain(frames, frame => (frame.Delta ?? "").Contains("provider-secret"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SuccessfulModelIsNeverReinvokedWhenRecordingFails(bool stream)
    {
        var calls = 0;
        var provider = new SequenceClient(() => new ChatResponse(new ChatMessage(ChatRole.Assistant, $"value-{++calls}")));
        var (factory, resolver) = FactoryWithClient([Resolution(true), Resolution(true, "fallback")], provider);
        resolver.FailFirstSuccessWrite = true;
        var client = await factory.CreateAsync(await factory.ResolveChatAsync("chat"));

        var error = await Record.ExceptionAsync(async () =>
        {
            ChatMessage[] messages = [new ChatMessage(ChatRole.User, "hi")];
            if (stream) await client.GetStreamingResponseAsync(messages).ToChatResponseAsync();
            else await client.GetResponseAsync(messages);
        });

        Assert.Equal(1, calls);
        Assert.Equal(1, resolver.Started);
        Assert.Empty(resolver.CompletedCategories);
        Assert.Equal(1, provider.Disposals);
        Assert.IsType<InvalidOperationException>(error);
        Assert.DoesNotContain("storage-detail", error.Message);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task EveryCreatedProviderIsReleasedOnCancellation(bool stream)
    {
        var provider = new SequenceClient(() => throw new OperationCanceledException());
        var (factory, resolver) = FactoryWithClient([Resolution(true), Resolution(true, "unused")], provider);
        var client = await factory.CreateAsync(await factory.ResolveChatAsync("chat"));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
        {
            ChatMessage[] messages = [new ChatMessage(ChatRole.User, "hi")];
            if (stream) await client.GetStreamingResponseAsync(messages).ToChatResponseAsync();
            else await client.GetResponseAsync(messages);
        });
        Assert.Equal(1, resolver.Started);
        Assert.Equal(1, provider.Disposals);
    }

    [Theory]
    [InlineData(true, "")]
    [InlineData(false, "Answer")]
    public async Task InterruptedAnswerExcludesTextFromFailedAttempts(bool duringBackoff, string expected)
    {
        var run = Guid.NewGuid();
        var interrupts = new RunInterruptRegistry();
        var (factory, _) = FactoryWithClient([Resolution(true)], new PartialFailureClient(), (frame, _) =>
        {
            if (duringBackoff ? frame.Kind == "failed" : frame.Delta == "Answer")
                interrupts.Request(run, new RunInterruptRequest(Guid.NewGuid(), "steer", DateTimeOffset.UtcNow));
            return Task.CompletedTask;
        }, interrupts, run);

        var stop = await Assert.ThrowsAsync<RunInterruptedException>(() => CallAsync(factory));
        Assert.Equal(expected, stop.PartialText);
        Assert.Equal(expected.Length, stop.PartialCharacters);
    }

    [Fact]
    public async Task InterruptedAnswerBoundsOnlyTheSavedExcerpt()
    {
        var run = Guid.NewGuid();
        var interrupts = new RunInterruptRegistry();
        var prefix = new string('a', 1999);
        var answer = "   " + prefix + "🙂" + new string('b', 256 * 1024);
        var (factory, _) = FactoryWithClient([Resolution(true)],
            Client(() => new ChatResponse(new ChatMessage(ChatRole.Assistant, answer))), (frame, _) =>
            {
                if (frame.Kind == "delta")
                    interrupts.Request(run, new RunInterruptRequest(Guid.NewGuid(), "steer", DateTimeOffset.UtcNow));
                return Task.CompletedTask;
            }, interrupts, run);
        var stop = await Assert.ThrowsAsync<RunInterruptedException>(() => CallAsync(factory));
        Assert.Equal(prefix + "…", stop.PartialText);
        Assert.Equal(answer.Length, stop.PartialCharacters);
    }

    [Fact]
    public async Task BufferedStreamingRetryKeepsOnlyTheSuccessfulOutputAndUsage()
    {
        var (factory, resolver) = FactoryWithClient(
            [Resolution(true), Resolution(true, "unused")], new PartialFailureClient());
        var route = await factory.ResolveChatAsync("chat");
        var client = await factory.CreateAsync(route);
        var response = await client.GetStreamingResponseAsync([new ChatMessage(ChatRole.User, "hi")]).ToChatResponseAsync();

        Assert.Equal("Answer", response.Text);
        Assert.Equal(2, resolver.Started);
        Assert.Single(resolver.CompletedCategories);
        Assert.Equal(7, Assert.Single(resolver.Usage).TotalTokens);
    }

    private sealed class PartialFailureClient : IChatClient
    {
        private int _attempts;
        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null,
            CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(IEnumerable<ChatMessage> messages,
            ChatOptions? options = null, [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            await Task.Yield();
            if (++_attempts == 1)
            {
                yield return new ChatResponseUpdate(ChatRole.Assistant, "failed partial");
                yield return new ChatResponseUpdate(ChatRole.Assistant, [new UsageContent(new UsageDetails { TotalTokenCount = 10 })]);
                throw new IOException("provider-secret");
            }
            yield return new ChatResponseUpdate(ChatRole.Assistant, "Answer");
            foreach (var count in new[] { 3, 4 })
                yield return new ChatResponseUpdate(ChatRole.Assistant, [new UsageContent(new UsageDetails { TotalTokenCount = count })]);
        }
        public object? GetService(Type serviceType, object? serviceKey = null) => null;
        public void Dispose() { }
    }
    [Fact]
    public async Task RateLimitedCall_SurfacesClassifierMessage_NotAnOpaqueOne()
    {
        // The exact shape recorded in production: the chat route had ONE candidate, the
        // provider answered 429, the run died four seconds after admission.
        var (factory, resolver) = FactoryWithClient(
            [Resolution(available: true)],
            Client(() => throw new HttpRequestException(
                "Too Many Requests", inner: null, statusCode: HttpStatusCode.TooManyRequests)));

        var ex = await Assert.ThrowsAsync<ModelInvocationExhaustedException>(
            () => CallAsync(factory));

        // InvalidOperationException is the family the engine's reporter trusts, so the
        // curated text reaches the run summary and the user instead of being masked.
        Assert.IsAssignableFrom<InvalidOperationException>(ex);
        Assert.Equal("The model provider rate limit was reached.", ex.Message);
        Assert.Equal("rate_limited", ex.Category);
        // And the diagnosis is the same one already written to model_invocations — the
        // user must never learn less than the record does. Three attempts: the bounded
        // same-candidate retry ran before the chain was declared exhausted.
        Assert.Equal(3, resolver.CompletedCategories.Count);
        Assert.All(resolver.CompletedCategories, category => Assert.Equal("rate_limited", category));
        // The original provider exception is preserved for diagnostics.
        Assert.IsType<HttpRequestException>(ex.InnerException);
    }

    [Fact]
    public async Task ServerErrorCall_SurfacesClassifierMessage()
    {
        var (factory, _) = FactoryWithClient(
            [Resolution(available: true)],
            Client(() => throw new HttpRequestException(
                "Internal Server Error", inner: null, statusCode: HttpStatusCode.InternalServerError)));

        var ex = await Assert.ThrowsAsync<ModelInvocationExhaustedException>(() => CallAsync(factory));

        Assert.Equal("The model provider returned a server error.", ex.Message);
        Assert.Equal("provider_server_error", ex.Category);
    }

    [Fact]
    public async Task UnavailableCandidate_NamesTheReason()
    {
        // A route whose only candidate has no stored key: this must read as a
        // configuration problem, not as an engine fault.
        var (factory, _) = FactoryWithClient(
            [new ChatResolution { IsAvailable = false, Error = "Provider API key is not stored." }],
            Client(() => throw new InvalidOperationException("never reached")));

        var ex = await Assert.ThrowsAsync<ModelInvocationExhaustedException>(() => CallAsync(factory));

        Assert.Equal("Provider API key is not stored.", ex.Message);
        Assert.Equal("candidate_unavailable", ex.Category);
    }

    [Fact]
    public async Task CancellationPropagatesUnwrapped()
    {
        // The stop path keys off OperationCanceledException. Re-typing it would turn a
        // user cancel into a run failure, so it must escape the wrapper untouched.
        var (factory, _) = FactoryWithClient(
            [Resolution(available: true)],
            Client(() => throw new OperationCanceledException("cancelled by user")));

        await Assert.ThrowsAsync<OperationCanceledException>(() => CallAsync(factory));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task StreamingStopsAfterFirstSuccessfulCandidate(bool primaryAvailable)
    {
        var calls = 0;
        var (factory, resolver) = FactoryWithClient(
            [Resolution(primaryAvailable), Resolution(true, "second"), Resolution(true, "third")],
            Client(() => new ChatResponse(new ChatMessage(ChatRole.Assistant, $"answer-{++calls}"))));
        var route = await factory.ResolveChatAsync("chat");
        var client = await factory.CreateAsync(route);
        var response = await client.GetStreamingResponseAsync([new ChatMessage(ChatRole.User, "hi")]).ToChatResponseAsync();

        Assert.Equal("answer-1", response.Text);
        Assert.Equal(1, calls);
        Assert.Equal(primaryAvailable ? 1 : 2, resolver.Started);
        Assert.Equal(primaryAvailable ? 0 : 1, resolver.CompletedCategories.Count);
    }

    [Fact]
    public async Task FallbackWalksToSecondCandidate_BeforeExhausting()
    {
        // Fallback only exists when the route declares a second candidate. A 5xx on the
        // first must move to it rather than end the run — this is the behaviour a
        // multi-candidate route is configured for.
        var attempts = 0;
        var (factory, _) = FactoryWithClient(
            [Resolution(available: true), Resolution(available: true, model: "second")],
            Client(() =>
            {
                attempts++;
                if (attempts == 1)
                {
                    throw new HttpRequestException(
                        "Service Unavailable", inner: null, statusCode: HttpStatusCode.ServiceUnavailable);
                }
                return new ChatResponse(new ChatMessage(ChatRole.Assistant, "ok"));
            }));

        var response = await CallAsync(factory);

        Assert.Equal(2, attempts);
        Assert.Equal("ok", response.Text);
    }

    [Fact]
    public async Task RateLimitOnSingleCandidateRoute_RetriesAndSurvives()
    {
        // THE production shape: one candidate, the provider answered 429, the run died
        // four seconds after admission. A rate limit is transient, so a same-candidate
        // retry must rescue the turn instead of ending the run.
        var attempts = 0;
        var (factory, resolver) = FactoryWithClient(
            [Resolution(available: true)],
            Client(() =>
            {
                attempts++;
                if (attempts == 1)
                {
                    throw new HttpRequestException(
                        "Too Many Requests", inner: null, statusCode: HttpStatusCode.TooManyRequests);
                }
                return new ChatResponse(new ChatMessage(ChatRole.Assistant, "recovered"));
            }));

        var response = await CallAsync(factory);

        Assert.Equal(2, attempts);
        Assert.Equal("recovered", response.Text);
        // Each attempt is a separately recorded invocation on the same call.
        Assert.Equal(["rate_limited"], resolver.CompletedCategories);
    }

    [Fact]
    public async Task DeterministicClientError_FailsFast_WithoutRetrying()
    {
        // A 4xx is not transient: retrying it would burn the same rejection. The run must
        // still learn the real reason (request rejected), but without the wasted delay.
        var attempts = 0;
        var (factory, _) = FactoryWithClient(
            [Resolution(available: true)],
            Client(() =>
            {
                attempts++;
                throw new HttpRequestException(
                    "Unprocessable Entity", inner: null, statusCode: HttpStatusCode.UnprocessableEntity);
            }));

        var ex = await Assert.ThrowsAsync<ModelInvocationExhaustedException>(() => CallAsync(factory));

        Assert.Equal(1, attempts);
        Assert.Equal("The model provider rejected the request.", ex.Message);
    }

    [Fact]
    public void WrappedIoExceptionAndTruncatedSseJson_AreClassifiedAsRetryableConnectionFailures()
    {
        var wrappedIo = new InvalidOperationException("wrapper", new IOException("connection reset by peer"));
        var ioFailure = ModelInvocationFailure.Classify(wrappedIo, CancellationToken.None);
        Assert.True(ioFailure.CanFallback);
        Assert.Equal("connection_failed", ioFailure.Category);

        var truncatedSse = new InvalidOperationException("stream ended", new System.Text.Json.JsonException("Unexpected end of JSON input"));
        var jsonFailure = ModelInvocationFailure.Classify(truncatedSse, CancellationToken.None);
        Assert.True(jsonFailure.CanFallback);
        Assert.Equal("connection_failed", jsonFailure.Category);

        var timeout408 = new HttpRequestException("Request Timeout", inner: null, statusCode: HttpStatusCode.RequestTimeout);
        var timeoutFailure = ModelInvocationFailure.Classify(timeout408, CancellationToken.None);
        Assert.True(timeoutFailure.CanFallback);
        Assert.Equal("timeout", timeoutFailure.Category);
    }

    [Fact]
    public async Task TruncatedSseMidStream_RetriesSameCandidateAndRecovers()
    {
        var attempts = 0;
        var (factory, resolver) = FactoryWithClient(
            [Resolution(true)],
            new TruncatedSseOnceClient(() => ++attempts),
            (frame, _) => Task.CompletedTask);

        var response = await CallAsync(factory);

        Assert.Equal(2, attempts);
        Assert.Equal("Recovered answer", response.Text);
        Assert.Single(resolver.CompletedCategories, category => category == "connection_failed");
    }

    private sealed class TruncatedSseOnceClient(Func<int> nextAttempt) : IChatClient
    {
        public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null,
            CancellationToken cancellationToken = default) => throw new NotSupportedException();
        public async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(IEnumerable<ChatMessage> messages,
            ChatOptions? options = null, [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            await Task.Yield();
            if (nextAttempt() == 1)
            {
                yield return new ChatResponseUpdate(ChatRole.Assistant, "half...");
                throw new InvalidOperationException("SSE stream interrupted", new System.Text.Json.JsonException("truncated frame"));
            }
            yield return new ChatResponseUpdate(ChatRole.Assistant, "Recovered answer");
        }
        public object? GetService(Type serviceType, object? serviceKey = null) => null;
        public void Dispose() { }
    }

    private static async Task<ChatResponse> CallAsync(IAgentChatClientFactory factory)
    {
        var resolution = await factory.ResolveChatAsync("chat");
        Assert.True(resolution.IsAvailable);
        var client = await factory.CreateAsync(resolution!);
        return await client.GetResponseAsync([new ChatMessage(ChatRole.User, "hi")]);
    }

    private static ChatResolution Resolution(bool available, string? model = null) => available
        ? new ChatResolution { IsAvailable = true, BaseUrl = "http://localhost", Model = model ?? "fake", ApiKey = "x", ModelId = "openai/fake" }
        : new ChatResolution { IsAvailable = false, Error = "Model candidate is unavailable." };

    private static (IAgentChatClientFactory, RecordingResolver) Factory(
        params ChatResolution[] resolutions) =>
        FactoryWithClient([.. resolutions], Client(() =>
            throw new InvalidOperationException("The test configured no response script.")));

    private static (IAgentChatClientFactory, RecordingResolver) FactoryWithClient(
        ChatResolution[] resolutions, IChatClient client, Func<ModelOutputFrame, CancellationToken, Task>? output = null,
        IRunInterrupts? interrupts = null, Guid? run = null)
    {
        var resolver = new RecordingResolver(resolutions);
        var plan = new FrozenModelPlan("fixed", "test", []);
        var context = new ModelInvocationContext(
            Guid.NewGuid(), run ?? Guid.NewGuid(), null, null, null,
            Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), "test");
        return (new ModelInvocationChatFactory(resolver, new StaticClientFactory(client), plan, context, output, interrupts), resolver);
    }

    /// <summary>A chat client whose call runs <paramref name="script"/>: returning is success, throwing is failure.</summary>
    private static IChatClient Client(Func<ChatResponse> script) => new SequenceClient(script);

    /// <summary>
    /// A chat client whose calls run <paramref name="script"/>; a returned response
    /// counts as success, a thrown exception as failure. Sequence state lives in the
    /// caller's closure so a test can assert how many candidates were actually tried.
    /// </summary>
    private sealed class SequenceClient(Func<ChatResponse> script) : IChatClient
    {
        public Task<ChatResponse> GetResponseAsync(
            IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken cancellationToken = default) =>
            Task.FromResult(script());

        // Streaming mirrors the failing path so a failure thrown mid-stream is classified
        // the same way as a non-streaming failure.
        public async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(
            IEnumerable<ChatMessage> messages, ChatOptions? options = null,
            [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancellationToken = default)
        {
            var response = script();
            await Task.Yield();
            yield return new ChatResponseUpdate(ChatRole.Assistant, response.Text ?? string.Empty);
        }

        public object? GetService(Type serviceType, object? serviceKey = null) => null;

        public int Disposals { get; private set; }
        public void Dispose() => Disposals++;
    }

    private sealed class StaticClientFactory(IChatClient client) : IAgentChatClientFactory
    {
        public Task<ChatResolution> ResolveChatAsync(string routePurpose, CancellationToken cancellationToken = default) =>
            Task.FromResult(new ChatResolution { IsAvailable = true, Model = "fake" });

        public Task<IChatClient> CreateAsync(ChatResolution resolution, CancellationToken cancellationToken = default) =>
            Task.FromResult(client);
    }

    private sealed class RecordingResolver(ChatResolution[] resolutions) : IAgentModelResolver
    {
        public bool FailFirstSuccessWrite { get; set; }

        public List<ModelUsage> Usage { get; } = [];

        public int Started { get; private set; }

        public List<string> CompletedCategories { get; } = [];

        public Task<ModelResolutionPreviewDto> PreviewAsync(ModelResolutionPreviewRequestDto request, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("Not exercised by these tests.");

        public Task<FrozenModelPlan> FreezeAsync(AgentModelFreezeRequest request, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("Not exercised by these tests.");

        public Task<IReadOnlyList<ChatResolution>> ResolveInvocationCandidatesAsync(
            FrozenModelPlan plan, Guid? parentInstanceId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<ChatResolution>>(resolutions);

        public Task<Guid> StartInvocationAsync(ModelInvocationStart request, CancellationToken cancellationToken = default)
        {
            Started++;
            return Task.FromResult(Guid.NewGuid());
        }

        public Task CompleteInvocationAsync(
            Guid invocationId, string status, ModelUsage? usage = null, string? errorCategory = null,
            string? safeErrorMessage = null, CancellationToken cancellationToken = default)
        {
            if (status == "succeeded" && FailFirstSuccessWrite)
            {
                FailFirstSuccessWrite = false;
                throw new IOException("storage-detail");
            }
            if (usage is not null) Usage.Add(usage);
            if (errorCategory is not null) CompletedCategories.Add(errorCategory);
            return Task.CompletedTask;
        }
    }
}
