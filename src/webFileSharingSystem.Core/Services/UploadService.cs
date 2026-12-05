using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Options;
using webFileSharingSystem.Core.Entities;
using webFileSharingSystem.Core.Entities.Common;
using webFileSharingSystem.Core.Interfaces;
using webFileSharingSystem.Core.Options;
using webFileSharingSystem.Core.Specifications;
using webFileSharingSystem.Core.Storage;
using File = webFileSharingSystem.Core.Entities.File;

namespace webFileSharingSystem.Core.Services
{
    public class UploadService : IUploadService
    {
        private readonly IUnitOfWork _unitOfWork;
        private readonly IFilePersistenceService _filePersistenceService;
        private readonly IOptions<StorageSettings> _storageSettings;
        private readonly IGuardService _guard;

        private static readonly PartialFileInfoCacheDictionary UserFileCache = new();
        private static readonly ConcurrentDictionary<int, SemaphoreSlim> CompletionLocks = new();
        private readonly IUserLocks _userLocks;

        public UploadService(IUnitOfWork unitOfWork, IFilePersistenceService filePersistenceService,
            IOptions<StorageSettings> storageSettings, IUserLocks userLocks, IGuardService guard)
        {
            _unitOfWork = unitOfWork;
            _filePersistenceService = filePersistenceService;
            _storageSettings = storageSettings;
            _userLocks = userLocks;
            _guard = guard;
        }


