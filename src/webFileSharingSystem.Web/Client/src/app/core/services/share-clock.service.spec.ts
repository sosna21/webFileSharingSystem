import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShareClockService } from './share-clock.service';

describe('ShareClockService', () => {
  let service: ShareClockService;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({});
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('captures the initial epoch time and updates only on the ten-second tick', async () => {
    const initialTime = 1_800_000_000_000;
    let wallClockTime = initialTime;
    vi.spyOn(Date, 'now').mockImplementation(() => wallClockTime);
    service = TestBed.inject(ShareClockService);

    expect(service.now()).toBe(initialTime);

    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
    expect(service.now()).toBe(initialTime);

    const updatedTime = initialTime + 60_000;
    wallClockTime = updatedTime;

    await vi.advanceTimersByTimeAsync(9_999);
    TestBed.tick();
    expect(service.now()).toBe(initialTime);

    await vi.advanceTimersByTimeAsync(1);
    TestBed.tick();
    expect(service.now()).toBe(updatedTime);
  });
});
