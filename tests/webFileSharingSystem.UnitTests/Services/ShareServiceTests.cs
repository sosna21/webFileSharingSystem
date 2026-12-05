using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using webFileSharingSystem.Core.Entities;
using webFileSharingSystem.Core.Entities.Common;
using webFileSharingSystem.Core.Services;
using webFileSharingSystem.UnitTests.Helpers;
using Xunit;

namespace webFileSharingSystem.UnitTests.Services
{
    public class ShareServiceTests
    {
        [Fact]
        public async Task AddShareAsync_WhenFileOwnerCreatesShare_Succeeds()
        {
            var data = CreateTestData();
            var service = new ShareService(data.UnitOfWork);

            var (result, share) = await service.AddShareAsync(
                data.File.Id,
                data.Recipient.UserName!,
                ShareAccessMode.ReadWrite,
                DateTime.UtcNow.AddDays(1),
                data.Owner.Id,
                CurrentCancellationToken);

            Assert.True(result.Succeeded);
            Assert.NotNull(share);
            Assert.Equal(data.Owner.Id, share!.SharedByUserId);
            Assert.Equal(data.Recipient.Id, share.SharedWithUserId);
            Assert.Equal(data.File.Id, share.FileId);
            Assert.Equal(ShareAccessMode.ReadWrite, share.AccessMode);
            Assert.Single(data.Shares.Items);
            Assert.Same(share, data.Shares.Items.Single());
        }

        [Fact]
        public async Task AddShareAsync_WhenNonOwnerCreatesShare_IsUnauthorized()
        {
            var data = CreateTestData();
            var service = new ShareService(data.UnitOfWork);

            var (result, share) = await service.AddShareAsync(
                data.File.Id,
                data.Recipient.UserName!,
                ShareAccessMode.ReadWrite,
                null,
                data.Unrelated.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.Unauthorized, result.Status);
            Assert.Null(share);
            Assert.Empty(data.Shares.Items);
        }

        [Fact]
        public async Task AddShareAsync_WhenNonOwnerTargetsExpiredShare_DoesNotRevokeOrReplaceIt()
        {
            var data = CreateTestData();
            var expiredShare = data.AddShare(validUntil: DateTime.UtcNow.AddDays(-1));
            var service = new ShareService(data.UnitOfWork);

            var (result, share) = await service.AddShareAsync(
                data.File.Id,
                data.Recipient.UserName!,
                ShareAccessMode.FullAccess,
                null,
                data.Unrelated.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.Unauthorized, result.Status);
            Assert.Null(share);
            Assert.Null(expiredShare.RevokedAt);
            Assert.Same(expiredShare, Assert.Single(data.Shares.Items));
        }

        [Fact]
        public async Task AddShareAsync_WhenOwnerReplacesExpiredShare_RevokesOldAndCreatesNewShare()
        {
            var data = CreateTestData();
            var expiredShare = data.AddShare(validUntil: DateTime.UtcNow.AddDays(-1));
            var service = new ShareService(data.UnitOfWork);

            var (result, share) = await service.AddShareAsync(
                data.File.Id,
                data.Recipient.UserName!,
                ShareAccessMode.FullAccess,
                null,
                data.Owner.Id,
                CurrentCancellationToken);

            Assert.True(result.Succeeded);
            Assert.NotNull(share);
            Assert.NotNull(expiredShare.RevokedAt);
            Assert.Equal(2, data.Shares.Items.Count);
            Assert.Same(share, data.Shares.Items.Single(item => item.Id != expiredShare.Id));
        }

