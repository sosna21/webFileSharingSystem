using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Options;
using webFileSharingSystem.Core.Entities;
using webFileSharingSystem.Core.Interfaces;
using webFileSharingSystem.Core.Options;
using webFileSharingSystem.Core.Services;
using webFileSharingSystem.UnitTests.Helpers;
using Xunit;
using FileEntity = webFileSharingSystem.Core.Entities.File;

namespace webFileSharingSystem.UnitTests.Services
{
    public class UploadServiceTests
    {
        private static int _nextUserId = 100_000;

        [Fact]
        public async Task UploadFileChunk_WhenFirstSaveThrows_ChunkRemainsPendingAndRetrySucceeds()
        {
            var userId = Interlocked.Increment(ref _nextUserId);
            var fileGuid = Guid.NewGuid();
            var unitOfWork = new FakeUnitOfWork();
            var partialFileInfo = new PartialFileInfo
            {
                FileSize = 2,
                ChunkSize = 1,
                PersistenceMap = new byte[] { 0xC0 }
            };
            var file = new FileEntity
            {
                UserId = userId,
                FileName = "upload.bin",
                Size = 2,
                FileGuid = fileGuid,
                FileStatus = FileStatus.Incomplete,
                PartialFileInfo = partialFileInfo
            };
            unitOfWork.GetRepository<FileEntity>().Add(file);
            partialFileInfo.FileId = file.Id;

            var persistenceService = new FailFirstSaveFilePersistenceService();
            var service = new UploadService(
                unitOfWork,
                persistenceService,
                Options.Create(new StorageSettings()),
                new NoOpUserLocks(),
                new AllowAllGuardService());
            var cancellationToken = TestContext.Current.CancellationToken;

            await Assert.ThrowsAsync<IOException>(() => service.UploadFileChunk(
                userId,
                file.Id,
                0,
                new MemoryStream(new byte[] { 0xA5 }),
                cancellationToken));

            var (failedSaveResult, missingAfterFailure) =
                await service.GetMissingFileChunks(userId, file.Id, cancellationToken);
            Assert.True(failedSaveResult.Succeeded);
            Assert.Equal(new[] { 0, 1 }, missingAfterFailure);
            Assert.Null(persistenceService.GetStoredChunk(fileGuid, 0));

            var expectedChunk = new byte[] { 0xA5 };
            var retryResult = await service.UploadFileChunk(
                userId,
                file.Id,
                0,
                new MemoryStream(expectedChunk),
                cancellationToken);

            Assert.True(retryResult.Succeeded);
            Assert.Equal(expectedChunk, persistenceService.GetStoredChunk(fileGuid, 0));

            var (retryResultForMissingChunks, missingAfterRetry) =
                await service.GetMissingFileChunks(userId, file.Id, cancellationToken);
            Assert.True(retryResultForMissingChunks.Succeeded);
            Assert.Equal(new[] { 1 }, missingAfterRetry);
        }

        private sealed class FailFirstSaveFilePersistenceService : IFilePersistenceService
        {
            private readonly Dictionary<(Guid FileGuid, int ChunkIndex), byte[]> _storedChunks = new();
            private bool _failFirstSave = true;

            public async Task SaveChunk(
                int userId,
                Guid fileGuid,
                int chunkIndex,
                int chunkSize,
                Stream data,
                CancellationToken cancellationToken = default)
            {
                if (_failFirstSave)
                {
                    _failFirstSave = false;
                    throw new IOException("Simulated first chunk-save failure");
                }

                using var buffer = new MemoryStream();
                await data.CopyToAsync(buffer, cancellationToken);
                _storedChunks[(fileGuid, chunkIndex)] = buffer.ToArray();
            }

            public byte[]? GetStoredChunk(Guid fileGuid, int chunkIndex) =>
                _storedChunks.TryGetValue((fileGuid, chunkIndex), out var bytes) ? bytes : null;

            public Task CommitSavedChunks(
                int userId,
                Guid fileGuid,
                IEnumerable<int> chunkIndexes,
                string? fileContentType,
                bool isFileCompleted,
                CancellationToken cancellationToken = default) =>
                throw new NotSupportedException();

            public Task GetChunk(
                int userId,
                Guid fileGuid,
                int chunkSize,
                int chunkIndex,
                Stream outputStream,
                CancellationToken cancellationToken = default) =>
                throw new NotSupportedException();

            public Task<Stream> GetFileStream(
                int userId,
                Guid fileGuid,
                CancellationToken cancellationToken = default) =>
                throw new NotSupportedException();

            public Task GenerateNewFile(int userId, Guid fileGuid) =>
                throw new NotSupportedException();

            public Task DeleteExistingFile(int userId, Guid fileGuid) =>
                throw new NotSupportedException();
        }
    }
}
