using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using TinadecCore.AspNetCore.Auth;
using Xunit;

namespace TinadecCore.Api.Tests;

public sealed class DenvOfficialGitHubAuthTests
{
    private sealed class StubHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> handler) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => handler(request);
    }

    [Fact]
    public async Task DenvOfficialMode_BuildsGitHubStartUrl_ExchangesHandoff_RefreshesAndUpdatesProfile()
    {
        var opts = Options.Create(new TinadecOidcOptions
        {
            DenvOfficialUrl = "https://official.tinadec.test",
            RedirectUri = "http://127.0.0.1:48730/auth/callback",
        });

        Assert.True(opts.Value.IsDenvOfficialMode);
        Assert.True(opts.Value.Enabled);

        string? capturedExchangeBody = null;
        string? capturedRefreshBody = null;
        string? capturedProfileAuth = null;

        var http = new HttpClient(new StubHandler(async req =>
        {
            var path = req.RequestUri!.AbsolutePath;
            if (req.Method == HttpMethod.Post && path == "/api/v1/official/handoff/exchange")
            {
                capturedExchangeBody = await req.Content!.ReadAsStringAsync();
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(JsonSerializer.Serialize(new
                    {
                        access_token = "tnd_acc_1",
                        refresh_token = "tnd_ref_1",
                        expires_in = 900,
                        user = new
                        {
                            id = "usr_gh_42",
                            handle = "octocat",
                            display_name = "Octo Cat",
                            avatar_url = "https://avatars.githubusercontent.com/u/42?v=4",
                            email = "octo@tinadec.dev",
                        },
                    }), Encoding.UTF8, "application/json"),
                };
            }
            if (req.Method == HttpMethod.Post && path == "/api/v1/auth/refresh")
            {
                capturedRefreshBody = await req.Content!.ReadAsStringAsync();
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(JsonSerializer.Serialize(new
                    {
                        access_token = "tnd_acc_2",
                        refresh_token = "tnd_ref_2",
                        expires_in = 900,
                    }), Encoding.UTF8, "application/json"),
                };
            }
            if (req.Method == HttpMethod.Patch && path == "/api/v1/auth/me/profile")
            {
                capturedProfileAuth = req.Headers.Authorization?.ToString();
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(JsonSerializer.Serialize(new
                    {
                        user = new
                        {
                            id = "usr_gh_42",
                            handle = "octocat",
                            display_name = "Octo Updated",
                            avatar_url = "https://avatars.githubusercontent.com/u/42?v=4",
                            email = "octo@tinadec.dev",
                        },
                    }), Encoding.UTF8, "application/json"),
                };
            }
            return new HttpResponseMessage(HttpStatusCode.NotFound);
        }));

        var client = new OidcClient(opts, http);

        // 1. Authorization URL points to denv-official GitHub start with desktop_login intent and callback state
        var authUrl = await client.BuildAuthorizationUrlAsync("st_office_1", "nonce_unused", CancellationToken.None);
        Assert.StartsWith("https://official.tinadec.test/api/v1/auth/github/start?intent=desktop_login&return_to=", authUrl);
        Assert.Contains(Uri.EscapeDataString("http://127.0.0.1:48730/auth/callback?state=st_office_1"), authUrl);

        // 2. Exchange one-time ohc_* code returns Tinadec usr_* + raw GitHub avatar_url + tokens
        var exchanged = await client.ExchangeAsync("ohc_test_code_1", "nonce_unused", CancellationToken.None);
        Assert.NotNull(exchanged);
        Assert.Contains("\"intent\":\"desktop_login\"", capturedExchangeBody);
        Assert.Equal("usr_gh_42", exchanged!.Value.Identity.Subject);
        Assert.Equal("Octo Cat", exchanged.Value.Identity.Nickname);
        Assert.Equal("https://avatars.githubusercontent.com/u/42?v=4", exchanged.Value.Identity.AvatarUrl);
        Assert.Equal("octo@tinadec.dev", exchanged.Value.Identity.Email);
        Assert.Equal("tnd_acc_1", exchanged.Value.Tokens.AccessToken);
        Assert.Equal("tnd_ref_1", exchanged.Value.Tokens.RefreshToken);

        // 3. Refresh token rotation talks to /api/v1/auth/refresh
        var refreshed = await client.RefreshAsync("tnd_ref_1", CancellationToken.None);
        Assert.NotNull(refreshed);
        Assert.Contains("\"refresh_token\":\"tnd_ref_1\"", capturedRefreshBody);
        Assert.Equal("tnd_acc_2", refreshed!.AccessToken);
        Assert.Equal("tnd_ref_2", refreshed.RefreshToken);

        // 4. Profile update writes through to /api/v1/auth/me/profile
        var updated = await client.UpdateProfileAsync("tnd_acc_2", "usr_gh_42", "Octo Updated", null, CancellationToken.None);
        Assert.Equal("Bearer tnd_acc_2", capturedProfileAuth);
        Assert.Equal("Octo Updated", updated.Nickname);
        Assert.Equal("https://avatars.githubusercontent.com/u/42?v=4", updated.AvatarUrl);
    }
}
