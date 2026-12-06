using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using webFileSharingSystem.Core.Entities;
using webFileSharingSystem.IntegrationTests.Helpers;
using webFileSharingSystem.Web.Contracts.Requests;
using Xunit;
using File = webFileSharingSystem.Core.Entities.File;

namespace webFileSharingSystem.IntegrationTests.Storage
{
    public class FileStorageCleanupTests(SqlServerContainerFixture dbFixture) : IntegrationTestBase(dbFixture)
    {
        [Fact]
        public async Task DeleteCompletedFile_RemovesFileFromStorage()
        {
            var token = await RegisterAndLoginAsync("storage_delete_complete", "Pass123!", "storage_delete_complete@example.com",
                TestContext.Current.CancellationToken);
            SetBearerToken(token);

            var fileId = await UploadAndCompleteAsync("delete-complete.bin", 512 * 1024, 37, token: TestContext.Current.CancellationToken);

            var storageRoot = await GetStorageRootAsync();
            Guid fileGuid = Guid.Empty;
            await WithDbContextAsync(async context =>
            {
                var file = await context.Set<File>().FindAsync(fileId);
                fileGuid = file!.FileGuid!.Value;
            });

            var deleteResponse = await Client.DeleteAsync($"/api/File/Delete/{fileId}", TestContext.Current.CancellationToken);
            deleteResponse.StatusCode.Should().Be(HttpStatusCode.OK);

            var filePath = Path.Combine(storageRoot, fileGuid.ToString());
            System.IO.File.Exists(filePath).Should().BeFalse();
        }

        [Fact]
        public async Task DeleteFolder_RemovesNestedFilesFromStorage()
        {
            var token = await RegisterAndLoginAsync("storage_delete_folder", "Pass123!", "storage_delete_folder@example.com",
                TestContext.Current.CancellationToken);
            SetBearerToken(token);

            var parent = await CreateDirectoryAsync($"parent-{Guid.NewGuid():N}", token: TestContext.Current.CancellationToken);
            var child = await CreateDirectoryAsync($"child-{Guid.NewGuid():N}", parent.Id, TestContext.Current.CancellationToken);

            var parentFileId = await UploadAndCompleteAsync("parent.bin", 64 * 1024, 41, parent.Id, TestContext.Current.CancellationToken);
            var childFileId = await UploadAndCompleteAsync("child.bin", 64 * 1024, 43, child.Id, TestContext.Current.CancellationToken);

            var storageRoot = await GetStorageRootAsync();
            var fileGuids = new[] { parentFileId, childFileId }.Select(_ => Guid.Empty).ToArray();
            await WithDbContextAsync(async context =>
            {
                var parentFile = await context.Set<File>().FindAsync(parentFileId);
                var childFile = await context.Set<File>().FindAsync(childFileId);
                fileGuids[0] = parentFile!.FileGuid!.Value;
                fileGuids[1] = childFile!.FileGuid!.Value;
            });

            var deleteResponse = await Client.DeleteAsync($"/api/File/Delete/{parent.Id}", TestContext.Current.CancellationToken);
            deleteResponse.StatusCode.Should().Be(HttpStatusCode.OK);

            foreach (var guid in fileGuids)
            {
                var filePath = Path.Combine(storageRoot, guid.ToString());
                System.IO.File.Exists(filePath).Should().BeFalse();
            }
        }

        [Fact]
        public async Task DeleteFolder_RemovesBlobSharedByMultipleFilesInDeletionSet()
        {
            var userName = $"storage_delete_duplicate_{Guid.NewGuid():N}";
            var token = await RegisterAndLoginAsync(
                userName,
                "Pass123!",
                $"{userName}@example.com",
                TestContext.Current.CancellationToken);
            SetBearerToken(token);

            var parent = await CreateDirectoryAsync(
                $"parent-{Guid.NewGuid():N}",
                token: TestContext.Current.CancellationToken);
            var fileId = await UploadAndCompleteAsync(
                "duplicate-guid.bin",
                64 * 1024,
                47,
                parent.Id,
                TestContext.Current.CancellationToken);
            await CopyFileAsync(parent.Id, fileId, TestContext.Current.CancellationToken);

            var storageRoot = await GetStorageRootAsync();
            var fileGuid = Guid.Empty;
            await WithDbContextAsync(async context =>
            {
                var matchingFiles = await context.Set<File>()
                    .Where(file => file.ParentId == parent.Id)
                    .ToListAsync(TestContext.Current.CancellationToken);
                matchingFiles.Should().HaveCount(2);
                matchingFiles.Select(file => file.FileGuid).Distinct().Should().ContainSingle();
                fileGuid = matchingFiles[0].FileGuid!.Value;
            });

            var filePath = Path.Combine(storageRoot, fileGuid.ToString());
            System.IO.File.Exists(filePath).Should().BeTrue();

            var deleteResponse = await Client.DeleteAsync(
                $"/api/File/Delete/{parent.Id}",
                TestContext.Current.CancellationToken);
            deleteResponse.StatusCode.Should().Be(HttpStatusCode.OK);

            await WithDbContextAsync(async context =>
            {
                (await context.Set<File>().AnyAsync(
                    file => file.Id == parent.Id || file.FileGuid == fileGuid,
                    TestContext.Current.CancellationToken)).Should().BeFalse();
            });
            System.IO.File.Exists(filePath).Should().BeFalse();
        }

