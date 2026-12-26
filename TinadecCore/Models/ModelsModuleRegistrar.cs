using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.AI;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using OpenAI;
using System.ClientModel;
using TinadecCore.Abstractions;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Models.Harness;
using TinadecCore.Models.Harness.Acp;
using TinadecCore.Models.Harness.Headless;
using TinadecCore.Models.Harness.Tui;
using TinadecCore.Persistence;

namespace TinadecCore.Models;

/// <summary>Well-known model routing slot for the governance-layer read-only Live Explainer.</summary>
public static class LiveExplainerModelSlot
{
    public const string Purpose = "live_explainer";

    private static readonly (string Keyword, int Bonus)[] FastModelKeywords =
    [
        ("flash-lite", 48),
        ("nano", 46),
        ("flash", 38),
        ("haiku", 38),
        ("mini", 36),
        ("lite", 34),
        ("turbo", 26),
        ("small", 24),
        ("8b", 22),
        ("7b", 22),
    ];

    private static readonly string[] HeavyModelPenalties = ["opus", "o1", "o3", "reasoner", "r1", "deep-research"];

    public static int ScoreFastCandidate(string modelId, ModelProfileDto? profile)
    {
        var score = 10;
        if (profile is not null)
        {
            if (string.Equals(profile.CostTier, "low", StringComparison.OrdinalIgnoreCase)) score += 50;
            else if (string.Equals(profile.CostTier, "high", StringComparison.OrdinalIgnoreCase)) score -= 25;

            if (string.Equals(profile.Tier, "fast", StringComparison.OrdinalIgnoreCase)) score += 40;
            else if (string.Equals(profile.Tier, "deep", StringComparison.OrdinalIgnoreCase)) score -= 20;

            if (profile.InputPricePer1M is > 0m and <= 0.6m) score += 30;
        }

        var lower = modelId.Trim().ToLowerInvariant();
        foreach (var (keyword, bonus) in FastModelKeywords)
        {
            if (lower.Contains(keyword, StringComparison.Ordinal))
            {
                score += bonus;
                break;
            }
        }

        foreach (var heavy in HeavyModelPenalties)
        {
            if (lower.Contains(heavy, StringComparison.Ordinal))
            {
                score -= 20;
                break;
            }
        }

        return score;
    }
}

/// <summary>
/// Models module registrar. Registers model provider and routing.
/// </summary>
public sealed class ModelsModuleRegistrar : IModuleRegistrar
{
    public string ModuleId => "models";

    public void Register(ITinadecCoreBuilder builder)
    {
        builder.Services.AddDbContextFactory<ModelControlDbContext>((sp, options) => options.UseTinadecDatabase(sp));
        builder.Services.AddSingleton<IStorageMigrationParticipant, DbContextMigrationParticipant<ModelControlDbContext>>();
        builder.Services.AddSingleton<ModelProvider>();
        builder.Services.AddSingleton<IModelProvider>(sp => sp.GetRequiredService<ModelProvider>());
        builder.Services.AddSingleton<IChatResolver>(sp => sp.GetRequiredService<ModelProvider>());
        builder.Services.AddSingleton<IEmbeddingProvider, EmbeddingProvider>();
        builder.Services.AddSingleton<IModelProfileCatalogService, ModelProfileCatalogService>();
        builder.Services.AddSingleton<IPeerProviderProxyTokenIssuer>(sp => new PeerProviderProxyTokenIssuerService(
            sp.GetRequiredService<ISecretStore>(),
            sp.GetService<IPeerIdentityService>()));
        builder.Services.AddSingleton<IPeerProviderProxyContextStore>(_ => PeerProviderProxyRuntimeRegistry.Default);
        // Everything a chat route can turn into a live client: the protocol-aware factory, the two local
        // harness transports, the binary resolver, and the terminal host. This lives here rather than in
        // DmaEA because reaching a model is the model interface's job, and DmaEA references only
        // Abstractions and Persistence — so it consumes these through ports and cannot construct them.
        builder.Services.AddSingleton<IAgentChatClientFactory>(sp => new AgentChatClientFactory(
            sp.GetRequiredService<IChatResolver>(),
            sp.GetRequiredService<IOpencodeServeProcessManager>(),
            sp.GetRequiredService<IAcpSessionHost>(),
            sp.GetRequiredService<Microsoft.Extensions.Logging.ILogger<AgentChatClientFactory>>(),
            sp.GetRequiredService<IHarnessWorkspaceRoots>(),
            sp.GetRequiredService<IHeadlessHarnessRunner>(),
            sp.GetRequiredService<ITuiHarnessRunner>()));
        // One governed working directory per provider instance, shared by every channel that spawns it.
        // If each channel minted its own, the same harness would edit files in two different places
        // depending on which channel a run happened to pick, and the directory is the boundary.
        builder.Services.AddSingleton<IHarnessWorkspaceRoots, HarnessWorkspaceRoots>();
        builder.Services.AddSingleton<IHeadlessHarnessRunner, ProcessHeadlessHarnessRunner>();
        builder.Services.AddSingleton<ITuiHarnessRunner, ProcessTuiHarnessRunner>();
        builder.Services.AddSingleton<OpencodeServeProcessManager>();
        builder.Services.AddSingleton<IOpencodeServeProcessManager>(sp => sp.GetRequiredService<OpencodeServeProcessManager>());
        // ACP sessions are hosted per provider instance and must die with the host, so the port is
        // the concrete singleton: the same concrete-plus-port shape the opencode serve host uses. The
        // interaction router is a factory because a router's pending approvals belong to one session,
        // and Round 2 swaps what that factory returns without rewiring anything.
        builder.Services.AddSingleton(sp => AcpSessionOptions.From(sp.GetService<IConfiguration>()));
        builder.Services.AddSingleton(sp => ModelHealthOptions.From(sp.GetService<IConfiguration>()));
        builder.Services.AddSingleton<ModelHealthRegistry>();
        builder.Services.AddSingleton<IAcpInteractionRouterFactory>(sp =>
            new ApprovalBridgingAcpInteractionRouterFactory(sp.GetService<IAcpApprovalBridge>()));
        builder.Services.AddSingleton<AcpSessionHost>();
        builder.Services.AddSingleton<IAcpSessionHost>(sp => sp.GetRequiredService<AcpSessionHost>());
        // The control plane proves a harness with a handshake. It goes through this port rather than
        // the session host because the host's request type carries the spawn shape — argv and working
        // directory — and those belong to the ACP layer, not to whichever caller wants a probe.
        builder.Services.AddSingleton<IAcpHarnessProber, AcpHarnessProber>();
        // The catalog is a compiled table of vendor facts and carries no machine state, so the tokens
        // it stores ({UserProfile}, {LocalAppData}) are expanded here and nowhere else.
        builder.Services.AddSingleton<IHarnessBinaryResolver, HarnessBinaryResolver>();
        // The terminal host belongs here too: choosing and reaching a model backend is this module's
        // job, and DmaEA may only consume a port. It cannot be shared with the copy inside
        // TinadecTools, which is a separate executable with zero project references.
        builder.Services.AddSingleton<IHarnessTerminalHost, PlatformHarnessTerminalHost>();
        builder.RegisterModule(new ModuleDescriptor
        {
            ModuleId = ModuleId,
            Version = "0.1.0",
            Dependencies = ["abstractions", "persistence"],
            Capabilities = ["provider_management", "model_routing", "credential_references", "error_normalization", "readiness", "embedding_generation", "terminal_hosting", "harness_transports", "headless_harness_turns", "model_health"],
            Language = "C#",
            HarnessPrimitives = ["agent", "chat_client"],
            RegistrationStatus = ModuleRegistrationStatus.NotConfigured
        });
    }
}