        [Fact]
        public async Task AddShareAsync_WhenExpiryIsWithinSafetyWindow_IsRejectedWithoutChangingExistingShare()
        {
            var data = CreateTestData();
            var existingShareExpiry = DateTime.UtcNow.AddDays(1);
            var existingShare = data.AddShare(validUntil: existingShareExpiry);
            var service = new ShareService(data.UnitOfWork);

            var (result, share) = await service.AddShareAsync(
                data.File.Id,
                data.Recipient.UserName!,
                ShareAccessMode.FullAccess,
                DateTime.UtcNow.AddSeconds(30),
                data.Owner.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Null(share);
            Assert.Same(existingShare, Assert.Single(data.Shares.Items));
            Assert.Equal(ShareAccessMode.ReadOnly, existingShare.AccessMode);
            Assert.Equal(existingShareExpiry, existingShare.ValidUntil);
            Assert.Null(existingShare.RevokedAt);
        }

        [Fact]
        public async Task AddShareAsync_WhenActiveShareAlreadyExists_IsRejectedWithoutChangingExistingShare()
        {
            var data = CreateTestData();
            var existingShareExpiry = DateTime.UtcNow.AddDays(1);
            var existingShare = data.AddShare(validUntil: existingShareExpiry);
            var service = new ShareService(data.UnitOfWork);

            var (result, share) = await service.AddShareAsync(
                data.File.Id,
                data.Recipient.UserName!,
                ShareAccessMode.FullAccess,
                DateTime.UtcNow.AddDays(2),
                data.Owner.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Null(share);
            Assert.Same(existingShare, Assert.Single(data.Shares.Items));
            Assert.Equal(ShareAccessMode.ReadOnly, existingShare.AccessMode);
            Assert.Equal(existingShareExpiry, existingShare.ValidUntil);
            Assert.Null(existingShare.RevokedAt);
        }

        [Fact]
        public async Task AddShareAsync_WhenSharingWithSelf_IsRejected()
        {
            var data = CreateTestData();
            var service = new ShareService(data.UnitOfWork);

            var (result, share) = await service.AddShareAsync(
                data.File.Id,
                data.Owner.UserName!,
                ShareAccessMode.ReadOnly,
                null,
                data.Owner.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Null(share);
            Assert.Empty(data.Shares.Items);
        }

        [Fact]
        public async Task AddShareAsync_WhenFileDoesNotExist_IsRejected()
        {
            var data = CreateTestData();
            var service = new ShareService(data.UnitOfWork);

            var (result, share) = await service.AddShareAsync(
                int.MaxValue,
                data.Recipient.UserName!,
                ShareAccessMode.ReadOnly,
                null,
                data.Owner.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Null(share);
            Assert.Empty(data.Shares.Items);
        }

        [Fact]
        public async Task UpdateShareAsync_WhenOriginalCreatorUpdatesShare_Succeeds()
        {
            var data = CreateTestData();
            var share = data.AddShare();
            var updatedValidUntil = DateTime.UtcNow.AddDays(2);
            var service = new ShareService(data.UnitOfWork);

            var (result, updatedShare) = await service.UpdateShareAsync(
                share.Id,
                ShareAccessMode.FullAccess,
                updatedValidUntil,
                data.Creator.Id,
                CurrentCancellationToken);

            Assert.True(result.Succeeded);
            Assert.Same(share, updatedShare);
            Assert.Equal(ShareAccessMode.FullAccess, share.AccessMode);
            Assert.Equal(updatedValidUntil, share.ValidUntil);
        }

        [Fact]
        public async Task UpdateShareAsync_WhenExpiryIsWithinSafetyWindow_IsRejectedWithoutChangingShare()
        {
            var data = CreateTestData();
            var originalValidUntil = DateTime.UtcNow.AddDays(1);
            var share = data.AddShare(validUntil: originalValidUntil);
            var service = new ShareService(data.UnitOfWork);

            var (result, updatedShare) = await service.UpdateShareAsync(
                share.Id,
                ShareAccessMode.FullAccess,
                DateTime.UtcNow.AddSeconds(30),
                data.Creator.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Null(updatedShare);
            Assert.Equal(ShareAccessMode.ReadOnly, share.AccessMode);
            Assert.Equal(originalValidUntil, share.ValidUntil);
            Assert.Null(share.RevokedAt);
        }

        [Fact]
        public async Task UpdateShareAsync_WhenUnrevokedShareHasExpired_CreatorCanRenewIt()
        {
            var data = CreateTestData();
            var renewedValidUntil = DateTime.UtcNow.AddDays(2);
            var share = data.AddShare(validUntil: DateTime.UtcNow.AddDays(-1));
            var service = new ShareService(data.UnitOfWork);

            var (result, updatedShare) = await service.UpdateShareAsync(
                share.Id,
                ShareAccessMode.FullAccess,
                renewedValidUntil,
                data.Creator.Id,
                CurrentCancellationToken);

            Assert.True(result.Succeeded);
            Assert.Same(share, updatedShare);
            Assert.Equal(ShareAccessMode.FullAccess, share.AccessMode);
            Assert.Equal(renewedValidUntil, share.ValidUntil);
            Assert.Null(share.RevokedAt);
        }

        [Fact]
        public async Task UpdateShareAsync_WhenUnrevokedShareHasExpired_CreatorCanMakeItNonExpiring()
        {
            var data = CreateTestData();
            var share = data.AddShare(validUntil: DateTime.UtcNow.AddDays(-1));
            var service = new ShareService(data.UnitOfWork);

            var (result, updatedShare) = await service.UpdateShareAsync(
                share.Id,
                ShareAccessMode.FullAccess,
                null,
                data.Creator.Id,
                CurrentCancellationToken);

            Assert.True(result.Succeeded);
            Assert.Same(share, updatedShare);
            Assert.Equal(ShareAccessMode.FullAccess, share.AccessMode);
            Assert.Null(share.ValidUntil);
            Assert.Null(share.RevokedAt);
        }

        [Theory]
        [InlineData(UnauthorizedShareActor.Recipient)]
        [InlineData(UnauthorizedShareActor.FileOwner)]
        [InlineData(UnauthorizedShareActor.Unrelated)]
        public async Task UpdateShareAsync_WhenActorIsNotOriginalCreator_IsRejectedWithoutChangingShare(
            UnauthorizedShareActor actor)
        {
            var data = CreateTestData();
            var originalValidUntil = DateTime.UtcNow.AddDays(3);
            var share = data.AddShare(validUntil: originalValidUntil);
            var actorId = data.GetUserId(actor);
            var service = new ShareService(data.UnitOfWork);

            var (result, updatedShare) = await service.UpdateShareAsync(
                share.Id,
                ShareAccessMode.FullAccess,
                null,
                actorId,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Null(updatedShare);
            Assert.Equal(ShareAccessMode.ReadOnly, share.AccessMode);
            Assert.Equal(originalValidUntil, share.ValidUntil);
            Assert.Null(share.RevokedAt);
        }

        [Fact]
        public async Task UpdateShareAsync_WhenShareIsMissing_IsRejected()
        {
            var data = CreateTestData();
            var service = new ShareService(data.UnitOfWork);

            var (result, updatedShare) = await service.UpdateShareAsync(
                int.MaxValue,
                ShareAccessMode.FullAccess,
                null,
                data.Creator.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Null(updatedShare);
        }

        [Fact]
        public async Task UpdateShareAsync_WhenShareIsRevoked_IsRejectedWithoutChangingShare()
        {
            var data = CreateTestData();
            var revokedAt = DateTime.UtcNow.AddDays(-1);
            var share = data.AddShare(revokedAt: revokedAt);
            var service = new ShareService(data.UnitOfWork);

            var (result, updatedShare) = await service.UpdateShareAsync(
                share.Id,
                ShareAccessMode.FullAccess,
                null,
                data.Creator.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Null(updatedShare);
            Assert.Equal(ShareAccessMode.ReadOnly, share.AccessMode);
            Assert.Equal(revokedAt, share.RevokedAt);
        }

        [Theory]
        [InlineData(AuthorizedShareActor.Creator)]
        [InlineData(AuthorizedShareActor.Recipient)]
        public async Task DeleteShareAsync_WhenCreatorOrRecipientRevokesShare_Succeeds(
            AuthorizedShareActor actor)
        {
            var data = CreateTestData();
            var share = data.AddShare();
            var result = await new ShareService(data.UnitOfWork).DeleteShareAsync(
                share.Id,
                data.GetUserId(actor),
                CurrentCancellationToken);

            Assert.True(result.Succeeded);
            Assert.NotNull(share.RevokedAt);
        }

        [Theory]
        [InlineData(UnauthorizedShareActor.FileOwner)]
        [InlineData(UnauthorizedShareActor.Unrelated)]
        public async Task DeleteShareAsync_WhenActorIsNeitherCreatorNorRecipient_IsUnauthorized(
            UnauthorizedShareActor actor)
        {
            var data = CreateTestData();
            var share = data.AddShare();
            var result = await new ShareService(data.UnitOfWork).DeleteShareAsync(
                share.Id,
                data.GetUserId(actor),
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.Unauthorized, result.Status);
            Assert.Null(share.RevokedAt);
        }

        [Fact]
        public async Task DeleteShareAsync_WhenShareIsMissing_IsRejected()
        {
            var data = CreateTestData();

            var result = await new ShareService(data.UnitOfWork).DeleteShareAsync(
                int.MaxValue,
                data.Creator.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Empty(data.Shares.Items);
        }

        [Fact]
        public async Task RemoveShareByFileIdAsync_WhenMatchingRecipientRevokesShare_Succeeds()
        {
            var data = CreateTestData();
            var share = data.AddShare();

            var result = await new ShareService(data.UnitOfWork).RemoveShareByFileIdAsync(
                data.File.Id,
                data.Recipient.Id,
                CurrentCancellationToken);

            Assert.True(result.Succeeded);
            Assert.NotNull(share.RevokedAt);
        }

        [Theory]
        [InlineData(UnauthorizedShareActor.FileOwner)]
        [InlineData(UnauthorizedShareActor.Unrelated)]
        public async Task RemoveShareByFileIdAsync_WhenActorIsNotRecipient_IsRejectedWithoutChangingShare(
            UnauthorizedShareActor actor)
        {
            var data = CreateTestData();
            var share = data.AddShare();

            var result = await new ShareService(data.UnitOfWork).RemoveShareByFileIdAsync(
                data.File.Id,
                data.GetUserId(actor),
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Null(share.RevokedAt);
        }

        [Fact]
        public async Task RemoveShareByFileIdAsync_WhenShareIsMissing_IsRejected()
        {
            var data = CreateTestData();

            var result = await new ShareService(data.UnitOfWork).RemoveShareByFileIdAsync(
                data.File.Id,
                data.Recipient.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Empty(data.Shares.Items);
        }

        [Fact]
        public async Task RemoveShareByFileIdAsync_WhenShareIsExpired_IsRejectedWithoutChangingShare()
        {
            var data = CreateTestData();
            var share = data.AddShare(validUntil: DateTime.UtcNow.AddDays(-1));

            var result = await new ShareService(data.UnitOfWork).RemoveShareByFileIdAsync(
                data.File.Id,
                data.Recipient.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Null(share.RevokedAt);
        }

        [Fact]
        public async Task RemoveShareByFileIdAsync_WhenShareIsAlreadyRevoked_IsRejectedWithoutChangingShare()
        {
            var data = CreateTestData();
            var revokedAt = DateTime.UtcNow.AddDays(-1);
            var share = data.AddShare(revokedAt: revokedAt);

            var result = await new ShareService(data.UnitOfWork).RemoveShareByFileIdAsync(
                data.File.Id,
                data.Recipient.Id,
                CurrentCancellationToken);

            Assert.False(result.Succeeded);
            Assert.Equal(OperationResult.BadRequest, result.Status);
            Assert.Equal(revokedAt, share.RevokedAt);
        }

        private static CancellationToken CurrentCancellationToken => TestContext.Current.CancellationToken;

        private static ShareTestData CreateTestData()
        {
            var unitOfWork = new FakeUnitOfWork();
            var users = unitOfWork.GetRepository<ApplicationUser>();
            var owner = new ApplicationUser("file-owner", null, "identity-owner");
            var creator = new ApplicationUser("share-creator", null, "identity-creator");
            var recipient = new ApplicationUser("share-recipient", null, "identity-recipient");
            var unrelated = new ApplicationUser("unrelated-user", null, "identity-unrelated");

            users.Add(owner);
            users.Add(creator);
            users.Add(recipient);
            users.Add(unrelated);

            var file = new File { UserId = owner.Id, FileName = "shared-file.txt" };
            unitOfWork.GetRepository<File>().Add(file);

            return new ShareTestData(unitOfWork, file, owner, creator, recipient, unrelated);
        }

        public enum UnauthorizedShareActor
        {
            Recipient,
            FileOwner,
            Unrelated
        }

        public enum AuthorizedShareActor
        {
            Creator,
            Recipient
        }

        private sealed class ShareTestData(
            FakeUnitOfWork unitOfWork,
            File file,
            ApplicationUser owner,
            ApplicationUser creator,
            ApplicationUser recipient,
            ApplicationUser unrelated)
        {
            public FakeUnitOfWork UnitOfWork { get; } = unitOfWork;
            public File File { get; } = file;
            public ApplicationUser Owner { get; } = owner;
            public ApplicationUser Creator { get; } = creator;
            public ApplicationUser Recipient { get; } = recipient;
            public ApplicationUser Unrelated { get; } = unrelated;
            public FakeRepository<Share> Shares => UnitOfWork.GetRepository<Share>();

            public Share AddShare(DateTime? validUntil = null, DateTime? revokedAt = null)
            {
                var share = new Share
                {
                    SharedByUserId = Creator.Id,
                    SharedWithUserId = Recipient.Id,
                    FileId = File.Id,
                    AccessMode = ShareAccessMode.ReadOnly,
                    ValidUntil = validUntil,
                    RevokedAt = revokedAt
                };
                Shares.Add(share);
                return share;
            }

            public int GetUserId(UnauthorizedShareActor actor)
            {
                return actor switch
                {
                    UnauthorizedShareActor.Recipient => Recipient.Id,
                    UnauthorizedShareActor.FileOwner => Owner.Id,
                    UnauthorizedShareActor.Unrelated => Unrelated.Id,
                    _ => throw new ArgumentOutOfRangeException(nameof(actor), actor, null)
                };
            }

            public int GetUserId(AuthorizedShareActor actor)
            {
                return actor switch
                {
                    AuthorizedShareActor.Creator => Creator.Id,
                    AuthorizedShareActor.Recipient => Recipient.Id,
                    _ => throw new ArgumentOutOfRangeException(nameof(actor), actor, null)
                };
            }
        }
    }
}
