using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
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

        [Fact]
        public async Task CompleteFileAsync_WhenMetadataCommitSucceeds_CompletesFileAndInvalidatesCache()
        {
            var upload = await CreateReadyUploadAsync();
            upload.UnitOfWork.BeforeComplete = () =>
            {
                var (isDirty, isJunk) = GetCacheFlags(upload.UserId, upload.File.Id);
                Assert.True(isDirty);
                Assert.False(isJunk);
            };

            var result = await upload.Service.CompleteFileAsync(
                upload.UserId,
                upload.File.Id,
                TestContext.Current.CancellationToken);

            Assert.True(result.Succeeded);
            Assert.True(upload.PersistenceService.IsFinalized);
            Assert.Equal(FileStatus.Completed, upload.UnitOfWork.GetCommittedFileStatus(upload.File));
            Assert.False(upload.UnitOfWork.HasCommittedPartialFileInfo(upload.PartialFileInfo));
            Assert.Empty(upload.UnitOfWork.GetRepository<PartialFileInfo>().Items);

            var (isDirtyAfterCommit, isJunkAfterCommit) = GetCacheFlags(upload.UserId, upload.File.Id);
            Assert.False(isDirtyAfterCommit);
            Assert.True(isJunkAfterCommit);
        }

        [Fact]
        public async Task CompleteFileAsync_WhenStorageFinalizationThrows_LeavesUploadRetryable()
        {
            var upload = await CreateReadyUploadAsync();
            upload.PersistenceService.CommitException = new IOException("Simulated storage-finalization failure");

            await Assert.ThrowsAsync<IOException>(() => upload.Service.CompleteFileAsync(
                upload.UserId,
                upload.File.Id,
                TestContext.Current.CancellationToken));

            Assert.False(upload.PersistenceService.IsFinalized);
            Assert.Equal(FileStatus.Incomplete, upload.UnitOfWork.GetCommittedFileStatus(upload.File));
            Assert.True(upload.UnitOfWork.HasCommittedPartialFileInfo(upload.PartialFileInfo));
            await AssertCacheActiveAndDirtyAsync(upload);
        }

        [Fact]
        public async Task CompleteFileAsync_WhenMetadataCommitReturnsZero_ReturnsFailureAndKeepsUploadRetryable()
        {
            var upload = await CreateReadyUploadAsync();
            upload.UnitOfWork.EnqueueCompleteResult(0);

            var result = await upload.Service.CompleteFileAsync(
                upload.UserId,
                upload.File.Id,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.True(upload.PersistenceService.IsFinalized);
            Assert.Equal(FileStatus.Incomplete, upload.UnitOfWork.GetCommittedFileStatus(upload.File));
            Assert.True(upload.UnitOfWork.HasCommittedPartialFileInfo(upload.PartialFileInfo));
            Assert.Equal(new byte[] { 0x80 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            Assert.Equal(FileStatus.Incomplete, upload.File.FileStatus);
            Assert.Contains(upload.PartialFileInfo, upload.UnitOfWork.GetRepository<PartialFileInfo>().Items);
            await AssertCacheActiveAndDirtyAsync(upload);
        }

        [Fact]
        public async Task CompleteFileAsync_WhenMetadataCommitThrows_PropagatesAndKeepsUploadRetryable()
        {
            var upload = await CreateReadyUploadAsync();
            var partialInfoSaveResult = await upload.Service.UpdatePartialFileInfoAsync(
                upload.UserId,
                upload.File.Id);
            Assert.True(partialInfoSaveResult.Succeeded);
            var (isDirtyBeforeCompletion, isJunkBeforeCompletion) =
                GetCacheFlags(upload.UserId, upload.File.Id);
            Assert.False(isDirtyBeforeCompletion);
            Assert.False(isJunkBeforeCompletion);

            upload.UnitOfWork.EnqueueCompleteException(new IOException("Simulated metadata-commit failure"));

            await Assert.ThrowsAsync<IOException>(() => upload.Service.CompleteFileAsync(
                upload.UserId,
                upload.File.Id,
                TestContext.Current.CancellationToken));

            Assert.True(upload.PersistenceService.IsFinalized);
            Assert.Equal(FileStatus.Incomplete, upload.UnitOfWork.GetCommittedFileStatus(upload.File));
            Assert.True(upload.UnitOfWork.HasCommittedPartialFileInfo(upload.PartialFileInfo));
            Assert.Equal(FileStatus.Incomplete, upload.File.FileStatus);
            Assert.Contains(upload.PartialFileInfo, upload.UnitOfWork.GetRepository<PartialFileInfo>().Items);
            await AssertCacheActiveAndDirtyAsync(upload);
        }

        [Fact]
        public async Task CompleteFileAsync_AfterMetadataCommitFailure_CanBeRetried()
        {
            var upload = await CreateReadyUploadAsync();
            upload.UnitOfWork.EnqueueCompleteResult(0);

            var failedResult = await upload.Service.CompleteFileAsync(
                upload.UserId,
                upload.File.Id,
                TestContext.Current.CancellationToken);
            Assert.False(failedResult.Succeeded);
            await AssertCacheActiveAndDirtyAsync(upload);

            var retryResult = await upload.Service.CompleteFileAsync(
                upload.UserId,
                upload.File.Id,
                TestContext.Current.CancellationToken);

            Assert.True(retryResult.Succeeded);
            Assert.Equal(FileStatus.Completed, upload.UnitOfWork.GetCommittedFileStatus(upload.File));
            Assert.False(upload.UnitOfWork.HasCommittedPartialFileInfo(upload.PartialFileInfo));

            var (isDirtyAfterRetry, isJunkAfterRetry) = GetCacheFlags(upload.UserId, upload.File.Id);
            Assert.False(isDirtyAfterRetry);
            Assert.True(isJunkAfterRetry);
        }

        private static async Task AssertCacheActiveAndDirtyAsync(ReadyUpload upload)
        {
            var (missingChunksResult, missingChunks) = await upload.Service.GetMissingFileChunks(
                upload.UserId,
                upload.File.Id,
                TestContext.Current.CancellationToken);
            Assert.True(missingChunksResult.Succeeded);
            Assert.Empty(missingChunks);

            var (isDirty, isJunk) = GetCacheFlags(upload.UserId, upload.File.Id);
            Assert.True(isDirty);
            Assert.False(isJunk);
        }

        private static (bool IsDirty, bool IsJunk) GetCacheFlags(int userId, int fileId)
        {
            const BindingFlags InstanceMembers = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
            var cacheField = typeof(UploadService).GetField(
                "UserFileCache",
                BindingFlags.Static | BindingFlags.NonPublic);
            Assert.NotNull(cacheField);

            var cacheDictionary = cacheField!.GetValue(null);
            Assert.NotNull(cacheDictionary);
            var getValueMethod = cacheDictionary!.GetType().GetMethod("GetValueOrDefault", InstanceMembers);
            Assert.NotNull(getValueMethod);

            var cacheEntry = getValueMethod!.Invoke(cacheDictionary, new object[] { (userId, fileId) });
            Assert.NotNull(cacheEntry);
            var cacheEntryType = cacheEntry!.GetType();
            var isDirtyProperty = cacheEntryType.GetProperty("IsDirty", InstanceMembers);
            var isJunkProperty = cacheEntryType.GetProperty("IsJunk", InstanceMembers);
            Assert.NotNull(isDirtyProperty);
            Assert.NotNull(isJunkProperty);

            return (
                (bool)isDirtyProperty!.GetValue(cacheEntry)!,
                (bool)isJunkProperty!.GetValue(cacheEntry)!);
        }

        private static async Task<ReadyUpload> CreateReadyUploadAsync()
        {
            var userId = Interlocked.Increment(ref _nextUserId);
            var unitOfWork = new TransactionalFakeUnitOfWork();
            var fileGuid = Guid.NewGuid();
            var partialFileInfo = new PartialFileInfo
            {
                FileSize = 1,
                ChunkSize = 1,
                PersistenceMap = new byte[] { 0x80 }
            };
            var file = new FileEntity
            {
                UserId = userId,
                FileName = "complete.bin",
                MimeType = "application/octet-stream",
                Size = 1,
                FileGuid = fileGuid,
                FileStatus = FileStatus.Incomplete,
                PartialFileInfo = partialFileInfo
            };
            unitOfWork.GetRepository<FileEntity>().Add(file);
            partialFileInfo.FileId = file.Id;
            unitOfWork.GetRepository<PartialFileInfo>().Add(partialFileInfo);
            unitOfWork.CaptureCommittedState();

            var persistenceService = new CompletionFilePersistenceService();
            var service = new UploadService(
                unitOfWork,
                persistenceService,
                Options.Create(new StorageSettings()),
                new NoOpUserLocks(),
                new AllowAllGuardService());
            var uploadResult = await service.UploadFileChunk(
                userId,
                file.Id,
                0,
                new MemoryStream(new byte[] { 0xA5 }),
                TestContext.Current.CancellationToken);
            Assert.True(uploadResult.Succeeded);

            return new ReadyUpload(userId, file, partialFileInfo, unitOfWork, persistenceService, service);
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

        private sealed class CompletionFilePersistenceService : IFilePersistenceService
        {
            public Exception? CommitException { get; set; }
            public bool IsFinalized { get; private set; }

            public async Task SaveChunk(
                int userId,
                Guid fileGuid,
                int chunkIndex,
                int chunkSize,
                Stream data,
                CancellationToken cancellationToken = default)
            {
                using var buffer = new MemoryStream();
                await data.CopyToAsync(buffer, cancellationToken);
            }

            public Task CommitSavedChunks(
                int userId,
                Guid fileGuid,
                IEnumerable<int> chunkIndexes,
                string? fileContentType,
                bool isFileCompleted,
                CancellationToken cancellationToken = default)
            {
                if (CommitException is not null)
                    return Task.FromException(CommitException);

                if (isFileCompleted)
                    IsFinalized = true;

                return Task.CompletedTask;
            }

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

        private sealed class TransactionalFakeUnitOfWork : IUnitOfWork
        {
            private readonly FakeUnitOfWork _inner = new();
            private readonly Queue<CompleteOutcome> _completeOutcomes = new();
            private Dictionary<FileEntity, FileStatus> _committedFileStatuses = new();
            private HashSet<PartialFileInfo> _committedPartialFiles = new();
            private Dictionary<PartialFileInfo, byte[]> _committedPersistenceMaps = new();

            public Action? BeforeComplete { get; set; }

            public ICustomQueriesRepository CustomQueriesRepository() => _inner.CustomQueriesRepository();

            public IRepository<TEntity> Repository<TEntity>() where TEntity : webFileSharingSystem.Core.Entities.Common.BaseEntity =>
                _inner.Repository<TEntity>();

            public FakeRepository<TEntity> GetRepository<TEntity>()
                where TEntity : webFileSharingSystem.Core.Entities.Common.BaseEntity =>
                _inner.GetRepository<TEntity>();

            public void EnqueueCompleteResult(int result) =>
                _completeOutcomes.Enqueue(new CompleteOutcome(result, null));

            public void EnqueueCompleteException(Exception exception) =>
                _completeOutcomes.Enqueue(new CompleteOutcome(null, exception));

            public void CaptureCommittedState()
            {
                _committedFileStatuses = GetRepository<FileEntity>().Items
                    .ToDictionary(file => file, file => file.FileStatus);
                _committedPartialFiles = new HashSet<PartialFileInfo>(
                    GetRepository<PartialFileInfo>().Items);
                _committedPersistenceMaps = _committedPartialFiles.ToDictionary(
                    partialFileInfo => partialFileInfo,
                    partialFileInfo => partialFileInfo.PersistenceMap.ToArray());
            }

            public FileStatus GetCommittedFileStatus(FileEntity file) =>
                _committedFileStatuses[file];

            public bool HasCommittedPartialFileInfo(PartialFileInfo partialFileInfo) =>
                _committedPartialFiles.Contains(partialFileInfo);

            public byte[] GetCommittedPersistenceMap(PartialFileInfo partialFileInfo) =>
                _committedPersistenceMaps[partialFileInfo].ToArray();

            public Task<int> Complete(CancellationToken cancellationToken = default)
            {
                BeforeComplete?.Invoke();
                var outcome = _completeOutcomes.Count == 0
                    ? new CompleteOutcome(1, null)
                    : _completeOutcomes.Dequeue();

                if (outcome.Exception is not null)
                {
                    RestoreCommittedState();
                    return Task.FromException<int>(outcome.Exception);
                }

                var result = outcome.Result!.Value;
                if (result <= 0)
                    RestoreCommittedState();
                else
                    CaptureCommittedState();

                return Task.FromResult(result);
            }

            private void RestoreCommittedState()
            {
                foreach (var (file, status) in _committedFileStatuses)
                    file.FileStatus = status;

                var partialFileRepository = GetRepository<PartialFileInfo>();
                foreach (var partialFileInfo in partialFileRepository.Items.ToArray())
                {
                    if (!_committedPartialFiles.Contains(partialFileInfo))
                        partialFileRepository.Remove(partialFileInfo);
                }

                foreach (var partialFileInfo in _committedPartialFiles)
                {
                    if (!partialFileRepository.Items.Contains(partialFileInfo))
                        partialFileRepository.Add(partialFileInfo);
                }
            }

            private sealed record CompleteOutcome(int? Result, Exception? Exception);
        }

        private sealed class ReadyUpload
        {
            public ReadyUpload(
                int userId,
                FileEntity file,
                PartialFileInfo partialFileInfo,
                TransactionalFakeUnitOfWork unitOfWork,
                CompletionFilePersistenceService persistenceService,
                UploadService service)
            {
                UserId = userId;
                File = file;
                PartialFileInfo = partialFileInfo;
                UnitOfWork = unitOfWork;
                PersistenceService = persistenceService;
                Service = service;
            }

            public int UserId { get; }
            public FileEntity File { get; }
            public PartialFileInfo PartialFileInfo { get; }
            public TransactionalFakeUnitOfWork UnitOfWork { get; }
            public CompletionFilePersistenceService PersistenceService { get; }
            public UploadService Service { get; }
        }
    }
}
