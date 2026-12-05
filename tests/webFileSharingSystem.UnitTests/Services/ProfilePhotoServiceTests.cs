using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Options;
using webFileSharingSystem.Core.Entities;
using webFileSharingSystem.Core.Entities.Common;
using webFileSharingSystem.Core.Interfaces;
using webFileSharingSystem.Core.Options;
using webFileSharingSystem.Core.Services;
using webFileSharingSystem.UnitTests.Helpers;
using Xunit;

namespace webFileSharingSystem.UnitTests.Services
{
    public class ProfilePhotoServiceTests
    {
        private const long DefaultMaxPhotoSizeBytes = 5 * 1024 * 1024;
        private static readonly byte[] ExistingPhotoContent = [0xFF, 0xD8, 0xFF, 0x01];
        private static readonly byte[] PngSignature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        private static readonly byte[] WebpSignature = [0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50];

        [Fact]
        public async Task UploadPhotoAsync_WhenPngSignatureIsValid_StoresDetectedMimeType()
        {
            var data = CreateTestData();

            var result = await UploadAsync(data, PngSignature, "image/png");

            Assert.True(result.Succeeded);
            await AssertUploadedPhotoAsync(data, PngSignature, "image/png");
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenWebpSignatureIsValid_StoresDetectedMimeType()
        {
            var data = CreateTestData();

            var result = await UploadAsync(data, WebpSignature, "image/webp");

            Assert.True(result.Succeeded);
            await AssertUploadedPhotoAsync(data, WebpSignature, "image/webp");
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenContentTypeIsBlank_StoresDetectedMimeType()
        {
            var data = CreateTestData();

            var result = await UploadAsync(data, PngSignature, " ");

            Assert.True(result.Succeeded);
            await AssertUploadedPhotoAsync(data, PngSignature, "image/png");
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenSignatureAndContentTypeMismatch_PreservesExistingPhoto()
        {
            var data = CreateTestData();

            var result = await UploadAsync(data, PngSignature, "image/webp");

            await AssertRejectedUploadPreservesExistingPhotoAsync(data, result);
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenSignatureIsTruncated_PreservesExistingPhoto()
        {
            var data = CreateTestData();
            var truncatedPngSignature = PngSignature.Take(PngSignature.Length - 1).ToArray();

            var result = await UploadAsync(data, truncatedPngSignature, "image/png");

            await AssertRejectedUploadPreservesExistingPhotoAsync(data, result);
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenSignatureIsInvalid_PreservesExistingPhoto()
        {
            var data = CreateTestData();
            byte[] invalidSignature = [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07];

            var result = await UploadAsync(data, invalidSignature, "image/png");

            await AssertRejectedUploadPreservesExistingPhotoAsync(data, result);
        }

        [Theory]
        [InlineData(0L)]
        [InlineData(-1L)]
        public async Task UploadPhotoAsync_WhenDeclaredLengthIsNotPositive_PreservesExistingPhoto(long contentLength)
        {
            var data = CreateTestData();

            var result = await UploadAsync(data, PngSignature, "image/png", contentLength);

            await AssertRejectedUploadPreservesExistingPhotoAsync(data, result);
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenConfiguredMaximumIsExceeded_PreservesExistingPhoto()
        {
            const long configuredMaximum = 16;
            var data = CreateTestData(configuredMaximum);
            var oversizedPng = CreatePngContent((int)configuredMaximum + 1);

            var result = await UploadAsync(data, oversizedPng, "image/png");

            await AssertRejectedUploadPreservesExistingPhotoAsync(data, result);
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenContentLengthEqualsConfiguredMaximum_AcceptsUpload()
        {
            const long configuredMaximum = 16;
            var data = CreateTestData(configuredMaximum);
            var png = CreatePngContent((int)configuredMaximum);

            var result = await UploadAsync(data, png, "image/png");

            Assert.True(result.Succeeded);
            await AssertUploadedPhotoAsync(data, png, "image/png");
        }

        [Theory]
        [InlineData(0L)]
        [InlineData(-1L)]
        public async Task UploadPhotoAsync_WhenMaximumIsNonpositive_UsesDefaultLimit(long configuredMaximum)
        {
            var data = CreateTestData(configuredMaximum);
            var png = CreatePngContent((int)DefaultMaxPhotoSizeBytes);

            var result = await UploadAsync(data, png, "image/png");

            Assert.True(result.Succeeded);
            await AssertUploadedPhotoAsync(data, png, "image/png");
        }

        private static async Task<Result> UploadAsync(
            TestData data,
            byte[] content,
            string? contentType,
            long? contentLength = null)
        {
            using var stream = new MemoryStream(content);
            return await data.Service.UploadPhotoAsync(
                data.User.Id,
                contentType,
                contentLength ?? content.LongLength,
                stream,
                TestContext.Current.CancellationToken);
        }

        private static async Task AssertRejectedUploadPreservesExistingPhotoAsync(TestData data, Result result)
        {
            Assert.False(result.Succeeded);
            Assert.Equal(data.InitialPhotoGuid, data.User.PhotoFileGuid);
            Assert.Equal(data.InitialPhotoAccessId, data.User.PhotoAccessId);
            Assert.Equal("image/jpeg", data.User.PhotoMimeType);
            Assert.Equal((ulong)ExistingPhotoContent.Length, data.User.PhotoSize);
            Assert.Equal(data.InitialPhotoUpdatedAt, data.User.PhotoUpdatedAt);

            Assert.Equal(new[] { data.InitialPhotoGuid }, data.Persistence.PhotoGuids);
            var (readResult, photo) = await data.Service.GetPhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);
            Assert.True(readResult.Succeeded);
            Assert.NotNull(photo);
            await using var content = photo!.Content;
            Assert.Equal(ExistingPhotoContent, await ReadAllBytesAsync(content));
        }

        private static async Task AssertUploadedPhotoAsync(TestData data, byte[] expectedContent, string expectedMimeType)
        {
            Assert.NotEqual(data.InitialPhotoGuid, data.User.PhotoFileGuid);
            Assert.NotEqual(data.InitialPhotoAccessId, data.User.PhotoAccessId);
            Assert.Equal(expectedMimeType, data.User.PhotoMimeType);
            Assert.Equal((ulong)expectedContent.Length, data.User.PhotoSize);
            Assert.NotNull(data.User.PhotoUpdatedAt);

            var photoGuid = Assert.IsType<Guid>(data.User.PhotoFileGuid);
            Assert.DoesNotContain(data.InitialPhotoGuid, data.Persistence.PhotoGuids);
            Assert.Equal(new[] { photoGuid }, data.Persistence.PhotoGuids);

            var (readResult, photo) = await data.Service.GetPhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);
            Assert.True(readResult.Succeeded);
            Assert.NotNull(photo);
            Assert.Equal(expectedMimeType, photo!.ContentType);
            await using var content = photo.Content;
            Assert.Equal(expectedContent, await ReadAllBytesAsync(content));
        }

        private static async Task<byte[]> ReadAllBytesAsync(Stream stream)
        {
            await using var buffer = new MemoryStream();
            await stream.CopyToAsync(buffer, TestContext.Current.CancellationToken);
            return buffer.ToArray();
        }

        private static byte[] CreatePngContent(int length)
        {
            if (length < PngSignature.Length)
                throw new ArgumentOutOfRangeException(nameof(length));

            var content = new byte[length];
            PngSignature.CopyTo(content, 0);
            return content;
        }

        private static TestData CreateTestData(long configuredMaximum = 0)
        {
            var unitOfWork = new FakeUnitOfWork();
            var user = new ApplicationUser("photo-user", null, "photo-user-identity");
            unitOfWork.GetRepository<ApplicationUser>().Add(user);

            var initialPhotoGuid = Guid.NewGuid();
            var initialPhotoAccessId = Guid.NewGuid();
            var initialPhotoUpdatedAt = new DateTime(2024, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            user.PhotoFileGuid = initialPhotoGuid;
            user.PhotoAccessId = initialPhotoAccessId;
            user.PhotoMimeType = "image/jpeg";
            user.PhotoSize = (ulong)ExistingPhotoContent.Length;
            user.PhotoUpdatedAt = initialPhotoUpdatedAt;

            var persistence = new InMemoryProfilePhotoPersistenceService();
            persistence.Seed(initialPhotoGuid, ExistingPhotoContent);
            var service = new ProfilePhotoService(
                unitOfWork,
                persistence,
                Options.Create(new StorageSettings { ProfilePhotoMaxSizeBytes = configuredMaximum }));

            return new TestData(user, initialPhotoGuid, initialPhotoAccessId, initialPhotoUpdatedAt, persistence, service);
        }

        private sealed class TestData(
            ApplicationUser user,
            Guid initialPhotoGuid,
            Guid initialPhotoAccessId,
            DateTime initialPhotoUpdatedAt,
            InMemoryProfilePhotoPersistenceService persistence,
            ProfilePhotoService service)
        {
            public ApplicationUser User { get; } = user;
            public Guid InitialPhotoGuid { get; } = initialPhotoGuid;
            public Guid InitialPhotoAccessId { get; } = initialPhotoAccessId;
            public DateTime InitialPhotoUpdatedAt { get; } = initialPhotoUpdatedAt;
            public InMemoryProfilePhotoPersistenceService Persistence { get; } = persistence;
            public ProfilePhotoService Service { get; } = service;
        }

        private sealed class InMemoryProfilePhotoPersistenceService : IProfilePhotoPersistenceService
        {
            private readonly Dictionary<Guid, byte[]> _photos = new();

            public IReadOnlyCollection<Guid> PhotoGuids => _photos.Keys.ToArray();

            public void Seed(Guid photoGuid, byte[] content)
            {
                _photos.Add(photoGuid, content.ToArray());
            }

            public async Task SavePhoto(int userId, Guid photoGuid, Stream data, CancellationToken cancellationToken = default)
            {
                await using var buffer = new MemoryStream();
                await data.CopyToAsync(buffer, cancellationToken);
                _photos[photoGuid] = buffer.ToArray();
            }

            public Task<Stream> GetPhotoStream(int userId, Guid photoGuid, CancellationToken cancellationToken = default)
            {
                if (!_photos.TryGetValue(photoGuid, out var content))
                    throw new FileNotFoundException($"Profile photo {photoGuid} was not found");

                return Task.FromResult<Stream>(new MemoryStream(content.ToArray(), writable: false));
            }

            public Task DeletePhoto(int userId, Guid photoGuid)
            {
                _photos.Remove(photoGuid);
                return Task.CompletedTask;
            }
        }
    }
}