/// <summary>
/// Model provider. Resolves the configured <c>chat</c> route into a concrete
/// OpenAI-compatible endpoint, model, and API key via <see cref="IChatResolver"/>.
/// Keeps the legacy <see cref="GetChatClientAsync"/> skeleton untouched; chat client
/// construction is owned by DmaEA callers through the resolved <see cref="ChatResolution"/>.
/// </summary>
internal sealed class ModelProvider : IModelProvider, IChatResolver
{
    private readonly IDbContextFactory<ModelControlDbContext> _dbFactory;
    private readonly IContentStore _content;
    private readonly ISecretStore _secrets;
    private readonly ITenantContextAccessor _tenant;

    public ModelProvider(IDbContextFactory<ModelControlDbContext> dbFactory, IContentStore content, ISecretStore secrets, ITenantContextAccessor tenant)
    {
        _dbFactory = dbFactory;
        _content = content;
        _secrets = secrets;
        _tenant = tenant;
    }

    public Task<IChatClient?> GetChatClientAsync(
        string? routeId = null,
        CancellationToken cancellationToken = default)
    {
        // Skeleton: no providers configured.
        return Task.FromResult<IChatClient?>(null);
    }

    public async Task<ModelReadiness> CheckReadinessAsync(CancellationToken cancellationToken = default)
    {
        // Readiness must reflect the real chat route: a scripted IAgentChatClientFactory
        // still works when the route is missing, so that case is a warning, not ready.
        var resolution = await ResolveChatAsync("chat", cancellationToken).ConfigureAwait(false);
        if (resolution.IsAvailable)
        {
            return new ModelReadiness
            {
                IsReady = true,
                StatusMessage = $"Chat route resolved to {resolution.ModelId}.",
                Warnings = []
            };
        }
        return new ModelReadiness
        {
            IsReady = false,
            StatusMessage = "Chat model is not configured.",
            Warnings = [resolution.Error ?? "No chat model route is configured."]
        };
    }

    public async Task<ChatResolution> ResolveChatAsync(string? routePurpose = null, CancellationToken cancellationToken = default)
    {
        var tenant = _tenant.Current;
        var purpose = string.IsNullOrWhiteSpace(routePurpose) ? "chat" : routePurpose.Trim().ToLowerInvariant();

        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        if (string.Equals(purpose, LiveExplainerModelSlot.Purpose, StringComparison.Ordinal))
        {
            return await ResolveLiveExplainerChatAsync(db, tenant, cancellationToken).ConfigureAwait(false);
        }

        var route = await db.Routes.AsNoTracking().Where(x => x.Purpose == purpose && x.TenantId == tenant.TenantId && x.WorkspaceId == tenant.WorkspaceId && x.DeletedAt == null).SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (route is null) return TryResolvePeerProxyFallback("No chat model route is configured for this workspace.");
        var routeVersion = await db.RouteVersions.AsNoTracking().SingleOrDefaultAsync(x => x.Id == route.CurrentVersionId, cancellationToken).ConfigureAwait(false);
        if (routeVersion is null) return TryResolvePeerProxyFallback("Chat route has no current version.");
        var candidate = await db.RouteCandidates.AsNoTracking().Where(x => x.RouteVersionId == routeVersion.Id).OrderBy(x => x.Position).FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (candidate is null) return TryResolvePeerProxyFallback("Chat route has no candidates.");

        var resolved = await ResolveProviderChatAsync(db, candidate.ProviderInstanceId, candidate.Model, route.Id, routeVersion.Id, candidate.Position, "route", cancellationToken).ConfigureAwait(false);
        return resolved.IsAvailable ? resolved : TryResolvePeerProxyFallback(resolved.Error ?? "Chat model route is unavailable.");
    }

