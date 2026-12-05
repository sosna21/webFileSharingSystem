using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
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
using File = webFileSharingSystem.Core.Entities.File;

namespace webFileSharingSystem.UnitTests.Services
{
    public class DownloadServiceTests
    {
        private const int UserId = 7;

        [Fact]
        public async Task WriteArchiveToAsync_WhenSourceAcquisitionIsCanceled_PropagatesAndFinalizesArchive()
        {
            var acquisitionStarted = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var persistence = new TestFilePersistenceService(async (_, cancellationToken) =>
            {
                acquisitionStarted.TrySetResult(true);
                await Task.Delay(Timeout.Infinite, cancellationToken);
                throw new InvalidOperationException("Unreachable");
            });
            var (service, token) = await CreateServiceWithFiles(persistence, CreateFile("file.txt"));
            using var output = new MemoryStream();
            using var cancellation = new CancellationTokenSource();

            var writeTask = service.WriteArchiveToAsync(token, UserId, output, cancellation.Token);
            await acquisitionStarted.Task;
            cancellation.Cancel();

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => writeTask);

            AssertArchiveContains(output, "file.txt");
            Assert.True(output.CanWrite);
        }

        [Fact]
        public async Task WriteArchiveToAsync_WhenCopyIsCanceled_DisposesSourceAndDoesNotProcessLaterEntries()
        {
            var source = new BlockingReadStream();
            var firstFile = CreateFile("first.txt");
            var secondFile = CreateFile("second.txt");
            var persistence = new TestFilePersistenceService((_, _) => Task.FromResult<Stream>(source));
            var (service, token) = await CreateServiceWithFiles(persistence, firstFile, secondFile);
            using var output = new MemoryStream();
            using var cancellation = new CancellationTokenSource();

            var writeTask = service.WriteArchiveToAsync(token, UserId, output, cancellation.Token);
            await source.ReadStarted;
            cancellation.Cancel();

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => writeTask);

            Assert.True(source.WasDisposed);
            Assert.Single(persistence.RequestedFileGuids);
            AssertArchiveContains(output, persistence.RequestedFileGuids.Single() == firstFile.FileGuid
                ? firstFile.FileName
                : secondFile.FileName);
            Assert.True(output.CanWrite);
        }

        [Fact]
        public async Task WriteArchiveToAsync_WhenSourceReadFails_ReturnsBadRequest()
        {
            var persistence = new TestFilePersistenceService((_, _) =>
                Task.FromException<Stream>(new IOException("Storage read failed")));
            var (service, token) = await CreateServiceWithFiles(persistence, CreateFile("file.txt"));
            using var output = new MemoryStream();

            var result = await service.WriteArchiveToAsync(
                token,
                UserId,
                output,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Contains("One of the files cannot be retrieved.", result.Errors);
            AssertArchiveContains(output, "file.txt");
            Assert.True(output.CanWrite);
        }

        [Fact]
        public async Task WriteArchiveToAsync_WhenSourceThrowsUnrelatedCancellation_ReturnsBadRequest()
        {
            var persistence = new TestFilePersistenceService((_, _) =>
                Task.FromException<Stream>(new OperationCanceledException("Storage operation canceled independently")));
            var (service, token) = await CreateServiceWithFiles(persistence, CreateFile("file.txt"));
            using var output = new MemoryStream();

            var result = await service.WriteArchiveToAsync(
                token,
                UserId,
                output,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            AssertArchiveContains(output, "file.txt");
            Assert.True(output.CanWrite);
        }

        private static async Task<(DownloadService Service, string Token)> CreateServiceWithFiles(
            TestFilePersistenceService persistence,
            params File[] files)
        {
            var unitOfWork = new FakeUnitOfWork();
            foreach (var file in files)
                unitOfWork.GetRepository<File>().Add(file);

            var service = new DownloadService(
                unitOfWork,
                new AllowAllGuardService(),
                persistence,
                Options.Create(new DownloadTokenOptions
                {
                    Key = Convert.ToBase64String(new byte[32])
                }));

            var prepared = await service.PrepareDownloadAsync(
                files.Select(file => file.Id).ToArray(),
                UserId,
                TestContext.Current.CancellationToken);
            Assert.True(prepared.Result.Succeeded);
            return (service, prepared.Token);
        }

        private static File CreateFile(string fileName)
        {
            return new File
            {
                UserId = UserId,
                FileName = fileName,
                FileGuid = Guid.NewGuid(),
                FileStatus = FileStatus.Completed
            };
        }

        private static void AssertArchiveContains(MemoryStream output, string expectedFileName)
        {
            output.Position = 0;
            using var archive = new ZipArchive(output, ZipArchiveMode.Read, leaveOpen: true);
            var entry = Assert.Single(archive.Entries);
            Assert.Equal(expectedFileName, entry.FullName);
            Assert.Equal(0, entry.Length);
        }

        private sealed class TestFilePersistenceService : IFilePersistenceService
        {
            private readonly Func<Guid, CancellationToken, Task<Stream>> _getFileStream;

            public TestFilePersistenceService(Func<Guid, CancellationToken, Task<Stream>> getFileStream)
            {
                _getFileStream = getFileStream;
            }

            public List<Guid> RequestedFileGuids { get; } = new();

            public Task<Stream> GetFileStream(int userId, Guid fileGuid, CancellationToken cancellationToken = default)
            {
                RequestedFileGuids.Add(fileGuid);
                return _getFileStream(fileGuid, cancellationToken);
            }

            public Task SaveChunk(int userId, Guid fileGuid, int chunkIndex, int chunkSize, Stream data, CancellationToken cancellationToken = default) =>
                throw new NotSupportedException();

            public Task CommitSavedChunks(int userId, Guid fileGuid, IEnumerable<int> chunkIndexes, string? fileContentType, bool isFileCompleted, CancellationToken cancellationToken = default) =>
                throw new NotSupportedException();

            public Task GetChunk(int userId, Guid fileGuid, int chunkSize, int chunkIndex, Stream outputStream, CancellationToken cancellationToken = default) =>
                throw new NotSupportedException();

            public Task GenerateNewFile(int userId, Guid fileGuid) => throw new NotSupportedException();

            public Task DeleteExistingFile(int userId, Guid fileGuid) => throw new NotSupportedException();
        }

        private sealed class BlockingReadStream : MemoryStream
        {
            private readonly TaskCompletionSource<bool> _readStarted =
                new(TaskCreationOptions.RunContinuationsAsynchronously);

            public Task ReadStarted => _readStarted.Task;
            public bool WasDisposed { get; private set; }

            public override Task<int> ReadAsync(
                byte[] buffer,
                int offset,
                int count,
                CancellationToken cancellationToken)
            {
                return BlockUntilCanceled(cancellationToken).AsTask();
            }

            public override ValueTask<int> ReadAsync(
                Memory<byte> buffer,
                CancellationToken cancellationToken = default)
            {
                return BlockUntilCanceled(cancellationToken);
            }

            protected override void Dispose(bool disposing)
            {
                WasDisposed = true;
                base.Dispose(disposing);
            }

            private async ValueTask<int> BlockUntilCanceled(CancellationToken cancellationToken)
            {
                _readStarted.TrySetResult(true);
                await Task.Delay(Timeout.Infinite, cancellationToken);
                return 0;
            }
        }
    }
}
