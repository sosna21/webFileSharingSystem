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
import { SharedFile } from '../../models/shared-file.model';
import { FileApiService } from './file-api.service';

const fileUrl = `${environment.apiUrl}/File`;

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
    const fileName = 'draft.txt';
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
      `${fileUrl}/Rename/${fileId}?name=${fileName}`,
    );
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toBeNull();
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
});