    private ChatResolution TryResolvePeerProxyFallback(string fallbackError)
    {
        var hostKey = PeerProviderProxyHostRegistry.ResolveHostPartitionKey(_secrets);
        var proxy = PeerProviderProxyHostRegistry.TryGetWorkerSession(Guid.Empty, hostKey);
        if (proxy is null || string.IsNullOrWhiteSpace(proxy.ControllerDeviceId) || string.IsNullOrWhiteSpace(proxy.ProxySessionToken))
            return Unavailable(fallbackError);

        var model = string.IsNullOrWhiteSpace(proxy.ModelHint) ? ChatProtocols.PeerProxy : proxy.ModelHint!.Trim();
        var gwUrl = PeerProxyModelProvider.ResolveEnvironmentGatewayUrl(
            proxy.GatewayLoopbackUrl ?? PeerProviderProxyHostRegistry.GetHostGatewayLoopbackUrl(hostKey));
        return new ChatResolution
        {
            IsAvailable = true,
            BaseUrl = gwUrl,
            ApiKey = null,
            Model = model,
            ModelId = $"peer/{model}",
            Protocol = ChatProtocols.PeerProxy,
            ProxyControllerDeviceId = proxy.ControllerDeviceId,
            ProxySessionToken = proxy.ProxySessionToken,
            StrategySource = "peer_provider_proxy_fallback",
            RuntimeBadge = FormatRuntimeBadge(ChatProtocols.PeerProxy, proxy.ControllerDeviceId, model)
        };
    }

    private async Task<ChatResolution> ResolveLiveExplainerChatAsync(ModelControlDbContext db, TenantContext tenant, CancellationToken cancellationToken)
    {
        // 1. Explicit live_explainer route slot takes precedence when configured.
        var explicitRoute = await db.Routes.AsNoTracking()
            .Where(x => x.Purpose == LiveExplainerModelSlot.Purpose && x.TenantId == tenant.TenantId && x.WorkspaceId == tenant.WorkspaceId && x.DeletedAt == null)
            .SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (explicitRoute is not null)
        {
            var explicitVersion = await db.RouteVersions.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == explicitRoute.CurrentVersionId, cancellationToken).ConfigureAwait(false);
            if (explicitVersion is not null)
            {
                var explicitCandidates = await db.RouteCandidates.AsNoTracking()
                    .Where(x => x.RouteVersionId == explicitVersion.Id)
                    .OrderBy(x => x.Position)
                    .ToListAsync(cancellationToken).ConfigureAwait(false);
                foreach (var candidate in explicitCandidates)
                {
                    var resolved = await ResolveProviderChatAsync(
                        db, candidate.ProviderInstanceId, candidate.Model,
                        explicitRoute.Id, explicitVersion.Id, candidate.Position,
                        "explicit_route", cancellationToken).ConfigureAwait(false);
                    if (resolved.IsAvailable) return resolved;
                }
            }
        }

        // 2. Auto-pick the fastest, cheapest lightweight API model across enabled workspace providers.
        var providers = await db.Providers.AsNoTracking()
            .Where(x => x.TenantId == tenant.TenantId && x.WorkspaceId == tenant.WorkspaceId && x.Enabled && x.DeletedAt == null)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        if (providers.Count > 0)
        {
            var versionIds = providers.Select(p => p.CurrentVersionId).Distinct().ToArray();
            var versions = await db.ProviderVersions.AsNoTracking()
                .Where(v => versionIds.Contains(v.Id))
                .ToDictionaryAsync(v => v.Id, cancellationToken).ConfigureAwait(false);

            var scored = new List<(int Score, Guid ProviderId, string Model)>();
            foreach (var provider in providers)
            {
                if (!versions.TryGetValue(provider.CurrentVersionId, out var pv)) continue;
                string configJson;
                try { configJson = await ReadContentAsync(pv.ContentReference, cancellationToken).ConfigureAwait(false); }
                catch { continue; }

                using var doc = JsonDocument.Parse(configJson);
                string? Prop(string key) => doc.RootElement.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
                var protocol = HarnessCatalog.ResolveProtocol(Prop("protocol"), provider.Driver, Prop("channel"));
                // Avoid spawning local CLI/TUI/ACP processes automatically for background narration.
                if (ChatProtocols.IsProcessTransport(protocol) || protocol == ChatProtocols.OpencodeServe) continue;

                IReadOnlyDictionary<string, ModelProfileDto> profiles;
                try
                {
                    profiles = doc.RootElement.TryGetProperty("model_profiles", out var profilesEl)
                        ? ModelProfile.ReadMap(profilesEl)
                        : new Dictionary<string, ModelProfileDto>(StringComparer.Ordinal);
                }
                catch
                {
                    profiles = new Dictionary<string, ModelProfileDto>(StringComparer.Ordinal);
                }

                var modelNames = new HashSet<string>(StringComparer.Ordinal);
                if (!string.IsNullOrWhiteSpace(Prop("model"))) modelNames.Add(Prop("model")!.Trim());
                if (doc.RootElement.TryGetProperty("models", out var modelsEl) && modelsEl.ValueKind == JsonValueKind.Array)
                {
                    foreach (var item in modelsEl.EnumerateArray())
                    {
                        if (item.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(item.GetString()))
                            modelNames.Add(item.GetString()!.Trim());
                    }
                }

                foreach (var modelName in modelNames)
                {
                    profiles.TryGetValue(modelName, out var profile);
                    scored.Add((LiveExplainerModelSlot.ScoreFastCandidate(modelName, profile), provider.Id, modelName));
                }
            }

            foreach (var candidate in scored.OrderByDescending(x => x.Score).ThenBy(x => x.Model, StringComparer.Ordinal))
            {
                var resolved = await ResolveProviderChatAsync(
                    db, candidate.ProviderId, candidate.Model,
                    null, null, 0, "auto_fast_model", cancellationToken).ConfigureAwait(false);
                if (resolved.IsAvailable) return resolved;
            }
        }

