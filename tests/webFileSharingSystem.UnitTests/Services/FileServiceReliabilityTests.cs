using System.Threading;
using System.Threading.Tasks;
using webFileSharingSystem.Core.Entities;
using webFileSharingSystem.Core.Entities.Common;
using webFileSharingSystem.Core.Interfaces;
using webFileSharingSystem.Core.Services;
using webFileSharingSystem.UnitTests.Helpers;
using Xunit;

namespace webFileSharingSystem.UnitTests.Services
{
    public class FileServiceReliabilityTests
    {
        [Fact]
        public async Task CopyFilesAsync_WhenPersistenceSucceeds_ReturnsCopiedRootContext()
        {
            var unitOfWork = new ConfigurableUnitOfWork { CompleteResult = 1 };
            var owner = AddOwner(unitOfWork);
            var targetFolder = new File
            {
                UserId = owner.Id,
                FileName = "Target",
                IsDirectory = true,
                Size = 11
            };
            var sourceFile = new File
            {
                UserId = owner.Id,
                FileName = "notes.txt",
                Size = 5
            };
            unitOfWork.GetRepository<File>().Add(targetFolder);
            unitOfWork.GetRepository<File>().Add(sourceFile);

            var service = CreateService(unitOfWork);

            var (result, contexts) = await service.CopyFilesAsync(
                targetFolder.Id,
                new[] { sourceFile.Id },
                owner.Id,
                TestContext.Current.CancellationToken);

            Assert.True(result.Succeeded);
            var copiedContext = Assert.Single(contexts!);
            Assert.Equal("notes.txt", copiedContext.File.FileName);
            Assert.Equal(targetFolder.Id, copiedContext.File.ParentId);
            Assert.Equal(owner.Id, copiedContext.File.UserId);
            Assert.Equal(5UL, owner.UsedSpace);
            Assert.Equal(16UL, targetFolder.Size);
        }

        [Theory]
        [InlineData(0)]
        [InlineData(-1)]
        public async Task CopyFilesAsync_WhenPersistenceResultIsNotPositive_ReturnsFailure(int completeResult)
        {
            var unitOfWork = new ConfigurableUnitOfWork { CompleteResult = completeResult };
            var owner = AddOwner(unitOfWork);
            var sourceFile = new File { UserId = owner.Id, FileName = "notes.txt", Size = 5 };
            unitOfWork.GetRepository<File>().Add(sourceFile);

            var service = CreateService(unitOfWork);

            var (result, contexts) = await service.CopyFilesAsync(
                null,
                new[] { sourceFile.Id },
                owner.Id,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.Exception, result.Status);
            Assert.Contains("Problem with coping some files", result.Errors);
            Assert.Null(contexts);
        }

        [Fact]
        public async Task CopyFilesAsync_WhenFileIdsAreEmpty_FailsWithoutMutatingStateOrPersisting()
        {
            var unitOfWork = new ConfigurableUnitOfWork { CompleteResult = 1 };
            var owner = AddOwner(unitOfWork);
            owner.UsedSpace = 7;
            var targetFolder = new File
            {
                UserId = owner.Id,
                FileName = "Target",
                IsDirectory = true,
                Size = 11
            };
            var sourceFile = new File { UserId = owner.Id, FileName = "notes.txt", Size = 5 };
            unitOfWork.GetRepository<File>().Add(targetFolder);
            unitOfWork.GetRepository<File>().Add(sourceFile);
            var originalFileCount = unitOfWork.GetRepository<File>().Items.Count;

            var service = CreateService(unitOfWork);

            var (result, contexts) = await service.CopyFilesAsync(
                targetFolder.Id,
                new int[0],
                owner.Id,
                TestContext.Current.CancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Contains("No file IDs provided", result.Errors);
            Assert.Null(contexts);
            Assert.Equal(originalFileCount, unitOfWork.GetRepository<File>().Items.Count);
            Assert.Equal(7UL, owner.UsedSpace);
            Assert.Equal(11UL, targetFolder.Size);
            Assert.Equal(0, unitOfWork.CompleteCalls);
        }

        private static ApplicationUser AddOwner(ConfigurableUnitOfWork unitOfWork)
        {
            var owner = new ApplicationUser("owner", null, "owner-id", quota: 1024);
            unitOfWork.GetRepository<ApplicationUser>().Add(owner);
            return owner;
        }

        private static FileService CreateService(ConfigurableUnitOfWork unitOfWork)
        {
            return new FileService(
                unitOfWork,
                new AllowAllGuardService(),
                new NoOpFilePersistenceService(),
                new NoOpUploadService(),
                new NoOpUserLocks());
        }

        private sealed class ConfigurableUnitOfWork : IUnitOfWork
        {
            private readonly FakeUnitOfWork _inner = new();

            public int CompleteResult { get; init; }

            public int CompleteCalls { get; private set; }

            public ICustomQueriesRepository CustomQueriesRepository() => _inner.CustomQueriesRepository();

            public IRepository<TEntity> Repository<TEntity>() where TEntity : BaseEntity =>
                _inner.Repository<TEntity>();

            public Task<int> Complete(CancellationToken cancellationToken = default)
            {
                CompleteCalls++;
                return Task.FromResult(CompleteResult);
            }

            public FakeRepository<TEntity> GetRepository<TEntity>() where TEntity : BaseEntity =>
                _inner.GetRepository<TEntity>();
        }
    }
}