        [Fact]
        public async Task DeleteFolder_PreservesBlobUntilExternalCopyIsDeleted()
        {
            var unique = Guid.NewGuid().ToString("N");
            var ownerAName = $"storage_blob_owner_a_{unique}";
            var ownerBName = $"storage_blob_owner_b_{unique}";
            var ownerAToken = await RegisterAndLoginAsync(
                ownerAName,
                "Pass123!",
                $"{ownerAName}@example.com",
                TestContext.Current.CancellationToken);
            SetBearerToken(ownerAToken);

            var sourceDirectory = await CreateDirectoryAsync(
                $"source-{unique}",
                token: TestContext.Current.CancellationToken);
            var sourceFileId = await UploadAndCompleteAsync(
                "shared-blob.bin",
                64 * 1024,
                53,
                sourceDirectory.Id,
                TestContext.Current.CancellationToken);

            var fileGuid = Guid.Empty;
            await WithDbContextAsync(async context =>
            {
                var sourceFile = await context.Set<File>().FindAsync(
                    new object[] { sourceFileId },
                    TestContext.Current.CancellationToken);
                fileGuid = sourceFile!.FileGuid!.Value;
            });

            var ownerBToken = await RegisterAndLoginAsync(
                ownerBName,
                "Pass123!",
                $"{ownerBName}@example.com",
                TestContext.Current.CancellationToken);
            SetBearerToken(ownerBToken);

            var targetDirectory = await CreateDirectoryAsync(
                $"target-{unique}",
                token: TestContext.Current.CancellationToken);
            await AddShareAsync(targetDirectory.Id, new AddFileShareRequest
            {
                UserNameToShareWith = ownerAName,
                AccessMode = ShareAccessMode.ReadWrite
            }, TestContext.Current.CancellationToken);

            SetBearerToken(ownerAToken);
            await CopyFileAsync(targetDirectory.Id, sourceFileId, TestContext.Current.CancellationToken);

            var externalCopyId = 0;
            await WithDbContextAsync(async context =>
            {
                var references = await context.Set<File>()
                    .Where(file => file.FileGuid == fileGuid)
                    .ToListAsync(TestContext.Current.CancellationToken);
                references.Should().HaveCount(2);
                references.Select(file => file.FileGuid).Distinct().Should().ContainSingle();
                externalCopyId = references.Single(file => file.Id != sourceFileId).Id;
                references.Single(file => file.Id == externalCopyId).UserId.Should()
                    .NotBe(references.Single(file => file.Id == sourceFileId).UserId);
            });

            var storageRoot = await GetStorageRootAsync();
            var filePath = Path.Combine(storageRoot, fileGuid.ToString());
            System.IO.File.Exists(filePath).Should().BeTrue();

            var deleteDirectoryResponse = await Client.DeleteAsync(
                $"/api/File/Delete/{sourceDirectory.Id}",
                TestContext.Current.CancellationToken);
            deleteDirectoryResponse.StatusCode.Should().Be(HttpStatusCode.OK);

            await WithDbContextAsync(async context =>
            {
                (await context.Set<File>().AnyAsync(
                    file => file.Id == sourceFileId,
                    TestContext.Current.CancellationToken)).Should().BeFalse();
                (await context.Set<File>().AnyAsync(
                    file => file.Id == externalCopyId && file.FileGuid == fileGuid,
                    TestContext.Current.CancellationToken)).Should().BeTrue();
            });
            System.IO.File.Exists(filePath).Should().BeTrue();

            SetBearerToken(ownerBToken);
            var deleteCopyResponse = await Client.DeleteAsync(
                $"/api/File/Delete/{externalCopyId}",
                TestContext.Current.CancellationToken);
            deleteCopyResponse.StatusCode.Should().Be(HttpStatusCode.OK);

            await WithDbContextAsync(async context =>
            {
                (await context.Set<File>().AnyAsync(
                    file => file.FileGuid == fileGuid,
                    TestContext.Current.CancellationToken)).Should().BeFalse();
            });
            System.IO.File.Exists(filePath).Should().BeFalse();
        }

        private async Task<int> UploadAndCompleteAsync(string fileName, int sizeBytes, int seed, int? parentId = null,
            CancellationToken token = default)
        {
            var content = new byte[sizeBytes];
            new Random(seed).NextBytes(content);

            var file = await StartUploadAsync(new UploadFileInfoRequest
            {
                FileName = fileName,
                Size = content.Length,
                LastModificationDate = DateTime.UtcNow,
                MimeType = "application/octet-stream",
                ParentId = parentId
            }, token);

            await UploadSingleChunkAsync(file.Id, content, token);
            await CompleteUploadAsync(file.Id, token);
            return file.Id;
        }

        private async Task CopyFileAsync(int targetParentId, int sourceFileId, CancellationToken token)
        {
            var response = await Client.PostAsJsonAsync(
                $"/api/File/Copy/{targetParentId}",
                new[] { sourceFileId },
                token);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }
    }
}