        // 3. Fallback to the primary chat route if configured.
        var chatRoute = await db.Routes.AsNoTracking()
            .Where(x => x.Purpose == "chat" && x.TenantId == tenant.TenantId && x.WorkspaceId == tenant.WorkspaceId && x.DeletedAt == null)
            .SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (chatRoute is not null)
        {
            var chatVersion = await db.RouteVersions.AsNoTracking()
                .SingleOrDefaultAsync(x => x.Id == chatRoute.CurrentVersionId, cancellationToken).ConfigureAwait(false);
            if (chatVersion is not null)
            {
                var chatCandidate = await db.RouteCandidates.AsNoTracking()
                    .Where(x => x.RouteVersionId == chatVersion.Id)
                    .OrderBy(x => x.Position)
                    .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
                if (chatCandidate is not null)
                {
                    var fallback = await ResolveProviderChatAsync(
                        db, chatCandidate.ProviderInstanceId, chatCandidate.Model,
                        chatRoute.Id, chatVersion.Id, chatCandidate.Position,
                        "chat_fallback", cancellationToken).ConfigureAwait(false);
                    if (fallback.IsAvailable) return fallback;
                }
            }
        }

        return Unavailable("No live_explainer or fallback chat model route is configured for this workspace.");
    }

    /// <summary>
    /// Resolves one explicitly named provider model — the companion domain's pinned model. The
    /// tenant boundary moves to the provider row here because there is no route to carry it: a
    /// provider of another tenant is the same "not found" answer, never a resolution.
    /// </summary>
    public async Task<ChatResolution> ResolveModelChatAsync(Guid providerInstanceId, string? modelName, CancellationToken cancellationToken = default)
    {
        var tenant = _tenant.Current;
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var provider = await db.Providers.AsNoTracking()
            .SingleOrDefaultAsync(x => x.Id == providerInstanceId && x.TenantId == tenant.TenantId && x.DeletedAt == null, cancellationToken).ConfigureAwait(false);
        if (provider is null) return Unavailable("Chat provider instance was not found for this tenant.");
        return await ResolveProviderChatAsync(db, providerInstanceId, modelName, null, null, 0, "companion", cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Builds a chat resolution from one provider instance. Shared by the route path (the route
    /// candidate names provider and model) and the pinned path above, so protocol, key and
    /// capability rules cannot drift between the two callers.
    /// </summary>
    private async Task<ChatResolution> ResolveProviderChatAsync(
        ModelControlDbContext db,
        Guid providerInstanceId,
        string? candidateModel,
        Guid? routeId,
        Guid? routeVersionId,
        int candidatePosition,
        string strategySource,
        CancellationToken cancellationToken)
    {
        var provider = await db.Providers.AsNoTracking().Where(x => x.Id == providerInstanceId && x.DeletedAt == null).SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (provider is null) return Unavailable("Chat route references a missing provider instance.");
        if (!provider.Enabled) return Unavailable("Configured chat provider is disabled.");

        var providerVersion = await db.ProviderVersions.AsNoTracking().SingleOrDefaultAsync(x => x.Id == provider.CurrentVersionId, cancellationToken).ConfigureAwait(false);
        if (providerVersion is null) return Unavailable("Provider instance has no current version.");

        var configJson = await ReadContentAsync(providerVersion.ContentReference, cancellationToken).ConfigureAwait(false);
        using var doc = JsonDocument.Parse(configJson);
        string? String(string key) => doc.RootElement.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        var protocol = HarnessCatalog.ResolveProtocol(String("protocol"), provider.Driver, String("channel"));
        var processBacked = ChatProtocols.IsProcessTransport(protocol);
        var harnessOwned = processBacked || protocol == ChatProtocols.OpencodeServe;

        var model = string.IsNullOrWhiteSpace(candidateModel) ? String("model") : candidateModel;
        if (string.IsNullOrWhiteSpace(model) && !harnessOwned) return Unavailable("Chat model name is not configured.");
        model ??= provider.Driver; // CLI runtimes select their own model; the route just names the runtime.
        var imageInput = ModelProfile.ResolveImageInput(doc.RootElement, protocol, model);

        string? baseUrl = null;
        if (processBacked)
        {
            // A stdio harness is reached by spawning it, so it has no endpoint to require. Demanding
            // server_url here is what silently killed every ACP provider: the route reported
            // "server_url is not configured" for a channel that never has one.
            if (string.IsNullOrWhiteSpace(String("binary_path")))
                return Unavailable($"Protocol '{protocol}' runs as a local process and needs binary_path; connect the harness first.");
        }
        else if (protocol == ChatProtocols.OpencodeServe)
        {
            baseUrl = String("server_url");
            if (string.IsNullOrWhiteSpace(baseUrl)) return Unavailable("CLI runtime server_url is not configured; connect the runtime first.");
        }
        else
        {
            baseUrl = String("base_url");
            if (string.IsNullOrWhiteSpace(baseUrl)) return Unavailable("Provider base_url is not configured.");
        }

        string? apiKey = null;
        var capabilities = doc.RootElement.TryGetProperty("capabilities", out var capsEl) && capsEl.ValueKind == JsonValueKind.Array
            ? capsEl.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).ToArray()
            : Array.Empty<string>();
        var allowsMissingKey = ChatProtocols.AllowsMissingApiKey(provider.ConnectionKind, provider.Driver, capabilities);
        if (!harnessOwned)
        {
            if (!string.IsNullOrWhiteSpace(provider.SecretReference))
                apiKey = await _secrets.GetAsync(provider.SecretReference, cancellationToken).ConfigureAwait(false);
            if (!allowsMissingKey)
            {
                if (string.IsNullOrWhiteSpace(provider.SecretReference)) return Unavailable("Provider has no API key reference.");
                if (string.IsNullOrWhiteSpace(apiKey)) return Unavailable("Provider API key is not stored.");
            }
        }

        return new ChatResolution
        {
            IsAvailable = true,
            BaseUrl = baseUrl,
            Model = model,
            Parameters = ModelParameters.ForModel(doc.RootElement, model),
            SupportsImageInput = imageInput.Enabled,
            MaxImageBytes = imageInput.MaxImageBytes,
            MaxImagesPerTurn = imageInput.MaxImagesPerTurn,
            ApiKey = apiKey,
            ModelId = $"{provider.Driver}/{model}",
            Protocol = protocol,
            ServerUrl = String("server_url"),
            BinaryPath = String("binary_path"),
            LaunchArgs = String("launch_args"),
            HomePath = String("home_path"),
            ProviderInstanceId = provider.Id,
            ProviderVersionId = providerVersion.Id,
            RouteId = routeId,
            RouteVersionId = routeVersionId,
            CandidatePosition = candidatePosition,
            StrategySource = strategySource,
            RuntimeBadge = FormatRuntimeBadge(protocol, provider.Driver, model)
        };
    }

    private static string FormatRuntimeBadge(string? protocol, string? driver, string? model)
    {
        var normalized = ChatProtocols.Normalize(protocol);
        var harnessLabel = HarnessCatalog.Find(driver)?.DisplayName
            ?? (!string.IsNullOrWhiteSpace(driver) ? driver.Trim() : model?.Trim() ?? "Harness");
        var apiLabel = !string.IsNullOrWhiteSpace(model)
            ? model.Trim()
            : (!string.IsNullOrWhiteSpace(driver) ? driver.Trim() : "Model");

        return normalized switch
        {
            ChatProtocols.Acp => $"ACP · {harnessLabel}",
            ChatProtocols.HeadlessCli => $"CLI · {harnessLabel}",
            ChatProtocols.Tui => $"TUI · {harnessLabel}",
            ChatProtocols.OpencodeServe => $"HTTP · {harnessLabel}",
            ChatProtocols.PeerProxy => $"Proxy · {harnessLabel}",
            _ => $"API · {apiLabel}"
        };
    }

    private async Task<string> ReadContentAsync(string reference, CancellationToken cancellationToken)
    {
        await using var stream = await _content.OpenReadAsync(new ContentReference(reference, "", 0, "application/json"), cancellationToken).ConfigureAwait(false);
        using var reader = new StreamReader(stream);
        return await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
    }

    private static ChatResolution Unavailable(string error) => new() { IsAvailable = false, Error = error };
}

/// <summary>
/// Resolves the configured <c>embedding</c> route, reads the provider configuration
/// from the immutable content store, fetches the API key from the secret store, and
/// calls an OpenAI-compatible embedding endpoint. Returns structured unavailable
/// results when the route, provider, model, or key is missing rather than faking vectors.
/// </summary>
internal sealed class EmbeddingProvider : IEmbeddingProvider
{
    internal const string EmbeddingPurpose = "embedding";

    private readonly IDbContextFactory<ModelControlDbContext> _dbFactory;
    private readonly IContentStore _content;
    private readonly ISecretStore _secrets;

    public EmbeddingProvider(IDbContextFactory<ModelControlDbContext> dbFactory, IContentStore content, ISecretStore secrets)
    {
        _dbFactory = dbFactory;
        _content = content;
        _secrets = secrets;
    }

    public async Task<EmbeddingResult> GenerateAsync(EmbeddingRequest request, CancellationToken cancellationToken = default)
    {
        if (request.Inputs.Count == 0) return Unavailable("Embedding request has no inputs.");

        var resolved = await ResolveAsync(request.TenantId, request.WorkspaceId, cancellationToken).ConfigureAwait(false);
        if (resolved.Error is not null) return Unavailable(resolved.Error);

        var options = new OpenAIClientOptions { UserAgentApplicationId = TinadecCore.Abstractions.TinadecBranding.Name };
        if (!string.IsNullOrWhiteSpace(resolved.BaseUrl)) options.Endpoint = new Uri(resolved.BaseUrl);

        var client = new OpenAIClient(new ApiKeyCredential(string.IsNullOrWhiteSpace(resolved.ApiKey) ? "no-api-key" : resolved.ApiKey), options);
        var embeddingClient = client.GetEmbeddingClient(resolved.Model!);
        using var generator = embeddingClient.AsIEmbeddingGenerator();
        var generated = await generator.GenerateAsync(request.Inputs, cancellationToken: cancellationToken).ConfigureAwait(false);

        var vectors = generated.Select(e => e.Vector.ToArray()).ToList();
        var dimension = vectors.Count > 0 ? vectors[0].Length : 0;
        return new EmbeddingResult
        {
            IsAvailable = true,
            ModelId = resolved.ModelId,
            Dimension = dimension,
            Vectors = vectors
        };
    }

    private async Task<ResolvedEmbedding> ResolveAsync(Guid tenantId, Guid? workspaceId, CancellationToken cancellationToken)
    {
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);
        var route = await db.Routes.AsNoTracking().Where(x => x.Purpose == EmbeddingPurpose && x.TenantId == tenantId && x.WorkspaceId == workspaceId && x.DeletedAt == null).SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (route is null) return new ResolvedEmbedding { Error = "No embedding model route is configured for this workspace." };
        var routeVersion = await db.RouteVersions.AsNoTracking().SingleOrDefaultAsync(x => x.Id == route.CurrentVersionId, cancellationToken).ConfigureAwait(false);
        if (routeVersion is null) return new ResolvedEmbedding { Error = "Embedding route has no current version." };
        var candidate = await db.RouteCandidates.AsNoTracking().Where(x => x.RouteVersionId == routeVersion.Id).OrderBy(x => x.Position).FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (candidate is null) return new ResolvedEmbedding { Error = "Embedding route has no candidates." };

        var provider = await db.Providers.AsNoTracking().Where(x => x.Id == candidate.ProviderInstanceId && x.DeletedAt == null).SingleOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (provider is null) return new ResolvedEmbedding { Error = "Embedding route references a missing provider instance." };
        if (!provider.Enabled) return new ResolvedEmbedding { Error = "Configured embedding provider is disabled." };

        var providerVersion = await db.ProviderVersions.AsNoTracking().SingleOrDefaultAsync(x => x.Id == provider.CurrentVersionId, cancellationToken).ConfigureAwait(false);
        if (providerVersion is null) return new ResolvedEmbedding { Error = "Provider instance has no current version." };

        var configJson = await ReadContentAsync(providerVersion.ContentReference, cancellationToken).ConfigureAwait(false);
        using var doc = JsonDocument.Parse(configJson);
        string? String(string key) => doc.RootElement.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        var model = string.IsNullOrWhiteSpace(candidate.Model) ? String("model") : candidate.Model;
        if (string.IsNullOrWhiteSpace(model)) return new ResolvedEmbedding { Error = "Embedding model name is not configured." };
        var baseUrl = String("base_url");
        if (string.IsNullOrWhiteSpace(baseUrl)) return new ResolvedEmbedding { Error = "Provider base_url is not configured." };

        var capabilities = doc.RootElement.TryGetProperty("capabilities", out var capsEl) && capsEl.ValueKind == JsonValueKind.Array
            ? capsEl.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).ToArray()
            : Array.Empty<string>();
        var allowsMissingKey = ChatProtocols.AllowsMissingApiKey(provider.ConnectionKind, provider.Driver, capabilities);
        string? apiKey = null;
        if (!string.IsNullOrWhiteSpace(provider.SecretReference))
            apiKey = await _secrets.GetAsync(provider.SecretReference, cancellationToken).ConfigureAwait(false);
        if (!allowsMissingKey)
        {
            if (string.IsNullOrWhiteSpace(provider.SecretReference)) return new ResolvedEmbedding { Error = "Provider has no API key reference." };
            if (string.IsNullOrWhiteSpace(apiKey)) return new ResolvedEmbedding { Error = "Provider API key is not stored." };
        }

        return new ResolvedEmbedding
        {
            BaseUrl = baseUrl,
            Model = model,
            ApiKey = apiKey,
            ModelId = $"{provider.Driver}/{model}"
        };
    }

    private async Task<string> ReadContentAsync(string reference, CancellationToken cancellationToken)
    {
        await using var stream = await _content.OpenReadAsync(new ContentReference(reference, "", 0, "application/json"), cancellationToken).ConfigureAwait(false);
        using var reader = new StreamReader(stream);
        return await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
    }

    private static EmbeddingResult Unavailable(string detail) => new()
    {
        IsAvailable = false,
        Detail = detail
    };

    private sealed class ResolvedEmbedding
    {
        public string? BaseUrl { get; set; }
        public string? Model { get; set; }
        public string? ApiKey { get; set; }
        public string? ModelId { get; set; }
        public string? Error { get; set; }
    }
}

