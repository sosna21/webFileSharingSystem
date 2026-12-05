using System.Threading.Tasks;
using webFileSharingSystem.Core.Entities;
using webFileSharingSystem.Core.Services;
using webFileSharingSystem.UnitTests.Helpers;
using Xunit;

namespace webFileSharingSystem.UnitTests.Services
{
    public class GuardServiceTests
    {
        private const int OwnerUserId = 1;
        private const int SharedUserId = 2;

        [Theory]
        [InlineData(ShareAccessMode.ReadOnly)]
        [InlineData(ShareAccessMode.ReadWrite)]
        [InlineData(ShareAccessMode.FullAccess)]
        public async Task UserCanPerform_WhenUserOwnsFile_AllowsAccess(ShareAccessMode minimumAccessMode)
        {
            var service = new GuardService(new FakeUnitOfWork());
            var file = new File { UserId = OwnerUserId };

            var result = await service.UserCanPerform(
                OwnerUserId, file, minimumAccessMode, TestContext.Current.CancellationToken);

            Assert.True(result);
        }

        [Theory]
        [InlineData(ShareAccessMode.ReadOnly)]
        [InlineData(ShareAccessMode.ReadWrite)]
        [InlineData(ShareAccessMode.FullAccess)]
        public async Task UserCanPerform_WhenNoShareExists_DeniesAccess(ShareAccessMode minimumAccessMode)
        {
            var service = new GuardService(new FakeUnitOfWork());
            var file = new File { UserId = OwnerUserId };

            var result = await service.UserCanPerform(
                SharedUserId, file, minimumAccessMode, TestContext.Current.CancellationToken);

            Assert.False(result);
        }

        [Theory]
        [InlineData(ShareAccessMode.ReadOnly, ShareAccessMode.ReadOnly, true)]
        [InlineData(ShareAccessMode.ReadOnly, ShareAccessMode.ReadWrite, false)]
        [InlineData(ShareAccessMode.ReadOnly, ShareAccessMode.FullAccess, false)]
        [InlineData(ShareAccessMode.ReadWrite, ShareAccessMode.ReadOnly, true)]
        [InlineData(ShareAccessMode.ReadWrite, ShareAccessMode.ReadWrite, true)]
        [InlineData(ShareAccessMode.ReadWrite, ShareAccessMode.FullAccess, false)]
        [InlineData(ShareAccessMode.FullAccess, ShareAccessMode.ReadOnly, true)]
        [InlineData(ShareAccessMode.FullAccess, ShareAccessMode.ReadWrite, true)]
        [InlineData(ShareAccessMode.FullAccess, ShareAccessMode.FullAccess, true)]
        public async Task UserCanPerform_WhenShareExists_UsesAccessLevelThreshold(
            ShareAccessMode grantedAccessMode,
            ShareAccessMode minimumAccessMode,
            bool expected)
        {
            var unitOfWork = new FakeUnitOfWork
            {
                SharedFileAccessMode = new FileAccessMode { AccessMode = grantedAccessMode }
            };
            var service = new GuardService(unitOfWork);
            var file = new File { UserId = OwnerUserId };

            var result = await service.UserCanPerform(
                SharedUserId, file, minimumAccessMode, TestContext.Current.CancellationToken);

            Assert.Equal(expected, result);
        }

        [Fact]
        public async Task UserCanPerform_WhenGrantedAccessModeIsAboveDefinedLevels_UsesNumericThreshold()
        {
            var unitOfWork = new FakeUnitOfWork
            {
                SharedFileAccessMode = new FileAccessMode { AccessMode = (ShareAccessMode)3 }
            };
            var service = new GuardService(unitOfWork);
            var file = new File { UserId = OwnerUserId };

            var result = await service.UserCanPerform(
                SharedUserId, file, ShareAccessMode.FullAccess, TestContext.Current.CancellationToken);

            Assert.True(result);
        }

        [Fact]
        public async Task UserCanPerform_WhenMinimumAccessModeIsAboveDefinedLevels_DeniesAccess()
        {
            var unitOfWork = new FakeUnitOfWork
            {
                SharedFileAccessMode = new FileAccessMode { AccessMode = ShareAccessMode.FullAccess }
            };
            var service = new GuardService(unitOfWork);
            var file = new File { UserId = OwnerUserId };

            var result = await service.UserCanPerform(
                SharedUserId, file, (ShareAccessMode)3, TestContext.Current.CancellationToken);

            Assert.False(result);
        }
    }
}
