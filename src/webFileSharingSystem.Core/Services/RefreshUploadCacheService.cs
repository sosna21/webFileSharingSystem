using System;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

using webFileSharingSystem.Core.Interfaces;


namespace webFileSharingSystem.Core.Services
{
    public class RefreshUploadCacheService : BackgroundService
    {
        private readonly TimeSpan _refreshInterval = TimeSpan.FromMinutes(5);
        private readonly IServiceProvider _serviceProvider;
        private readonly ILogger<RefreshUploadCacheService> _logger;
        
        public RefreshUploadCacheService(IServiceProvider serviceProvider)
        {
            _serviceProvider = serviceProvider;
            _logger = serviceProvider.GetRequiredService<ILogger<RefreshUploadCacheService>>();
        }

        protected override async Task ExecuteAsync(CancellationToken cancellationToken)
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                try
                {
                    await DoWorkAsync(cancellationToken);
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception exception)
                {
                    _logger.LogError(exception, "Failed to flush the upload cache; retrying in {RefreshInterval}.",
                        _refreshInterval);
                }

                await Task.Delay(_refreshInterval, cancellationToken);
            }
        }

        private async Task DoWorkAsync(CancellationToken cancellationToken = default)
        {
            using (var scope = _serviceProvider.CreateScope())
            {
                var unitOfWork =
                    scope.ServiceProvider.GetRequiredService<IUnitOfWork>();
                
                var filePersistenceService =
                    scope.ServiceProvider.GetRequiredService<IFilePersistenceService>();
                
                await UploadService.SaveCacheData( unitOfWork, filePersistenceService, cancellationToken);
            }
        }
    }
}