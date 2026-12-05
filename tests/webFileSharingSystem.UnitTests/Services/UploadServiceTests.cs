using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using webFileSharingSystem.Core.Entities;
using webFileSharingSystem.Core.Interfaces;
using webFileSharingSystem.Core.Options;
using webFileSharingSystem.Core.Specifications;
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
        public async Task UpdatePartialFileInfoAsync_WhenCommitSucceeds_PersistsBitmapAndClearsDirtyState()
        {
            var upload = await CreateReadyUploadAsync(chunkCount: 2);

            var result = await upload.Service.UpdatePartialFileInfoAsync(
                upload.UserId,
                upload.File.Id);

            Assert.True(result.Succeeded);
            Assert.Equal(new byte[] { 0x40 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            var (isDirty, isJunk) = GetCacheFlags(upload.UserId, upload.File.Id);
            Assert.False(isDirty);
            Assert.False(isJunk);
        }

        [Fact]
        public async Task UpdatePartialFileInfoAsync_WhenCommitReturnsZero_ReturnsFailureAndKeepsCacheDirty()
        {
            var upload = await CreateReadyUploadAsync(chunkCount: 2);
            upload.UnitOfWork.EnqueueCompleteResult(0);

            var result = await upload.Service.UpdatePartialFileInfoAsync(
                upload.UserId,
                upload.File.Id);

            Assert.False(result.Succeeded);
            Assert.Equal(new byte[] { 0xC0 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            AssertCacheDirtyAndActive(upload);
        }

        [Fact]
        public async Task UpdatePartialFileInfoAsync_WhenCommitThrows_PropagatesAndKeepsCacheDirty()
        {
            var upload = await CreateReadyUploadAsync(chunkCount: 2);
            upload.UnitOfWork.EnqueueCompleteException(new IOException("Simulated partial-info commit failure"));

            await Assert.ThrowsAsync<IOException>(() => upload.Service.UpdatePartialFileInfoAsync(
                upload.UserId,
                upload.File.Id));

            Assert.Equal(new byte[] { 0xC0 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            AssertCacheDirtyAndActive(upload);
        }

        [Fact]
        public async Task UpdatePartialFileInfoAsync_AfterFailedCommit_CanBeRetried()
        {
            var upload = await CreateReadyUploadAsync(chunkCount: 2);
            upload.UnitOfWork.EnqueueCompleteResult(0);

            var failedResult = await upload.Service.UpdatePartialFileInfoAsync(
                upload.UserId,
                upload.File.Id);
            Assert.False(failedResult.Succeeded);
            AssertCacheDirtyAndActive(upload);

            var retryResult = await upload.Service.UpdatePartialFileInfoAsync(
                upload.UserId,
                upload.File.Id);

            Assert.True(retryResult.Succeeded);
            Assert.Equal(new byte[] { 0x40 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            var (isDirty, isJunk) = GetCacheFlags(upload.UserId, upload.File.Id);
            Assert.False(isDirty);
            Assert.False(isJunk);
        }

        [Fact]
        public async Task UpdatePartialFileInfoAsync_WhenChunkChangesDuringCommit_KeepsDirtyUntilLatestBitmapIsPersisted()
        {
            var upload = await CreateReadyUploadAsync(chunkCount: 2);
            var completionStarted = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var releaseCompletion = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            upload.UnitOfWork.DuringCompleteAsync = async () =>
            {
                completionStarted.TrySetResult(true);
                await releaseCompletion.Task;
            };

            var persistenceTask = upload.Service.UpdatePartialFileInfoAsync(
                upload.UserId,
                upload.File.Id);
            try
            {
                await completionStarted.Task.WaitAsync(TestContext.Current.CancellationToken);

                var secondChunkTask = upload.Service.UploadFileChunk(
                    upload.UserId,
                    upload.File.Id,
                    1,
                    new MemoryStream(new byte[] { 0x5A }),
                    TestContext.Current.CancellationToken);
                Assert.False(secondChunkTask.IsCompleted);

                releaseCompletion.TrySetResult(true);
                var firstPersistenceResult = await persistenceTask;
                Assert.True(firstPersistenceResult.Succeeded);
                var secondChunkResult = await secondChunkTask;
                Assert.True(secondChunkResult.Succeeded);
            }
            finally
            {
                releaseCompletion.TrySetResult(true);
            }

            Assert.Equal(new byte[] { 0x40 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            AssertCacheDirtyAndActive(upload);

            upload.UnitOfWork.DuringCompleteAsync = null;
            var retryResult = await upload.Service.UpdatePartialFileInfoAsync(
                upload.UserId,
                upload.File.Id);

            Assert.True(retryResult.Succeeded);
            Assert.Equal(new byte[] { 0x00 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            var (isDirty, isJunk) = GetCacheFlags(upload.UserId, upload.File.Id);
            Assert.False(isDirty);
            Assert.False(isJunk);
        }

        [Fact]
        public async Task SaveCacheData_WhenStorageCommitThrows_RetainsDirtyStateAndRetries()
        {
            ClearUploadCache();
            var upload = await CreateReadyUploadAsync();
            upload.PersistenceService.FailNextPartialCommitFor(upload.File.FileGuid!.Value);

            await Assert.ThrowsAsync<IOException>(() => SaveCacheDataAsync(
                upload.UnitOfWork,
                upload.PersistenceService));

            AssertCacheDirtyAndActive(upload);
            Assert.Empty(upload.PersistenceService.GetCommittedChunkIndexes(upload.File.FileGuid.Value));

            await SaveCacheDataAsync(upload.UnitOfWork, upload.PersistenceService);

            Assert.Equal(new[] { 0 }, upload.PersistenceService.GetCommittedChunkIndexes(upload.File.FileGuid.Value));
            Assert.Equal(new byte[] { 0x00 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            AssertCacheCleanAndActive(upload);
        }

        [Fact]
        public async Task SaveCacheData_WhenCompleteReturnsZero_RetainsDirtyStateAndRetries()
        {
            ClearUploadCache();
            var upload = await CreateReadyUploadAsync();
            upload.UnitOfWork.EnqueueCompleteResult(0);

            await Assert.ThrowsAsync<InvalidOperationException>(() => SaveCacheDataAsync(
                upload.UnitOfWork,
                upload.PersistenceService));

            Assert.Equal(new byte[] { 0x80 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            AssertCacheDirtyAndActive(upload);

            await SaveCacheDataAsync(upload.UnitOfWork, upload.PersistenceService);

            Assert.Equal(new[] { 0 }, upload.PersistenceService.GetCommittedChunkIndexes(upload.File.FileGuid!.Value));
            Assert.Equal(new byte[] { 0x00 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            AssertCacheCleanAndActive(upload);
        }

        [Fact]
        public async Task SaveCacheData_WhenCompleteThrows_RetainsDirtyStateAndRetries()
        {
            ClearUploadCache();
            var upload = await CreateReadyUploadAsync();
            upload.UnitOfWork.EnqueueCompleteException(new IOException("Simulated database save failure"));

            await Assert.ThrowsAsync<IOException>(() => SaveCacheDataAsync(
                upload.UnitOfWork,
                upload.PersistenceService));

            Assert.Equal(new byte[] { 0x80 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            AssertCacheDirtyAndActive(upload);

            await SaveCacheDataAsync(upload.UnitOfWork, upload.PersistenceService);

            Assert.Equal(new[] { 0 }, upload.PersistenceService.GetCommittedChunkIndexes(upload.File.FileGuid!.Value));
            Assert.Equal(new byte[] { 0x00 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            AssertCacheCleanAndActive(upload);
        }

        [Fact]
        public async Task SaveCacheData_WhenFirstEntryStorageCommitThrows_LeavesAllEntriesRetryable()
        {
            ClearUploadCache();
            var first = await CreateReadyUploadAsync();
            var second = await AddReadyUploadAsync(first);
            first.PersistenceService.FailNextPartialCommit();

            await Assert.ThrowsAsync<IOException>(() => SaveCacheDataAsync(
                first.UnitOfWork,
                first.PersistenceService));

            AssertCacheDirtyAndActive(first);
            AssertCacheDirtyAndActive(second);

            await SaveCacheDataAsync(first.UnitOfWork, first.PersistenceService);

            Assert.Equal(new[] { 0 }, first.PersistenceService.GetCommittedChunkIndexes(first.File.FileGuid!.Value));
            Assert.Equal(new[] { 0 }, first.PersistenceService.GetCommittedChunkIndexes(second.File.FileGuid!.Value));
            AssertCacheCleanAndActive(first);
            AssertCacheCleanAndActive(second);
        }

        [Fact]
        public async Task SaveCacheData_WhenChunkArrivesDuringFlush_PersistsOnlyCommittedBitmapThenReconciles()
        {
            ClearUploadCache();
            var upload = await CreateReadyUploadAsync(chunkCount: 2);
            var storageCommitStarted = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var releaseStorageCommit = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            upload.PersistenceService.BeforePartialCommitAsync = async fileGuid =>
            {
                if (fileGuid == upload.File.FileGuid)
                {
                    storageCommitStarted.TrySetResult(true);
                    await releaseStorageCommit.Task;
                }
            };

            var flushTask = SaveCacheDataAsync(upload.UnitOfWork, upload.PersistenceService);
            try
            {
                await storageCommitStarted.Task.WaitAsync(TestContext.Current.CancellationToken);

                var concurrentChunkTask = upload.Service.UploadFileChunk(
                    upload.UserId,
                    upload.File.Id,
                    1,
                    new MemoryStream(new byte[] { 0x5A }),
                    TestContext.Current.CancellationToken);
                Assert.False(concurrentChunkTask.IsCompleted);

                releaseStorageCommit.TrySetResult(true);
                await flushTask;
                var chunkResult = await concurrentChunkTask;
                Assert.True(chunkResult.Succeeded);
            }
            finally
            {
                releaseStorageCommit.TrySetResult(true);
            }

            Assert.Equal(new[] { 0 }, upload.PersistenceService.GetCommittedChunkIndexes(upload.File.FileGuid!.Value));
            Assert.Equal(new byte[] { 0x40 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            AssertCacheDirtyAndActive(upload);

            upload.PersistenceService.BeforePartialCommitAsync = null;
            await SaveCacheDataAsync(upload.UnitOfWork, upload.PersistenceService);

            Assert.Equal(new[] { 0, 1 }, upload.PersistenceService.GetCommittedChunkIndexes(upload.File.FileGuid.Value));
            Assert.Equal(new byte[] { 0x00 }, upload.UnitOfWork.GetCommittedPersistenceMap(upload.PartialFileInfo));
            AssertCacheCleanAndActive(upload);
        }

        [Fact]
        public async Task SaveCacheData_AfterFailedFlush_PauseCannotClearTheFlushRetryMarker()
        {
            ClearUploadCache();
            var upload = await CreateReadyUploadAsync();
            upload.PersistenceService.FailNextPartialCommitFor(upload.File.FileGuid!.Value);

            await Assert.ThrowsAsync<IOException>(() => SaveCacheDataAsync(
                upload.UnitOfWork,
                upload.PersistenceService));

            var pauseResult = await upload.Service.UpdatePartialFileInfoAsync(
                upload.UserId,
                upload.File.Id);
            Assert.True(pauseResult.Succeeded);
            AssertCacheDirtyAndActive(upload);

            await SaveCacheDataAsync(upload.UnitOfWork, upload.PersistenceService);

            Assert.Equal(new[] { 0 }, upload.PersistenceService.GetCommittedChunkIndexes(upload.File.FileGuid.Value));
            AssertCacheCleanAndActive(upload);
        }

        [Fact]
        public async Task SaveCacheData_EvictsJunkOnlyCacheWhenZeroRowsAreSaved()
        {
            ClearUploadCache();
            var upload = await CreateReadyUploadAsync();
            upload.Service.CancelFileUpload(upload.UserId, upload.File.Id);
            upload.UnitOfWork.EnqueueCompleteResult(0);

            await SaveCacheDataAsync(upload.UnitOfWork, upload.PersistenceService);

            Assert.Null(upload.Service.GetCachedPartialFileInfo(upload.UserId, upload.File.Id));
        }

        [Fact]
        public async Task SaveCacheData_WhenDatabaseSaveFails_DoesNotEvictJunkUntilRetrySucceeds()
        {
            ClearUploadCache();
            var upload = await CreateReadyUploadAsync();
            upload.Service.CancelFileUpload(upload.UserId, upload.File.Id);
            var otherUpload = await AddReadyUploadAsync(upload);
            upload.UnitOfWork.EnqueueCompleteResult(0);

            await Assert.ThrowsAsync<InvalidOperationException>(() => SaveCacheDataAsync(
                upload.UnitOfWork,
                upload.PersistenceService));

            Assert.NotNull(upload.Service.GetCachedPartialFileInfo(upload.UserId, upload.File.Id));
            AssertCacheDirtyAndActive(otherUpload);

            await SaveCacheDataAsync(upload.UnitOfWork, upload.PersistenceService);

            Assert.Null(upload.Service.GetCachedPartialFileInfo(upload.UserId, upload.File.Id));
            AssertCacheCleanAndActive(otherUpload);
        }

        [Fact]
        public async Task RefreshUploadCacheService_WhenFlushFails_LogsAndRetriesUntilHostCancellation()
        {
            ClearUploadCache();
            var upload = await CreateReadyUploadAsync();
            upload.PersistenceService.FailNextPartialCommitFor(upload.File.FileGuid!.Value);
            using var loggerProvider = new RecordingLoggerProvider();
            var serviceProvider = new WorkerServiceProvider(
                upload.UnitOfWork,
                upload.PersistenceService,
                loggerProvider.CreateWorkerLogger());
            var worker = new RefreshUploadCacheService(serviceProvider);
            typeof(RefreshUploadCacheService)
                .GetField("_refreshInterval", BindingFlags.Instance | BindingFlags.NonPublic)!
                .SetValue(worker, TimeSpan.FromMilliseconds(10));

            using var cancellationSource = new CancellationTokenSource();
            await worker.StartAsync(cancellationSource.Token);
            try
            {
                await upload.UnitOfWork.SuccessfulComplete.Task.WaitAsync(
                    TimeSpan.FromSeconds(5),
                    TestContext.Current.CancellationToken);
                await WaitForCacheCleanAsync(upload);
                Assert.Equal(new[] { 0 }, upload.PersistenceService.GetCommittedChunkIndexes(upload.File.FileGuid.Value));
                Assert.True(loggerProvider.ErrorCount > 0);
                AssertCacheCleanAndActive(upload);
            }
            finally
            {
                cancellationSource.Cancel();
                await worker.StopAsync(CancellationToken.None);
            }

            Assert.Equal(1, loggerProvider.ErrorCount);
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

        [Fact]
        public async Task CreateNewFileAsync_WhenStorageInitializationThrows_DoesNotCommitMetadataOrQuota()
        {
            var fixture = CreateCreationFixture();
            fixture.PersistenceService.GenerateException = new IOException("Simulated storage initialization failure");
            fixture.PersistenceService.CreateStorageBeforeGenerateFailure = true;

            var (result, operationContext) = await fixture.Service.CreateNewFileAsync(
                fixture.UploaderId,
                fixture.TargetDirectory.Id,
                "new.bin",
                "application/octet-stream",
                fixture.UploadSize,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Contains("Problem during upload initialization", result.Errors);
            Assert.Null(operationContext);
            AssertUnchangedCommittedCreateState(fixture);

            var pendingFile = fixture.UnitOfWork.GetRepository<FileEntity>().Items
                .Single(file => file.FileName == "new.bin");
            Assert.Null(fixture.Service.GetCachedPartialFileInfo(fixture.UploaderId, pendingFile.Id));
            Assert.False(fixture.PersistenceService.ContainsStorage(fixture.PersistenceService.LastGeneratedFileGuid!.Value));
        }

        [Fact]
        public async Task CreateNewFileAsync_WhenMetadataCommitReturnsZero_CleansStorageAndDoesNotCommitChanges()
        {
            var fixture = CreateCreationFixture();
            fixture.UnitOfWork.BeforeComplete = () =>
                Assert.True(fixture.PersistenceService.ContainsStorage(
                    fixture.PersistenceService.LastGeneratedFileGuid!.Value));
            fixture.UnitOfWork.EnqueueCompleteResult(0);

            var (result, operationContext) = await fixture.Service.CreateNewFileAsync(
                fixture.UploaderId,
                fixture.TargetDirectory.Id,
                "new.bin",
                "application/octet-stream",
                fixture.UploadSize,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Contains("Problem during upload initialization", result.Errors);
            Assert.Null(operationContext);
            AssertUnchangedCommittedCreateState(fixture);
            Assert.False(fixture.PersistenceService.ContainsStorage(fixture.PersistenceService.LastGeneratedFileGuid!.Value));
            Assert.Null(fixture.Service.GetCachedPartialFileInfo(
                fixture.UploaderId,
                fixture.UnitOfWork.LastAttemptedFileIds.Except(fixture.UnitOfWork.CommittedFileIds).Single()));
        }

        [Fact]
        public async Task CreateNewFileAsync_WhenMetadataCommitThrows_CleansStorageAndPreservesCommitException()
        {
            var fixture = CreateCreationFixture();
            var commitException = new IOException("Simulated metadata-commit failure");
            fixture.UnitOfWork.EnqueueCompleteException(commitException);

            var thrownException = await Assert.ThrowsAsync<IOException>(() => fixture.Service.CreateNewFileAsync(
                fixture.UploaderId,
                fixture.TargetDirectory.Id,
                "new.bin",
                "application/octet-stream",
                fixture.UploadSize,
                TestContext.Current.CancellationToken));

            Assert.Same(commitException, thrownException);
            AssertUnchangedCommittedCreateState(fixture);
            Assert.False(fixture.PersistenceService.ContainsStorage(fixture.PersistenceService.LastGeneratedFileGuid!.Value));
            Assert.Null(fixture.Service.GetCachedPartialFileInfo(
                fixture.UploaderId,
                fixture.UnitOfWork.LastAttemptedFileIds.Except(fixture.UnitOfWork.CommittedFileIds).Single()));
        }

        [Fact]
        public async Task CreateNewFileAsync_WhenCleanupThrows_PreservesMetadataCommitException()
        {
            var fixture = CreateCreationFixture();
            var commitException = new IOException("Original metadata-commit failure");
            fixture.UnitOfWork.EnqueueCompleteException(commitException);
            fixture.PersistenceService.DeleteException = new IOException("Simulated storage-cleanup failure");

            var thrownException = await Assert.ThrowsAsync<IOException>(() => fixture.Service.CreateNewFileAsync(
                fixture.UploaderId,
                fixture.TargetDirectory.Id,
                "new.bin",
                "application/octet-stream",
                fixture.UploadSize,
                TestContext.Current.CancellationToken));

            Assert.Same(commitException, thrownException);
            Assert.IsType<IOException>(thrownException.Data["StorageCleanupFailure"]);
            Assert.True(fixture.PersistenceService.ContainsStorage(fixture.PersistenceService.LastGeneratedFileGuid!.Value));
            AssertUnchangedCommittedCreateState(fixture);
            Assert.Null(fixture.Service.GetCachedPartialFileInfo(
                fixture.UploaderId,
                fixture.UnitOfWork.LastAttemptedFileIds.Except(fixture.UnitOfWork.CommittedFileIds).Single()));
        }

        [Fact]
        public async Task CreateNewFileAsync_WhenSharedContextLookupThrows_KeepsCommittedFileAndStorage()
        {
            var fixture = CreateCreationFixture(sharedTarget: true);
            var lookupException = new IOException("Simulated shared-file lookup failure");
            fixture.UnitOfWork.SharedFileLookupException = lookupException;

            var thrownException = await Assert.ThrowsAsync<IOException>(() => fixture.Service.CreateNewFileAsync(
                fixture.UploaderId,
                fixture.TargetDirectory.Id,
                "new.bin",
                "application/octet-stream",
                fixture.UploadSize,
                TestContext.Current.CancellationToken));

            Assert.Same(lookupException, thrownException);
            var createdFile = fixture.UnitOfWork.GetRepository<FileEntity>().Items
                .Single(file => file.FileName == "new.bin");
            Assert.True(fixture.UnitOfWork.HasCommittedFile(createdFile));
            Assert.Equal(
                fixture.InitialCommittedFileCount + 1,
                fixture.UnitOfWork.CommittedFileCount);
            Assert.Equal(
                fixture.InitialCommittedPartialInfoCount + 1,
                fixture.UnitOfWork.CommittedPartialInfoCount);
            Assert.Equal(
                fixture.InitialUsedSpace + (ulong)fixture.UploadSize,
                fixture.UnitOfWork.GetCommittedUsedSpace(fixture.Owner));
            Assert.Equal(
                fixture.InitialRootSize + (ulong)fixture.UploadSize,
                fixture.UnitOfWork.GetCommittedFileSize(fixture.RootDirectory));
            Assert.Equal(
                fixture.InitialTargetSize + (ulong)fixture.UploadSize,
                fixture.UnitOfWork.GetCommittedFileSize(fixture.TargetDirectory));
            Assert.True(fixture.PersistenceService.ContainsStorage(createdFile.FileGuid!.Value));
            Assert.NotNull(fixture.Service.GetCachedPartialFileInfo(fixture.UploaderId, createdFile.Id));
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

        private static void AssertCacheDirtyAndActive(ReadyUpload upload)
        {
            Assert.NotNull(upload.Service.GetCachedPartialFileInfo(upload.UserId, upload.File.Id));
            var (isDirty, isJunk) = GetCacheFlags(upload.UserId, upload.File.Id);
            Assert.True(isDirty);
            Assert.False(isJunk);
        }

        private static void AssertCacheCleanAndActive(ReadyUpload upload)
        {
            Assert.NotNull(upload.Service.GetCachedPartialFileInfo(upload.UserId, upload.File.Id));
            var (isDirty, isJunk) = GetCacheFlags(upload.UserId, upload.File.Id);
            Assert.False(isDirty);
            Assert.False(isJunk);
        }

        private static async Task WaitForCacheCleanAsync(ReadyUpload upload)
        {
            var timeout = DateTime.UtcNow.AddSeconds(5);
            while (GetCacheFlags(upload.UserId, upload.File.Id).IsDirty && DateTime.UtcNow < timeout)
                await Task.Delay(1, TestContext.Current.CancellationToken);

            Assert.False(GetCacheFlags(upload.UserId, upload.File.Id).IsDirty);
        }

        private static Task SaveCacheDataAsync(
            TransactionalFakeUnitOfWork unitOfWork,
            IFilePersistenceService persistenceService)
        {
            var saveCacheData = typeof(UploadService).GetMethod(
                "SaveCacheData",
                BindingFlags.Static | BindingFlags.NonPublic);
            Assert.NotNull(saveCacheData);
            return (Task)saveCacheData!.Invoke(
                null,
                new object[] { unitOfWork, persistenceService, TestContext.Current.CancellationToken })!;
        }

        private static void ClearUploadCache()
        {
            var cacheField = typeof(UploadService).GetField(
                "UserFileCache",
                BindingFlags.Static | BindingFlags.NonPublic);
            Assert.NotNull(cacheField);
            var cache = cacheField!.GetValue(null);
            Assert.NotNull(cache);
            var removeMethod = cache!.GetType().GetMethod(
                "TryRemove",
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
            Assert.NotNull(removeMethod);

            foreach (var item in (IEnumerable)cache)
            {
                var key = item!.GetType().GetProperty("Key")!.GetValue(item);
                removeMethod!.Invoke(cache, new[] { key });
            }
        }

        private static void AssertUnchangedCommittedCreateState(CreationUpload fixture)
        {
            Assert.Equal(fixture.InitialCommittedFileCount, fixture.UnitOfWork.CommittedFileCount);
            Assert.Equal(fixture.InitialCommittedPartialInfoCount, fixture.UnitOfWork.CommittedPartialInfoCount);
            Assert.Equal(fixture.InitialUsedSpace, fixture.UnitOfWork.GetCommittedUsedSpace(fixture.Owner));
            Assert.Equal(fixture.InitialRootSize, fixture.UnitOfWork.GetCommittedFileSize(fixture.RootDirectory));
            Assert.Equal(fixture.InitialTargetSize, fixture.UnitOfWork.GetCommittedFileSize(fixture.TargetDirectory));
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

        private static async Task<ReadyUpload> CreateReadyUploadAsync(int chunkCount = 1)
        {
            var userId = Interlocked.Increment(ref _nextUserId);
            var unitOfWork = new TransactionalFakeUnitOfWork();
            var fileGuid = Guid.NewGuid();
            var partialFileInfo = new PartialFileInfo
            {
                FileSize = chunkCount,
                ChunkSize = 1,
                PersistenceMap = new byte[] { chunkCount == 1 ? (byte)0x80 : (byte)0xC0 }
            };
            var file = new FileEntity
            {
                UserId = userId,
                FileName = "complete.bin",
                MimeType = "application/octet-stream",
                Size = (ulong)chunkCount,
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

        private static async Task<ReadyUpload> AddReadyUploadAsync(ReadyUpload existingUpload)
        {
            var userId = Interlocked.Increment(ref _nextUserId);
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
                FileName = "another-upload.bin",
                MimeType = "application/octet-stream",
                Size = 1,
                FileGuid = fileGuid,
                FileStatus = FileStatus.Incomplete,
                PartialFileInfo = partialFileInfo
            };
            existingUpload.UnitOfWork.GetRepository<FileEntity>().Add(file);
            partialFileInfo.FileId = file.Id;
            existingUpload.UnitOfWork.GetRepository<PartialFileInfo>().Add(partialFileInfo);
            existingUpload.UnitOfWork.CaptureCommittedState();

            var service = new UploadService(
                existingUpload.UnitOfWork,
                existingUpload.PersistenceService,
                Options.Create(new StorageSettings()),
                new NoOpUserLocks(),
                new AllowAllGuardService());
            var uploadResult = await service.UploadFileChunk(
                userId,
                file.Id,
                0,
                new MemoryStream(new byte[] { 0xA6 }),
                TestContext.Current.CancellationToken);
            Assert.True(uploadResult.Succeeded);

            return new ReadyUpload(
                userId,
                file,
                partialFileInfo,
                existingUpload.UnitOfWork,
                existingUpload.PersistenceService,
                service);
        }

        private static CreationUpload CreateCreationFixture(bool sharedTarget = false)
        {
            var ownerId = Interlocked.Increment(ref _nextUserId);
            var uploaderId = sharedTarget ? Interlocked.Increment(ref _nextUserId) : ownerId;
            var unitOfWork = new TransactionalFakeUnitOfWork();
            var userRepository = unitOfWork.GetRepository<ApplicationUser>();
            var owner = CreateApplicationUser(ownerId, "upload-owner");
            userRepository.Add(owner);
            if (sharedTarget)
                userRepository.Add(CreateApplicationUser(uploaderId, "upload-guest"));

            var rootDirectory = new FileEntity
            {
                UserId = ownerId,
                FileName = "root",
                IsDirectory = true,
                FileStatus = FileStatus.Completed,
                Size = 120
            };
            unitOfWork.GetRepository<FileEntity>().Add(rootDirectory);

            var targetDirectory = new FileEntity
            {
                UserId = ownerId,
                ParentId = rootDirectory.Id,
                FileName = "target",
                IsDirectory = true,
                FileStatus = FileStatus.Completed,
                Size = 60
            };
            unitOfWork.GetRepository<FileEntity>().Add(targetDirectory);
            unitOfWork.CaptureCommittedState();

            var persistenceService = new CompletionFilePersistenceService();
            var service = new UploadService(
                unitOfWork,
                persistenceService,
                Options.Create(new StorageSettings()),
                new NoOpUserLocks(),
                new AllowAllGuardService());

            return new CreationUpload(
                uploaderId,
                owner,
                rootDirectory,
                targetDirectory,
                7,
                unitOfWork,
                persistenceService,
                service);
        }

        private static ApplicationUser CreateApplicationUser(int id, string name)
        {
            var user = new ApplicationUser(name, null, $"identity-{id}", quota: 10_000)
            {
                UsedSpace = 23
            };
            typeof(webFileSharingSystem.Core.Entities.Common.BaseEntity)
                .GetProperty("Id", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)!
                .SetValue(user, id);
            return user;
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
            private readonly HashSet<Guid> _storedFiles = new();

            public Exception? CommitException { get; set; }
            public Exception? GenerateException { get; set; }
            public Exception? DeleteException { get; set; }
            public bool CreateStorageBeforeGenerateFailure { get; set; }
            public bool IsFinalized { get; private set; }
            public Guid? LastGeneratedFileGuid { get; private set; }
            private readonly HashSet<Guid> _failNextPartialCommitFor = new();
            private readonly Dictionary<Guid, int[]> _committedChunkIndexes = new();
            private bool _failAnyNextPartialCommit;
            public Func<Guid, Task>? BeforePartialCommitAsync { get; set; }

            public bool ContainsStorage(Guid fileGuid) => _storedFiles.Contains(fileGuid);

            public void FailNextPartialCommit() => _failAnyNextPartialCommit = true;

            public void FailNextPartialCommitFor(Guid fileGuid) => _failNextPartialCommitFor.Add(fileGuid);

            public int[] GetCommittedChunkIndexes(Guid fileGuid) =>
                _committedChunkIndexes.TryGetValue(fileGuid, out var chunkIndexes)
                    ? chunkIndexes.ToArray()
                    : Array.Empty<int>();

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

            public async Task CommitSavedChunks(
                int userId,
                Guid fileGuid,
                IEnumerable<int> chunkIndexes,
                string? fileContentType,
                bool isFileCompleted,
                CancellationToken cancellationToken = default)
            {
                if (isFileCompleted)
                {
                    if (CommitException is not null)
                        throw CommitException;

                    IsFinalized = true;
                    return;
                }

                await (BeforePartialCommitAsync?.Invoke(fileGuid) ?? Task.CompletedTask);
                if (_failAnyNextPartialCommit || _failNextPartialCommitFor.Remove(fileGuid))
                {
                    _failAnyNextPartialCommit = false;
                    throw new IOException("Simulated partial storage commit failure");
                }

                _committedChunkIndexes[fileGuid] = chunkIndexes.ToArray();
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

            public Task GenerateNewFile(int userId, Guid fileGuid)
            {
                LastGeneratedFileGuid = fileGuid;
                if (GenerateException is not null)
                {
                    if (CreateStorageBeforeGenerateFailure)
                        _storedFiles.Add(fileGuid);

                    return Task.FromException(GenerateException);
                }

                _storedFiles.Add(fileGuid);
                return Task.CompletedTask;
            }

            public Task DeleteExistingFile(int userId, Guid fileGuid)
            {
                if (DeleteException is not null)
                    return Task.FromException(DeleteException);

                _storedFiles.Remove(fileGuid);
                return Task.CompletedTask;
            }
        }

        private sealed class TransactionalFakeUnitOfWork : IUnitOfWork
        {
            private readonly FakeUnitOfWork _inner = new();
            private readonly TransactionalFakeCustomQueriesRepository _customQueriesRepository;
            private readonly Queue<CompleteOutcome> _completeOutcomes = new();
            private HashSet<FileEntity> _committedFiles = new();
            private Dictionary<FileEntity, FileState> _committedFileStates = new();
            private HashSet<ApplicationUser> _committedUsers = new();
            private Dictionary<ApplicationUser, UserState> _committedUserStates = new();
            private HashSet<PartialFileInfo> _committedPartialFiles = new();
            private Dictionary<PartialFileInfo, byte[]> _committedPersistenceMaps = new();

            public TransactionalFakeUnitOfWork()
            {
                _customQueriesRepository = new TransactionalFakeCustomQueriesRepository(
                    _inner.GetRepository<FileEntity>());
            }

            public Action? BeforeComplete { get; set; }
            public TaskCompletionSource<bool> SuccessfulComplete { get; } =
                new(TaskCreationOptions.RunContinuationsAsynchronously);
            public Exception? SharedFileLookupException
            {
                get => _customQueriesRepository.SharedFileLookupException;
                set => _customQueriesRepository.SharedFileLookupException = value;
            }

            public ICustomQueriesRepository CustomQueriesRepository() => _customQueriesRepository;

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
                var fileRepository = GetRepository<FileEntity>();
                var newFilePartialInfos = fileRepository.Items
                    .Where(file => !_committedFiles.Contains(file) && file.PartialFileInfo is not null)
                    .Select(file => file.PartialFileInfo!)
                    .ToArray();
                _committedFiles = new HashSet<FileEntity>(fileRepository.Items);
                _committedFileStates = fileRepository.Items.ToDictionary(
                    file => file,
                    file => new FileState(
                        file.FileStatus,
                        file.Size,
                        file.UserId,
                        file.ParentId,
                        file.FileName,
                        file.IsDirectory,
                        file.PartialFileInfo));

                var userRepository = GetRepository<ApplicationUser>();
                _committedUsers = new HashSet<ApplicationUser>(userRepository.Items);
                _committedUserStates = userRepository.Items.ToDictionary(
                    user => user,
                    user => new UserState(user.UsedSpace, user.Quota));

                _committedPartialFiles = new HashSet<PartialFileInfo>(
                    GetRepository<PartialFileInfo>().Items);
                _committedPartialFiles.UnionWith(newFilePartialInfos);
                _committedPersistenceMaps = _committedPartialFiles.ToDictionary(
                    partialFileInfo => partialFileInfo,
                    partialFileInfo => partialFileInfo.PersistenceMap.ToArray());
            }

            public int CommittedFileCount => _committedFiles.Count;
            public int CommittedPartialInfoCount => _committedPartialFiles.Count;
            public int[] CommittedFileIds => _committedFiles.Select(file => file.Id).ToArray();
            public int[] LastAttemptedFileIds { get; private set; } = Array.Empty<int>();

            public bool HasCommittedFile(FileEntity file) => _committedFiles.Contains(file);

            public ulong GetCommittedUsedSpace(ApplicationUser user) =>
                _committedUserStates[user].UsedSpace;

            public ulong GetCommittedFileSize(FileEntity file) =>
                _committedFileStates[file].Size;

            public FileStatus GetCommittedFileStatus(FileEntity file) =>
                _committedFileStates[file].FileStatus;

            public bool HasCommittedPartialFileInfo(PartialFileInfo partialFileInfo) =>
                _committedPartialFiles.Contains(partialFileInfo);

            public byte[] GetCommittedPersistenceMap(PartialFileInfo partialFileInfo) =>
                _committedPersistenceMaps[partialFileInfo].ToArray();

            public Func<Task>? DuringCompleteAsync { get; set; }

            public async Task<int> Complete(CancellationToken cancellationToken = default)
            {
                BeforeComplete?.Invoke();
                LastAttemptedFileIds = GetRepository<FileEntity>().Items
                    .Select(file => file.Id)
                    .ToArray();
                var outcome = _completeOutcomes.Count == 0
                    ? new CompleteOutcome(1, null)
                    : _completeOutcomes.Dequeue();
                var persistenceMapsAtStart = GetRepository<PartialFileInfo>().Items
                    .ToDictionary(
                        partialFileInfo => partialFileInfo,
                        partialFileInfo => partialFileInfo.PersistenceMap.ToArray());

                if (DuringCompleteAsync is not null)
                    await DuringCompleteAsync();

                if (outcome.Exception is not null)
                {
                    RestoreCommittedState();
                    throw outcome.Exception;
                }

                var result = outcome.Result!.Value;
                if (result <= 0)
                    RestoreCommittedState();
                else
                {
                    CaptureCommittedState();
                    foreach (var (partialFileInfo, persistenceMap) in persistenceMapsAtStart)
                    {
                        if (_committedPersistenceMaps.ContainsKey(partialFileInfo))
                            _committedPersistenceMaps[partialFileInfo] = persistenceMap;
                    }

                    SuccessfulComplete.TrySetResult(true);
                }

                return result;
            }

            private void RestoreCommittedState()
            {
                var fileRepository = GetRepository<FileEntity>();
                foreach (var file in fileRepository.Items.ToArray())
                {
                    if (!_committedFiles.Contains(file))
                        fileRepository.Remove(file);
                }

                foreach (var file in _committedFiles)
                {
                    if (!fileRepository.Items.Contains(file))
                        fileRepository.Add(file);

                    var state = _committedFileStates[file];
                    file.FileStatus = state.FileStatus;
                    file.Size = state.Size;
                    file.UserId = state.UserId;
                    file.ParentId = state.ParentId;
                    file.FileName = state.FileName;
                    file.IsDirectory = state.IsDirectory;
                    file.PartialFileInfo = state.PartialFileInfo;
                }

                var userRepository = GetRepository<ApplicationUser>();
                foreach (var user in userRepository.Items.ToArray())
                {
                    if (!_committedUsers.Contains(user))
                        userRepository.Remove(user);
                }

                foreach (var user in _committedUsers)
                {
                    if (!userRepository.Items.Contains(user))
                        userRepository.Add(user);

                    var state = _committedUserStates[user];
                    user.UsedSpace = state.UsedSpace;
                    user.Quota = state.Quota;
                }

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

            private sealed record FileState(
                FileStatus FileStatus,
                ulong Size,
                int UserId,
                int? ParentId,
                string FileName,
                bool IsDirectory,
                PartialFileInfo? PartialFileInfo);

            private sealed record UserState(ulong UsedSpace, ulong Quota);

            private sealed record CompleteOutcome(int? Result, Exception? Exception);
        }

        private sealed class TransactionalFakeCustomQueriesRepository : ICustomQueriesRepository
        {
            private readonly FakeCustomQueriesRepository _inner;

            public TransactionalFakeCustomQueriesRepository(FakeRepository<FileEntity> fileRepository)
            {
                _inner = new FakeCustomQueriesRepository(fileRepository);
            }

            public Exception? SharedFileLookupException { get; set; }

            public Task<IEnumerable<FilePathPart>> FindPathToAllParentsForUserFile(
                int fileId,
                CancellationToken cancellationToken = default) =>
                _inner.FindPathToAllParentsForUserFile(fileId, cancellationToken);

            public Task<IEnumerable<FilePathPart>> FindPathToAllParentForSharedFile(
                int userId,
                int fileId,
                CancellationToken cancellationToken = default) =>
                _inner.FindPathToAllParentForSharedFile(userId, fileId, cancellationToken);

            public Task<List<FileEntity>> GetListOfAllChildrenAsFiles(
                int parentId,
                CancellationToken cancellationToken = default) =>
                _inner.GetListOfAllChildrenAsFiles(parentId, cancellationToken);

            public Task<FileAccessMode?> GetSharedFileAccessMode(
                int fileId,
                int userId,
                CancellationToken cancellationToken = default) =>
                _inner.GetSharedFileAccessMode(fileId, userId, cancellationToken);

            public Task<List<FileEntity>> GetListOfAllParentsAsFiles(
                int parentId,
                CancellationToken cancellationToken = default) =>
                _inner.GetListOfAllParentsAsFiles(parentId, cancellationToken);

            public Task<List<FileEntity>> GetListOfAllFilesFromLocations(
                IList<int> fileIds,
                CancellationToken cancellationToken = default) =>
                _inner.GetListOfAllFilesFromLocations(fileIds, cancellationToken);

            public IQueryable<FileEntity> GetFilteredListOfAllChildrenAsFilesQuery(
                int parentId,
                ISpecification<FileEntity> spec) =>
                _inner.GetFilteredListOfAllChildrenAsFilesQuery(parentId, spec);

            public IQueryable<FileEntity> GetListOfFilesSharedByUserIdQuery(
                int userId,
                ISpecification<FileEntity> spec) =>
                _inner.GetListOfFilesSharedByUserIdQuery(userId, spec);

            public IQueryable<SharedFileSqlRow> GetListOfSharedFilesQuery(
                int userId,
                int? parentId,
                ISpecification<SharedFileSqlRow> spec) =>
                _inner.GetListOfSharedFilesQuery(userId, parentId, spec);

            public IQueryable<SharedFileSqlRow> GetListOfSharedFilesSubtreeQuery(
                int userId,
                int? parentId,
                ISpecification<SharedFileSqlRow> spec) =>
                _inner.GetListOfSharedFilesSubtreeQuery(userId, parentId, spec);

            public Task<SharedFileSqlRow?> GetSharedFileById(
                int userId,
                int fileId,
                CancellationToken token = default)
            {
                if (SharedFileLookupException is not null)
                    return Task.FromException<SharedFileSqlRow?>(SharedFileLookupException);

                return _inner.GetSharedFileById(userId, fileId, token);
            }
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

        private sealed class RecordingLoggerProvider : ILoggerProvider
        {
            private readonly object _sync = new();
            private int _errorCount;

            public int ErrorCount
            {
                get
                {
                    lock (_sync)
                        return _errorCount;
                }
            }

            public ILogger CreateLogger(string categoryName) => new RecordingLogger(this);

            public void Dispose()
            {
            }

            private void Record(LogLevel logLevel)
            {
                if (logLevel < LogLevel.Error)
                    return;

                lock (_sync)
                    _errorCount++;
            }

            public ILogger<RefreshUploadCacheService> CreateWorkerLogger() => new RecordingLogger(this);

            private sealed class RecordingLogger : ILogger<RefreshUploadCacheService>
            {
                private readonly RecordingLoggerProvider _provider;

                public RecordingLogger(RecordingLoggerProvider provider)
                {
                    _provider = provider;
                }

                public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

                public bool IsEnabled(LogLevel logLevel) => true;

                public void Log<TState>(
                    LogLevel logLevel,
                    EventId eventId,
                    TState state,
                    Exception? exception,
                    Func<TState, Exception?, string> formatter) =>
                    _provider.Record(logLevel);
            }
        }

        private sealed class WorkerServiceProvider : IServiceProvider, IServiceScopeFactory
        {
            private readonly IUnitOfWork _unitOfWork;
            private readonly IFilePersistenceService _filePersistenceService;
            private readonly ILogger<RefreshUploadCacheService> _logger;

            public WorkerServiceProvider(
                IUnitOfWork unitOfWork,
                IFilePersistenceService filePersistenceService,
                ILogger<RefreshUploadCacheService> logger)
            {
                _unitOfWork = unitOfWork;
                _filePersistenceService = filePersistenceService;
                _logger = logger;
            }

            public object? GetService(Type serviceType)
            {
                if (serviceType == typeof(IServiceScopeFactory))
                    return this;
                if (serviceType == typeof(IUnitOfWork))
                    return _unitOfWork;
                if (serviceType == typeof(IFilePersistenceService))
                    return _filePersistenceService;
                if (serviceType == typeof(ILogger<RefreshUploadCacheService>))
                    return _logger;

                return null;
            }

            public IServiceScope CreateScope() => new WorkerServiceScope(this);

            private sealed class WorkerServiceScope : IServiceScope
            {
                public WorkerServiceScope(IServiceProvider serviceProvider)
                {
                    ServiceProvider = serviceProvider;
                }

                public IServiceProvider ServiceProvider { get; }

                public void Dispose()
                {
                }
            }
        }

        private sealed class CreationUpload
        {
            public CreationUpload(
                int uploaderId,
                ApplicationUser owner,
                FileEntity rootDirectory,
                FileEntity targetDirectory,
                long uploadSize,
                TransactionalFakeUnitOfWork unitOfWork,
                CompletionFilePersistenceService persistenceService,
                UploadService service)
            {
                UploaderId = uploaderId;
                Owner = owner;
                RootDirectory = rootDirectory;
                TargetDirectory = targetDirectory;
                UploadSize = uploadSize;
                UnitOfWork = unitOfWork;
                PersistenceService = persistenceService;
                Service = service;
                InitialCommittedFileCount = unitOfWork.CommittedFileCount;
                InitialCommittedPartialInfoCount = unitOfWork.CommittedPartialInfoCount;
                InitialUsedSpace = unitOfWork.GetCommittedUsedSpace(owner);
                InitialRootSize = unitOfWork.GetCommittedFileSize(rootDirectory);
                InitialTargetSize = unitOfWork.GetCommittedFileSize(targetDirectory);
            }

            public int UploaderId { get; }
            public ApplicationUser Owner { get; }
            public FileEntity RootDirectory { get; }
            public FileEntity TargetDirectory { get; }
            public long UploadSize { get; }
            public TransactionalFakeUnitOfWork UnitOfWork { get; }
            public CompletionFilePersistenceService PersistenceService { get; }
            public UploadService Service { get; }
            public int InitialCommittedFileCount { get; }
            public int InitialCommittedPartialInfoCount { get; }
            public ulong InitialUsedSpace { get; }
            public ulong InitialRootSize { get; }
            public ulong InitialTargetSize { get; }
        }
    }
}