        public async Task<(Result result, FileOperationContext? operationContext)> CreateNewFileAsync(int userId,
            int? parentId,
            string fileName,
            string? mimeType,
            long size,
            CancellationToken cancellationToken = default)
        {
            if (size < 0)
                return (Result.Failure("File size must be non-negative"), null);

            var targetUserId = userId;
            var isOwnFile = true;
            if (parentId is not null)
            {
                var parentDirectory = await _unitOfWork.Repository<File>().FindByIdAsync(parentId.Value, cancellationToken);
                if (parentDirectory is null) return (Result.Failure($"Target directory not found"), null);
                if (!parentDirectory.IsDirectory) return (Result.Failure("Target directory is not a directory"), null);
                if (!await _guard.UserCanPerform(userId, parentDirectory, ShareAccessMode.ReadWrite,
                        cancellationToken))
                    return (Result.Failure("You are not authorized to upload to this directory"), null);

                isOwnFile = userId == parentDirectory.UserId;
                targetUserId = parentDirectory.UserId; //file belongs to directory owner, not to uploader
            }

            var releaser = await _userLocks.AcquireAsync(targetUserId, cancellationToken);
            try
            {
                var targetUser = await _unitOfWork.Repository<ApplicationUser>().FindByIdAsync(targetUserId, cancellationToken);
                if (targetUser is null)
                    return (Result.Failure($"User not found, userId: {targetUserId}"), null);

                if (targetUser.UsedSpace + (ulong)size > targetUser.Quota)
                    return (Result.Failure($"{(isOwnFile ? "You" : "Folder owner")} do not have enough free space to upload \"{fileName}\""), null);

                var preferredChunk = CalculatePreferredChunkSize(size);
                PartialFileInfo? partialFileInfo = null;
                if (size != 0)
                {
                    partialFileInfo = preferredChunk is null
                        ? StorageExtensions.GeneratePartialFileInfo(size)
                        : StorageExtensions.GeneratePartialFileInfo(size, preferredChunk.Value);
                }

                var finalFileName = await FileNameUniquenessHelper.GetUniqueNameAsync(
                    _unitOfWork,
                    targetUserId,
                    parentId,
                    fileName,
                    cancellationToken);

                var fileGuidId = Guid.NewGuid();
                //TODO Check if file with the same name already exists for that user
                var file = new File
                {
                    //file belongs to directory owner (in shared directories uploads)
                    UserId = targetUserId,
                    FileName = finalFileName,
                    MimeType = mimeType,
                    Size = (ulong)size,
                    FileStatus = size > 0 ? FileStatus.Incomplete : FileStatus.Completed,
                    FileGuid = fileGuidId,
                    ParentId = parentId,
                    PartialFileInfo = partialFileInfo,
                    Creator = isOwnFile
                        ? targetUser
                        : (await _unitOfWork.Repository<ApplicationUser>().FindByIdAsync(userId, cancellationToken))!
                };

                _unitOfWork.Repository<File>().Add(file);

                if (parentId is not null && size > 0)
                {
                    await UpdateParentFileSizes(parentId.Value, (long)file.Size, cancellationToken);
                }

                targetUser.UsedSpace += file.Size;
                _unitOfWork.Repository<ApplicationUser>().Update(targetUser);

                async Task<Exception?> TryDeleteInitializedStorageAsync()
                {
                    try
                    {
                        await _filePersistenceService.DeleteExistingFile(userId, fileGuidId);
                        return null;
                    }
                    catch (Exception exception)
                    {
                        return exception;
                    }
                }

                Result InitializationFailure(Exception? cleanupException) =>
                    cleanupException is null
                        ? Result.Failure("Problem during upload initialization")
                        : Result.Failure(
                            "Problem during upload initialization",
                            $"Storage cleanup failed: {cleanupException.Message}");

                try
                {
                    await _filePersistenceService.GenerateNewFile(userId, fileGuidId);
                }
                catch
                {
                    var cleanupException = await TryDeleteInitializedStorageAsync();
                    return (InitializationFailure(cleanupException), null);
                }

                try
                {
                    if (await _unitOfWork.Complete(cancellationToken) <= 0)
                    {
                        var cleanupException = await TryDeleteInitializedStorageAsync();
                        return (InitializationFailure(cleanupException), null);
                    }
                }
                catch (Exception commitException)
                {
                    var cleanupException = await TryDeleteInitializedStorageAsync();
                    if (cleanupException is not null)
                        commitException.Data["StorageCleanupFailure"] = cleanupException;
                    throw;
                }

                //TODO What if given key already exists in the cache?
                if (partialFileInfo is not null)
                    UserFileCache[(userId, file.Id)] = new PartialFileInfoCache(userId, fileGuidId, partialFileInfo);

                SharedFileSqlRow? sharedFile = null;
                if (!isOwnFile)
                {
                    sharedFile = await _unitOfWork.CustomQueriesRepository()
                        .GetSharedFileById(userId, file.Id, cancellationToken);
                }

                var ctx = new FileOperationContext
                {
                    IsOwnFile = isOwnFile,
                    File = file,

                    // only if shared
                    AccessMode = sharedFile?.AccessMode,
                    ValidUntil = sharedFile?.ValidUntil,
                    SharedUserName = sharedFile?.SharedUserName,
                    SharedUserPhotoAccessId = sharedFile?.SharedUserPhotoAccessId,
                    IsInherited = sharedFile?.IsInherited
                };

                return (Result.Success(), ctx);
            }
            finally
            {
                releaser.Dispose();
            }
        }

