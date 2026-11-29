import { HttpEventType, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  TestRequest,
} from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { environment } from '../../../environments/environment';
import { AppFile } from '../models/app-file.model';
import { FileStatus } from '../models/base-file.model';
import { MessageSeverity } from '../models/toast-info.model';
import { PartialFileInfo } from '../models/partial-file-info.model';
import { SharedFile } from '../models/shared-file.model';
import { UploadStatus } from '../models/upload-progress-info.model';
import { FileUploadService } from './file-upload.service';
import { FileViewMode, FileViewService } from './file-view.service';
import { StorageService } from './storage.service';
import { ToastService } from './toast.service';

const uploadUrl = `${environment.apiUrl}/Upload`;
const currentParentId = 42;

function createFile(size: number, name = 'upload.txt') {
  return new File([new Uint8Array(size)], name, {
    type: 'text/plain',
    lastModified: Date.UTC(2025, 0, 2),
  });
}

function createPartialFileInfo(
  fileId: number,
  fileSize: number,
  chunkSize: number,
  numberOfChunks: number,
  lastChunkSize: number,
): PartialFileInfo {
  return {
    fileId,
    fileSize,
    chunkSize,
    persistenceMap: new Uint8Array(Math.ceil(numberOfChunks / 8)).fill(0xff),
    numberOfChunks,
    lastChunkSize,
  };
}

function createAppFile(
  fileId: number,
  file: File,
  parentId: number | null,
  partialFileInfo: PartialFileInfo,
): AppFile {
  return {
    id: fileId,
    parentId,
    fileName: file.name,
    mimeType: file.type,
    size: file.size,
    isDirectory: false,
    fileStatus: FileStatus.Incomplete,
    progressStatus: null,
    partialFileInfo,
    uploadProgress: 0,
    createdBy: 1,
    createdByUserName: 'Test user',
    isFavourite: false,
    isShared: false,
    sharedUntil: null,
    modificationDate: '2025-01-02T00:00:00.000Z',
  };
}

function createSharedFile(
  fileId: number,
  file: File,
  parentId: number | null,
  partialFileInfo: PartialFileInfo,
): SharedFile {
  return {
    id: fileId,
    parentId,
    fileName: file.name,
    mimeType: file.type,
    size: file.size,
    isDirectory: false,
    fileStatus: FileStatus.Incomplete,
    progressStatus: null,
    partialFileInfo,
    uploadProgress: 0,
    createdBy: 2,
    createdByUserName: 'Owner',
    userId: 2,
    shareId: null,
    sharedUserName: 'Shared user',
    sharedUserPhotoUrl: null,
  };
}

