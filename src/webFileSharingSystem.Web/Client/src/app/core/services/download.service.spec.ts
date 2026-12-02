import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { environment } from '../../../environments/environment';
import { BaseFile, FileStatus } from '../models/base-file.model';
import { DownloadResponse } from '../models/download-response.model';
import { MessageSeverity } from '../models/toast-info.model';
import { DownloadService } from './download.service';
import { ToastService } from './toast.service';

const downloadUrl = `${environment.apiUrl}/Download/url`;

function createFile(id: number): BaseFile {
  return {
    id,
    parentId: null,
    fileName: `file-${id}.txt`,
    mimeType: 'text/plain',
    size: 12,
    isDirectory: false,
    fileStatus: FileStatus.Completed,
    progressStatus: null,
    partialFileInfo: null,
    uploadProgress: null,
    createdBy: 42,
    createdByUserName: 'Ada',
  };
}

function stubWindowLocation(initialUrl = 'https://app.example.test/'): Pick<
  Location,
  'href'
> {
  const locationStub = { href: initialUrl } satisfies Pick<Location, 'href'>;
  const windowStub = new Proxy(window, {
    get(target, property, receiver) {
      if (property === 'location') {
        return locationStub;
      }

      return Reflect.get(target, property, receiver);
    },
  });
  vi.stubGlobal('window', windowStub);
  return locationStub;
}

describe('DownloadService', () => {
  let service: DownloadService;
  let httpTesting: HttpTestingController;
  let showToast: ReturnType<typeof vi.fn<ToastService['show']>>;

  beforeEach(() => {
    showToast = vi.fn<ToastService['show']>();
    const toastDouble = {
      show: showToast,
    } satisfies Pick<ToastService, 'show'>;

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        DownloadService,
        { provide: ToastService, useValue: toastDouble },
      ],
    });

    service = TestBed.inject(DownloadService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    try {
      httpTesting.verify();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requests a download link for a single file ID', () => {
    const expectedResponse: DownloadResponse = {
      url: 'https://files.example.test/download/single',
    };
    let response: DownloadResponse | undefined;

    service.getDownloadLink([23]).subscribe((value) => {
      response = value;
    });

    const request = httpTesting.expectOne(`${downloadUrl}?fileIds=23`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    request.flush(expectedResponse);

    expect(response).toEqual(expectedResponse);
  });

  it('sends multiple file IDs as ordered repeated query parameters', () => {
    const fileIds = [31, 12, 45];
    let response: DownloadResponse | undefined;

    service.getDownloadLink(fileIds).subscribe((value) => {
      response = value;
    });

    const request = httpTesting.expectOne(
      `${downloadUrl}?fileIds=31&fileIds=12&fileIds=45`,
    );
    const requestUrl = new URL(
      request.request.urlWithParams,
      'http://localhost',
    );
    expect(request.request.method).toBe('POST');
    expect(requestUrl.searchParams.getAll('fileIds')).toEqual([
      '31',
      '12',
      '45',
    ]);
    expect(request.request.body).toEqual({});
    request.flush({ url: 'https://files.example.test/download/archive' });

    expect(response).toEqual({
      url: 'https://files.example.test/download/archive',
    });
  });

  it('propagates HTTP failures from getDownloadLink', () => {
    let receivedError: unknown;

    service.getDownloadLink([51]).subscribe({
      error: (error: unknown) => {
        receivedError = error;
      },
    });

    const request = httpTesting.expectOne(`${downloadUrl}?fileIds=51`);
    request.flush('Download preparation failed', {
      status: 500,
      statusText: 'Server Error',
    });

    expect(receivedError).toBeInstanceOf(HttpErrorResponse);
    expect(receivedError).toMatchObject({
      status: 500,
      statusText: 'Server Error',
      error: 'Download preparation failed',
    });
  });

  it('cancels the pending download-link request on unsubscription', () => {
    const next = vi.fn<(response: DownloadResponse) => void>();
    const subscription = service.getDownloadLink([64]).subscribe({ next });
    const request = httpTesting.expectOne(`${downloadUrl}?fileIds=64`);

    subscription.unsubscribe();

    expect(request.cancelled).toBe(true);
    expect(next).not.toHaveBeenCalled();
  });

  it('navigates to a generated URL and shows success feedback', () => {
    const locationStub = stubWindowLocation();
    const generatedUrl = 'https://files.example.test/download/generated';

    service.downloadFilesWithFeedback([createFile(71), createFile(72)]);

    const request = httpTesting.expectOne(
      `${downloadUrl}?fileIds=71&fileIds=72`,
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    request.flush({ url: generatedUrl });

    expect(locationStub.href).toBe(generatedUrl);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Download Initialized',
      'Your download will begin shortly.',
      MessageSeverity.success,
    );
  });

  it('handles HTTP failures internally without navigating', () => {
    const locationStub = stubWindowLocation();

    service.downloadFilesWithFeedback([createFile(81)]);

    const request = httpTesting.expectOne(`${downloadUrl}?fileIds=81`);
    request.flush('Download unavailable', {
      status: 503,
      statusText: 'Service Unavailable',
    });

    expect(locationStub.href).toBe('https://app.example.test/');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Download Failed',
      'Download unavailable',
      MessageSeverity.error,
    );
  });
});