        public async Task<Result> UploadFileChunk(int userId, int fileId, int chunkIndex, Stream chunkStream,
            CancellationToken cancellationToken = default)
        {
            if (!UserFileCache.TryGetValue((userId, fileId), out var partialFileInfoCache))
            {
                File? file;
                (partialFileInfoCache, file) = await GetFileAndPartialFileInfoCacheThreadSafeAsync(userId, fileId, cancellationToken);

                if (file is null || file.UserId != userId)
                    return Result.Failure("File does not exist or you do not have access");

                if (file.IsDirectory) return Result.Failure("Directory can't be uploaded");

                if (file.FileStatus == FileStatus.Completed) return Result.Failure("File is already fully uploaded");

                if (file.PartialFileInfo is null) return Result.Failure("File does not contain 'PartialFileInfo'");
            }

            if (chunkIndex < 0 || chunkIndex >= partialFileInfoCache!.PartialFileInfo.NumberOfChunks)
                return Result.Failure("Chunk index is out of range");

            var cache = partialFileInfoCache!;
            await cache.PersistenceGate.WaitAsync(cancellationToken);
            try
            {
                lock (cache.PartialFileInfo)
                {
                    if (cache.IsJunk)
                        return Result.Failure("'PartialFileInfo' can't be updated because file upload is complete");
                }

                await _filePersistenceService.SaveChunk(
                    cache.UserId,
                    cache.FileGuid,
                    chunkIndex,
                    cache.PartialFileInfo.ChunkSize,
                    chunkStream,
                    cancellationToken);

                lock (cache.PartialFileInfo)
                {
                    cache.PartialFileInfo.PersistenceMap.SetBit(chunkIndex, false);
                    cache.BitmapVersion++;
                    cache.IsDirty = true;
                }

                return Result.Success();
            }
            finally
            {
                cache.PersistenceGate.Release();
            }
        }

        public async Task<Result> CompleteFileAsync(int userId, int fileId,
            CancellationToken cancellationToken = default)
        {
            var completionLock = CompletionLocks.GetOrAdd(fileId, _ => new SemaphoreSlim(1, 1));
            await completionLock.WaitAsync(cancellationToken);
            try
            {
                File? file = null;
                if (!UserFileCache.TryGetValue((userId, fileId), out var partialFileInfoCache))
                {
                    (partialFileInfoCache, file) = await GetFileAndPartialFileInfoCacheThreadSafeAsync(userId, fileId, cancellationToken);

                    if (file is null || file.UserId != userId)
                        return Result.Failure("File does not exist or you do not have access");
                    //File is already completed
                    if (file.FileStatus == FileStatus.Completed) return Result.Success();

                    if (file.IsDirectory) return Result.Failure("Directory can't be completed");

                    if (file.PartialFileInfo is null) return Result.Failure("File does not contain 'PartialFileInfo'");
                }

                var cache = partialFileInfoCache!;
                await cache.PersistenceGate.WaitAsync(cancellationToken);
                try
                {
                    if (!cache.PartialFileInfo.PersistenceMap.CheckIfAllBitsAreZeros())
                        return Result.Failure("Not all chunks were uploaded correctly to the server");

                    file ??= await _unitOfWork.Repository<File>().FindByIdAsync(fileId, cancellationToken);

                    if (file is null) return Result.Failure("File does not exist");

                    if (file.FileStatus == FileStatus.Completed)
                        return Result.Success();

                    var allChunks = Enumerable.Range(0, cache.PartialFileInfo.NumberOfChunks);
                    await _filePersistenceService.CommitSavedChunks(userId, cache.FileGuid, allChunks, file.MimeType, true,
                        cancellationToken);

                    var previousFileStatus = file.FileStatus;
                    file.FileStatus = FileStatus.Completed;

                    _unitOfWork.Repository<File>().Update(file);

                    lock (cache.PartialFileInfo)
                    {
                        _unitOfWork.Repository<PartialFileInfo>().Remove(cache.PartialFileInfo);
                    }

                    int completedEntities;
                    try
                    {
                        completedEntities = await _unitOfWork.Complete(cancellationToken);
                    }
                    catch
                    {
                        RestoreIncompleteUploadState(file, previousFileStatus, cache);
                        throw;
                    }

                    if (completedEntities <= 0)
                    {
                        RestoreIncompleteUploadState(file, previousFileStatus, cache);
                        return Result.Failure("Problem during upload completion");
                    }

                    lock (cache.PartialFileInfo)
                    {
                        cache.IsJunk = true;
                        cache.IsDirty = false;
                        cache.FlushRetryRequired = false;
                    }

                    return Result.Success();
                }
                finally
                {
                    cache.PersistenceGate.Release();
                }
            }
            finally
            {
                completionLock.Release();
                CompletionLocks.TryRemove(fileId, out _);
            }
        }

