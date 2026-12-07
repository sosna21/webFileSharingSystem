using System;
using System.Linq;
using System.Net;
using System.Net.Http.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using webFileSharingSystem.Core.Entities;
using webFileSharingSystem.IntegrationTests.Helpers;
using webFileSharingSystem.Infrastructure.Data;
using webFileSharingSystem.Web.Contracts.Requests;
using webFileSharingSystem.Web.Contracts.Responses;
using Xunit;
using FileEntity = webFileSharingSystem.Core.Entities.File;

namespace webFileSharingSystem.IntegrationTests.Uploads;

public class ActiveUploadPollingTests(SqlServerContainerFixture dbFixture)
    : IntegrationTestBase(dbFixture)
{
    [Fact]
    public async Task GetActiveUploads_WithoutDirectoryIdReturnsRootThirdPartyUploads()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        var creatorId = await CreateOwnerAndCreatorAsync(cancellationToken);
        var rootUploadId = await StartThirdPartyUploadAsync(
            "root-active.bin",
            null,
            creatorId,
            cancellationToken);

        var response = await Client.GetAsync(
            "/api/Upload/Active",
            cancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var uploads = await response.Content.ReadFromJsonAsync<UploadStateResponse[]>(
            cancellationToken: cancellationToken);
        uploads.Should().NotBeNull();
        uploads!.Select(upload => upload.FileId).Should().Equal(rootUploadId);
        uploads![0].Status.Should().Be(FileStatus.Incomplete);
    }

    [Fact]
    public async Task GetActiveUploads_WithDirectoryIdReturnsOnlyUploadsInThatDirectory()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        var creatorId = await CreateOwnerAndCreatorAsync(cancellationToken);
        var targetDirectory = await CreateDirectoryAsync(
            $"active-target-{Guid.NewGuid():N}",
            token: cancellationToken);
        var otherDirectory = await CreateDirectoryAsync(
            $"active-other-{Guid.NewGuid():N}",
            token: cancellationToken);
        var targetUploadId = await StartThirdPartyUploadAsync(
            "target-active.bin",
            targetDirectory.Id,
            creatorId,
            cancellationToken);
        await StartThirdPartyUploadAsync(
            "other-active.bin",
            otherDirectory.Id,
            creatorId,
            cancellationToken);

        var response = await Client.GetAsync(
            $"/api/Upload/Active?directoryId={targetDirectory.Id}",
            cancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var uploads = await response.Content.ReadFromJsonAsync<UploadStateResponse[]>(
            cancellationToken: cancellationToken);
        uploads.Should().NotBeNull();
        uploads!.Select(upload => upload.FileId).Should().Equal(targetUploadId);
    }

    [Fact]
    public async Task GetActiveUploads_WithoutDirectoryIdReturnsEmptyRootResult()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        var userName = $"active_empty_{Guid.NewGuid():N}";
        var token = await RegisterAndLoginAsync(
            userName,
            "Pass123!",
            $"{userName}@example.com",
            cancellationToken);
        SetBearerToken(token);

        var response = await Client.GetAsync(
            "/api/Upload/Active",
            cancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var uploads = await response.Content.ReadFromJsonAsync<UploadStateResponse[]>(
            cancellationToken: cancellationToken);
        uploads.Should().NotBeNull();
        uploads!.Should().BeEmpty();
    }

    private async Task<int> CreateOwnerAndCreatorAsync(
        CancellationToken cancellationToken)
    {
        var suffix = Guid.NewGuid().ToString("N");
        var ownerName = $"active_owner_{suffix}";
        var creatorName = $"active_creator_{suffix}";
        var ownerToken = await RegisterAndLoginAsync(
            ownerName,
            "Pass123!",
            $"{ownerName}@example.com",
            cancellationToken);
        await RegisterAndLoginAsync(
            creatorName,
            "Pass123!",
            $"{creatorName}@example.com",
            cancellationToken);

        var creatorId = await WithServiceProviderAsync(async provider =>
        {
            var context = provider.GetRequiredService<ApplicationDbContext>();
            return await context.ApplicationUsers
                .Where(user => user.UserName == creatorName)
                .Select(user => user.Id)
                .SingleAsync(cancellationToken);
        });

        SetBearerToken(ownerToken);
        return creatorId;
    }

    private async Task<int> StartThirdPartyUploadAsync(
        string fileName,
        int? parentId,
        int creatorId,
        CancellationToken cancellationToken)
    {
        var upload = await StartUploadAsync(new UploadFileInfoRequest
        {
            FileName = fileName,
            Size = 1024,
            LastModificationDate = DateTime.UtcNow,
            MimeType = "application/octet-stream",
            ParentId = parentId
        }, cancellationToken);

        await WithDbContextAsync(async context =>
        {
            var file = await context.Set<FileEntity>()
                .FindAsync(new object[] { upload.Id }, cancellationToken);
            file.Should().NotBeNull();
            file!.CreatedBy = creatorId;
            await context.SaveChangesAsync(cancellationToken);
        });

        return upload.Id;
    }
}
