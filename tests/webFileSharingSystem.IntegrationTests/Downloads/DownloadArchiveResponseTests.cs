using System;
using System.Collections.Concurrent;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using webFileSharingSystem.Core.Interfaces;
using webFileSharingSystem.Infrastructure.Data;
using webFileSharingSystem.Infrastructure.Storage;
using webFileSharingSystem.IntegrationTests.Helpers;
using webFileSharingSystem.Web.Contracts.Requests;
using webFileSharingSystem.Web.Contracts.Responses;
using Xunit;
using File = webFileSharingSystem.Core.Entities.File;

namespace webFileSharingSystem.IntegrationTests.Downloads
{
    [Collection("IntegrationTests")]
    public sealed class DownloadArchiveResponseTests : IAsyncLifetime
    {
        private readonly SqlServerContainerFixture _dbFixture;
        private readonly ArchivePersistenceState _persistenceState = new();
        private readonly CapturingLoggerProvider _loggerProvider = new();
        private IntegrationTestWebApplicationFactory? _factory;
        private HttpClient _client = null!;
        private HttpClient _anonymousClient = null!;

        public DownloadArchiveResponseTests(SqlServerContainerFixture dbFixture)
        {
            _dbFixture = dbFixture;
        }

        public async ValueTask InitializeAsync()
        {
            _factory = new IntegrationTestWebApplicationFactory(
                _dbFixture,
                services =>
                {
                    services.AddSingleton(_persistenceState);
                    services.AddSingleton<ILoggerProvider>(_loggerProvider);
                    services.AddScoped<LocalFilePersistenceService>();
                    services.AddScoped<IFilePersistenceService>(provider =>
                        new FaultInjectingFilePersistenceService(
                            provider.GetRequiredService<LocalFilePersistenceService>(),
                            provider.GetRequiredService<ArchivePersistenceState>()));
                });

            _client = _factory.CreateClient(new WebApplicationFactoryClientOptions
            {
                BaseAddress = new Uri("https://localhost"),
                AllowAutoRedirect = false
            });
            _anonymousClient = _factory.CreateClient(new WebApplicationFactoryClientOptions
            {
                BaseAddress = new Uri("https://localhost"),
                AllowAutoRedirect = false
            });

            await _dbFixture.EnsureRespawnerAsync();
            await _dbFixture.ResetDatabaseAsync();
            await EnsureRoleExistsAsync("Member");
        }

        public ValueTask DisposeAsync()
        {
            _client.Dispose();
            _anonymousClient.Dispose();
            _factory?.Dispose();
            return ValueTask.CompletedTask;
        }

