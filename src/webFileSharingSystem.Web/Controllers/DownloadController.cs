using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Logging;
using webFileSharingSystem.Core.Entities.Common;
using webFileSharingSystem.Core.Interfaces;
using webFileSharingSystem.Core.Options;

namespace webFileSharingSystem.Web.Controllers
{
    public class DownloadController : BaseController
    {
        private const string GenerateDownloadUrlActionName = "url";
        private const string DownloadSingleFileActionName = "file";
        private const string DownloadMultipleFilesActionName = "archive";
        
        private readonly ICurrentUserService _currentUserService;
        private readonly IHawkAuthService _hawkAuthService;
        private readonly IDownloadService _downloadService;
        private readonly ILogger<DownloadController> _logger;

        public DownloadController(ICurrentUserService currentUserService,
            IHawkAuthService hawkAuthService, IDownloadService downloadService,
            ILogger<DownloadController> logger)
        {
            _currentUserService = currentUserService;
            _hawkAuthService = hawkAuthService;
            _downloadService = downloadService;
            _logger = logger;
        }
        
        [HttpPost]
        [Route(GenerateDownloadUrlActionName)]
        public async Task<ActionResult> GenerateDownloadUrl([FromQuery] int[] fileIds,
            CancellationToken cancellationToken = default)
        {
            if (fileIds.Length == 0)
                return BadRequest("No file IDs provided");

            var (result, action, token) = await _downloadService.PrepareDownloadAsync(fileIds, _currentUserService.UserId!.Value, cancellationToken);
            if (!result.Succeeded)
                return result.ToActionResult("Unable to prepare download");

            var actionName = action == DownloadActionType.File ? DownloadSingleFileActionName : DownloadMultipleFilesActionName;

            // Build URL
            var baseUrl = $"{Request.Scheme}://{Request.Host.Value}";
            var url = $"{baseUrl}/api/Download/{actionName}?token={token}";

            // Add bewit
            var bewit = _hawkAuthService.GenerateBewit(Request.Host.Value!, url, _currentUserService.UserId!.Value);
            url = QueryHelpers.AddQueryString(url, "bewit", bewit);

            return Ok(new { Url = url });
        }
        
        [HttpGet]
        [Route(DownloadSingleFileActionName)]
        [Authorize(AuthenticationSchemes = HawkSettings.Scheme)]
        public async Task<ActionResult> DownloadFileAsync([FromQuery] string token, CancellationToken cancellationToken = default)
        {
            var userId = _currentUserService.UserId!.Value;
            var (result, file) = await _downloadService.GetSingleFileAsync(token, userId, cancellationToken);
            if (!result.Succeeded)
                return result.ToActionResult("File does not exist or you do not have access");

            return new FileStreamResult(file!.FileStream, string.IsNullOrEmpty(file.ContentType) ? "application/octet-stream" : file.ContentType)
            {
                FileDownloadName = file.FileName,
                EnableRangeProcessing = true
            };
        }

        [HttpGet]
        [Route(DownloadMultipleFilesActionName)]
        [Authorize(AuthenticationSchemes = HawkSettings.Scheme)]
        public async Task<ActionResult> DownloadMultipleFilesAsync([FromQuery] string token,
            CancellationToken cancellationToken = default)
        {
            const string archiveName = "Archive.zip";
            Response.ContentType = "application/octet-stream";
            Response.Headers.ContentDisposition = $"attachment; filename=\"{archiveName}\"";
            var userId = _currentUserService.UserId!.Value;

            var archiveOutputStarted = false;
            var output = new TrackedArchiveOutputStream(
                Response.BodyWriter.AsStream(),
                () => archiveOutputStarted = true);

            Result<OperationResult> result;
            try
            {
                result = await _downloadService.WriteArchiveToAsync(token, userId, output, cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception exception) when (archiveOutputStarted || Response.HasStarted)
            {
                _logger.LogError(exception, "Archive download failed after output began for user {UserId}", userId);
                HttpContext.Abort();
                return new EmptyResult();
            }

            if (!result.Succeeded)
            {
                if (archiveOutputStarted || Response.HasStarted)
                {
                    _logger.LogError(
                        "Archive download returned {Status} after output began for user {UserId}: {Errors}",
                        result.Status,
                        userId,
                        result.Errors);
                    HttpContext.Abort();
                    return new EmptyResult();
                }

                Response.ContentType = null;
                Response.Headers.Remove("Content-Disposition");
                return result.ToActionResult("Files or directories does not exist or you do not have access");
            }

            return new EmptyResult();
        }

        private sealed class TrackedArchiveOutputStream : Stream
        {
            private readonly Stream _inner;
            private readonly Action _onOutput;

            public TrackedArchiveOutputStream(Stream inner, Action onOutput)
            {
                _inner = inner;
                _onOutput = onOutput;
            }

            public override bool CanRead => false;
            public override bool CanSeek => false;
            public override bool CanWrite => _inner.CanWrite;
            public override long Length => throw new NotSupportedException();

            public override long Position
            {
                get => throw new NotSupportedException();
                set => throw new NotSupportedException();
            }

            public override void Flush()
            {
                _onOutput();
                _inner.Flush();
            }

            public override Task FlushAsync(CancellationToken cancellationToken)
            {
                _onOutput();
                return _inner.FlushAsync(cancellationToken);
            }

            public override int Read(byte[] buffer, int offset, int count) =>
                throw new NotSupportedException();

            public override long Seek(long offset, SeekOrigin origin) =>
                throw new NotSupportedException();

            public override void SetLength(long value) =>
                throw new NotSupportedException();

            public override void Write(byte[] buffer, int offset, int count)
            {
                if (count > 0)
                    _onOutput();
                _inner.Write(buffer, offset, count);
            }

            public override void Write(ReadOnlySpan<byte> buffer)
            {
                if (!buffer.IsEmpty)
                    _onOutput();
                _inner.Write(buffer);
            }

            public override Task WriteAsync(
                byte[] buffer,
                int offset,
                int count,
                CancellationToken cancellationToken)
            {
                if (count > 0)
                    _onOutput();
                return _inner.WriteAsync(buffer, offset, count, cancellationToken);
            }

            public override ValueTask WriteAsync(
                ReadOnlyMemory<byte> buffer,
                CancellationToken cancellationToken = default)
            {
                if (!buffer.IsEmpty)
                    _onOutput();
                return _inner.WriteAsync(buffer, cancellationToken);
            }

        }
    }
}