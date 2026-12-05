using System.Linq;
using webFileSharingSystem.Core.Storage;
using Xunit;

namespace webFileSharingSystem.UnitTests.Storage
{
    public class PartialFile
    {
        [Fact]
        public void PartialFileInfoIsGenerated()
        {
            var fileSizeInBytes = 1024L * 1024; // 1MB
            var preferredChunkSize = 512 * 1024; //0.5MB

            var partialFileInfo = StorageExtensions.GeneratePartialFileInfo(fileSizeInBytes, preferredChunkSize);
            
            Assert.Equal( fileSizeInBytes, partialFileInfo.FileSize );
            Assert.Equal( preferredChunkSize, partialFileInfo.ChunkSize );
            Assert.Equal(2, partialFileInfo.NumberOfChunks);
            Assert.Equal( preferredChunkSize, partialFileInfo.LastChunkSize);

            byte[] expectedPersistenceMap = { 0xC0 };
            
            Assert.Equal( expectedPersistenceMap, partialFileInfo.PersistenceMap);
        }

        [Fact]
        public void FullyOccupiedFileInfoIsGenerated()
        {
            var fileSizeInBytes = 8 * 1024L * 1024; // 8MB
            var preferredChunkSize = 512 * 1024; //0.5MB

            var partialFileInfo = StorageExtensions.GeneratePartialFileInfo(fileSizeInBytes, preferredChunkSize);
            
            Assert.Equal( fileSizeInBytes, partialFileInfo.FileSize );
            Assert.Equal( preferredChunkSize, partialFileInfo.ChunkSize );
            Assert.Equal(16, partialFileInfo.NumberOfChunks);
            Assert.Equal( preferredChunkSize, partialFileInfo.LastChunkSize);

            byte[] expectedPersistenceMap = { 0xFF, 0xFF };
            
            Assert.Equal( expectedPersistenceMap, partialFileInfo.PersistenceMap);

            var ones = partialFileInfo.PersistenceMap.GetAllIndexesWithValue(true, 0, 15);
            
            Assert.Equal( ones, Enumerable.Range(0, 16) );
        }

        [Fact]
        public void OneByteFileInfoIsGenerated()
        {
            AssertPartialFileInfo(
                fileSize: 1,
                preferredChunkSize: 4,
                expectedChunkSize: 1,
                expectedNumberOfChunks: 1,
                expectedLastChunkSize: 1,
                expectedPersistenceMap: [0x80]);
        }

        [Fact]
        public void ExactlyOnePreferredChunkFileInfoIsGenerated()
        {
            AssertPartialFileInfo(
                fileSize: 4,
                preferredChunkSize: 4,
                expectedChunkSize: 4,
                expectedNumberOfChunks: 1,
                expectedLastChunkSize: 4,
                expectedPersistenceMap: [0x80]);
        }

        [Fact]
        public void PartialFinalChunkFileInfoIsGenerated()
        {
            AssertPartialFileInfo(
                fileSize: 10,
                preferredChunkSize: 4,
                expectedChunkSize: 4,
                expectedNumberOfChunks: 3,
                expectedLastChunkSize: 2,
                expectedPersistenceMap: [0xE0]);
        }

        [Fact]
        public void SevenChunksWithChunkSizeOneUseSevenBitmapBits()
        {
            AssertPartialFileInfo(
                fileSize: 7,
                preferredChunkSize: 1,
                expectedChunkSize: 1,
                expectedNumberOfChunks: 7,
                expectedLastChunkSize: 1,
                expectedPersistenceMap: [0xFE]);
        }

        [Fact]
        public void EightChunksWithChunkSizeOneFillOneBitmapByte()
        {
            AssertPartialFileInfo(
                fileSize: 8,
                preferredChunkSize: 1,
                expectedChunkSize: 1,
                expectedNumberOfChunks: 8,
                expectedLastChunkSize: 1,
                expectedPersistenceMap: [0xFF]);
        }

        [Fact]
        public void NineChunksWithChunkSizeOneStartSecondBitmapByte()
        {
            AssertPartialFileInfo(
                fileSize: 9,
                preferredChunkSize: 1,
                expectedChunkSize: 1,
                expectedNumberOfChunks: 9,
                expectedLastChunkSize: 1,
                expectedPersistenceMap: [0xFF, 0x80]);
        }

        private static void AssertPartialFileInfo(
            long fileSize,
            int preferredChunkSize,
            int expectedChunkSize,
            int expectedNumberOfChunks,
            int expectedLastChunkSize,
            byte[] expectedPersistenceMap)
        {
            var partialFileInfo = StorageExtensions.GeneratePartialFileInfo(fileSize, preferredChunkSize);

            Assert.Equal(fileSize, partialFileInfo.FileSize);
            Assert.Equal(expectedChunkSize, partialFileInfo.ChunkSize);
            Assert.Equal(expectedNumberOfChunks, partialFileInfo.NumberOfChunks);
            Assert.Equal(expectedLastChunkSize, partialFileInfo.LastChunkSize);
            Assert.Equal(expectedPersistenceMap, partialFileInfo.PersistenceMap);
        }
    }
}