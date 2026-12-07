import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { environment } from '../../../../environments/environment';
import { AppUserResponse } from '../../models/app-user-response.model';
import { UserApiService } from './user-api.service';

const userUrl = `${environment.apiUrl}/User`;

describe('UserApiService', () => {
  let service: UserApiService;
  let httpTesting: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        UserApiService,
      ],
    });

    service = TestBed.inject(UserApiService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
  });

  it('gets the current user profile and emits its nullable photo fields', () => {
    const expectedProfile: AppUserResponse = {
      id: 42,
      userName: 'ada',
      emailAddress: null,
      usedSpace: 256,
      quota: 1024,
      photoUrl: null,
      photoMimeType: null,
      photoSize: null,
      photoUpdatedAt: null,
    };
    let profile: AppUserResponse | undefined;

    service.getMe().subscribe((response) => {
      profile = response;
    });

    const request = httpTesting.expectOne(`${userUrl}/Me`);
    expect(request.request.method).toBe('GET');
    expect(request.request.body).toBeNull();
    request.flush(expectedProfile);

    expect(profile).toEqual(expectedProfile);
  });

  it('uploads a photo as multipart form data in the Photo field', async () => {
    const file = new File(['profile image content'], 'ada-profile.png', {
      type: 'image/png',
    });
    let completed = false;

    service.uploadMyPhoto(file).subscribe({
      complete: () => {
        completed = true;
      },
    });

    const request = httpTesting.expectOne(`${userUrl}/Me/Photo`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toBeInstanceOf(FormData);
    expect(request.request.headers.has('Content-Type')).toBe(false);

    const body = request.request.body;
    if (!(body instanceof FormData)) {
      throw new Error('Expected the photo upload request to use FormData');
    }

    const uploadedPhoto = body.get('Photo');
    expect(uploadedPhoto).toBeInstanceOf(File);
    if (!(uploadedPhoto instanceof File)) {
      throw new Error('Expected the Photo form field to contain a File');
    }
    expect(uploadedPhoto.name).toBe(file.name);
    expect(uploadedPhoto.type).toBe(file.type);
    expect(uploadedPhoto.size).toBe(file.size);
    expect(await uploadedPhoto.text()).toBe('profile image content');

    request.flush(null);

    expect(completed).toBe(true);
  });

  it('deletes the current user photo without a request body', () => {
    let completed = false;

    service.deleteMyPhoto().subscribe({
      complete: () => {
        completed = true;
      },
    });

    const request = httpTesting.expectOne(`${userUrl}/Me/Photo`);
    expect(request.request.method).toBe('DELETE');
    expect(request.request.body).toBeNull();
    request.flush(null);

    expect(completed).toBe(true);
  });

  it('propagates profile request HTTP errors to the subscriber', () => {
    let receivedError: unknown;

    service.getMe().subscribe({
      error: (error: unknown) => {
        receivedError = error;
      },
    });

    const request = httpTesting.expectOne(`${userUrl}/Me`);
    request.flush(
      { message: 'Profile unavailable' },
      { status: 503, statusText: 'Service Unavailable' },
    );

    expect(receivedError).toBeInstanceOf(HttpErrorResponse);
    expect(receivedError).toMatchObject({
      status: 503,
      statusText: 'Service Unavailable',
      error: { message: 'Profile unavailable' },
    });
  });
});
