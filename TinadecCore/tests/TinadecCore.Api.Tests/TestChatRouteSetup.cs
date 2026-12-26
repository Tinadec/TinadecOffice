using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using TinadecCore.Contracts.Dtos;
using TinadecCore.Runtime;

namespace TinadecCore.Api.Tests;

internal static class TestChatRouteSetup
{
    private static readonly JsonSerializerOptions SnakeJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };

    public static async Task<Guid> EnsureChatRouteAsync(
        HttpClient client,
        string model = "test-chat",
        string baseUrl = "http://127.0.0.1:59998/v1",
        string? apiKey = "sk-test-chat-key",
        bool forceNewProvider = false)
    {
        Guid providerId;
        var providers = await client.GetFromJsonAsync<JsonElement[]>("/api/v1/model-providers") ?? [];
        if (!forceNewProvider && providers.Length > 0)
        {
            providerId = providers[0].GetProperty("id").GetGuid();
        }
        else
        {
            var payload = new Dictionary<string, object?>
            {
                ["driver"] = "openai",
                ["display_name"] = "Test OpenAI Provider",
                ["connection_kind"] = "api-key",
                ["base_url"] = baseUrl,
                ["model"] = model,
                ["models"] = new[] { model },
                ["capabilities"] = new[] { "chat" },
                ["enabled"] = true
            };
            if (!string.IsNullOrEmpty(apiKey))
                payload["api_key"] = apiKey;

            using var createRes = await client.PostAsJsonAsync("/api/v1/model-providers", payload);
            Assert.Equal(HttpStatusCode.OK, createRes.StatusCode);
            var created = await createRes.Content.ReadFromJsonAsync<JsonElement>();
            providerId = created.GetProperty("id").GetGuid();
        }

        var routes = await client.GetFromJsonAsync<JsonElement[]>("/api/v1/model-routes") ?? [];
        var chatRoute = routes.FirstOrDefault(r =>
            r.TryGetProperty("purpose", out var p) && string.Equals(p.GetString(), "chat", StringComparison.OrdinalIgnoreCase));
        if (chatRoute.ValueKind == JsonValueKind.Object
            && chatRoute.TryGetProperty("candidates", out var existing)
            && existing.ValueKind == JsonValueKind.Array
            && existing.GetArrayLength() > 0)
        {
            return providerId;
        }

        var rev = chatRoute.ValueKind == JsonValueKind.Object && chatRoute.TryGetProperty("revision", out var revEl)
            ? revEl.GetInt64()
            : 0L;
        using var putReq = new HttpRequestMessage(HttpMethod.Put, "/api/v1/model-routes/chat")
        {
            Content = JsonContent.Create(new
            {
                candidates = new[] { new { provider_instance_id = providerId, model, position = 0 } }
            })
        };
        putReq.Headers.TryAddWithoutValidation("If-Match", $"\"{rev}\"");
        using var putRes = await client.SendAsync(putReq);
        Assert.Equal(HttpStatusCode.OK, putRes.StatusCode);
        return providerId;
    }

    public static async Task<Guid> EnsureChatRouteInServicesAsync(
        IServiceProvider services,
        string model = "gpt-4o-mini",
        string baseUrl = "http://127.0.0.1:59998/v1",
        string apiKey = "sk-test-chat-key",
        CancellationToken cancellationToken = default)
    {
        using var scope = services.CreateScope();
        var cp = scope.ServiceProvider.GetRequiredService<ControlPlaneService>();

        var listRes = await cp.ListProviders(cancellationToken);
        var listVal = Assert.IsAssignableFrom<IValueHttpResult>(listRes).Value!;
        var listJson = JsonSerializer.SerializeToElement(listVal, SnakeJson);

        Guid providerId;
        if (listJson.ValueKind == JsonValueKind.Array && listJson.GetArrayLength() > 0)
        {
            providerId = listJson[0].GetProperty("id").GetGuid();
        }
        else
        {
            var createRes = await cp.SaveProvider(JsonSerializer.SerializeToElement(new
            {
                driver = "openai",
                display_name = "Test OpenAI Provider",
                connection_kind = "api-key",
                base_url = baseUrl,
                model,
                models = new[] { model },
                api_key = apiKey,
                capabilities = new[] { "chat" },
                enabled = true
            }), id: null, ifMatch: null, cancellationToken);
            var createVal = Assert.IsAssignableFrom<IValueHttpResult>(createRes).Value!;
            var createJson = JsonSerializer.SerializeToElement(createVal, SnakeJson);
            providerId = createJson.GetProperty("id").GetGuid();
        }

        var routesRes = await cp.ListRoutes(cancellationToken);
        var routesVal = Assert.IsAssignableFrom<IValueHttpResult>(routesRes).Value!;
        var routesJson = JsonSerializer.SerializeToElement(routesVal, SnakeJson);
        JsonElement chatRoute = default;
        if (routesJson.ValueKind == JsonValueKind.Array)
        {
            foreach (var r in routesJson.EnumerateArray())
            {
                if (r.TryGetProperty("purpose", out var p) && string.Equals(p.GetString(), "chat", StringComparison.OrdinalIgnoreCase))
                {
                    chatRoute = r;
                    break;
                }
            }
        }
        if (chatRoute.ValueKind == JsonValueKind.Object
            && chatRoute.TryGetProperty("candidates", out var existing)
            && existing.ValueKind == JsonValueKind.Array
            && existing.GetArrayLength() > 0)
        {
            return providerId;
        }

        var rev = chatRoute.ValueKind == JsonValueKind.Object && chatRoute.TryGetProperty("revision", out var revEl)
            ? revEl.GetInt64()
            : 0L;
        var routeDto = JsonSerializer.Deserialize<ModelRouteWriteRequestDto>(
            JsonSerializer.Serialize(new
            {
                candidates = new[] { new { provider_instance_id = providerId, model, position = 0 } }
            }),
            SnakeJson)!;
        var saveRouteRes = await cp.SaveRoute("chat", routeDto, $"\"{rev}\"", cancellationToken);
        var saveRouteStatus = (saveRouteRes as IStatusCodeHttpResult)?.StatusCode ?? 200;
        Assert.Equal(200, saveRouteStatus);
        return providerId;
    }

    public sealed class HostedChatRouteSeeder(IServiceProvider services) : IHostedService
    {
        public Task StartAsync(CancellationToken cancellationToken) =>
            EnsureChatRouteInServicesAsync(services, cancellationToken: cancellationToken);

        public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
    }
}
