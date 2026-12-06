using System;
using System.Collections.Generic;
using System.Linq;
using webFileSharingSystem.Core.Entities;

namespace webFileSharingSystem.Core.Specifications
{
    public sealed class CountFilesByFileGuidsSpecs : BaseSpecification<File, FileGuidFilesCount>
    {
        public CountFilesByFileGuidsSpecs(IEnumerable<Guid> fileGuids)
            : this(fileGuids, Array.Empty<int>())
        {
        }

        public CountFilesByFileGuidsSpecs(IEnumerable<Guid> fileGuids, IEnumerable<int> excludedFileIds) : base(
            e => fileGuids.Contains(e.FileGuid.Value) && !excludedFileIds.Contains(e.Id))
        {
            ApplyGroupBy(g => g.FileGuid,
                (fileGuid, files) => new FileGuidFilesCount {FileGuid = (Guid) fileGuid, Count = files.Count()});
        }
    }
}