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

        [Fact]
        public async Task UploadPhotoAsync_WhenFirstSavePartiallyWritesAndThrows_CleansFileAndLeavesMetadataUnset()
        {
            var data = CreateTestData(withExistingPhoto: false);
            data.Persistence.SaveBehavior = SaveFailureMode.WritePartiallyThenThrow;

            var result = await UploadAsync(data, PngSignature, "image/png");

            AssertSaveFailure(result);
            Assert.Equal(PhotoMetadataSnapshot.From(data.User), data.UnitOfWork.PersistedPhotoMetadata);
            Assert.Null(data.User.PhotoFileGuid);
            Assert.Null(data.User.PhotoAccessId);
            Assert.Null(data.User.PhotoMimeType);
            Assert.Null(data.User.PhotoSize);
            Assert.Null(data.User.PhotoUpdatedAt);
            Assert.NotNull(data.Persistence.LastSavedPhotoGuid);
            Assert.Empty(data.Persistence.PhotoGuids);
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenReplacementSaveFails_PreservesExistingMetadataAndPhoto()
        {
            var data = CreateTestData();
            data.Persistence.SaveBehavior = SaveFailureMode.ThrowBeforeWrite;

            var result = await UploadAsync(data, PngSignature, "image/png");

            AssertSaveFailure(result);
            await AssertExistingPhotoUnchangedAsync(data);
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenMetadataCommitFails_CleansNewPhotoAndPreservesExistingMetadata()
        {
            var data = CreateTestData();
            data.UnitOfWork.CompleteResult = 0;

            var result = await UploadAsync(data, PngSignature, "image/png");

            AssertSaveFailure(result);
            await AssertExistingPhotoUnchangedAsync(data);
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenDeletingOldPhotoFailsAfterCommit_ReturnsSuccessAndKeepsNewPhoto()
        {
            var data = CreateTestData();
            var oldPhotoGuid = data.InitialPhotoGuid!.Value;
            data.Persistence.ThrowOnDeletePhotoGuid = oldPhotoGuid;

            var result = await UploadAsync(data, PngSignature, "image/png");

            Assert.True(result.Succeeded);
            Assert.NotEqual(oldPhotoGuid, data.User.PhotoFileGuid);
            Assert.Equal("image/png", data.User.PhotoMimeType);
            Assert.Equal((ulong)PngSignature.Length, data.User.PhotoSize);
            Assert.NotEqual(data.InitialPhotoAccessId, data.User.PhotoAccessId);
            Assert.NotNull(data.User.PhotoUpdatedAt);
            Assert.Equal(PhotoMetadataSnapshot.From(data.User), data.UnitOfWork.PersistedPhotoMetadata);

            var newPhotoGuid = Assert.IsType<Guid>(data.User.PhotoFileGuid);
            Assert.Contains(oldPhotoGuid, data.Persistence.PhotoGuids);
            Assert.Contains(newPhotoGuid, data.Persistence.PhotoGuids);
            Assert.Equal(ExistingPhotoContent, data.Persistence.GetStoredContent(oldPhotoGuid));
            Assert.Equal(PngSignature, data.Persistence.GetStoredContent(newPhotoGuid));

            var (readResult, photo) = await data.Service.GetPhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);
            Assert.True(readResult.Succeeded);
            Assert.NotNull(photo);
            Assert.Equal("image/png", photo!.ContentType);
            await using var content = photo.Content;
            Assert.Equal(PngSignature, await ReadAllBytesAsync(content));
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenPartialSaveCleanupFails_ReturnsFailureAndKeepsRemainingPartialFile()
        {
            var data = CreateTestData(withExistingPhoto: false);
            data.Persistence.SaveBehavior = SaveFailureMode.WritePartiallyThenThrow;
            data.Persistence.ThrowOnDeleteOfLastSavedPhoto = true;

            var result = await UploadAsync(data, PngSignature, "image/png");

            AssertSaveFailure(result);
            Assert.Null(data.User.PhotoFileGuid);
            Assert.Null(data.User.PhotoAccessId);
            Assert.Null(data.User.PhotoMimeType);
            Assert.Null(data.User.PhotoSize);
            Assert.Null(data.User.PhotoUpdatedAt);
            Assert.Equal(PhotoMetadataSnapshot.From(data.User), data.UnitOfWork.PersistedPhotoMetadata);

            var partialPhotoGuid = Assert.IsType<Guid>(data.Persistence.LastSavedPhotoGuid);
            Assert.Equal(new[] { partialPhotoGuid }, data.Persistence.PhotoGuids);
            var partialContent = data.Persistence.GetStoredContent(partialPhotoGuid);
            Assert.NotEmpty(partialContent);
            Assert.NotEqual(PngSignature, partialContent);
        }

        [Fact]
        public async Task UploadPhotoAsync_WhenCommitAndNewPhotoCleanupFail_ReturnsFailureAndPreservesOldPhoto()
        {
            var data = CreateTestData();
            data.UnitOfWork.CompleteResult = 0;
            data.Persistence.ThrowOnDeleteOfLastSavedPhoto = true;

            var result = await UploadAsync(data, PngSignature, "image/png");

            AssertSaveFailure(result);
            Assert.Equal(data.InitialMetadata, PhotoMetadataSnapshot.From(data.User));
            Assert.Equal(data.InitialMetadata, data.UnitOfWork.PersistedPhotoMetadata);

            var oldPhotoGuid = Assert.IsType<Guid>(data.InitialPhotoGuid);
            Assert.Contains(oldPhotoGuid, data.Persistence.PhotoGuids);
            Assert.Equal(ExistingPhotoContent, data.Persistence.GetStoredContent(oldPhotoGuid));
            var unremovedNewPhotoGuid = Assert.IsType<Guid>(data.Persistence.LastSavedPhotoGuid);
            Assert.Contains(unremovedNewPhotoGuid, data.Persistence.PhotoGuids);
            Assert.Equal(PngSignature, data.Persistence.GetStoredContent(unremovedNewPhotoGuid));
        }

        [Fact]
        public async Task GetPhotoAsync_WhenUserIsMissing_ReturnsFailure()
        {
            var data = CreateTestData();
            data.UnitOfWork.RemoveUser(data.User);

            var (result, photo) = await data.Service.GetPhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Contains("User not found", result.Errors);
            Assert.Null(photo);
            Assert.Single(data.Persistence.PhotoGuids);
        }

        [Fact]
        public async Task GetPhotoAsync_WhenUserHasNoPhoto_ReturnsFailure()
        {
            var data = CreateTestData(withExistingPhoto: false);

            var (result, photo) = await data.Service.GetPhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Contains("User does not have profile photo", result.Errors);
            Assert.Null(photo);
        }

        [Fact]
        public async Task GetPhotoAsync_WhenPhotoExists_ReturnsStoredContentAndMimeType()
        {
            var data = CreateTestData();

            var (result, photo) = await data.Service.GetPhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);

            Assert.True(result.Succeeded);
            Assert.NotNull(photo);
            Assert.Equal("image/jpeg", photo!.ContentType);
            await using var content = photo.Content;
            Assert.Equal(ExistingPhotoContent, await ReadAllBytesAsync(content));
        }

        [Theory]
        [InlineData(null)]
        [InlineData("")]
        [InlineData("  ")]
        public async Task GetPhotoAsync_WhenMimeMetadataIsBlank_UsesDefaultContentType(string? mimeType)
        {
            var data = CreateTestData(photoMimeType: mimeType);

            var (result, photo) = await data.Service.GetPhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);

            Assert.True(result.Succeeded);
            Assert.NotNull(photo);
            Assert.Equal("application/octet-stream", photo!.ContentType);
            await using var content = photo.Content;
            Assert.Equal(ExistingPhotoContent, await ReadAllBytesAsync(content));
        }

        [Fact]
        public async Task GetPhotoAsync_WhenStorageReadThrows_PropagatesException()
        {
            var data = CreateTestData();
            data.Persistence.ThrowOnReadPhotoGuid = data.InitialPhotoGuid;

            await Assert.ThrowsAsync<IOException>(async () =>
            {
                await data.Service.GetPhotoAsync(data.User.Id, TestContext.Current.CancellationToken);
            });
        }

        [Fact]
        public async Task GetPhotoByAccessIdAsync_WhenAccessIdIsValid_ReturnsPhoto()
        {
            var data = CreateTestData();

            var (result, photo) = await data.Service.GetPhotoByAccessIdAsync(
                data.InitialPhotoAccessId!.Value,
                TestContext.Current.CancellationToken);

            Assert.True(result.Succeeded);
            Assert.NotNull(photo);
            Assert.Equal("image/jpeg", photo!.ContentType);
            await using var content = photo.Content;
            Assert.Equal(ExistingPhotoContent, await ReadAllBytesAsync(content));
        }

        [Fact]
        public async Task GetPhotoByAccessIdAsync_WhenAccessIdIsMissing_ReturnsFailure()
        {
            var data = CreateTestData();

            var (result, photo) = await data.Service.GetPhotoByAccessIdAsync(
                Guid.NewGuid(),
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Contains("Profile photo not found", result.Errors);
            Assert.Null(photo);
        }

        [Fact]
        public async Task GetPhotoByAccessIdAsync_WhenUserHasNoPhoto_ReturnsGetPhotoFailure()
        {
            var accessId = Guid.NewGuid();
            var data = CreateTestData(withExistingPhoto: false, photoAccessIdWithoutPhoto: accessId);

            var (result, photo) = await data.Service.GetPhotoByAccessIdAsync(
                accessId,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Contains("User does not have profile photo", result.Errors);
            Assert.Null(photo);
        }

        [Fact]
        public async Task DeletePhotoAsync_WhenUserIsMissing_ReturnsFailure()
        {
            var data = CreateTestData();
            data.UnitOfWork.RemoveUser(data.User);

            var result = await data.Service.DeletePhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Contains("User not found", result.Errors);
            Assert.Equal(data.InitialMetadata, data.UnitOfWork.PersistedPhotoMetadata);
            Assert.Equal(ExistingPhotoContent, data.Persistence.GetStoredContent(data.InitialPhotoGuid!.Value));
        }

        [Fact]
        public async Task DeletePhotoAsync_WhenUserHasNoPhoto_SucceedsWithoutChangingMetadata()
        {
            var data = CreateTestData(withExistingPhoto: false);

            var result = await data.Service.DeletePhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);

            Assert.True(result.Succeeded);
            Assert.Equal(data.InitialMetadata, PhotoMetadataSnapshot.From(data.User));
            Assert.Equal(data.InitialMetadata, data.UnitOfWork.PersistedPhotoMetadata);
            Assert.Empty(data.Persistence.PhotoGuids);
        }

        [Fact]
        public async Task DeletePhotoAsync_WhenPhotoExists_DeletesContentAndClearsMetadata()
        {
            var data = CreateTestData();

            var result = await data.Service.DeletePhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);

            Assert.True(result.Succeeded);
            Assert.Null(data.User.PhotoFileGuid);
            Assert.Null(data.User.PhotoAccessId);
            Assert.Null(data.User.PhotoMimeType);
            Assert.Null(data.User.PhotoSize);
            Assert.NotNull(data.User.PhotoUpdatedAt);
            Assert.Equal(PhotoMetadataSnapshot.From(data.User), data.UnitOfWork.PersistedPhotoMetadata);
            Assert.Empty(data.Persistence.PhotoGuids);
        }

        [Fact]
        public async Task DeletePhotoAsync_WhenStorageDeleteFails_ReturnsFailureAfterMetadataIsCleared()
        {
            var data = CreateTestData();
            var oldPhotoGuid = data.InitialPhotoGuid!.Value;
            data.Persistence.ThrowOnDeletePhotoGuid = oldPhotoGuid;

            var result = await data.Service.DeletePhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Contains("Profile photo metadata deleted but file cleanup failed", result.Errors);
            Assert.Null(data.User.PhotoFileGuid);
            Assert.Null(data.User.PhotoAccessId);
            Assert.Null(data.User.PhotoMimeType);
            Assert.Null(data.User.PhotoSize);
            Assert.NotNull(data.User.PhotoUpdatedAt);
            Assert.Equal(PhotoMetadataSnapshot.From(data.User), data.UnitOfWork.PersistedPhotoMetadata);
            Assert.Contains(oldPhotoGuid, data.Persistence.PhotoGuids);
            Assert.Equal(ExistingPhotoContent, data.Persistence.GetStoredContent(oldPhotoGuid));
        }

        [Fact]
        public async Task DeletePhotoAsync_WhenMetadataCommitFails_LeavesUncommittedEntityClearedAndPhotoStored()
        {
            var data = CreateTestData();
            data.UnitOfWork.CompleteResult = 0;
            var oldPhotoGuid = data.InitialPhotoGuid!.Value;

            var result = await data.Service.DeletePhotoAsync(
                data.User.Id,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Contains("Unable to delete profile photo", result.Errors);

            Assert.Null(data.User.PhotoFileGuid);
            Assert.Null(data.User.PhotoAccessId);
            Assert.Null(data.User.PhotoMimeType);
            Assert.Null(data.User.PhotoSize);
            Assert.NotNull(data.User.PhotoUpdatedAt);
            Assert.Equal(data.InitialMetadata, data.UnitOfWork.PersistedPhotoMetadata);

            Assert.Contains(oldPhotoGuid, data.Persistence.PhotoGuids);
            Assert.Equal(ExistingPhotoContent, data.Persistence.GetStoredContent(oldPhotoGuid));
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
            await AssertExistingPhotoUnchangedAsync(data);
        }

        private static void AssertSaveFailure(Result result)
        {
            Assert.False(result.Succeeded);
            Assert.Contains("Unable to save profile photo", result.Errors);
        }

        private static async Task AssertExistingPhotoUnchangedAsync(TestData data)
        {
            Assert.Equal(data.InitialMetadata, PhotoMetadataSnapshot.From(data.User));
            Assert.Equal(data.InitialMetadata, data.UnitOfWork.PersistedPhotoMetadata);
            var initialPhotoGuid = Assert.IsType<Guid>(data.InitialPhotoGuid);
            Assert.Equal(new[] { initialPhotoGuid }, data.Persistence.PhotoGuids);
            Assert.Equal(ExistingPhotoContent, data.Persistence.GetStoredContent(initialPhotoGuid));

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
            if (data.InitialPhotoGuid.HasValue)
                Assert.DoesNotContain(data.InitialPhotoGuid.Value, data.Persistence.PhotoGuids);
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

        private static TestData CreateTestData(
            long configuredMaximum = 0,
            bool withExistingPhoto = true,
            string? photoMimeType = "image/jpeg",
            Guid? photoAccessIdWithoutPhoto = null)
        {
            var unitOfWork = new ProfilePhotoUnitOfWork();
            var user = new ApplicationUser("photo-user", null, "photo-user-identity");

            Guid? initialPhotoGuid = null;
            Guid? initialPhotoAccessId = null;
            if (withExistingPhoto)
            {
                initialPhotoGuid = Guid.NewGuid();
                initialPhotoAccessId = Guid.NewGuid();
                user.PhotoFileGuid = initialPhotoGuid;
                user.PhotoAccessId = initialPhotoAccessId;
                user.PhotoMimeType = photoMimeType;
                user.PhotoSize = (ulong)ExistingPhotoContent.Length;
                user.PhotoUpdatedAt = new DateTime(2024, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            }
            else
            {
                initialPhotoAccessId = photoAccessIdWithoutPhoto;
                user.PhotoAccessId = photoAccessIdWithoutPhoto;
            }

            unitOfWork.AddUser(user);
            var initialMetadata = PhotoMetadataSnapshot.From(user);

            var persistence = new InMemoryProfilePhotoPersistenceService();
            if (initialPhotoGuid.HasValue)
                persistence.Seed(initialPhotoGuid.Value, ExistingPhotoContent);
            var service = new ProfilePhotoService(
                unitOfWork,
                persistence,
                Options.Create(new StorageSettings { ProfilePhotoMaxSizeBytes = configuredMaximum }));

            return new TestData(user, initialPhotoGuid, initialPhotoAccessId, initialMetadata, unitOfWork, persistence, service);
        }

        private sealed class TestData(
            ApplicationUser user,
            Guid? initialPhotoGuid,
            Guid? initialPhotoAccessId,
            PhotoMetadataSnapshot initialMetadata,
            ProfilePhotoUnitOfWork unitOfWork,
            InMemoryProfilePhotoPersistenceService persistence,
            ProfilePhotoService service)
        {
            public ApplicationUser User { get; } = user;
            public Guid? InitialPhotoGuid { get; } = initialPhotoGuid;
            public Guid? InitialPhotoAccessId { get; } = initialPhotoAccessId;
            public PhotoMetadataSnapshot InitialMetadata { get; } = initialMetadata;
            public ProfilePhotoUnitOfWork UnitOfWork { get; } = unitOfWork;
            public InMemoryProfilePhotoPersistenceService Persistence { get; } = persistence;
            public ProfilePhotoService Service { get; } = service;
        }

        private sealed record PhotoMetadataSnapshot(
            Guid? PhotoFileGuid,
            Guid? PhotoAccessId,
            string? PhotoMimeType,
            ulong? PhotoSize,
            DateTime? PhotoUpdatedAt)
        {
            public static PhotoMetadataSnapshot From(ApplicationUser user)
            {
                return new PhotoMetadataSnapshot(
                    user.PhotoFileGuid,
                    user.PhotoAccessId,
                    user.PhotoMimeType,
                    user.PhotoSize,
                    user.PhotoUpdatedAt);
            }
        }

        private sealed class ProfilePhotoUnitOfWork : IUnitOfWork
        {
            private readonly FakeUnitOfWork _inner = new();
            private ApplicationUser? _user;

            public int CompleteResult { get; set; } = 1;
            public PhotoMetadataSnapshot? PersistedPhotoMetadata { get; private set; }

            public void AddUser(ApplicationUser user)
            {
                _inner.GetRepository<ApplicationUser>().Add(user);
                _user = user;
                PersistedPhotoMetadata = PhotoMetadataSnapshot.From(user);
            }

            public void RemoveUser(ApplicationUser user)
            {
                _inner.GetRepository<ApplicationUser>().Remove(user);
            }

            public ICustomQueriesRepository CustomQueriesRepository() => _inner.CustomQueriesRepository();

            public IRepository<TEntity> Repository<TEntity>() where TEntity : BaseEntity
            {
                return _inner.Repository<TEntity>();
            }

            public Task<int> Complete(CancellationToken cancellationToken = default)
            {
                if (CompleteResult > 0 && _user is not null)
                    PersistedPhotoMetadata = PhotoMetadataSnapshot.From(_user);

                return Task.FromResult(CompleteResult);
            }
        }

        private enum SaveFailureMode
        {
            None,
            ThrowBeforeWrite,
            WritePartiallyThenThrow
        }

        private sealed class InMemoryProfilePhotoPersistenceService : IProfilePhotoPersistenceService
        {
            private readonly Dictionary<Guid, byte[]> _photos = new();

            public IReadOnlyCollection<Guid> PhotoGuids => _photos.Keys.ToArray();
            public SaveFailureMode SaveBehavior { get; set; }
            public Guid? LastSavedPhotoGuid { get; private set; }
            public Guid? ThrowOnDeletePhotoGuid { get; set; }
            public Guid? ThrowOnReadPhotoGuid { get; set; }
            public bool ThrowOnDeleteOfLastSavedPhoto { get; set; }

            public void Seed(Guid photoGuid, byte[] content)
            {
                _photos.Add(photoGuid, content.ToArray());
            }

            public byte[] GetStoredContent(Guid photoGuid)
            {
                return _photos[photoGuid].ToArray();
            }

            public async Task SavePhoto(int userId, Guid photoGuid, Stream data, CancellationToken cancellationToken = default)
            {
                LastSavedPhotoGuid = photoGuid;
                if (SaveBehavior == SaveFailureMode.ThrowBeforeWrite)
                    throw new IOException("Simulated photo save failure before writing");

                await using var buffer = new MemoryStream();
                await data.CopyToAsync(buffer, cancellationToken);
                var content = buffer.ToArray();
                if (SaveBehavior == SaveFailureMode.WritePartiallyThenThrow)
                {
                    var partialLength = Math.Max(1, content.Length / 2);
                    _photos[photoGuid] = content[..partialLength];
                    throw new IOException("Simulated photo save failure after a partial write");
                }

                _photos[photoGuid] = content;
            }

            public Task<Stream> GetPhotoStream(int userId, Guid photoGuid, CancellationToken cancellationToken = default)
            {
                if (photoGuid == ThrowOnReadPhotoGuid)
                    throw new IOException("Simulated photo read failure");

                if (!_photos.TryGetValue(photoGuid, out var content))
                    throw new FileNotFoundException($"Profile photo {photoGuid} was not found");

                return Task.FromResult<Stream>(new MemoryStream(content.ToArray(), writable: false));
            }

            public Task DeletePhoto(int userId, Guid photoGuid)
            {
                if (photoGuid == ThrowOnDeletePhotoGuid ||
                    (ThrowOnDeleteOfLastSavedPhoto && photoGuid == LastSavedPhotoGuid))
                {
                    throw new IOException("Simulated photo delete failure");
                }

                _photos.Remove(photoGuid);
                return Task.CompletedTask;
            }
        }
    }
}