describe('FileUploadService', () => {
  let service: FileUploadService;
  let httpTesting: HttpTestingController;
  let mode: ReturnType<typeof signal<FileViewMode>>;
  let parentId: ReturnType<typeof signal<number | null>>;
  let userFiles: ReturnType<typeof signal<AppFile[]>>;
  let sharedFiles: ReturnType<typeof signal<SharedFile[]>>;
  let updateCurrentUserUsedSpace: ReturnType<
    typeof vi.fn<StorageService['updateCurrentUserUsedSpace']>
  >;
  let showToast: ReturnType<typeof vi.fn<ToastService['show']>>;
  let updateFileUploadProgress: ReturnType<
    typeof vi.fn<FileViewService['updateFileUploadProgress']>
  >;
  let completeUploadFile: ReturnType<
    typeof vi.fn<FileViewService['completeUploadFile']>
  >;
  let addUserFileIfNotExists: ReturnType<
    typeof vi.fn<FileViewService['addUserFileIfNotExists']>
  >;
  let addSharedFileIfNotExists: ReturnType<
    typeof vi.fn<FileViewService['addSharedFileIfNotExists']>
  >;

  function expectChunkRequest(
    fileId: number,
    chunkIndex: number,
    expectedSize: number,
  ): TestRequest {
    const request = httpTesting.expectOne(
      `${uploadUrl}/${fileId}/Chunk/${chunkIndex}`,
    );
    expect(request.request.method).toBe('PUT');

    const body = request.request.body;
    expect(body).toBeInstanceOf(FormData);
    if (!(body instanceof FormData)) {
      throw new Error('Expected the chunk request body to be FormData');
    }

    const chunk = body.get('chunk');
    expect(chunk).toBeInstanceOf(Blob);
    if (!(chunk instanceof Blob)) {
      throw new Error('Expected the form data to contain a Blob chunk');
    }
    expect(chunk.size).toBe(expectedSize);

    return request;
  }

  beforeEach(() => {
    mode = signal<FileViewMode>('GetAll');
    parentId = signal<number | null>(currentParentId);
    userFiles = signal<AppFile[]>([]);
    sharedFiles = signal<SharedFile[]>([]);
    updateCurrentUserUsedSpace =
      vi.fn<StorageService['updateCurrentUserUsedSpace']>();
    showToast = vi.fn<ToastService['show']>();
    updateFileUploadProgress =
      vi.fn<FileViewService['updateFileUploadProgress']>();
    addUserFileIfNotExists = vi.fn<
      FileViewService['addUserFileIfNotExists']
    >((file) => {
      if (!userFiles().some((current) => current.id === file.id)) {
        userFiles.update((files) => [...files, file]);
      }
    });
    addSharedFileIfNotExists = vi.fn<
      FileViewService['addSharedFileIfNotExists']
    >((file) => {
      if (!sharedFiles().some((current) => current.id === file.id)) {
        sharedFiles.update((files) => [...files, file]);
      }
    });
    completeUploadFile = vi.fn<FileViewService['completeUploadFile']>(
      (fileId) => {
        if (mode() === 'GetSharedWithMe') {
          sharedFiles.update((files) =>
            files.map((file) =>
              file.id === fileId
                ? { ...file, fileStatus: FileStatus.Completed }
                : file,
            ),
          );
        } else {
          userFiles.update((files) =>
            files.map((file) =>
              file.id === fileId
                ? { ...file, fileStatus: FileStatus.Completed }
                : file,
            ),
          );
        }
      },
    );

    const fileViewDouble = {
      mode: mode.asReadonly(),
      parentId: parentId.asReadonly(),
      updateFileUploadProgress,
      completeUploadFile,
      addUserFileIfNotExists,
      addSharedFileIfNotExists,
    } satisfies Pick<
      FileViewService,
      | 'mode'
      | 'parentId'
      | 'updateFileUploadProgress'
      | 'completeUploadFile'
      | 'addUserFileIfNotExists'
      | 'addSharedFileIfNotExists'
    >;

    TestBed.configureTestingModule({
      providers: [
        FileUploadService,
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: StorageService, useValue: { updateCurrentUserUsedSpace } },
        { provide: ToastService, useValue: { show: showToast } },
        { provide: FileViewService, useValue: fileViewDouble },
      ],
    });

    service = TestBed.inject(FileUploadService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
  });

  it('uploads a single chunk and updates the current folder on success', () => {
    const file = createFile(8);
    const partialFileInfo = createPartialFileInfo(101, 8, 8, 1, 8);
    const appFile = createAppFile(
      101,
      file,
      currentParentId,
      partialFileInfo,
    );
    let uploadCompleted = false;

    service.upload(file, currentParentId).subscribe({
      complete: () => {
        uploadCompleted = true;
      },
    });

    const startRequest = httpTesting.expectOne(`${uploadUrl}/Start`);
    expect(startRequest.request.method).toBe('POST');
    expect(startRequest.request.body).toEqual({
      fileName: file.name,
      size: file.size,
      lastModificationDate: new Date(file.lastModified),
      mimeType: file.type,
      parentId: currentParentId,
    });
    startRequest.flush(appFile);

    expect(updateCurrentUserUsedSpace).toHaveBeenCalledExactlyOnceWith(
      file.size,
    );
    expect(addUserFileIfNotExists).toHaveBeenCalledExactlyOnceWith(appFile);
    expect(userFiles()).toEqual([appFile]);
    expect(updateFileUploadProgress).toHaveBeenCalledWith({
      status: UploadStatus.Started,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 0,
    });
    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.InProgress,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 0,
    });
    expect(service.isUploading()).toBe(true);

    const chunkRequest = expectChunkRequest(appFile.id, 0, file.size);
    chunkRequest.event({
      type: HttpEventType.UploadProgress,
      loaded: 3,
      total: file.size,
    });

    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.InProgress,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 3 / file.size,
    });

    chunkRequest.flush(null);

    const completeRequest = httpTesting.expectOne(
      `${uploadUrl}/${appFile.id}/Complete`,
    );
    expect(completeRequest.request.method).toBe('PUT');
    expect(completeRequest.request.body).toEqual({});
    completeRequest.flush({});

    expect(uploadCompleted).toBe(true);
    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.Completed,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 1,
    });
    expect(service.activeUploads()).toEqual([]);
    expect(service.isUploading()).toBe(false);
    expect(updateFileUploadProgress.mock.calls.map(([progress]) => progress))
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: UploadStatus.Started,
            fileId: appFile.id,
            progress: 0,
          }),
          expect.objectContaining({
            status: UploadStatus.InProgress,
            fileId: appFile.id,
            progress: 3 / file.size,
          }),
          expect.objectContaining({
            status: UploadStatus.Completed,
            fileId: appFile.id,
            progress: 1,
          }),
        ]),
      );
    expect(completeUploadFile).toHaveBeenCalledExactlyOnceWith(appFile.id);
    expect(userFiles()[0].fileStatus).toBe(FileStatus.Completed);
  });

  it('shows a success summary when uploadFiles completes one file', () => {
    const file = createFile(5, 'wrapped.txt');
    const partialFileInfo = createPartialFileInfo(102, 5, 5, 1, 5);
    const appFile = createAppFile(
      102,
      file,
      currentParentId,
      partialFileInfo,
    );

    service
      .uploadFiles([], [{ file, path: file.name }], currentParentId)
      .subscribe();

    const startRequest = httpTesting.expectOne(`${uploadUrl}/Start`);
    expect(startRequest.request.method).toBe('POST');
    startRequest.flush(appFile);

    const chunkRequest = expectChunkRequest(appFile.id, 0, file.size);
    chunkRequest.flush(null);

    const completeRequest = httpTesting.expectOne(
      `${uploadUrl}/${appFile.id}/Complete`,
    );
    completeRequest.flush({});

    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.Completed,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 1,
    });
    expect(service.activeUploads()).toEqual([]);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Upload complete',
      '1 file uploaded successfully.',
      MessageSeverity.success,
    );
  });

  it('uploads three chunks with at most two requests in flight', () => {
    const file = createFile(11, 'multi-chunk.txt');
    const partialFileInfo = createPartialFileInfo(103, 11, 4, 3, 3);
    const appFile = createAppFile(
      103,
      file,
      currentParentId,
      partialFileInfo,
    );

    service.upload(file, currentParentId).subscribe();

    const startRequest = httpTesting.expectOne(`${uploadUrl}/Start`);
    startRequest.flush(appFile);

    const firstChunkRequest = expectChunkRequest(appFile.id, 0, 4);
    const secondChunkRequest = expectChunkRequest(appFile.id, 1, 4);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Chunk/2`);

    firstChunkRequest.event({
      type: HttpEventType.UploadProgress,
      loaded: 2,
      total: 4,
    });
    expect(service.uploadProgresses()[appFile.id]?.progress).toBeCloseTo(1 / 6);

    firstChunkRequest.flush(null);

    const thirdChunkRequest = expectChunkRequest(appFile.id, 2, 3);
    secondChunkRequest.event({
      type: HttpEventType.UploadProgress,
      loaded: 2,
      total: 4,
    });
    expect(service.uploadProgresses()[appFile.id]?.progress).toBeCloseTo(0.5);

    thirdChunkRequest.event({
      type: HttpEventType.UploadProgress,
      loaded: 3,
      total: 3,
    });
    expect(service.uploadProgresses()[appFile.id]?.progress).toBeCloseTo(5 / 6);

    thirdChunkRequest.flush(null);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Complete`);
    secondChunkRequest.flush(null);

    const completeRequest = httpTesting.expectOne(
      `${uploadUrl}/${appFile.id}/Complete`,
    );
    completeRequest.flush({});

    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.Completed,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 1,
    });
    expect(service.activeUploads()).toEqual([]);
    expect(completeUploadFile).toHaveBeenCalledExactlyOnceWith(appFile.id);
  });

  it('synchronizes a successful shared upload without updating user quota', () => {
    mode.set('GetSharedWithMe');
    const file = createFile(6, 'shared-upload.txt');
    const partialFileInfo = createPartialFileInfo(104, 6, 6, 1, 6);
    const sharedFile = createSharedFile(
      104,
      file,
      currentParentId,
      partialFileInfo,
    );

    service.upload(file, currentParentId).subscribe();

    const startRequest = httpTesting.expectOne(`${uploadUrl}/Start`);
    startRequest.flush(sharedFile);

    expect(updateCurrentUserUsedSpace).not.toHaveBeenCalled();
    expect(addSharedFileIfNotExists).toHaveBeenCalledExactlyOnceWith(
      sharedFile,
    );
    expect(sharedFiles()).toEqual([sharedFile]);
    expect(addUserFileIfNotExists).not.toHaveBeenCalled();

    const chunkRequest = expectChunkRequest(sharedFile.id, 0, file.size);
    chunkRequest.flush(null);
    httpTesting
      .expectOne(`${uploadUrl}/${sharedFile.id}/Complete`)
      .flush({});

    expect(sharedFiles()[0].fileStatus).toBe(FileStatus.Completed);
    expect(service.uploadProgresses()[sharedFile.id]).toEqual({
      status: UploadStatus.Completed,
      parentId: currentParentId,
      fileId: sharedFile.id,
      progress: 1,
    });
  });
});