        private void RestoreIncompleteUploadState(File file, FileStatus previousFileStatus,
            PartialFileInfoCache partialFileInfoCache)
        {
            file.FileStatus = previousFileStatus;
            _unitOfWork.Repository<File>().Update(file);
            _unitOfWork.Repository<PartialFileInfo>().Update(partialFileInfoCache.PartialFileInfo);

            lock (partialFileInfoCache.PartialFileInfo)
            {
                partialFileInfoCache.IsJunk = false;
                partialFileInfoCache.IsDirty = true;
            }
        }

        public async Task<(Result result, IEnumerable<int> missingChunkIndexes)> GetMissingFileChunks(int userId,
            int fileId,
            CancellationToken cancellationToken = default)
        {
            if (!UserFileCache.TryGetValue((userId, fileId), out var partialFileInfoCache))
            {
                File? file;
                (partialFileInfoCache, file) = await GetFileAndPartialFileInfoCacheThreadSafeAsync(userId, fileId, cancellationToken);

                if (file is null || file.UserId != userId)
                    return (Result.Failure("File does not exist or you do not have access"), Array.Empty<int>());

                if (file.IsDirectory)
                    return (Result.Failure("Directory can't have missing chunks"), Array.Empty<int>());

                if (file.FileStatus == FileStatus.Completed)
                    return (Result.Failure("Completed file can't have missing chunks"), Array.Empty<int>());

                if (file.PartialFileInfo is null)
                    return (Result.Failure("File does not contain 'PartialFileInfo'"), Array.Empty<int>());
            }

            var missingChunks =
                partialFileInfoCache!.PartialFileInfo.PersistenceMap.GetAllIndexesWithValue(true,
                    maxIndex: partialFileInfoCache.PartialFileInfo.NumberOfChunks - 1);

            return (Result.Success(), missingChunks);
        }

        public async Task<Result> UpdatePartialFileInfoAsync(int userId, int fileId)
        {
            var key = (userId, fileId);

            if (!UserFileCache.TryGetValue(key, out var cache)) return Result.Failure("'PartialFileInfo' can not be found");

            await cache.PersistenceGate.WaitAsync();
            try
            {
                long bitmapVersion;
                lock (cache.PartialFileInfo)
                {
                    if (cache.IsJunk)
                        return Result.Failure("'PartialFileInfo' can't be persisted file upload is complete");

                    bitmapVersion = cache.BitmapVersion;
                    _unitOfWork.Repository<PartialFileInfo>().Update(cache.PartialFileInfo);
                    cache.IsDirty = true;
                }

                int saveResult;
                try
                {
                    saveResult = await _unitOfWork.Complete();
                }
                catch (Exception)
                {
                    lock (cache.PartialFileInfo)
                        cache.IsDirty = true;

                    throw;
                }

                if (saveResult <= 0)
                {
                    lock (cache.PartialFileInfo)
                        cache.IsDirty = true;

                    return Result.Failure("Could not persist 'PartialFileInfo'");
                }

                lock (cache.PartialFileInfo)
                    cache.IsDirty = cache.BitmapVersion != bitmapVersion || cache.FlushRetryRequired;

                return Result.Success();
            }
            finally
            {
                cache.PersistenceGate.Release();
            }
        }

        public void CancelFileUpload(int userId, int fileId)
        {
            var key = (userId, fileId);

            if (UserFileCache.TryGetValue(key, out var userFileCacheValue))
            {
                lock (userFileCacheValue.PartialFileInfo)
                    userFileCacheValue.IsJunk = true;
            }
        }

        public PartialFileInfo? GetCachedPartialFileInfo(int userId, int fileId) =>
            UserFileCache.GetValueOrDefault((userId, fileId))?.PartialFileInfo;