        [Fact]
        public async Task DownloadArchive_WhenRequestedFileWasRemoved_ReturnsBadRequestWithoutZipBody()
        {
            var userToken = await RegisterAndLoginAsync();
            var firstFileId = await UploadAndCompleteAsync();
            var removedFileId = await UploadAndCompleteAsync();
            var archiveUrl = await GenerateArchiveUrlAsync(userToken, firstFileId, removedFileId);

            await WithDbContextAsync(async context =>
            {
                var file = await context.Set<File>().FindAsync(removedFileId);
                context.Remove(file!);
                await context.SaveChangesAsync(TestContext.Current.CancellationToken);
            });

            using var response = await _anonymousClient.GetAsync(
                archiveUrl,
                HttpCompletionOption.ResponseHeadersRead,
                TestContext.Current.CancellationToken);
            var body = await response.Content.ReadAsByteArrayAsync(TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            Assert.False(body.Length >= 2 && body[0] == (byte)'P' && body[1] == (byte)'K');
        }

        [Fact]
        public async Task DownloadArchive_WhenStorageReadFailsAfterData_AbortsWithoutAppendingErrorResponse()
        {
            var userToken = await RegisterAndLoginAsync();
            var firstFileId = await UploadAndCompleteAsync();
            var secondFileId = await UploadAndCompleteAsync();
            var archiveUrl = await GenerateArchiveUrlAsync(userToken, firstFileId, secondFileId);

            _persistenceState.SetStreamFactory((_, _) =>
                Task.FromResult<Stream>(new FailsAfterFirstReadStream(new byte[64 * 1024])));

            HttpResponseMessage? response = null;
            using var receivedBody = new MemoryStream();
            var transportWasTerminated = false;

            try
            {
                response = await _anonymousClient.GetAsync(
                    archiveUrl,
                    HttpCompletionOption.ResponseHeadersRead,
                    TestContext.Current.CancellationToken);

                Assert.NotEqual(HttpStatusCode.BadRequest, response.StatusCode);

                await using var responseStream = await response.Content.ReadAsStreamAsync(
                    TestContext.Current.CancellationToken);
                try
                {
                    await responseStream.CopyToAsync(receivedBody, TestContext.Current.CancellationToken);
                }
                catch (Exception exception) when (exception is HttpRequestException or IOException)
                {
                    transportWasTerminated = true;
                }
            }
            catch (Exception exception) when (exception is HttpRequestException or IOException or OperationCanceledException)
            {
                transportWasTerminated = true;
            }
            finally
            {
                response?.Dispose();
            }

            Assert.True(transportWasTerminated, "The failed archive response should be terminated.");
            Assert.DoesNotContain(
                "Files or directories does not exist or you do not have access",
                System.Text.Encoding.UTF8.GetString(receivedBody.ToArray()));
            Assert.DoesNotContain(
                "One of the files cannot be retrieved.",
                System.Text.Encoding.UTF8.GetString(receivedBody.ToArray()));
            Assert.Contains(
                _loggerProvider.Entries,
                entry => entry.Category == "webFileSharingSystem.Web.Controllers.DownloadController"
                         && entry.Level == LogLevel.Error
                         && entry.Message.Contains("after output began", StringComparison.Ordinal));
        }

        [Fact]
        public async Task DownloadArchive_WhenRequestIsCanceled_DoesNotLogApplicationError()
        {
            var userToken = await RegisterAndLoginAsync();
            var firstFileId = await UploadAndCompleteAsync();
            var secondFileId = await UploadAndCompleteAsync();
            var archiveUrl = await GenerateArchiveUrlAsync(userToken, firstFileId, secondFileId);
            var sourceReadStarted = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var sourceReadCanceled = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            _persistenceState.SetStreamFactory((_, cancellationToken) =>
                Task.FromResult<Stream>(new CancellationBlockingStream(sourceReadStarted, sourceReadCanceled)));

            using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(
                TestContext.Current.CancellationToken);
            var responseTask = _anonymousClient.GetAsync(
                archiveUrl,
                HttpCompletionOption.ResponseHeadersRead,
                cancellation.Token);

            await sourceReadStarted.Task.WaitAsync(
                TimeSpan.FromSeconds(10),
                TestContext.Current.CancellationToken);
            cancellation.Cancel();

            HttpResponseMessage? response = null;
            try
            {
                response = await responseTask;
                Assert.NotEqual(HttpStatusCode.BadRequest, response.StatusCode);
            }
            catch (OperationCanceledException)
            {
            }
            finally
            {
                response?.Dispose();
            }

            await sourceReadCanceled.Task.WaitAsync(
                TimeSpan.FromSeconds(10),
                TestContext.Current.CancellationToken);
            Assert.DoesNotContain(
                _loggerProvider.Entries,
                entry => entry.Category == "webFileSharingSystem.Web.Controllers.DownloadController"
                         && entry.Level == LogLevel.Error);
        }

        private async Task<string> RegisterAndLoginAsync()
        {
            var suffix = Guid.NewGuid().ToString("N");
            var username = $"archive_{suffix}";
            var email = $"{username}@example.com";
            using var registerResponse = await _client.PostAsJsonAsync(
                "/api/Auth/Register",
                new RegisterRequest { Username = username, Password = "Pass123!", Email = email },
                TestContext.Current.CancellationToken);
            registerResponse.EnsureSuccessStatusCode();

            using var loginResponse = await _client.PostAsJsonAsync(
                "/api/Auth/Login",
                new LoginRequest { Username = username, Password = "Pass123!" },
                TestContext.Current.CancellationToken);
            loginResponse.EnsureSuccessStatusCode();

            var envelope = await loginResponse.Content.ReadFromJsonAsync<LoginResponseEnvelope>(
                cancellationToken: TestContext.Current.CancellationToken);
            var token = envelope!.Tokens.Token;
            _client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
            return token;
        }

        private async Task<int> UploadAndCompleteAsync()
        {
            var content = new byte[16 * 1024];
            Random.Shared.NextBytes(content);
            using var startResponse = await _client.PostAsJsonAsync(
                "/api/Upload/Start",
                new UploadFileInfoRequest
                {
                    FileName = $"archive-{Guid.NewGuid():N}.bin",
                    Size = content.Length,
                    LastModificationDate = DateTime.UtcNow,
                    MimeType = "application/octet-stream"
                },
                TestContext.Current.CancellationToken);
            startResponse.EnsureSuccessStatusCode();
            var file = await startResponse.Content.ReadFromJsonAsync<FileResponse>(
                cancellationToken: TestContext.Current.CancellationToken);

            using (var form = new MultipartFormDataContent())
            using (var chunkContent = new ByteArrayContent(content))
            {
                form.Add(chunkContent, "chunk", "chunk.bin");
                using var chunkResponse = await _client.PutAsync(
                    $"/api/Upload/{file!.Id}/Chunk/0",
                    form,
                    TestContext.Current.CancellationToken);
                chunkResponse.EnsureSuccessStatusCode();
            }

            using var completeResponse = await _client.PutAsync(
                $"/api/Upload/{file!.Id}/Complete",
                content: null,
                cancellationToken: TestContext.Current.CancellationToken);
            completeResponse.EnsureSuccessStatusCode();
            return file.Id;
        }

        private async Task<string> GenerateArchiveUrlAsync(string userToken, params int[] fileIds)
        {
            _client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", userToken);
            var query = string.Join("&", fileIds.Select(id => $"fileIds={id}"));
            using var response = await _client.PostAsync(
                $"/api/Download/url?{query}",
                content: null,
                cancellationToken: TestContext.Current.CancellationToken);
            response.EnsureSuccessStatusCode();

            using var document = await System.Text.Json.JsonDocument.ParseAsync(
                await response.Content.ReadAsStreamAsync(TestContext.Current.CancellationToken),
                cancellationToken: TestContext.Current.CancellationToken);
            return document.RootElement.GetProperty("url").GetString()!;
        }

        private async Task WithDbContextAsync(Func<ApplicationDbContext, Task> action)
        {
            using var scope = _factory!.Services.CreateScope();
            await action(scope.ServiceProvider.GetRequiredService<ApplicationDbContext>());
        }

        private async Task EnsureRoleExistsAsync(string roleName)
        {
            using var scope = _factory!.Services.CreateScope();
            var roleManager = scope.ServiceProvider.GetRequiredService<RoleManager<IdentityRole>>();
            if (!await roleManager.RoleExistsAsync(roleName))
            {
                var result = await roleManager.CreateAsync(new IdentityRole(roleName));
                Assert.True(result.Succeeded);
            }
        }

        private sealed class LoginResponseEnvelope
        {
            public TokenResponse Tokens { get; set; } = null!;
        }

        private sealed class ArchivePersistenceState
        {
            private Func<Guid, CancellationToken, Task<Stream>>? _streamFactory;

            public void SetStreamFactory(Func<Guid, CancellationToken, Task<Stream>> streamFactory)
            {
                Volatile.Write(ref _streamFactory, streamFactory);
            }

            public Task<Stream> GetFileStreamAsync(
                Guid fileGuid,
                CancellationToken cancellationToken,
                Func<Task<Stream>> fallback)
            {
                var factory = Volatile.Read(ref _streamFactory);
                return factory is null ? fallback() : factory(fileGuid, cancellationToken);
            }
        }

        private sealed class FaultInjectingFilePersistenceService : IFilePersistenceService
        {
            private readonly LocalFilePersistenceService _inner;
            private readonly ArchivePersistenceState _state;

            public FaultInjectingFilePersistenceService(
                LocalFilePersistenceService inner,
                ArchivePersistenceState state)
            {
                _inner = inner;
                _state = state;
            }

            public Task<Stream> GetFileStream(int userId, Guid fileGuid, CancellationToken cancellationToken = default) =>
                _state.GetFileStreamAsync(
                    fileGuid,
                    cancellationToken,
                    () => _inner.GetFileStream(userId, fileGuid, cancellationToken));

            public Task SaveChunk(int userId, Guid fileGuid, int chunkIndex, int chunkSize, Stream data, CancellationToken cancellationToken = default) =>
                _inner.SaveChunk(userId, fileGuid, chunkIndex, chunkSize, data, cancellationToken);

            public Task CommitSavedChunks(int userId, Guid fileGuid, System.Collections.Generic.IEnumerable<int> chunkIndexes, string? fileContentType, bool isFileCompleted, CancellationToken cancellationToken = default) =>
                _inner.CommitSavedChunks(userId, fileGuid, chunkIndexes, fileContentType, isFileCompleted, cancellationToken);

            public Task GetChunk(int userId, Guid fileGuid, int chunkSize, int chunkIndex, Stream outputStream, CancellationToken cancellationToken = default) =>
                _inner.GetChunk(userId, fileGuid, chunkSize, chunkIndex, outputStream, cancellationToken);

            public Task GenerateNewFile(int userId, Guid fileGuid) => _inner.GenerateNewFile(userId, fileGuid);

            public Task DeleteExistingFile(int userId, Guid fileGuid) => _inner.DeleteExistingFile(userId, fileGuid);
        }

        private sealed class FailsAfterFirstReadStream : MemoryStream
        {
            private bool _hasRead;

            public FailsAfterFirstReadStream(byte[] content) : base(content)
            {
            }

            public override Task<int> ReadAsync(
                byte[] buffer,
                int offset,
                int count,
                CancellationToken cancellationToken)
            {
                if (_hasRead)
                    return Task.FromException<int>(new IOException("Injected archive storage read failure."));

                _hasRead = true;
                return base.ReadAsync(buffer, offset, count, cancellationToken);
            }

            public override ValueTask<int> ReadAsync(
                Memory<byte> buffer,
                CancellationToken cancellationToken = default)
            {
                if (_hasRead)
                    return ValueTask.FromException<int>(new IOException("Injected archive storage read failure."));

                _hasRead = true;
                return base.ReadAsync(buffer, cancellationToken);
            }
        }

        private sealed class CancellationBlockingStream : MemoryStream
        {
            private readonly TaskCompletionSource<bool> _readStarted;
            private readonly TaskCompletionSource<bool> _readCanceled;

            public CancellationBlockingStream(
                TaskCompletionSource<bool> readStarted,
                TaskCompletionSource<bool> readCanceled)
            {
                _readStarted = readStarted;
                _readCanceled = readCanceled;
            }

            public override Task<int> ReadAsync(
                byte[] buffer,
                int offset,
                int count,
                CancellationToken cancellationToken)
            {
                return WaitForCancellationAsync(cancellationToken).AsTask();
            }

            public override ValueTask<int> ReadAsync(
                Memory<byte> buffer,
                CancellationToken cancellationToken = default)
            {
                return WaitForCancellationAsync(cancellationToken);
            }

            private async ValueTask<int> WaitForCancellationAsync(CancellationToken cancellationToken)
            {
                _readStarted.TrySetResult(true);
                try
                {
                    await Task.Delay(Timeout.Infinite, cancellationToken);
                }
                catch (OperationCanceledException)
                {
                    _readCanceled.TrySetResult(true);
                    throw;
                }

                return 0;
            }
        }

        private sealed class CapturingLoggerProvider : ILoggerProvider
        {
            private readonly ConcurrentQueue<LogEntry> _entries = new();

            public LogEntry[] Entries => _entries.ToArray();

            public ILogger CreateLogger(string categoryName) => new CapturingLogger(categoryName, _entries);

            public void Dispose()
            {
            }

            private sealed class CapturingLogger(
                string categoryName,
                ConcurrentQueue<LogEntry> entries) : ILogger
            {
                public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
                public bool IsEnabled(LogLevel logLevel) => true;

                public void Log<TState>(
                    LogLevel logLevel,
                    EventId eventId,
                    TState state,
                    Exception? exception,
                    Func<TState, Exception?, string> formatter)
                {
                    entries.Enqueue(new LogEntry(categoryName, logLevel, formatter(state, exception)));
                }
            }
        }

        private sealed record LogEntry(string Category, LogLevel Level, string Message);
    }
}