internal sealed class ModelProfileCatalogService : IModelProfileCatalogService
{
    private readonly IDbContextFactory<ModelControlDbContext> _dbFactory;
    private readonly IContentStore _content;
    private readonly ISecretStore _secrets;
    private readonly ITenantContextAccessor _tenant;

    public ModelProfileCatalogService(
        IDbContextFactory<ModelControlDbContext> dbFactory,
        IContentStore content,
        ISecretStore secrets,
        ITenantContextAccessor tenant)
    {
        _dbFactory = dbFactory;
        _content = content;
        _secrets = secrets;
        _tenant = tenant;
    }

    public async Task<SanitizedModelCatalogDto> GetSanitizedCatalogAsync(
        bool includeDisabled = false,
        CancellationToken cancellationToken = default)
    {
        var scope = _tenant.Current;
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);

        var providerRows = await db.Providers.AsNoTracking()
            .Where(x => x.TenantId == scope.TenantId
                && x.WorkspaceId == scope.WorkspaceId
                && x.DeletedAt == null
                && (includeDisabled || x.Enabled))
            .OrderBy(x => x.DisplayName)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var versionIds = providerRows.Select(x => x.CurrentVersionId).Distinct().ToArray();
        var versions = versionIds.Length == 0
            ? new Dictionary<Guid, ModelProviderVersionRecord>()
            : await db.ProviderVersions.AsNoTracking()
                .Where(x => versionIds.Contains(x.Id))
                .ToDictionaryAsync(x => x.Id, cancellationToken).ConfigureAwait(false);