        public async Task<(Result result, FileOperationContext? operationContext)> EnsureDirectoriesExist(int userId,
            int? parentId,
            IEnumerable<string> folders,
            CancellationToken cancellationToken = default)
        {
            var targetUserId = userId;
            var isOwnFile = true;
            if (parentId is not null)
            {
                var parentDirectory = await _unitOfWork.Repository<File>().FindByIdAsync(parentId.Value, cancellationToken);
                if (parentDirectory is null) return (Result.Failure("Target directory not found"), null);
                if (!parentDirectory.IsDirectory) return (Result.Failure("Target directory is not a directory"), null);
                if (!await _guard.UserCanPerform(userId, parentDirectory, ShareAccessMode.ReadWrite, cancellationToken))
                    return (Result.Failure("You are not authorized to create directories in this location"), null);

                targetUserId = parentDirectory.UserId;
                isOwnFile = userId == targetUserId;
            }

            var createDirectories = false;
            File? directoryFile = null;
            ApplicationUser? creatorUser = null;

            foreach (var folder in folders)
            {
                if (!createDirectories)
                {
                    directoryFile = (await _unitOfWork.Repository<File>()
                            .FindAsync(new GetFileByNameSpecs(targetUserId, parentId, folder), cancellationToken))
                        .SingleOrDefault();

                    if (directoryFile is null)
                        createDirectories = true;

                    else if (!directoryFile.IsDirectory)
                        return (Result.Failure($"File with the name \"{folder}\" already exists"), null);


                    parentId = directoryFile?.Id ?? parentId;
                }


                if (!createDirectories)
                    continue;

                if (creatorUser is null)
                {
                    creatorUser = await _unitOfWork.Repository<ApplicationUser>()
                        .FindByIdAsync(userId, cancellationToken);

                    if (creatorUser is null)
                        return (Result.Failure($"User not found, userId: {userId}"), null);
                }

                directoryFile = new File
                {
                    FileName = folder,
                    IsDirectory = true,
                    ParentId = parentId,
                    UserId = targetUserId,
                    Creator = creatorUser
                };

                _unitOfWork.Repository<File>().Add(directoryFile);
                if (await _unitOfWork.Complete(cancellationToken) <= 0)
                    return (Result.Failure("Problem with creating directories"), null);
                parentId = directoryFile.Id;
            }

            if (directoryFile is null)
                return (Result.Failure("No directory created"), null);

            SharedFileSqlRow? sharedFile = null;
            if (!isOwnFile)
            {
                sharedFile = await _unitOfWork.CustomQueriesRepository()
                    .GetSharedFileById(userId, directoryFile.Id, cancellationToken);
                if (sharedFile is null)
                    return (Result.Failure("Shared file context not found"), null);
            }

            var ctx = new FileOperationContext
            {
                IsOwnFile = isOwnFile,
                File = directoryFile,
                AccessMode = sharedFile?.AccessMode,
                ValidUntil = sharedFile?.ValidUntil,
                SharedUserName = sharedFile?.SharedUserName,
                SharedUserPhotoAccessId = sharedFile?.SharedUserPhotoAccessId,
                IsInherited = sharedFile?.IsInherited
            };

            return (Result.Success(), ctx);
        }

        private async Task UpdateParentFileSizes(int parentId, long sizeToAdd, CancellationToken cancellationToken)
        {
            var filesToUpdateSize = await _unitOfWork.CustomQueriesRepository()
                .GetListOfAllParentsAsFiles(parentId, cancellationToken);
            var castedSize = (ulong)Math.Abs(sizeToAdd);

            foreach (var fileToUpdate in filesToUpdateSize)
            {
                switch (sizeToAdd)
                {
                    case < 0 when fileToUpdate.Size >= castedSize:
                        fileToUpdate.Size -= castedSize;
                        break;
                    case >= 0:
                        fileToUpdate.Size += castedSize;
                        break;
                    default:
                        fileToUpdate.Size = 0; //TODO log error message
                        break;
                }

                _unitOfWork.Repository<File>().Update(fileToUpdate);
            }
        }

