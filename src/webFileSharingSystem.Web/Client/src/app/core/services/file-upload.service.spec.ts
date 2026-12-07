import { HttpEventType, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  TestRequest,
} from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subscription } from 'rxjs';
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

function createDirectoryAppFile(
  fileId: number,
  fileName: string,
  parentId: number | null,
): AppFile {
  return {
    id: fileId,
    parentId,
    fileName,
    mimeType: null,
    size: 0,
    isDirectory: true,
    fileStatus: FileStatus.Completed,
    progressStatus: null,
    partialFileInfo: null,
    uploadProgress: null,
    createdBy: 1,
    createdByUserName: 'Test user',
    isFavourite: false,
    isShared: false,
    sharedUntil: null,
    modificationDate: '2025-01-02T00:00:00.000Z',
  };
}

function getStartFileName(request: TestRequest): string {
  const body: unknown = request.request.body;
  if (
    typeof body !== 'object' ||
    body === null ||
    !('fileName' in body) ||
    typeof body.fileName !== 'string'
  ) {
    throw new Error('Expected the start request to contain a file name');
  }
  return body.fileName;
}

describe('FileUploadService', () => {
  let service: FileUploadService;
  let httpTesting: HttpTestingController;
  let uploadSubscriptions: Subscription[];
  let mode: ReturnType<typeof signal<FileViewMode>>;
  let parentId: ReturnType<typeof signal<number | null>>;
  let userFiles: ReturnType<typeof signal<AppFile[]>>;
  let sharedFiles: ReturnType<typeof signal<SharedFile[]>>;
  let updateCurrentUserUsedSpace: ReturnType<
    typeof vi.fn<StorageService['updateCurrentUserUsedSpace']>
  >;
  let refreshStorage: ReturnType<typeof vi.fn<StorageService['refresh']>>;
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
    uploadSubscriptions = [];
    updateCurrentUserUsedSpace =
      vi.fn<StorageService['updateCurrentUserUsedSpace']>();
    refreshStorage = vi.fn<StorageService['refresh']>();
    showToast = vi.fn<ToastService['show']>();
    updateFileUploadProgress =
      vi.fn<FileViewService['updateFileUploadProgress']>();
    addUserFileIfNotExists = vi.fn<FileViewService['addUserFileIfNotExists']>(
      (file) => {
        if (!userFiles().some((current) => current.id === file.id)) {
          userFiles.update((files) => [...files, file]);
        }
      },
    );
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

    const storageDouble = {
      updateCurrentUserUsedSpace,
      refresh: refreshStorage,
    } satisfies Pick<StorageService, 'updateCurrentUserUsedSpace' | 'refresh'>;

    TestBed.configureTestingModule({
      providers: [
        FileUploadService,
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: StorageService, useValue: storageDouble },
        { provide: ToastService, useValue: { show: showToast } },
        { provide: FileViewService, useValue: fileViewDouble },
      ],
    });

    service = TestBed.inject(FileUploadService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    uploadSubscriptions.forEach((subscription) => subscription.unsubscribe());
    httpTesting.verify();
  });

  it('uploads a single chunk and updates the current folder on success', () => {
    const file = createFile(8);
    const partialFileInfo = createPartialFileInfo(101, 8, 8, 1, 8);
    const appFile = createAppFile(101, file, currentParentId, partialFileInfo);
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
    expect(
      updateFileUploadProgress.mock.calls.map(([progress]) => progress),
    ).toEqual(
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

  it('cancels the Start request when the caller unsubscribes before its response', () => {
    const file = createFile(6, 'unsubscribe-before-start.txt');
    let uploadCompleted = false;
    const subscription = service
      .upload(file, currentParentId)
      .subscribe({ complete: () => (uploadCompleted = true) });

    const startRequest = httpTesting.expectOne(`${uploadUrl}/Start`);
    subscription.unsubscribe();

    expect(startRequest.cancelled).toBe(true);
    expect(uploadCompleted).toBe(false);
    expect(updateCurrentUserUsedSpace).not.toHaveBeenCalled();
    expect(updateFileUploadProgress).not.toHaveBeenCalled();
    expect(addUserFileIfNotExists).not.toHaveBeenCalled();
    expect(service.uploadProgresses()).toEqual({});
    httpTesting.expectNone((request) => request.url.includes('/Chunk/'));
    httpTesting.expectNone((request) => request.url.endsWith('/Complete'));
  });

  it('shows a success summary when uploadFiles completes one file', () => {
    const file = createFile(5, 'wrapped.txt');
    const partialFileInfo = createPartialFileInfo(102, 5, 5, 1, 5);
    const appFile = createAppFile(102, file, currentParentId, partialFileInfo);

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
    const appFile = createAppFile(103, file, currentParentId, partialFileInfo);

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
    httpTesting.expectOne(`${uploadUrl}/${sharedFile.id}/Complete`).flush({});

    expect(sharedFiles()[0].fileStatus).toBe(FileStatus.Completed);
    expect(service.uploadProgresses()[sharedFile.id]).toEqual({
      status: UploadStatus.Completed,
      parentId: currentParentId,
      fileId: sharedFile.id,
      progress: 1,
    });
  });

  it('creates nested directories sequentially and uploads into the returned nested directory', () => {
    const file = createFile(7, 'nested.txt');
    const topLevelDirectory = createDirectoryAppFile(
      201,
      'alpha',
      currentParentId,
    );
    const nestedDirectory = createDirectoryAppFile(
      202,
      'beta',
      topLevelDirectory.id,
    );
    const uploadedFile = createAppFile(
      203,
      file,
      nestedDirectory.id,
      createPartialFileInfo(203, file.size, file.size, 1, file.size),
    );

    service
      .uploadFiles(
        [{ path: 'alpha/beta/' }, { path: 'alpha/' }],
        [{ file, path: 'alpha/beta/nested.txt' }],
        currentParentId,
      )
      .subscribe();

    const topLevelRequest = httpTesting.expectOne(
      `${uploadUrl}/EnsureDirectory`,
    );
    expect(topLevelRequest.request.method).toBe('POST');
    expect(topLevelRequest.request.body).toEqual({
      parentId: currentParentId,
      folders: ['alpha'],
    });
    httpTesting.expectNone(`${uploadUrl}/EnsureDirectory`);

    topLevelRequest.flush(topLevelDirectory);
    expect(addUserFileIfNotExists).toHaveBeenCalledExactlyOnceWith(
      topLevelDirectory,
    );
    expect(userFiles()).toEqual([topLevelDirectory]);

    const nestedRequest = httpTesting.expectOne(`${uploadUrl}/EnsureDirectory`);
    expect(nestedRequest.request.method).toBe('POST');
    expect(nestedRequest.request.body).toEqual({
      parentId: currentParentId,
      folders: ['alpha', 'beta'],
    });
    httpTesting.expectNone(`${uploadUrl}/EnsureDirectory`);

    nestedRequest.flush(nestedDirectory);
    expect(addUserFileIfNotExists).toHaveBeenCalledExactlyOnceWith(
      topLevelDirectory,
    );
    expect(userFiles()).toEqual([topLevelDirectory]);

    const startRequest = httpTesting.expectOne(`${uploadUrl}/Start`);
    expect(startRequest.request.body).toEqual({
      fileName: file.name,
      size: file.size,
      lastModificationDate: new Date(file.lastModified),
      mimeType: file.type,
      parentId: nestedDirectory.id,
    });
    startRequest.flush(uploadedFile);

    expect(httpTesting.match(`${uploadUrl}/EnsureDirectory`)).toHaveLength(0);
    expect(userFiles()).toEqual([topLevelDirectory]);

    expectChunkRequest(uploadedFile.id, 0, file.size).flush(null);
    httpTesting.expectOne(`${uploadUrl}/${uploadedFile.id}/Complete`).flush({});

    expect(service.uploadProgresses()[uploadedFile.id]).toEqual({
      status: UploadStatus.Completed,
      parentId: nestedDirectory.id,
      fileId: uploadedFile.id,
      progress: 1,
    });
    expect(userFiles()).toEqual([topLevelDirectory]);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Upload complete',
      '1 file uploaded successfully.',
      MessageSeverity.success,
    );
  });

  it('limits concurrent file uploads to four and reports the plural success summary', () => {
    const files = Array.from({ length: 5 }, (_, index) =>
      createFile(4, `parallel-${index + 1}.txt`),
    );
    const fileIds = new Map(
      files.map((file, index) => [file.name, 301 + index]),
    );
    const filesByName = new Map(files.map((file) => [file.name, file]));

    service
      .uploadFiles(
        [],
        files.map((file) => ({ file, path: file.name })),
        currentParentId,
      )
      .subscribe();

    const initialStartRequests = httpTesting.match(
      (request) =>
        request.url === `${uploadUrl}/Start` && request.method === 'POST',
    );
    expect(initialStartRequests).toHaveLength(4);

    const initiallyStartedNames = new Set(
      initialStartRequests.map(getStartFileName),
    );
    expect(initiallyStartedNames.size).toBe(4);
    const queuedFile = files.find(
      (file) => !initiallyStartedNames.has(file.name),
    );
    if (!queuedFile) {
      throw new Error('Expected one file to wait for an upload slot');
    }

    for (const request of initialStartRequests) {
      const fileName = getStartFileName(request);
      const file = filesByName.get(fileName);
      const fileId = fileIds.get(fileName);
      if (!file || fileId === undefined) {
        throw new Error(`Unexpected start request for '${fileName}'`);
      }

      request.flush(
        createAppFile(
          fileId,
          file,
          currentParentId,
          createPartialFileInfo(fileId, file.size, file.size, 1, file.size),
        ),
      );
    }

    expect(service.activeUploads()).toHaveLength(4);

    const initialChunkRequests = httpTesting.match((request) =>
      request.url.includes('/Chunk/0'),
    );
    expect(initialChunkRequests).toHaveLength(4);

    const firstChunkRequest = initialChunkRequests[0];
    if (!firstChunkRequest) {
      throw new Error('Expected an initial chunk request');
    }
    const firstCompletedFileId = Array.from(fileIds.values()).find(
      (fileId) =>
        firstChunkRequest.request.url === `${uploadUrl}/${fileId}/Chunk/0`,
    );
    if (firstCompletedFileId === undefined) {
      throw new Error('Could not identify the initial chunk request');
    }

    firstChunkRequest.flush(null);
    httpTesting.expectNone(`${uploadUrl}/Start`);
    const firstCompletionRequest = httpTesting.expectOne(
      `${uploadUrl}/${firstCompletedFileId}/Complete`,
    );
    firstCompletionRequest.flush({});

    const queuedStartRequest = httpTesting.expectOne(`${uploadUrl}/Start`);
    expect(getStartFileName(queuedStartRequest)).toBe(queuedFile.name);
    const queuedFileId = fileIds.get(queuedFile.name);
    if (queuedFileId === undefined) {
      throw new Error('Could not identify the queued file');
    }
    queuedStartRequest.flush(
      createAppFile(
        queuedFileId,
        queuedFile,
        currentParentId,
        createPartialFileInfo(
          queuedFileId,
          queuedFile.size,
          queuedFile.size,
          1,
          queuedFile.size,
        ),
      ),
    );

    for (const request of initialChunkRequests) {
      if (request === firstChunkRequest) continue;

      const completedFileId = Array.from(fileIds.values()).find(
        (fileId) => request.request.url === `${uploadUrl}/${fileId}/Chunk/0`,
      );
      if (completedFileId === undefined) {
        throw new Error('Could not identify an initial chunk request');
      }

      request.flush(null);
      httpTesting
        .expectOne(`${uploadUrl}/${completedFileId}/Complete`)
        .flush({});
    }

    expectChunkRequest(queuedFileId, 0, queuedFile.size).flush(null);
    httpTesting.expectOne(`${uploadUrl}/${queuedFileId}/Complete`).flush({});

    for (const fileId of fileIds.values()) {
      expect(service.uploadProgresses()[fileId]).toEqual({
        status: UploadStatus.Completed,
        parentId: currentParentId,
        fileId,
        progress: 1,
      });
    }
    expect(service.activeUploads()).toEqual([]);
    expect(userFiles()).toHaveLength(5);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Upload complete',
      '5 files uploaded successfully.',
      MessageSeverity.success,
    );
  });

  it('releases a wrapper slot when an active upload is canceled', () => {
    const files = Array.from({ length: 5 }, (_, index) =>
      createFile(4, `cancel-slot-${index + 1}.txt`),
    );
    const idsByName = new Map(
      files.map((file, index) => [file.name, 801 + index]),
    );
    const filesByName = new Map(files.map((file) => [file.name, file]));

    service
      .uploadFiles(
        [],
        files.map((file) => ({ file, path: file.name })),
        currentParentId,
      )
      .subscribe();

    const initialStartRequests = httpTesting.match(
      (request) =>
        request.url === `${uploadUrl}/Start` && request.method === 'POST',
    );
    expect(initialStartRequests).toHaveLength(4);
    const initiallyStartedNames = initialStartRequests.map(getStartFileName);
    const queuedFile = files.find(
      (file) => !initiallyStartedNames.includes(file.name),
    );
    if (!queuedFile) {
      throw new Error('Expected one upload to be queued');
    }

    for (const request of initialStartRequests) {
      const fileName = getStartFileName(request);
      const file = filesByName.get(fileName);
      const fileId = idsByName.get(fileName);
      if (!file || fileId === undefined) {
        throw new Error(`Unexpected start request for '${fileName}'`);
      }

      request.flush(
        createAppFile(
          fileId,
          file,
          currentParentId,
          createPartialFileInfo(fileId, file.size, file.size, 1, file.size),
        ),
      );
    }

    const queuedFileId = idsByName.get(queuedFile.name);
    const canceledFileName = initiallyStartedNames[0];
    if (queuedFileId === undefined || !canceledFileName) {
      throw new Error('Expected file IDs for queued and active uploads');
    }
    const canceledFileId = idsByName.get(canceledFileName);
    if (canceledFileId === undefined) {
      throw new Error('Expected an ID for the upload to cancel');
    }

    const initialChunkRequests = httpTesting.match((request) =>
      request.url.includes('/Chunk/0'),
    );
    expect(initialChunkRequests).toHaveLength(4);
    const canceledChunkRequest = initialChunkRequests.find(
      (request) =>
        request.request.url === `${uploadUrl}/${canceledFileId}/Chunk/0`,
    );
    if (!canceledChunkRequest) {
      throw new Error('Expected the canceled upload chunk request');
    }

    service.cancel(canceledFileId);

    expect(canceledChunkRequest.cancelled).toBe(true);
    expect(service.uploadProgresses()[canceledFileId]).toBeUndefined();
    const queuedStartRequest = httpTesting.expectOne(`${uploadUrl}/Start`);
    expect(getStartFileName(queuedStartRequest)).toBe(queuedFile.name);
    queuedStartRequest.flush(
      createAppFile(
        queuedFileId,
        queuedFile,
        currentParentId,
        createPartialFileInfo(
          queuedFileId,
          queuedFile.size,
          queuedFile.size,
          1,
          queuedFile.size,
        ),
      ),
    );
    httpTesting.expectNone(`${uploadUrl}/Start`);

    expectChunkRequest(queuedFileId, 0, queuedFile.size).flush(null);
    httpTesting.expectOne(`${uploadUrl}/${queuedFileId}/Complete`).flush({});

    for (const request of initialChunkRequests) {
      if (request === canceledChunkRequest) continue;

      const fileId = Array.from(idsByName.values()).find(
        (id) => request.request.url === `${uploadUrl}/${id}/Chunk/0`,
      );
      if (fileId === undefined) {
        throw new Error('Could not identify an active upload request');
      }

      request.flush(null);
      httpTesting.expectOne(`${uploadUrl}/${fileId}/Complete`).flush({});
    }

    expect(service.uploadProgresses()[canceledFileId]).toBeUndefined();
    expect(service.uploadProgresses()[queuedFileId]).toEqual({
      status: UploadStatus.Completed,
      parentId: currentParentId,
      fileId: queuedFileId,
      progress: 1,
    });
    expect(service.activeUploads()).toEqual([]);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Upload complete',
      '4 files uploaded successfully.',
      MessageSeverity.success,
    );
    expect(showToast).not.toHaveBeenCalledWith(
      'Upload error',
      expect.any(String),
      MessageSeverity.error,
    );
  });

  it('completes an upload to a non-active destination without inserting it into the current view', () => {
    const destinationId = currentParentId + 1;
    const file = createFile(9, 'other-folder.txt');
    const appFile = createAppFile(
      401,
      file,
      destinationId,
      createPartialFileInfo(401, file.size, file.size, 1, file.size),
    );

    service.upload(file, destinationId).subscribe();

    const startRequest = httpTesting.expectOne(`${uploadUrl}/Start`);
    startRequest.flush(appFile);

    expect(updateCurrentUserUsedSpace).toHaveBeenCalledExactlyOnceWith(
      file.size,
    );
    expect(addUserFileIfNotExists).not.toHaveBeenCalled();
    expect(userFiles()).toEqual([]);

    expectChunkRequest(appFile.id, 0, file.size).flush(null);
    httpTesting.expectOne(`${uploadUrl}/${appFile.id}/Complete`).flush({});

    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.Completed,
      parentId: destinationId,
      fileId: appFile.id,
      progress: 1,
    });
    expect(service.activeUploads()).toEqual([]);
    expect(userFiles()).toEqual([]);
  });

  it('pauses in-flight chunks and resumes only the chunks still missing', async () => {
    const file = createFile(11, 'pause-resume.txt');
    const appFile = createAppFile(
      501,
      file,
      currentParentId,
      createPartialFileInfo(501, 11, 4, 3, 3),
    );
    uploadSubscriptions.push(service.upload(file, currentParentId).subscribe());

    httpTesting.expectOne(`${uploadUrl}/Start`).flush(appFile);

    const firstChunkRequest = expectChunkRequest(appFile.id, 0, 4);
    const secondChunkRequest = expectChunkRequest(appFile.id, 1, 4);
    expect(service.activeUploads()).toHaveLength(1);
    expect(service.activeUploadsInCurrentFolder()).toHaveLength(1);

    service.pause(appFile.id);

    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.Stopping,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 0,
    });
    expect(service.activeUploads()).toEqual([]);
    expect(service.activeUploadsInCurrentFolder()).toEqual([]);
    expect(firstChunkRequest.cancelled).toBe(false);
    expect(secondChunkRequest.cancelled).toBe(false);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Chunk/2`);

    firstChunkRequest.flush(null);
    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.Stopping,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 1 / 3,
    });
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Chunk/2`);

    secondChunkRequest.flush(null);
    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.Stopped,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 2 / 3,
    });
    expect(service.activeUploads()).toEqual([]);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Chunk/2`);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Complete`);

    await service.resume(
      { ...appFile, uploadProgress: 2 / 3 },
      currentParentId,
    );
    const missingChunksRequest = httpTesting.expectOne(
      `${uploadUrl}/${appFile.id}/MissingChunks`,
    );
    expect(missingChunksRequest.request.method).toBe('GET');
    missingChunksRequest.flush([2]);

    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.InProgress,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 2 / 3,
    });
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Chunk/0`);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Chunk/1`);

    const resumedChunkRequest = expectChunkRequest(appFile.id, 2, 3);
    resumedChunkRequest.event({
      type: HttpEventType.UploadProgress,
      loaded: 1,
      total: 3,
    });
    expect(service.uploadProgresses()[appFile.id]?.progress).toBeCloseTo(7 / 9);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Complete`);

    resumedChunkRequest.flush(null);
    const completeRequest = httpTesting.expectOne(
      `${uploadUrl}/${appFile.id}/Complete`,
    );
    expect(completeRequest.request.method).toBe('PUT');
    completeRequest.flush({});

    expect(
      httpTesting.match(`${uploadUrl}/${appFile.id}/Complete`),
    ).toHaveLength(0);
    expect(service.uploadProgresses()[appFile.id]).toEqual({
      status: UploadStatus.Completed,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 1,
    });
    expect(service.activeUploads()).toEqual([]);
    expect(service.activeUploadsInCurrentFolder()).toEqual([]);
    expect(completeUploadFile).toHaveBeenCalledExactlyOnceWith(appFile.id);
  });

  it('cancels one active upload without affecting another', () => {
    const cancelledFile = createFile(6, 'cancelled-upload.txt');
    const activeFile = createFile(7, 'active-upload.txt');
    const filesByName = new Map([
      [cancelledFile.name, cancelledFile],
      [activeFile.name, activeFile],
    ]);
    const idsByName = new Map([
      [cancelledFile.name, 601],
      [activeFile.name, 602],
    ]);

    uploadSubscriptions.push(
      service.upload(cancelledFile, currentParentId).subscribe(),
      service.upload(activeFile, currentParentId).subscribe(),
    );

    const startRequests = httpTesting.match(
      (request) => request.url === `${uploadUrl}/Start`,
    );
    expect(startRequests).toHaveLength(2);
    for (const request of startRequests) {
      const fileName = getStartFileName(request);
      const file = filesByName.get(fileName);
      const fileId = idsByName.get(fileName);
      if (!file || fileId === undefined) {
        throw new Error(`Unexpected start request for '${fileName}'`);
      }

      request.flush(
        createAppFile(
          fileId,
          file,
          currentParentId,
          createPartialFileInfo(fileId, file.size, file.size, 1, file.size),
        ),
      );
    }

    const cancelledFileId = idsByName.get(cancelledFile.name);
    const activeFileId = idsByName.get(activeFile.name);
    if (cancelledFileId === undefined || activeFileId === undefined) {
      throw new Error('Expected IDs for both uploads');
    }
    const cancelledChunkRequest = expectChunkRequest(
      cancelledFileId,
      0,
      cancelledFile.size,
    );
    const activeChunkRequest = expectChunkRequest(
      activeFileId,
      0,
      activeFile.size,
    );
    const progressUpdateCount = updateFileUploadProgress.mock.calls.length;

    expect(service.activeUploads()).toHaveLength(2);
    expect(updateCurrentUserUsedSpace).toHaveBeenCalledTimes(2);

    service.cancel(cancelledFileId);

    expect(cancelledChunkRequest.cancelled).toBe(true);
    expect(activeChunkRequest.cancelled).toBe(false);
    expect(service.uploadProgresses()[cancelledFileId]).toBeUndefined();
    expect(service.uploadProgresses()[activeFileId]?.status).toBe(
      UploadStatus.InProgress,
    );
    expect(service.activeUploads()).toEqual([
      expect.objectContaining({ fileId: activeFileId }),
    ]);
    expect(service.isUploading()).toBe(true);
    expect(updateFileUploadProgress).toHaveBeenCalledTimes(
      progressUpdateCount + 1,
    );
    expect(updateFileUploadProgress).toHaveBeenLastCalledWith({
      status: UploadStatus.Stopped,
      parentId: currentParentId,
      fileId: cancelledFileId,
      progress: null,
    });
    expect(completeUploadFile).not.toHaveBeenCalled();
    expect(userFiles()).toHaveLength(2);
    expect(
      userFiles().find((file) => file.id === cancelledFileId)?.fileStatus,
    ).toBe(FileStatus.Incomplete);
    expect(updateCurrentUserUsedSpace).toHaveBeenCalledTimes(2);
    expect(refreshStorage).not.toHaveBeenCalled();
    httpTesting.expectNone(`${uploadUrl}/${cancelledFileId}/Complete`);

    activeChunkRequest.flush(null);
    httpTesting.expectOne(`${uploadUrl}/${activeFileId}/Complete`).flush({});

    expect(service.uploadProgresses()[activeFileId]).toEqual({
      status: UploadStatus.Completed,
      parentId: currentParentId,
      fileId: activeFileId,
      progress: 1,
    });
    expect(service.uploadProgresses()[cancelledFileId]).toBeUndefined();
    expect(service.activeUploads()).toEqual([]);
    expect(completeUploadFile).toHaveBeenCalledExactlyOnceWith(activeFileId);
    expect(userFiles()).toHaveLength(2);
  });

  it('cancels a chunk upload, stops queued chunks, and completes the caller', () => {
    const file = createFile(11, 'cancel-three-chunks.txt');
    const appFile = createAppFile(
      603,
      file,
      currentParentId,
      createPartialFileInfo(603, 11, 4, 3, 3),
    );
    let uploadCompleted = false;
    let uploadErrored = false;
    uploadSubscriptions.push(
      service.upload(file, currentParentId).subscribe({
        complete: () => {
          uploadCompleted = true;
        },
        error: () => {
          uploadErrored = true;
        },
      }),
    );

    httpTesting.expectOne(`${uploadUrl}/Start`).flush(appFile);
    const firstChunkRequest = expectChunkRequest(appFile.id, 0, 4);
    const secondChunkRequest = expectChunkRequest(appFile.id, 1, 4);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Chunk/2`);

    service.cancel(appFile.id);

    expect(firstChunkRequest.cancelled).toBe(true);
    expect(secondChunkRequest.cancelled).toBe(true);
    expect(uploadCompleted).toBe(true);
    expect(uploadErrored).toBe(false);
    expect(service.uploadProgresses()[appFile.id]).toBeUndefined();
    expect(service.activeUploads()).toEqual([]);
    expect(userFiles()).toHaveLength(1);
    expect(userFiles()[0].fileStatus).toBe(FileStatus.Incomplete);
    expect(completeUploadFile).not.toHaveBeenCalled();
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Chunk/2`);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Complete`);
  });

  it('discards a paused upload when it is canceled', () => {
    const file = createFile(11, 'cancel-paused-upload.txt');
    const appFile = createAppFile(
      604,
      file,
      currentParentId,
      createPartialFileInfo(604, 11, 4, 3, 3),
    );
    uploadSubscriptions.push(service.upload(file, currentParentId).subscribe());

    httpTesting.expectOne(`${uploadUrl}/Start`).flush(appFile);
    const firstChunkRequest = expectChunkRequest(appFile.id, 0, 4);
    const secondChunkRequest = expectChunkRequest(appFile.id, 1, 4);

    service.pause(appFile.id);
    firstChunkRequest.flush(null);
    secondChunkRequest.flush(null);

    expect(service.uploadProgresses()[appFile.id]?.status).toBe(
      UploadStatus.Stopped,
    );
    expect(service.activeUploads()).toEqual([]);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Chunk/2`);
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Complete`);

    service.cancel(appFile.id);

    expect(service.uploadProgresses()[appFile.id]).toBeUndefined();
    expect(service.activeUploads()).toEqual([]);
    expect(updateFileUploadProgress).toHaveBeenLastCalledWith({
      status: UploadStatus.Stopped,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: null,
    });
    expect(userFiles()).toHaveLength(1);
    expect(userFiles()[0].fileStatus).toBe(FileStatus.Incomplete);
  });

  it('cancels the completion request and prevents post-cancel completion effects', () => {
    const file = createFile(8, 'cancel-during-completion.txt');
    const appFile = createAppFile(
      701,
      file,
      currentParentId,
      createPartialFileInfo(701, file.size, file.size, 1, file.size),
    );
    let uploadCompleted = false;
    uploadSubscriptions.push(
      service.upload(file, currentParentId).subscribe({
        complete: () => {
          uploadCompleted = true;
        },
      }),
    );

    httpTesting.expectOne(`${uploadUrl}/Start`).flush(appFile);
    expectChunkRequest(appFile.id, 0, file.size).flush(null);

    const completeRequest = httpTesting.expectOne(
      `${uploadUrl}/${appFile.id}/Complete`,
    );
    expect(completeRequest.request.method).toBe('PUT');
    expect(uploadCompleted).toBe(false);
    expect(completeUploadFile).not.toHaveBeenCalled();

    const fileViewUpdateCount = updateFileUploadProgress.mock.calls.length;
    expect(updateCurrentUserUsedSpace).toHaveBeenCalledExactlyOnceWith(
      file.size,
    );

    service.cancel(appFile.id);

    expect(completeRequest.cancelled).toBe(true);
    expect(uploadCompleted).toBe(true);
    expect(service.uploadProgresses()[appFile.id]).toBeUndefined();
    expect(service.activeUploads()).toEqual([]);
    expect(updateFileUploadProgress).toHaveBeenCalledTimes(
      fileViewUpdateCount + 1,
    );
    expect(updateFileUploadProgress).toHaveBeenLastCalledWith({
      status: UploadStatus.Stopped,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: null,
    });
    expect(completeUploadFile).not.toHaveBeenCalled();
    expect(userFiles()[0].fileStatus).toBe(FileStatus.Incomplete);
    expect(updateCurrentUserUsedSpace).toHaveBeenCalledExactlyOnceWith(
      file.size,
    );
    expect(refreshStorage).not.toHaveBeenCalled();
    httpTesting.expectNone(`${uploadUrl}/${appFile.id}/Complete`);
  });

  it('leaves completed upload state unchanged when cancel is called afterward', () => {
    const file = createFile(5, 'cancel-after-completion.txt');
    const appFile = createAppFile(
      702,
      file,
      currentParentId,
      createPartialFileInfo(702, file.size, file.size, 1, file.size),
    );
    uploadSubscriptions.push(service.upload(file, currentParentId).subscribe());

    httpTesting.expectOne(`${uploadUrl}/Start`).flush(appFile);
    expectChunkRequest(appFile.id, 0, file.size).flush(null);
    httpTesting.expectOne(`${uploadUrl}/${appFile.id}/Complete`).flush({});

    const completedProgress = service.uploadProgresses()[appFile.id];
    expect(completedProgress).toEqual({
      status: UploadStatus.Completed,
      parentId: currentParentId,
      fileId: appFile.id,
      progress: 1,
    });
    expect(service.activeUploads()).toEqual([]);
    expect(userFiles()[0].fileStatus).toBe(FileStatus.Completed);

    const fileViewUpdateCount = updateFileUploadProgress.mock.calls.length;
    const completeCallCount = completeUploadFile.mock.calls.length;
    const fileAddCallCount = addUserFileIfNotExists.mock.calls.length;
    const quotaUpdateCount = updateCurrentUserUsedSpace.mock.calls.length;

    service.cancel(appFile.id);

    expect(service.uploadProgresses()[appFile.id]).toEqual(completedProgress);
    expect(service.activeUploads()).toEqual([]);
    expect(userFiles()[0].fileStatus).toBe(FileStatus.Completed);
    expect(updateFileUploadProgress).toHaveBeenCalledTimes(fileViewUpdateCount);
    expect(completeUploadFile).toHaveBeenCalledTimes(completeCallCount);
    expect(addUserFileIfNotExists).toHaveBeenCalledTimes(fileAddCallCount);
    expect(updateCurrentUserUsedSpace).toHaveBeenCalledTimes(quotaUpdateCount);
    expect(refreshStorage).not.toHaveBeenCalled();
    httpTesting.expectNone(() => true);
  });
});