        var providers = new List<SanitizedProviderCatalogItemDto>(providerRows.Count);
        foreach (var row in providerRows)
        {
            var cfg = versions.TryGetValue(row.CurrentVersionId, out var version)
                ? await ReadConfigAsync(version.ContentReference, cancellationToken).ConfigureAwait(false)
                : new Dictionary<string, JsonElement>();

            JsonElement Value(string key) => cfg.TryGetValue(key, out var v) ? v : default;
            string? String(string key) => Value(key).ValueKind == JsonValueKind.String ? Value(key).GetString() : null;
            string[] ArrayStrings(string key) => Value(key).ValueKind == JsonValueKind.Array
                ? Value(key).EnumerateArray().Select(x => x.GetString() ?? string.Empty).Where(x => x.Length > 0).ToArray()
                : [];

            var protocol = HarnessCatalog.ResolveProtocol(String("protocol"), row.Driver, String("channel"));
            var hasApiKey = !string.IsNullOrWhiteSpace(row.SecretReference)
                && await _secrets.ExistsAsync(row.SecretReference, cancellationToken).ConfigureAwait(false);

            IReadOnlyDictionary<string, ModelParameters> rawParameters;
            try
            {
                rawParameters = ModelParameters.ReadMap(Value("model_parameters"));
            }
            catch (ArgumentException)
            {
                rawParameters = new Dictionary<string, ModelParameters>(StringComparer.Ordinal);
            }

            var parameterSnapshots = rawParameters.ToDictionary(
                pair => pair.Key,
                pair => new ModelParametersSnapshotDto
                {
                    ReasoningEffort = pair.Value.ReasoningEffort,
                    Temperature = pair.Value.Temperature,
                    TopP = pair.Value.TopP,
                    MaxOutputTokens = pair.Value.MaxOutputTokens
                },
                StringComparer.Ordinal);

            IReadOnlyDictionary<string, ModelProfileDto> profiles;
            try
            {
                profiles = ModelProfile.ReadMap(Value("model_profiles"));
            }
            catch (ArgumentException)
            {
                profiles = new Dictionary<string, ModelProfileDto>(StringComparer.Ordinal);
            }

            providers.Add(new SanitizedProviderCatalogItemDto
            {
                Id = row.Id,
                Driver = row.Driver,
                Protocol = protocol,
                Channel = String("channel"),
                DisplayName = row.DisplayName,
                ConnectionKind = row.ConnectionKind,
                DefaultModel = String("model"),
                Models = ArrayStrings("models"),
                Capabilities = ArrayStrings("capabilities"),
                HasApiKey = hasApiKey,
                Enabled = row.Enabled,
                Revision = row.Revision,
                ModelProfiles = profiles,
                ModelParameters = parameterSnapshots
            });
        }

