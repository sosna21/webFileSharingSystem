import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { environment } from '../../../../environments/environment';
import { AppFile } from '../../models/app-file.model';
import { FileStatus } from '../../models/base-file.model';
import { FileResponse } from '../../models/file-response.model';
import { SharedFile } from '../../models/shared-file.model';
import { UploadStateDto } from '../../models/upload-state.model';
import { FileApiService } from './file-api.service';

const fileUrl = `${environment.apiUrl}/File`;
const activeUploadsUrl = `${environment.apiUrl}/upload/active`;

function createAppFile(
  id: number,
  fileName: string,
  parentId: number | null,
): AppFile {
  return {
    id,
    parentId,
    fileName,
    mimeType: null,
    size: 0,
    isDirectory: true,
    fileStatus: FileStatus.Completed,
    progressStatus: null,
    partialFileInfo: null,
    uploadProgress: null,
    createdBy: 42,
    createdByUserName: 'Ada',
    createdByPhotoUrl: null,
    isFavourite: false,
    isShared: false,
    sharedUntil: null,
    modificationDate: '2026-01-01T00:00:00Z',
  };
}

describe('FileApiService', () => {
  let service: FileApiService;
  let httpTesting: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        FileApiService,
      ],
    });

    service = TestBed.inject(FileApiService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
  });

  it('renames a file with PUT and emits the successful response', () => {
    const fileId = 12;
    const fileName = 'draft & final#+.txt';
    const response = { message: 'Renamed' };
    let emittedResponse: object | undefined;
    let completed = false;

    service.renameFile(fileId, fileName).subscribe({
      next: (value) => {
        emittedResponse = value;
      },
      complete: () => {
        completed = true;
      },
    });

    const request = httpTesting.expectOne(
      (req) => req.url.startsWith(`${fileUrl}/Rename/${fileId}?`),
    );
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toBeNull();
    const requestUrl = new URL(request.request.urlWithParams);
    expect(requestUrl.searchParams.getAll('name')).toEqual([fileName]);
    request.flush(response);

    expect(emittedResponse).toEqual(response);
    expect(completed).toBe(true);
  });

  it.each([true, false])(
    'sets favourite to %s with PUT and an empty body',
    (isFavourite) => {
      const fileId = 19;
      let completed = false;

      service.setFavourite(fileId, isFavourite).subscribe({
        complete: () => {
          completed = true;
        },
      });

      const request = httpTesting.expectOne(
        `${fileUrl}/SetFavourite/${fileId}?value=${isFavourite}`,
      );
      expect(request.request.method).toBe('PUT');
      expect(request.request.body).toBeNull();
      request.flush(null);

      expect(completed).toBe(true);
    },
  );

  it.each([
    { name: 'Reports', parentId: null, expectedParentId: null },
    { name: 'Archive', parentId: 7, expectedParentId: 7 },
  ])(
    'creates directory $name with parent $parentId',
    ({ name, parentId, expectedParentId }) => {
      const response = createAppFile(28, name, expectedParentId);
      let emittedResponse: AppFile | SharedFile | undefined;
      let completed = false;

      service.createDirectory(name, parentId).subscribe({
        next: (value) => {
          emittedResponse = value;
        },
        complete: () => {
          completed = true;
        },
      });

      const expectedUrl =
        parentId === null
          ? `${fileUrl}/CreateDir/${name}`
          : `${fileUrl}/CreateDir/${name}?parentId=${parentId}`;
      const request = httpTesting.expectOne(expectedUrl);
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toBeNull();
      request.flush(response);

      expect(emittedResponse).toEqual(response);
      expect(completed).toBe(true);
    },
  );

  it('creates a directory with reserved characters preserved in the path segment', () => {
    const name = 'Budget ? # & Plan';
    const parentId = 7;
    const response = createAppFile(29, name, parentId);
    let emittedResponse: AppFile | SharedFile | undefined;

    service.createDirectory(name, parentId).subscribe((value) => {
      emittedResponse = value;
    });

    const request = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/CreateDir/`),
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();

    const requestUrl = new URL(request.request.urlWithParams);
    const encodedName = requestUrl.pathname.split('/').pop();
    expect(encodedName).toBeDefined();
    expect(decodeURIComponent(encodedName!)).toBe(name);
    expect(requestUrl.searchParams.get('parentId')).toBe(String(parentId));
    request.flush(response);

    expect(emittedResponse).toEqual(response);
  });

  it.each([
    { targetDirectoryId: 15, expectedTargetId: 15 },
    { targetDirectoryId: null, expectedTargetId: -1 },
  ])(
    'moves files to target $expectedTargetId with PUT',
    ({ targetDirectoryId, expectedTargetId }) => {
      const fileIds = [31, 12, 24];
      const response = [createAppFile(31, 'report.pdf', targetDirectoryId)];
      let emittedResponse: AppFile[] | SharedFile[] | undefined;
      let completed = false;

      service.moveFiles(fileIds, targetDirectoryId).subscribe({
        next: (value) => {
          emittedResponse = value;
        },
        complete: () => {
          completed = true;
        },
      });

      const request = httpTesting.expectOne(
        `${fileUrl}/Move/${expectedTargetId}`,
      );
      expect(request.request.method).toBe('PUT');
      expect(request.request.body).toEqual(fileIds);
      request.flush(response);

      expect(emittedResponse).toEqual(response);
      expect(completed).toBe(true);
    },
  );

  it.each([
    { targetDirectoryId: 15, expectedTargetId: 15 },
    { targetDirectoryId: null, expectedTargetId: -1 },
  ])(
    'copies files to target $expectedTargetId with POST',
    ({ targetDirectoryId, expectedTargetId }) => {
      const fileIds = [31, 12, 24];
      const response = [createAppFile(31, 'report-copy.pdf', targetDirectoryId)];
      let emittedResponse: AppFile[] | SharedFile[] | undefined;
      let completed = false;

      service.copyFiles(fileIds, targetDirectoryId).subscribe({
        next: (value) => {
          emittedResponse = value;
        },
        complete: () => {
          completed = true;
        },
      });

      const request = httpTesting.expectOne(
        `${fileUrl}/Copy/${expectedTargetId}`,
      );
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual(fileIds);
      request.flush(response);

      expect(emittedResponse).toEqual(response);
      expect(completed).toBe(true);
    },
  );

  it('deletes a file with DELETE and completes after a successful response', () => {
    const fileId = 44;
    let emitted = false;
    let completed = false;

    service.deleteFile(fileId).subscribe({
      next: () => {
        emitted = true;
      },
      complete: () => {
        completed = true;
      },
    });

    const request = httpTesting.expectOne(`${fileUrl}/Delete/${fileId}`);
    expect(request.request.method).toBe('DELETE');
    request.flush(null);

    expect(emitted).toBe(true);
    expect(completed).toBe(true);
  });

  it.each([
    { directoryId: null, expectedUrl: activeUploadsUrl },
    {
      directoryId: 23,
      expectedUrl: `${activeUploadsUrl}?directoryId=23`,
    },
  ])(
    'gets active uploads for directory $directoryId',
    ({ directoryId, expectedUrl }) => {
      const response: UploadStateDto[] = [
        {
          fileId: 51,
          persistenceMap: new Uint8Array([0xff]),
          uploadProgress: 0.5,
          status: FileStatus.Incomplete,
        },
      ];
      let emittedResponse: UploadStateDto[] | undefined;
      let completed = false;

      service.getActiveUploads(directoryId).subscribe({
        next: (value) => {
          emittedResponse = value;
        },
        complete: () => {
          completed = true;
        },
      });

      const request = httpTesting.expectOne(expectedUrl);
      expect(request.request.method).toBe('GET');
      expect(request.request.body).toBeNull();
      request.flush(response);

      expect(emittedResponse).toEqual(response);
      expect(completed).toBe(true);
    },
  );

  it('gets files with default pagination and emits the paginated response', () => {
    const response: FileResponse<AppFile> = {
      items: [createAppFile(61, 'quarterly-report.pdf', null)],
      pageIndex: 1,
      totalPages: 3,
      totalCount: 27,
    };
    let emittedResponse: FileResponse<AppFile> | undefined;

    service.getFiles({ mode: 'GetAll' }).subscribe((value) => {
      emittedResponse = value;
    });

    const request = httpTesting.expectOne(
      `${fileUrl}/GetAll?PageNumber=1&PageSize=9999`,
    );
    expect(request.request.method).toBe('GET');
    request.flush(response);

    expect(emittedResponse).toEqual(response);
  });

  it('includes custom pagination and parent parameters and round-trips a reserved search phrase', () => {
    const searchedPhrase = 'a & b+#?';
    const response: FileResponse<AppFile> = {
      items: [],
      pageIndex: 4,
      totalPages: 4,
      totalCount: 76,
    };
    let emittedResponse: FileResponse<AppFile> | undefined;

    service
      .getFiles({
        mode: 'GetAll',
        pageNumber: 4,
        pageSize: 20,
        parentId: 17,
        searchedPhrase,
      })
      .subscribe((value) => {
        emittedResponse = value;
      });

    const request = httpTesting.expectOne(
      `${fileUrl}/GetAll?PageNumber=4&PageSize=20&ParentId=17&SearchedPhrase=a+%26+b%2B%23%3F`,
    );
    expect(request.request.method).toBe('GET');
    expect(
      new URL(request.request.urlWithParams).searchParams.get(
        'SearchedPhrase',
      ),
    ).toBe(searchedPhrase);
    request.flush(response);

    expect(emittedResponse).toEqual(response);
  });

  it('includes a zero parent ID and omits null or undefined parents and empty search phrases', () => {
    const zeroParentRequest = service
      .getFiles({
        mode: 'GetAll',
        parentId: 0,
        searchedPhrase: '',
      })
      .subscribe();

    const zeroParent = httpTesting.expectOne(
      `${fileUrl}/GetAll?PageNumber=1&PageSize=9999&ParentId=0`,
    );
    expect(zeroParent.request.method).toBe('GET');
    zeroParent.flush({
      items: [],
      pageIndex: 1,
      totalPages: 0,
      totalCount: 0,
    } satisfies FileResponse<AppFile>);
    zeroParentRequest.unsubscribe();

    service
      .getFiles({
        mode: 'GetAll',
        parentId: null,
        searchedPhrase: '',
      })
      .subscribe();
    const nullParent = httpTesting.expectOne(
      `${fileUrl}/GetAll?PageNumber=1&PageSize=9999`,
    );
    expect(nullParent.request.method).toBe('GET');
    nullParent.flush({
      items: [],
      pageIndex: 1,
      totalPages: 0,
      totalCount: 0,
    } satisfies FileResponse<AppFile>);

    service
      .getFiles({
        mode: 'GetAll',
        parentId: undefined,
        searchedPhrase: '',
      })
      .subscribe();
    const undefinedParent = httpTesting.expectOne(
      `${fileUrl}/GetAll?PageNumber=1&PageSize=9999`,
    );
    expect(undefinedParent.request.method).toBe('GET');
    undefinedParent.flush({
      items: [],
      pageIndex: 1,
      totalPages: 0,
      totalCount: 0,
    } satisfies FileResponse<AppFile>);
  });
});
