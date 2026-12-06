using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using TinadecCore.Abstractions.Ports;
using TinadecCore.Companion;
using TinadecCore.Persistence;
using Xunit;

namespace TinadecCore.Api.Tests;

public sealed class CompanionAvatarImageStoreTests
{
    private static readonly byte[] TinyPng =
    [
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
        0x89
    ];

    [Fact]
    public async Task UploadOpenAndDelete_PersistsRasterImageWithTenantIsolation()
    {
        var root = Path.Combine(Path.GetTempPath(), $"tinadec-avatar-img-{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);
        try
        {
            var paths = new StoragePaths(root, Options.Create(new TinadecPersistenceOptions { DataRoot = "data" }));
            var tenantA = new FixedTenantAccessor(Guid.NewGuid());
            var tenantB = new FixedTenantAccessor(Guid.NewGuid());
            var factory = new UnusedDbFactory();

            var storeA = new CompanionAvatarStore(factory, tenantA, paths);
            var storeB = new CompanionAvatarStore(factory, tenantB, paths);

            var dataUrl = $"data:image/png;base64,{Convert.ToBase64String(TinyPng)}";
            var uploaded = await storeA.UploadImageAsync(new CompanionAvatarImageUploadRequest(
                FileName: "my-bot.png",
                ContentType: "image/png",
                ContentBase64: dataUrl));

            using var json = JsonDocument.Parse(JsonSerializer.Serialize(uploaded));
            var id = json.RootElement.GetProperty("id").GetGuid();
            Assert.Equal("image/png", json.RootElement.GetProperty("content_type").GetString());
            Assert.Equal($"img:{id}", json.RootElement.GetProperty("avatar_value").GetString());
            Assert.Equal($"/api/v1/companion-avatars/images/{id}", json.RootElement.GetProperty("url").GetString());

            var servedA = await storeA.OpenImageAsync(id);
            Assert.NotNull(servedA);
            await using (servedA!.Stream)
            {
                Assert.Equal("image/png", servedA.ContentType);
                Assert.False(string.IsNullOrWhiteSpace(servedA.ETag));
                using var ms = new MemoryStream();
                await servedA.Stream.CopyToAsync(ms);
                Assert.Equal(TinyPng, ms.ToArray());
            }

            // Cross-tenant isolation: tenant B cannot read or delete tenant A's image.
            Assert.Null(await storeB.OpenImageAsync(id));
            Assert.False(await storeB.DeleteImageAsync(id));

            Assert.True(await storeA.DeleteImageAsync(id));
            Assert.Null(await storeA.OpenImageAsync(id));
            Assert.False(await storeA.DeleteImageAsync(id));
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public async Task UploadImage_RejectsSvgAndNonRasterPayloads()
    {
        var root = Path.Combine(Path.GetTempPath(), $"tinadec-avatar-reject-{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);
        try
        {
            var paths = new StoragePaths(root, Options.Create(new TinadecPersistenceOptions { DataRoot = "data" }));
            var store = new CompanionAvatarStore(new UnusedDbFactory(), new FixedTenantAccessor(Guid.NewGuid()), paths);

            var svgBase64 = Convert.ToBase64String(Encoding.UTF8.GetBytes("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"));
            var error = await Assert.ThrowsAsync<CompanionException>(() =>
                store.UploadImageAsync(new CompanionAvatarImageUploadRequest("evil.svg", "image/svg+xml", svgBase64)));

            Assert.Equal("avatar_image_unsupported_format", error.Code);
            Assert.Equal(400, error.StatusCode);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    private sealed class FixedTenantAccessor(Guid tenantId) : ITenantContextAccessor
    {
        public TenantContext Current { get; } = new(tenantId, Guid.NewGuid(), Guid.NewGuid(), "owner");
    }

    private sealed class UnusedDbFactory : IDbContextFactory<CompanionDbContext>
    {
        public CompanionDbContext CreateDbContext() => throw new NotSupportedException("Custom image storage does not require DB.");
    }
}