        var routeRows = await db.Routes.AsNoTracking()
            .Where(x => x.TenantId == scope.TenantId && x.WorkspaceId == scope.WorkspaceId && x.DeletedAt == null)
            .OrderBy(x => x.Purpose)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var routeVersionIds = routeRows.Select(x => x.CurrentVersionId).Distinct().ToArray();
        var routeVersions = routeVersionIds.Length == 0
            ? new Dictionary<Guid, ModelRouteVersionRecord>()
            : await db.RouteVersions.AsNoTracking()
                .Where(x => routeVersionIds.Contains(x.Id))
                .ToDictionaryAsync(x => x.Id, cancellationToken).ConfigureAwait(false);
        var candidateRows = routeVersionIds.Length == 0
            ? []
            : await db.RouteCandidates.AsNoTracking()
                .Where(x => routeVersionIds.Contains(x.RouteVersionId))
                .OrderBy(x => x.Position)
                .ToListAsync(cancellationToken).ConfigureAwait(false);
        var candidatesByVersion = candidateRows.GroupBy(x => x.RouteVersionId).ToDictionary(g => g.Key, g => g.ToArray());

        var routes = new List<SanitizedModelRouteDto>(routeRows.Count);
        foreach (var route in routeRows)
        {
            if (!routeVersions.TryGetValue(route.CurrentVersionId, out var version)) continue;
            var candidates = candidatesByVersion.TryGetValue(version.Id, out var list) ? list : [];
            routes.Add(new SanitizedModelRouteDto
            {
                Id = route.Id,
                Purpose = route.Purpose,
                Version = version.Version,
                Revision = route.Revision,
                Candidates = candidates.OrderBy(c => c.Position).Select(c => new SanitizedModelRouteCandidateDto
                {
                    Position = c.Position,
                    ProviderInstanceId = c.ProviderInstanceId,
                    Model = c.Model
                }).ToArray()
            });
        }