        private async Task<(PartialFileInfoCache? PartialFileInfoCache, File? File)> GetFileAndPartialFileInfoCacheThreadSafeAsync(
            int userId,
            int fileId,
            CancellationToken cancellationToken)
        {
            var key = (userId, fileId);

            if (UserFileCache.TryGetValue(key, out var existingCache))
            {
                var existingFile = await _unitOfWork.Repository<File>().FindByIdAsync(fileId, cancellationToken);
                return (existingCache, existingFile);
            }

            var file = (await _unitOfWork.Repository<File>().FindAsync(
                    new FindFileByIdIncludePartialFileInfoSpecs(fileId),
                    cancellationToken))
                .SingleOrDefault();

            PartialFileInfoCache? cache = null;
            if (file?.PartialFileInfo is not null)
            {
                cache = await UserFileCache.GetOrAddAsync(
                    key,
                    () => Task.FromResult<PartialFileInfoCache?>(new PartialFileInfoCache(
                        userId,
                        file.FileGuid!.Value,
                        file.PartialFileInfo)));
            }

            return (cache, file);
        }

        private int? CalculatePreferredChunkSize(long fileSize)
        {
            if (_storageSettings.Value?.ChunkSizeConstraints is null)
                return null;

            var chunkSizeConstraints = _storageSettings.Value.ChunkSizeConstraints;
            var calculatedChunkSize =
                (long)Math.Ceiling((double)fileSize / chunkSizeConstraints.PreferredNumberOfChunks);

            if (calculatedChunkSize < chunkSizeConstraints.MinimumChunkSize)
                return chunkSizeConstraints.MinimumChunkSize;

            if (calculatedChunkSize > chunkSizeConstraints.MaximumChunkSize)
                return chunkSizeConstraints.MaximumChunkSize;

            return (int)calculatedChunkSize;
        }

        internal static async Task SaveCacheData(IUnitOfWork unitOfWork, IFilePersistenceService filePersistenceService,
            CancellationToken cancellationToken)
        {
            var candidates = UserFileCache.Where(entry =>
                {
                    lock (entry.Value.PartialFileInfo)
                        return entry.Value.IsDirty;
                })
                .Select(entry => entry.Value)
                .ToArray();
            var lockedCaches = new List<PartialFileInfoCache>();
            var snapshots = new List<CacheFlushSnapshot>();

            try
            {
                foreach (var cache in candidates)
                {
                    await cache.PersistenceGate.WaitAsync(cancellationToken);
                    lockedCaches.Add(cache);

                    lock (cache.PartialFileInfo)
                    {
                        if (cache.IsJunk || !cache.IsDirty)
                            continue;

                        unitOfWork.Repository<PartialFileInfo>().Update(cache.PartialFileInfo);
                        var uploadChunks = cache.PartialFileInfo.PersistenceMap.GetAllIndexesWithValue(false,
                            maxIndex: cache.PartialFileInfo.NumberOfChunks - 1);
                        snapshots.Add(new CacheFlushSnapshot(cache, cache.BitmapVersion, uploadChunks));
                    }
                }

                foreach (var snapshot in snapshots)
                {
                    await filePersistenceService.CommitSavedChunks(
                        snapshot.Cache.UserId,
                        snapshot.Cache.FileGuid,
                        snapshot.UploadChunks,
                        null,
                        false,
                        cancellationToken);
                }

                var savedEntities = await unitOfWork.Complete(cancellationToken);
                if (snapshots.Count > 0 && savedEntities <= 0)
                    throw new InvalidOperationException("Could not persist the upload cache");

                foreach (var snapshot in snapshots)
                {
                    lock (snapshot.Cache.PartialFileInfo)
                    {
                        snapshot.Cache.FlushRetryRequired = false;
                        snapshot.Cache.IsDirty = snapshot.Cache.BitmapVersion != snapshot.BitmapVersion;
                    }
                }

                foreach (var toRemove in UserFileCache.Where(entry => entry.Value.IsJunk).Select(entry => entry.Key))
                {
                    UserFileCache.TryRemove(toRemove);
                }
            }
            catch
            {
                foreach (var cache in lockedCaches)
                {
                    lock (cache.PartialFileInfo)
                    {
                        if (!cache.IsJunk && cache.IsDirty)
                            cache.FlushRetryRequired = true;
                    }
                }

                throw;
            }
            finally
            {
                for (var index = lockedCaches.Count - 1; index >= 0; index--)
                    lockedCaches[index].PersistenceGate.Release();
            }
        }

