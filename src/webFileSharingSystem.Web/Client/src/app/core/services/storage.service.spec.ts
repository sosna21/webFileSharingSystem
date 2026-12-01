import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import {
  createEnvironmentInjector,
  EnvironmentInjector,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { environment } from '../../../environments/environment';
import { UserStorage } from '../models/user-storage.model';
import { StorageService } from './storage.service';

const quotaUrl = `${environment.apiUrl}/user/me/quota`;
const refreshInterval = 60_000;

describe('StorageService', () => {
  let service: StorageService;
  let serviceInjector: EnvironmentInjector | undefined;
  let httpTesting: HttpTestingController;

  async function advancePollingInterval() {
    await vi.advanceTimersByTimeAsync(refreshInterval);
    TestBed.tick();
  }

  function destroyServiceInjector() {
    serviceInjector?.destroy();
    serviceInjector = undefined;
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });

    httpTesting = TestBed.inject(HttpTestingController);
    serviceInjector = createEnvironmentInjector(
      [StorageService],
      TestBed.inject(EnvironmentInjector),
    );
    service = serviceInjector.get(StorageService);

    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
  });

  afterEach(() => {
    try {
      httpTesting.verify();
    } finally {
      destroyServiceInjector();
      vi.useRealTimers();
    }
  });

  it('starts empty and eagerly loads storage from the quota endpoint', () => {
    expect(service.storage()).toBeUndefined();
    expect(service.storageUsagePercent()).toBe(0);

    const request = httpTesting.expectOne(quotaUrl);
    expect(request.request.method).toBe('GET');
    expect(request.request.body).toBeNull();
    expect(request.request.params.keys()).toEqual([]);

    const storage: UserStorage = { usedSpace: 256, quota: 1024 };
    request.flush(storage);

    expect(service.storage()).toEqual(storage);
    expect(service.storageUsagePercent()).toBe(25);
  });

  it('rounds usage percentages and returns zero for a zero quota', () => {
    httpTesting
      .expectOne(quotaUrl)
      .flush({ usedSpace: 1, quota: 8 } satisfies UserStorage);
    expect(service.storageUsagePercent()).toBe(13);

    service.refresh();
    httpTesting
      .expectOne(quotaUrl)
      .flush({ usedSpace: 50, quota: 0 } satisfies UserStorage);

    expect(service.storageUsagePercent()).toBe(0);
  });

  it('applies positive and negative usage deltas after storage loads', () => {
    service.updateCurrentUserUsedSpace(10);
    expect(service.storage()).toBeUndefined();
    expect(service.storageUsagePercent()).toBe(0);

    httpTesting
      .expectOne(quotaUrl)
      .flush({ usedSpace: 40, quota: 100 } satisfies UserStorage);

    service.updateCurrentUserUsedSpace(15);
    expect(service.storage()).toEqual({ usedSpace: 55, quota: 100 });
    expect(service.storageUsagePercent()).toBe(55);

    service.updateCurrentUserUsedSpace(-20);
    expect(service.storage()).toEqual({ usedSpace: 35, quota: 100 });
    expect(service.storageUsagePercent()).toBe(35);
  });

  it('keeps current storage until a manual refresh succeeds', () => {
    const initialStorage: UserStorage = { usedSpace: 20, quota: 100 };
    httpTesting.expectOne(quotaUrl).flush(initialStorage);

    service.refresh();
    const request = httpTesting.expectOne(quotaUrl);
    expect(request.request.method).toBe('GET');
    expect(request.request.body).toBeNull();
    expect(request.request.params.keys()).toEqual([]);
    expect(service.storage()).toEqual(initialStorage);

    const refreshedStorage: UserStorage = { usedSpace: 45, quota: 100 };
    request.flush(refreshedStorage);

    expect(service.storage()).toEqual(refreshedStorage);
    expect(service.storageUsagePercent()).toBe(45);
  });

  it('retains state on polling errors and retries on the next interval', async () => {
    httpTesting.expectOne(quotaUrl).flush('Initial failure', {
      status: 500,
      statusText: 'Server Error',
    });
    expect(service.storage()).toBeUndefined();

    await advancePollingInterval();
    httpTesting
      .expectOne(quotaUrl)
      .flush({ usedSpace: 30, quota: 100 } satisfies UserStorage);
    expect(service.storage()).toEqual({ usedSpace: 30, quota: 100 });

    await advancePollingInterval();
    httpTesting.expectOne(quotaUrl).flush('Polling failure', {
      status: 503,
      statusText: 'Service Unavailable',
    });
    expect(service.storage()).toEqual({ usedSpace: 30, quota: 100 });

    await advancePollingInterval();
    httpTesting
      .expectOne(quotaUrl)
      .flush({ usedSpace: 40, quota: 100 } satisfies UserStorage);
    expect(service.storage()).toEqual({ usedSpace: 40, quota: 100 });
  });

  it('stops polling when its owning injector is destroyed', async () => {
    httpTesting
      .expectOne(quotaUrl)
      .flush({ usedSpace: 10, quota: 100 } satisfies UserStorage);

    destroyServiceInjector();
    await advancePollingInterval();

    httpTesting.expectNone(quotaUrl);
    expect(service.storage()).toEqual({ usedSpace: 10, quota: 100 });
  });
});