        var now = DateTimeOffset.UtcNow;
        var healthRows = await db.Health.AsNoTracking()
            .Where(x => x.TenantId == scope.TenantId && x.WorkspaceId == scope.WorkspaceId)
            .OrderBy(x => x.ProviderInstanceId)
            .ThenBy(x => x.Model)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var health = healthRows.Select(h => new SanitizedModelHealthDto
        {
            ProviderInstanceId = h.ProviderInstanceId,
            Model = h.Model,
            ConsecutiveFailures = h.ConsecutiveFailures,
            IsCooling = ModelHealthPolicy.IsCooling(h.CoolingUntil, now),
            CoolingUntil = h.CoolingUntil,
            LastCategory = h.LastCategory,
            UpdatedAt = h.UpdatedAt
        }).ToArray();

        return new SanitizedModelCatalogDto
        {
            Providers = providers,
            Routes = routes,
            Health = health
        };
    }

    public async Task<ModelProfileUpdateResultDto> UpdateModelProfileAsync(
        Guid providerId,
        string modelId,
        ModelProfileDto? profile,
        long? expectedRevision = null,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(modelId) || modelId != modelId.Trim() || modelId.Length > 256)
            throw new ModelProfileException(400, "invalid_model_profile", "modelId must be a non-empty trimmed string of at most 256 characters.");

        var normalizedProfile = profile is null ? null : ModelProfile.Normalize(profile);
        var scope = _tenant.Current;
        await using var db = await _dbFactory.CreateDbContextAsync(cancellationToken).ConfigureAwait(false);

        var row = await db.Providers.SingleOrDefaultAsync(
            x => x.Id == providerId && x.TenantId == scope.TenantId && x.WorkspaceId == scope.WorkspaceId && x.DeletedAt == null,
            cancellationToken).ConfigureAwait(false);
        if (row is null)
            throw new ModelProfileException(404, "not_found", $"Model provider '{providerId}' was not found.");

        if (expectedRevision is { } expected && row.Revision != expected)
            throw new ModelProfileException(412, "revision_conflict", $"Model provider revision conflict: expected {expected}, actual {row.Revision}.");

        var currentVersion = await db.ProviderVersions.AsNoTracking()
            .SingleOrDefaultAsync(x => x.Id == row.CurrentVersionId, cancellationToken).ConfigureAwait(false);
        var config = currentVersion is null
            ? new Dictionary<string, JsonElement>(StringComparer.Ordinal)
            : await ReadConfigAsync(currentVersion.ContentReference, cancellationToken).ConfigureAwait(false);

        config.Remove("api_key");
        config.Remove("clear_api_key");

        var existingProfiles = config.TryGetValue("model_profiles", out var profilesEl)
            ? new Dictionary<string, ModelProfileDto>(ModelProfile.ReadMap(profilesEl), StringComparer.Ordinal)
            : new Dictionary<string, ModelProfileDto>(StringComparer.Ordinal);

        if (normalizedProfile is null)
            existingProfiles.Remove(modelId);
        else
            existingProfiles[modelId] = normalizedProfile;

        if (existingProfiles.Count == 0)
            config.Remove("model_profiles");
        else
            config["model_profiles"] = JsonSerializer.SerializeToElement(existingProfiles);

        var serialized = JsonSerializer.Serialize(config);
        await using var stream = new MemoryStream(Encoding.UTF8.GetBytes(serialized));
        var stored = await _content.PutAsync(
            new ContentWriteRequest(scope.TenantId, scope.WorkspaceId, "model-config", "application/json", stream),
            cancellationToken).ConfigureAwait(false);

        var maxVersion = await db.ProviderVersions
            .Where(v => v.ProviderId == row.Id)
            .MaxAsync(v => (int?)v.Version, cancellationToken).ConfigureAwait(false) ?? 0;

        var now = DateTimeOffset.UtcNow;
        var version = new ModelProviderVersionRecord
        {
            Id = Guid.NewGuid(),
            ProviderId = row.Id,
            Version = maxVersion + 1,
            ContentReference = stored.Value,
            ContentHash = stored.Sha256,
            ContentLength = stored.Length,
            CreatedByPrincipalId = scope.PrincipalId,
            CreatedAt = now
        };
        row.Revision++;
        row.CurrentVersionId = version.Id;
        row.UpdatedByPrincipalId = scope.PrincipalId;
        row.UpdatedAt = now;
        db.ProviderVersions.Add(version);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return new ModelProfileUpdateResultDto
        {
            ProviderInstanceId = row.Id,
            Model = modelId,
            Profile = normalizedProfile,
            ModelProfiles = existingProfiles,
            Revision = row.Revision,
            UpdatedAt = row.UpdatedAt
        };
    }

    private async Task<Dictionary<string, JsonElement>> ReadConfigAsync(string reference, CancellationToken cancellationToken)
    {
        await using var stream = await _content.OpenReadAsync(
            new ContentReference(reference, "", 0, "application/json"),
            cancellationToken).ConfigureAwait(false);
        using var reader = new StreamReader(stream);
        var json = await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
        return string.IsNullOrWhiteSpace(json)
            ? new Dictionary<string, JsonElement>(StringComparer.Ordinal)
            : JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json)
              ?? new Dictionary<string, JsonElement>(StringComparer.Ordinal);
    }
}