        private class PartialFileInfoCache
        {
            public PartialFileInfoCache(int userId, Guid fileGuid, PartialFileInfo partialFileInfo)
            {
                UserId = userId;
                FileGuid = fileGuid;
                PartialFileInfo = partialFileInfo;
            }

            public bool IsDirty { get; set; }
            public bool IsJunk { get; set; }
            public bool FlushRetryRequired { get; set; }
            public long BitmapVersion { get; set; }
            public int UserId { get; set; }
            public Guid FileGuid { get; set; }
            public PartialFileInfo PartialFileInfo { get; set; }
            public SemaphoreSlim PersistenceGate { get; } = new(1, 1);
        }

        private sealed record CacheFlushSnapshot(
            PartialFileInfoCache Cache,
            long BitmapVersion,
            int[] UploadChunks);

        private class PartialFileInfoCacheDictionary : IEnumerable<KeyValuePair<(int userId, int fileId), PartialFileInfoCache>>
        {
            private readonly ConcurrentDictionary<(int userId, int fileId), Lazy<Task<PartialFileInfoCache?>>> _cacheDictionary = new();


            public PartialFileInfoCache? GetValueOrDefault((int userId, int fileId) key)
            {
                var cacheValue = _cacheDictionary.GetValueOrDefault(key);
                return cacheValue?.IsValueCreated ?? false ? cacheValue.Value.Result : null;
            }

            public bool TryRemove((int userId, int fileId) key)
            {
                return _cacheDictionary.TryRemove(key, out _);
            }


            public IEnumerator<KeyValuePair<(int userId, int fileId), PartialFileInfoCache>> GetEnumerator()
            {
                return _cacheDictionary
                    .Where(e => e.Value.IsValueCreated && e.Value.Value.Result is not null)
                    .Select(e => new KeyValuePair<(int userId, int fileId), PartialFileInfoCache>(e.Key, e.Value.Value.Result!))
                    .GetEnumerator();
            }

            IEnumerator IEnumerable.GetEnumerator()
            {
                return GetEnumerator();
            }

            public bool TryGetValue((int userId, int fileId) key, out PartialFileInfoCache value)
            {
                _cacheDictionary.TryGetValue(key, out var cacheValueLazy);
                var cacheValue = cacheValueLazy?.IsValueCreated ?? false ? cacheValueLazy.Value.Result : null;

                if (cacheValue is not null && !cacheValue.IsJunk)
                {
                    value = cacheValue;
                    return true;
                }

                value = default!;
                return false;
            }

            public PartialFileInfoCache this[(int userId, int fileId) key]
            {
                set => _cacheDictionary[key] = new Lazy<Task<PartialFileInfoCache?>>(Task.FromResult(value)!);
            }

            public async Task<PartialFileInfoCache?> GetOrAddAsync(
                (int userId, int fileId) key,
                Func<Task<PartialFileInfoCache?>> valueFactory)
            {
                return await _cacheDictionary.GetOrAdd(key, new Lazy<Task<PartialFileInfoCache?>>(valueFactory)).Value;
            }
        }
    }
}