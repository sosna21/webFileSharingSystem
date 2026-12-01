import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserApiService } from './api/user-api.service';
import { UserPhotoService } from './user-photo.service';

describe('UserPhotoService', () => {
  let service: UserPhotoService;
  let httpTesting: HttpTestingController;
  let createdObjectUrls: string[];
  let revokedObjectUrls: string[];
  let originalCreateObjectURL: PropertyDescriptor | undefined;
  let originalRevokeObjectURL: PropertyDescriptor | undefined;

  beforeEach(() => {
    createdObjectUrls = [];
    revokedObjectUrls = [];
    originalCreateObjectURL = Object.getOwnPropertyDescriptor(
      URL,
      'createObjectURL',
    );
    originalRevokeObjectURL = Object.getOwnPropertyDescriptor(
      URL,
      'revokeObjectURL',
    );

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn((_blob: Blob | MediaSource) => {
        const objectUrl = `blob:user-photo-${createdObjectUrls.length + 1}`;
        createdObjectUrls.push(objectUrl);
        return objectUrl;
      }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn((objectUrl: string) => {
        revokedObjectUrls.push(objectUrl);
      }),
    });

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        UserApiService,
        UserPhotoService,
      ],
    });

    service = TestBed.inject(UserPhotoService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
    if (originalCreateObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL);
    } else {
      Reflect.deleteProperty(URL, 'createObjectURL');
    }

    if (originalRevokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL);
    } else {
      Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('deduplicates concurrent requests and caches the generated object URL', () => {
    const photoUrl = '/api/User/Photo/first-photo';
    const firstResults: Array<string | null> = [];
    const secondResults: Array<string | null> = [];

    service.ensurePhotoLoaded(photoUrl).subscribe((result) => {
      firstResults.push(result);
    });
    service.ensurePhotoLoaded(photoUrl).subscribe((result) => {
      secondResults.push(result);
    });

    const request = httpTesting.expectOne(photoUrl);
    expect(request.request.method).toBe('GET');
    expect(request.request.responseType).toBe('blob');
    request.flush(new Blob(['photo'], { type: 'image/png' }));

    expect(firstResults).toEqual(['blob:user-photo-1']);
    expect(secondResults).toEqual(['blob:user-photo-1']);
    expect(service.getPhotoUrl(photoUrl)).toBe('blob:user-photo-1');
    expect(createdObjectUrls).toEqual(['blob:user-photo-1']);
  });

  it('keeps the refreshed request cached when an older request completes afterward', () => {
    const photoUrl = '/api/User/Photo/refreshed-photo';
    const firstResults: Array<string | null> = [];
    const refreshedResults: Array<string | null> = [];

    service.ensurePhotoLoaded(photoUrl).subscribe((result) => {
      firstResults.push(result);
    });
    const requestA = httpTesting.expectOne(photoUrl);

    service.clearPhoto(photoUrl);
    service.ensurePhotoLoaded(photoUrl).subscribe((result) => {
      refreshedResults.push(result);
    });
    const requestB = httpTesting.expectOne(photoUrl);

    requestB.flush(new Blob(['new photo'], { type: 'image/png' }));
    requestA.flush(new Blob(['obsolete photo'], { type: 'image/png' }));

    expect(refreshedResults).toEqual(['blob:user-photo-1']);
    expect(firstResults).toEqual([null]);
    expect(service.getPhotoUrl(photoUrl)).toBe('blob:user-photo-1');
    expect(revokedObjectUrls).toContain('blob:user-photo-2');
    expect(revokedObjectUrls).not.toContain('blob:user-photo-1');
  });

  it('does not let an obsolete completion remove a newer in-flight request', () => {
    const photoUrl = '/api/User/Photo/in-flight-photo';
    const firstResults: Array<string | null> = [];
    const refreshedResults: Array<string | null> = [];
    const additionalResults: Array<string | null> = [];

    service.ensurePhotoLoaded(photoUrl).subscribe((result) => {
      firstResults.push(result);
    });
    const requestA = httpTesting.expectOne(photoUrl);

    service.clearPhoto(photoUrl);
    service.ensurePhotoLoaded(photoUrl).subscribe((result) => {
      refreshedResults.push(result);
    });
    const requestB = httpTesting.expectOne(photoUrl);

    requestA.flush(new Blob(['obsolete photo'], { type: 'image/png' }));
    service.ensurePhotoLoaded(photoUrl).subscribe((result) => {
      additionalResults.push(result);
    });

    httpTesting.expectNone(photoUrl);
    requestB.flush(new Blob(['new photo'], { type: 'image/png' }));

    expect(firstResults).toEqual([null]);
    expect(refreshedResults).toEqual(['blob:user-photo-2']);
    expect(additionalResults).toEqual(['blob:user-photo-2']);
    expect(service.getPhotoUrl(photoUrl)).toBe('blob:user-photo-2');
    expect(revokedObjectUrls).toContain('blob:user-photo-1');
    expect(revokedObjectUrls).not.toContain('blob:user-photo-2');
  });

  it('does not repopulate the cache when a pending request is cleared', () => {
    const photoUrl = '/api/User/Photo/cleared-photo';
    const results: Array<string | null> = [];

    service.ensurePhotoLoaded(photoUrl).subscribe((result) => {
      results.push(result);
    });
    const request = httpTesting.expectOne(photoUrl);

    service.clearPhoto(photoUrl);
    request.flush(new Blob(['obsolete photo'], { type: 'image/png' }));

    expect(results).toEqual([null]);
    expect(service.getPhotoUrl(photoUrl)).toBeNull();
    expect(revokedObjectUrls).toEqual(['blob:user-photo-1']);
  });

  it('revokes a cached object URL when clearing the photo', () => {
    const photoUrl = '/api/User/Photo/cached-photo';
    service.ensurePhotoLoaded(photoUrl).subscribe();
    httpTesting
      .expectOne(photoUrl)
      .flush(new Blob(['photo'], { type: 'image/png' }));

    service.clearPhoto(photoUrl);

    expect(service.getPhotoUrl(photoUrl)).toBeNull();
    expect(revokedObjectUrls).toEqual(['blob:user-photo-1']);
  });

  it('refreshes a cached photo by fetching and caching a new object URL', () => {
    const photoUrl = '/api/User/Photo/refresh-photo';
    service.ensurePhotoLoaded(photoUrl).subscribe();
    httpTesting
      .expectOne(photoUrl)
      .flush(new Blob(['old photo'], { type: 'image/png' }));

    const refreshedResults: Array<string | null> = [];
    service.refreshPhoto(photoUrl).subscribe((result) => {
      refreshedResults.push(result);
    });

    expect(revokedObjectUrls).toEqual(['blob:user-photo-1']);
    httpTesting
      .expectOne(photoUrl)
      .flush(new Blob(['new photo'], { type: 'image/png' }));

    expect(refreshedResults).toEqual(['blob:user-photo-2']);
    expect(service.getPhotoUrl(photoUrl)).toBe('blob:user-photo-2');
    expect(revokedObjectUrls).toEqual(['blob:user-photo-1']);
  });

  it('treats empty photo keys as null without issuing requests', () => {
    const results: Array<string | null> = [];

    service.ensurePhotoLoaded(null).subscribe((result) => {
      results.push(result);
    });
    service.ensurePhotoLoaded(undefined).subscribe((result) => {
      results.push(result);
    });
    service.ensurePhotoLoaded('').subscribe((result) => {
      results.push(result);
    });
    service.refreshPhoto(null).subscribe((result) => {
      results.push(result);
    });

    expect(results).toEqual([null, null, null, null]);
    expect(service.getPhotoUrl(null)).toBeNull();
    httpTesting.expectNone(() => true);
  });

  it('returns null for failed photo requests and caches the missing key', () => {
    const photoUrl = '/api/User/Photo/missing-photo';
    const results: Array<string | null> = [];

    service.ensurePhotoLoaded(photoUrl).subscribe((result) => {
      results.push(result);
    });
    httpTesting
      .expectOne(photoUrl)
      .error(new ProgressEvent('error'), {
        status: 404,
        statusText: 'Not Found',
      });

    service.ensurePhotoLoaded(photoUrl).subscribe((result) => {
      results.push(result);
    });

    expect(results).toEqual([null, null]);
    httpTesting.expectNone(photoUrl);
    expect(service.getPhotoUrl(photoUrl)).toBeNull();
  });

  it('safely clears uncached and falsy photo keys', () => {
    service.clearPhoto('/api/User/Photo/uncached');
    service.clearPhoto(null);
    service.clearPhoto(undefined);
    service.clearPhoto('');

    expect(revokedObjectUrls).toEqual([]);
    httpTesting.expectNone(() => true);
  });
});
