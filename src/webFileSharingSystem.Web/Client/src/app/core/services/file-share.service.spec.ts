import {
  HttpErrorResponse,
  provideHttpClient,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AddShareRequest } from '../models/add-share-request.model';
import { AppFile } from '../models/app-file.model';
import { FileStatus } from '../models/base-file.model';
import { MessageSeverity } from '../models/toast-info.model';
import { Share } from '../models/share.model';
import { ShareAccessMode } from '../models/share-access-mode.model';
import { UpdateFileShareRequest } from '../models/update-share-request.model';
import { DownloadService } from './download.service';
import { FileOperationsService } from './file-operations.service';
import { FileShareService } from './file-share.service';
import { FileViewService } from './file-view.service';
import { ModalService } from './modal.service';
import { ToastService } from './toast.service';

const sharesUrl = `${environment.apiUrl}/Share`;

function createAppFile(id: number, fileName: string): AppFile {
  return {
    id,
    parentId: null,
    fileName,
    mimeType: 'text/plain',
    size: 12,
    isDirectory: false,
    fileStatus: FileStatus.Completed,
    progressStatus: null,
    partialFileInfo: null,
    uploadProgress: null,
    createdBy: 1,
    createdByUserName: 'Test user',
    isFavourite: false,
    isShared: false,
    sharedUntil: null,
    modificationDate: '2026-01-01T00:00:00.000Z',
  };
}

describe('FileShareService', () => {
  let service: FileShareService;
  let httpTesting: HttpTestingController;
  let editFileShareModal: ReturnType<
    typeof vi.fn<ModalService['editFileShareModal']>
  >;
  let addFileShareModal: ReturnType<
    typeof vi.fn<ModalService['addFileShareModal']>
  >;
  let copyToClipboard: ReturnType<
    typeof vi.fn<ModalService['copyToClipboard']>
  >;
  let closeAllModals: ReturnType<typeof vi.fn<ModalService['closeAll']>>;
  let confirmChoice: ReturnType<typeof vi.fn<ModalService['confirmChoice']>>;
  let showToast: ReturnType<typeof vi.fn<ToastService['show']>>;
  let setLoading: ReturnType<
    typeof vi.fn<FileOperationsService['setLoading']>
  >;
  let updateUserFile: ReturnType<
    typeof vi.fn<FileOperationsService['updateUserFile']>
  >;
  let loadingFileIds: Set<number>;
  let currentUserFiles: AppFile[];
  let editModalResult: Promise<UpdateFileShareRequest | null>;
  let shareModalResult: Promise<AddShareRequest[] | null>;
  let copyModalResult: Promise<boolean>;
  let confirmationResult: Promise<boolean>;

  beforeEach(() => {
    editModalResult = Promise.resolve(null);
    shareModalResult = Promise.resolve(null);
    copyModalResult = Promise.resolve(false);
    confirmationResult = Promise.resolve(false);
    editFileShareModal = vi.fn<ModalService['editFileShareModal']>(
      () => editModalResult,
    );
    addFileShareModal = vi.fn<ModalService['addFileShareModal']>(
      (options) => {
        options.filesToShare.forEach((file) => {
          if (!currentUserFiles.some((current) => current.id === file.id)) {
            currentUserFiles = [...currentUserFiles, file];
          }
        });
        return shareModalResult;
      },
    );
    copyToClipboard = vi.fn<ModalService['copyToClipboard']>(
      () => copyModalResult,
    );
    closeAllModals = vi.fn<ModalService['closeAll']>();
    confirmChoice = vi.fn<ModalService['confirmChoice']>(
      () => confirmationResult,
    );
    showToast = vi.fn<ToastService['show']>();
    loadingFileIds = new Set<number>();
    currentUserFiles = [];
    setLoading = vi.fn<FileOperationsService['setLoading']>((id, loading) => {
      if (loading) loadingFileIds.add(id);
      else loadingFileIds.delete(id);
    });
    updateUserFile = vi.fn<FileOperationsService['updateUserFile']>(
      (fileId, updates) => {
        currentUserFiles = currentUserFiles.map((file) =>
          file.id === fileId ? { ...file, ...updates } : file,
        );
      },
    );

    TestBed.configureTestingModule({
      providers: [
        FileShareService,
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: FileOperationsService,
          useValue: { setLoading, updateUserFile },
        },
        {
          provide: FileViewService,
          useValue: { userFiles: () => currentUserFiles },
        },
        { provide: ToastService, useValue: { show: showToast } },
        {
          provide: ModalService,
          useValue: {
            editFileShareModal,
            addFileShareModal,
            copyToClipboard,
            closeAll: closeAllModals,
            confirmChoice,
          },
        },
      ],
    });

    service = TestBed.inject(FileShareService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
  });

  it('posts a share request for the file and returns the created share', () => {
    const file = createAppFile(17, 'report.txt');
    const requestBody: AddShareRequest = {
      UserNameToShareWith: 'reader@example.test',
      AccessMode: ShareAccessMode.ReadOnly,
      ShareValidTo: new Date('2026-12-31T00:00:00.000Z'),
    };
    const response: Share = {
      shareId: 31,
      sharedWithUserName: requestBody.UserNameToShareWith,
      accessMode: requestBody.AccessMode,
      validUntil: '2026-12-31T00:00:00.000Z',
    };
    let returnedShare: Share | undefined;

    service.shareFile(file, requestBody).subscribe((share) => {
      returnedShare = share;
    });

    const request = httpTesting.expectOne(`${sharesUrl}/${file.id}`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(requestBody);
    request.flush(response);

    expect(returnedShare).toEqual(response);
  });

  it('puts a share update to the share endpoint and returns the updated share', () => {
    const shareId = 32;
    const requestBody: UpdateFileShareRequest = {
      AccessMode: ShareAccessMode.ReadWrite,
      ShareValidTo: new Date('2027-01-15T12:30:00.000Z'),
    };
    const response: Share = {
      shareId,
      sharedWithUserName: 'editor@example.test',
      accessMode: requestBody.AccessMode,
      validUntil: '2027-01-15T12:30:00.000Z',
    };
    let returnedShare: Share | undefined;

    service.updateFileShare(shareId, requestBody).subscribe((share) => {
      returnedShare = share;
    });

    const request = httpTesting.expectOne(`${sharesUrl}/${shareId}`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual(requestBody);
    request.flush(response);

    expect(returnedShare).toEqual(response);
  });

  it('deletes a share and completes after the response', () => {
    const shareId = 33;
    let nextCalled = false;
    let completed = false;
    let errored = false;

    service.deleteFileShare(shareId).subscribe({
      next: () => {
        nextCalled = true;
      },
      error: () => {
        errored = true;
      },
      complete: () => {
        completed = true;
      },
    });

    const request = httpTesting.expectOne(`${sharesUrl}/${shareId}`);
    expect(request.request.method).toBe('DELETE');
    expect(request.request.body).toBeNull();
    request.flush(null);

    expect(nextCalled).toBe(true);
    expect(completed).toBe(true);
    expect(errored).toBe(false);
  });

  it('keeps HTTP errors observable from the raw share request', () => {
    const file = createAppFile(18, 'error.txt');
    const requestBody: AddShareRequest = {
      UserNameToShareWith: 'reader@example.test',
      AccessMode: ShareAccessMode.ReadOnly,
    };
    let observedError: HttpErrorResponse | undefined;

    service.shareFile(file, requestBody).subscribe({
      error: (error: HttpErrorResponse) => {
        observedError = error;
      },
    });

    const request = httpTesting.expectOne(`${sharesUrl}/${file.id}`);
    expect(request.request.method).toBe('POST');
    request.flush('Share denied', {
      status: 403,
      statusText: 'Forbidden',
    });

    expect(observedError).toBeInstanceOf(HttpErrorResponse);
    expect(observedError?.status).toBe(403);
    expect(observedError?.error).toBe('Share denied');
  });

  it('does not update a share when the edit modal is canceled', async () => {
    const shareToEdit: Share = {
      shareId: 41,
      sharedWithUserName: 'editor@example.test',
      accessMode: ShareAccessMode.ReadOnly,
      validUntil: null,
    };
    const file = createAppFile(19, 'canceled-edit.txt');

    const result = await service.editFileShareWithFeedback(shareToEdit, file);

    expect(editFileShareModal).toHaveBeenCalledExactlyOnceWith(
      {
        title: `Edit Share for '${file.fileName}'`,
        shareToModify: shareToEdit,
      },
      true,
      expect.anything(),
    );
    httpTesting.expectNone(`${sharesUrl}/${shareToEdit.shareId}`);
    expect(result).toBeUndefined();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('keeps the parent modal open when editing a share with nested modal behavior', async () => {
    const shareToEdit: Share = {
      shareId: 45,
      sharedWithUserName: 'nested-editor@example.test',
      accessMode: ShareAccessMode.ReadOnly,
      validUntil: null,
    };
    const file = createAppFile(23, 'nested-edit.txt');

    await expect(
      service.editFileShareWithFeedback(shareToEdit, file, false),
    ).resolves.toBeUndefined();

    expect(editFileShareModal).toHaveBeenCalledExactlyOnceWith(
      {
        title: `Edit Share for '${file.fileName}'`,
        shareToModify: shareToEdit,
      },
      false,
      expect.anything(),
    );
    httpTesting.expectNone(`${sharesUrl}/${shareToEdit.shareId}`);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('updates a share and shows success feedback', async () => {
    const shareToEdit: Share = {
      shareId: 42,
      sharedWithUserName: 'editor@example.test',
      accessMode: ShareAccessMode.ReadOnly,
      validUntil: null,
    };
    const file = createAppFile(20, 'edited-share.txt');
    const editedData: UpdateFileShareRequest = {
      AccessMode: ShareAccessMode.ReadWrite,
      ShareValidTo: new Date('2027-03-01T10:00:00.000Z'),
    };
    const response: Share = {
      ...shareToEdit,
      accessMode: editedData.AccessMode,
      validUntil: '2027-03-01T10:00:00.000Z',
    };
    editModalResult = Promise.resolve(editedData);

    const resultPromise = service.editFileShareWithFeedback(shareToEdit, file);
    await Promise.resolve();

    const request = httpTesting.expectOne(
      `${sharesUrl}/${shareToEdit.shareId}`,
    );
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual(editedData);
    request.flush(response);

    await expect(resultPromise).resolves.toEqual(response);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'File share modified successfully',
      `Updated share with user '${shareToEdit.sharedWithUserName}'`,
      MessageSeverity.success,
    );
  });

  it('resolves null and shows error feedback when the update request fails', async () => {
    const shareToEdit: Share = {
      shareId: 43,
      sharedWithUserName: 'editor@example.test',
      accessMode: ShareAccessMode.ReadOnly,
      validUntil: null,
    };
    const file = createAppFile(21, 'failed-edit.txt');
    const editedData: UpdateFileShareRequest = {
      AccessMode: ShareAccessMode.FullAccess,
    };
    editModalResult = Promise.resolve(editedData);

    const resultPromise = service.editFileShareWithFeedback(shareToEdit, file);
    await Promise.resolve();

    const request = httpTesting.expectOne(
      `${sharesUrl}/${shareToEdit.shareId}`,
    );
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual(editedData);
    request.flush('Share update denied', {
      status: 403,
      statusText: 'Forbidden',
    });

    await expect(resultPromise).resolves.toBeNull();
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Failed to modify file share',
      'Share update denied',
      MessageSeverity.error,
    );
  });

  it('resolves null with error feedback when the update observable is empty', async () => {
    const shareToEdit: Share = {
      shareId: 44,
      sharedWithUserName: 'editor@example.test',
      accessMode: ShareAccessMode.ReadOnly,
      validUntil: null,
    };
    const file = createAppFile(22, 'empty-edit.txt');
    const editedData: UpdateFileShareRequest = {
      AccessMode: ShareAccessMode.ReadWrite,
    };
    editModalResult = Promise.resolve(editedData);
    vi.spyOn(service, 'updateFileShare').mockReturnValue(EMPTY);

    const result = await service.editFileShareWithFeedback(shareToEdit, file);

    expect(service.updateFileShare).toHaveBeenCalledExactlyOnceWith(
      shareToEdit.shareId,
      editedData,
    );
    expect(result).toBeNull();
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Failed to modify file share',
      'EmptyError: no elements in sequence',
      MessageSeverity.error,
    );
    httpTesting.expectNone(`${sharesUrl}/${shareToEdit.shareId}`);
  });

  it('returns false without confirmation or side effects for an empty share list', async () => {
    const result = await service.deleteSharesWithFeedback([]);

    expect(result).toBe(false);
    expect(confirmChoice).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    httpTesting.expectNone((request) => request.method === 'DELETE');
  });

  it('returns false without deleting or showing feedback when confirmation is declined', async () => {
    const share: Share = {
      shareId: 51,
      sharedWithUserName: 'declined@example.test',
      accessMode: ShareAccessMode.ReadOnly,
      validUntil: null,
    };

    const result = await service.deleteSharesWithFeedback([share]);

    expect(result).toBe(false);
    expect(confirmChoice).toHaveBeenCalledExactlyOnceWith(
      {
        title: 'Confirm Share Cancellation',
        message:
          "Are you sure you want to cancel share to user 'declined@example.test'",
        confirmText: 'Cancel Share(s)',
        cancelText: 'Cancel',
        showPermanentWarning: true,
      },
      true,
    );
    expect(showToast).not.toHaveBeenCalled();
    httpTesting.expectNone((request) => request.method === 'DELETE');
  });

  it('keeps the parent modal open when confirming deletion with nested modal behavior', async () => {
    const share: Share = {
      shareId: 52,
      sharedWithUserName: 'nested-delete@example.test',
      accessMode: ShareAccessMode.ReadOnly,
      validUntil: null,
    };

    const result = await service.deleteSharesWithFeedback(
      [share],
      undefined,
      false,
    );

    expect(result).toBe(false);
    expect(confirmChoice).toHaveBeenCalledExactlyOnceWith(
      {
        title: 'Confirm Share Cancellation',
        message:
          "Are you sure you want to cancel share to user 'nested-delete@example.test'",
        confirmText: 'Cancel Share(s)',
        cancelText: 'Cancel',
        showPermanentWarning: true,
      },
      false,
    );
    expect(showToast).not.toHaveBeenCalled();
    httpTesting.expectNone((request) => request.method === 'DELETE');
  });

  it('deletes confirmed shares and calls back for each success', async () => {
    const shares: Share[] = [
      {
        shareId: 61,
        sharedWithUserName: 'first@example.test',
        accessMode: ShareAccessMode.ReadOnly,
        validUntil: null,
      },
      {
        shareId: 62,
        sharedWithUserName: 'second@example.test',
        accessMode: ShareAccessMode.ReadWrite,
        validUntil: null,
      },
      {
        shareId: 63,
        sharedWithUserName: 'third@example.test',
        accessMode: ShareAccessMode.FullAccess,
        validUntil: null,
      },
    ];
    const onSuccess = vi.fn<(share: Share) => void>();
    confirmationResult = Promise.resolve(true);

    const result = await service.deleteSharesWithFeedback(shares, onSuccess);

    expect(result).toBe(true);
    expect(confirmChoice).toHaveBeenCalledExactlyOnceWith(
      {
        title: 'Confirm Share Cancellation',
        message: 'Are you sure you want to cancel these shares?',
        confirmText: 'Cancel Share(s)',
        cancelText: 'Cancel',
        showPermanentWarning: true,
      },
      true,
    );

    const deleteRequests = shares.map((share) => {
      const request = httpTesting.expectOne(`${sharesUrl}/${share.shareId}`);
      expect(request.request.method).toBe('DELETE');
      return request;
    });

    deleteRequests.forEach((request) => request.flush(null));

    expect(onSuccess).toHaveBeenCalledTimes(shares.length);
    shares.forEach((share) => {
      expect(onSuccess).toHaveBeenCalledWith(share);
    });
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Share Cancellation',
      'Cancelled 3 share(s) successfully',
      MessageSeverity.success,
    );
  });

  it('reports partial deletion failures and summarizes only successful shares', async () => {
    const shares: Share[] = [
      {
        shareId: 71,
        sharedWithUserName: 'success-one@example.test',
        accessMode: ShareAccessMode.ReadOnly,
        validUntil: null,
      },
      {
        shareId: 72,
        sharedWithUserName: 'failure@example.test',
        accessMode: ShareAccessMode.ReadWrite,
        validUntil: null,
      },
      {
        shareId: 73,
        sharedWithUserName: 'success-two@example.test',
        accessMode: ShareAccessMode.FullAccess,
        validUntil: null,
      },
    ];
    const onSuccess = vi.fn<(share: Share) => void>();
    confirmationResult = Promise.resolve(true);

    const result = await service.deleteSharesWithFeedback(shares, onSuccess);

    expect(result).toBe(true);
    const firstDelete = httpTesting.expectOne(`${sharesUrl}/71`);
    const failedDelete = httpTesting.expectOne(`${sharesUrl}/72`);
    const lastDelete = httpTesting.expectOne(`${sharesUrl}/73`);
    [firstDelete, failedDelete, lastDelete].forEach((request) => {
      expect(request.request.method).toBe('DELETE');
    });

    firstDelete.flush(null);
    failedDelete.flush('Share removal denied', {
      status: 403,
      statusText: 'Forbidden',
    });
    lastDelete.flush(null);

    expect(onSuccess).toHaveBeenCalledTimes(2);
    expect(onSuccess).toHaveBeenCalledWith(shares[0]);
    expect(onSuccess).not.toHaveBeenCalledWith(shares[1]);
    expect(onSuccess).toHaveBeenCalledWith(shares[2]);
    expect(showToast).toHaveBeenCalledWith(
      'Share cancellation',
      'Share removal denied',
      MessageSeverity.error,
    );
    expect(showToast).toHaveBeenCalledWith(
      'Share Cancellation',
      'Cancelled 2 share(s) successfully',
      MessageSeverity.success,
    );
  });

  it('reports every deletion failure without invoking callbacks or success feedback', async () => {
    const shares: Share[] = [
      {
        shareId: 74,
        sharedWithUserName: 'first-failure@example.test',
        accessMode: ShareAccessMode.ReadOnly,
        validUntil: null,
      },
      {
        shareId: 75,
        sharedWithUserName: 'second-failure@example.test',
        accessMode: ShareAccessMode.ReadWrite,
        validUntil: null,
      },
    ];
    const onSuccess = vi.fn<(share: Share) => void>();
    confirmationResult = Promise.resolve(true);

    const resultPromise = service.deleteSharesWithFeedback(shares, onSuccess);

    await expect(resultPromise).resolves.toBe(true);
    expect(confirmChoice).toHaveBeenCalledExactlyOnceWith(
      {
        title: 'Confirm Share Cancellation',
        message: 'Are you sure you want to cancel these shares?',
        confirmText: 'Cancel Share(s)',
        cancelText: 'Cancel',
        showPermanentWarning: true,
      },
      true,
    );
    const deleteRequests = shares.map((share) => {
      const request = httpTesting.expectOne(`${sharesUrl}/${share.shareId}`);
      expect(request.request.method).toBe('DELETE');
      return request;
    });

    expect(onSuccess).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();

    deleteRequests.forEach((request, index) => {
      request.flush(`Deletion ${index + 1} denied`, {
        status: 403,
        statusText: 'Forbidden',
      });
    });

    expect(onSuccess).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledTimes(shares.length);
    shares.forEach((_, index) => {
      expect(showToast).toHaveBeenCalledWith(
        'Share cancellation',
        `Deletion ${index + 1} denied`,
        MessageSeverity.error,
      );
    });
    expect(showToast).not.toHaveBeenCalledWith(
      'Share Cancellation',
      expect.any(String),
      MessageSeverity.success,
    );
  });

  it('does not start sharing when the share modal is canceled', async () => {
    const file = createAppFile(81, 'canceled-share.txt');

    const result = await service.shareFilesWithFeedback([file]);

    expect(addFileShareModal).toHaveBeenCalledExactlyOnceWith(
      {
        title: `Share '${file.fileName}'`,
        filesToShare: [file],
      },
      true,
      expect.anything(),
    );
    expect(result).toBeUndefined();
    expect(setLoading).not.toHaveBeenCalled();
    expect(loadingFileIds).toEqual(new Set<number>());
    expect(updateUserFile).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    httpTesting.expectNone((request) => request.method === 'POST');
  });

  it('does nothing when the share modal returns no recipients', async () => {
    const file = createAppFile(80, 'no-recipients.txt');
    shareModalResult = Promise.resolve([]);

    const result = await service.shareFilesWithFeedback([file]);

    expect(result).toBeUndefined();
    expect(addFileShareModal).toHaveBeenCalledExactlyOnceWith(
      {
        title: `Share '${file.fileName}'`,
        filesToShare: [file],
      },
      true,
      expect.anything(),
    );
    expect(setLoading).not.toHaveBeenCalled();
    expect(loadingFileIds).toEqual(new Set<number>());
    expect(updateUserFile).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    httpTesting.expectNone((request) => request.method === 'POST');
  });

  it('shares one file with multiple recipients and reports plural success', async () => {
    const file = createAppFile(82, 'multi-recipient.txt');
    const shareRequests: AddShareRequest[] = [
      {
        UserNameToShareWith: 'first@example.test',
        AccessMode: ShareAccessMode.ReadOnly,
        ShareValidTo: new Date('2027-01-01T00:00:00.000Z'),
      },
      {
        UserNameToShareWith: 'second@example.test',
        AccessMode: ShareAccessMode.ReadWrite,
        ShareValidTo: new Date('2027-06-01T00:00:00.000Z'),
      },
    ];
    shareModalResult = Promise.resolve(shareRequests);

    const resultPromise = service.shareFilesWithFeedback([file]);
    await expect(resultPromise).resolves.toBeUndefined();

    expect(addFileShareModal).toHaveBeenCalledExactlyOnceWith(
      {
        title: `Share '${file.fileName}'`,
        filesToShare: [file],
      },
      true,
      expect.anything(),
    );
    expect(setLoading).toHaveBeenNthCalledWith(1, file.id, true);
    expect(setLoading).toHaveBeenNthCalledWith(2, file.id, true);
    expect(loadingFileIds).toEqual(new Set([file.id]));
    expect(updateUserFile).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();

    const posts = httpTesting.match(`${sharesUrl}/${file.id}`);
    expect(posts).toHaveLength(2);
    const firstPost = posts[0];
    const secondPost = posts[1];
    if (!firstPost || !secondPost) {
      throw new Error('Expected one POST request for each recipient');
    }
    expect(firstPost.request.method).toBe('POST');
    expect(firstPost.request.body).toEqual(shareRequests[0]);
    expect(secondPost.request.method).toBe('POST');
    expect(secondPost.request.body).toEqual(shareRequests[1]);

    const firstResponse: Share = {
      shareId: 91,
      sharedWithUserName: shareRequests[0].UserNameToShareWith,
      accessMode: shareRequests[0].AccessMode,
      validUntil: '2027-01-01T00:00:00.000Z',
    };
    const secondResponse: Share = {
      shareId: 92,
      sharedWithUserName: shareRequests[1].UserNameToShareWith,
      accessMode: shareRequests[1].AccessMode,
      validUntil: '2027-06-01T00:00:00.000Z',
    };
    firstPost.flush(firstResponse);
    secondPost.flush(secondResponse);

    expect(updateUserFile).toHaveBeenCalledTimes(2);
    expect(updateUserFile).toHaveBeenCalledWith(file.id, {
      isShared: true,
      sharedUntil: '2027-01-01T00:00:00.000Z',
    });
    expect(updateUserFile).toHaveBeenCalledWith(file.id, {
      isShared: true,
      sharedUntil: '2027-06-01T00:00:00.000Z',
    });
    expect(setLoading).toHaveBeenNthCalledWith(3, file.id, false);
    expect(setLoading).toHaveBeenNthCalledWith(4, file.id, false);
    expect(loadingFileIds).toEqual(new Set<number>());
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'File Share',
      'Files shared successfully',
      MessageSeverity.success,
    );
  });

  it('shares every file-recipient combination for multiple files', async () => {
    const files = [
      createAppFile(83, 'first-file.txt'),
      createAppFile(84, 'second-file.txt'),
    ];
    const recipients: AddShareRequest[] = [
      {
        UserNameToShareWith: 'first-recipient@example.test',
        AccessMode: ShareAccessMode.ReadOnly,
      },
      {
        UserNameToShareWith: 'second-recipient@example.test',
        AccessMode: ShareAccessMode.ReadWrite,
      },
    ];
    const combinations = files.flatMap((file) =>
      recipients.map((shareRequest) => ({ file, shareRequest })),
    );
    shareModalResult = Promise.resolve(recipients);

    await expect(service.shareFilesWithFeedback(files)).resolves.toBeUndefined();

    expect(addFileShareModal).toHaveBeenCalledExactlyOnceWith(
      {
        title: 'Share 2 files',
        filesToShare: files,
      },
      true,
      expect.anything(),
    );
    expect(setLoading).toHaveBeenCalledTimes(combinations.length);
    files.forEach((file) => {
      expect(setLoading).toHaveBeenCalledWith(file.id, true);
      expect(loadingFileIds.has(file.id)).toBe(true);
    });

    const posts = httpTesting.match((request) => request.method === 'POST');
    expect(posts).toHaveLength(combinations.length);
    posts.forEach((post, index) => {
      const combination = combinations[index];
      if (!combination) {
        throw new Error('Received more POST requests than combinations');
      }
      expect(post.request.url).toBe(`${sharesUrl}/${combination.file.id}`);
      expect(post.request.body).toEqual(combination.shareRequest);
    });

    posts.forEach((post, index) => {
      const combination = combinations[index];
      if (!combination) {
        throw new Error('Expected each POST to map to a file-recipient pair');
      }
      post.flush({
        shareId: 101 + index,
        sharedWithUserName: combination.shareRequest.UserNameToShareWith,
        accessMode: combination.shareRequest.AccessMode,
        validUntil: null,
      } satisfies Share);
    });

    expect(updateUserFile).toHaveBeenCalledTimes(combinations.length);
    files.forEach((file) => {
      expect(
        updateUserFile.mock.calls.filter(([fileId]) => fileId === file.id),
      ).toHaveLength(recipients.length);
      expect(updateUserFile).toHaveBeenCalledWith(
        file.id,
        expect.objectContaining({ isShared: true }),
      );
      expect(loadingFileIds.has(file.id)).toBe(false);
    });
    expect(setLoading).toHaveBeenCalledTimes(combinations.length * 2);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'File Share',
      'Files shared successfully',
      MessageSeverity.success,
    );
  });

  it('updates only successful shares and clears loading after partial failures settle', async () => {
    const files = [
      createAppFile(85, 'partially-shared.txt'),
      createAppFile(86, 'fully-shared.txt'),
      createAppFile(87, 'failed-share.txt'),
    ];
    const recipients: AddShareRequest[] = [
      {
        UserNameToShareWith: 'first-recipient@example.test',
        AccessMode: ShareAccessMode.ReadOnly,
      },
      {
        UserNameToShareWith: 'second-recipient@example.test',
        AccessMode: ShareAccessMode.ReadWrite,
      },
    ];
    const combinations = files.flatMap((file) =>
      recipients.map((shareRequest) => ({ file, shareRequest })),
    );
    const failureMessages = new Map<number, string>([
      [1, 'First file recipient rejected'],
      [4, 'Failed file recipient one rejected'],
      [5, 'Failed file recipient two rejected'],
    ]);
    shareModalResult = Promise.resolve(recipients);

    await expect(service.shareFilesWithFeedback(files)).resolves.toBeUndefined();

    expect(setLoading).toHaveBeenCalledTimes(combinations.length);
    expect(loadingFileIds).toEqual(new Set(files.map((file) => file.id)));

    const posts = httpTesting.match((request) => request.method === 'POST');
    expect(posts).toHaveLength(combinations.length);
    posts.forEach((post, index) => {
      const combination = combinations[index];
      if (!combination) {
        throw new Error('Received more POST requests than combinations');
      }
      expect(post.request.url).toBe(`${sharesUrl}/${combination.file.id}`);
      expect(post.request.body).toEqual(combination.shareRequest);
    });

    const successfulIndexes = new Set([0, 2, 3]);
    posts.forEach((post, index) => {
      const combination = combinations[index];
      if (!combination) {
        throw new Error('Expected each POST to map to a file-recipient pair');
      }

      const failureMessage = failureMessages.get(index);
      if (failureMessage) {
        post.flush(failureMessage, {
          status: 403,
          statusText: 'Forbidden',
        });
        return;
      }

      if (!successfulIndexes.has(index)) {
        throw new Error(`Unexpected outcome for POST request ${index}`);
      }
      post.flush({
        shareId: 111 + index,
        sharedWithUserName: combination.shareRequest.UserNameToShareWith,
        accessMode: combination.shareRequest.AccessMode,
        validUntil: null,
      } satisfies Share);
    });

    expect(updateUserFile).toHaveBeenCalledTimes(successfulIndexes.size);
    expect(
      updateUserFile.mock.calls.map(([fileId]) => fileId).sort(),
    ).toEqual([files[0].id, files[1].id, files[1].id].sort());
    expect(updateUserFile).not.toHaveBeenCalledWith(
      files[2].id,
      expect.anything(),
    );
    expect(updateUserFile).toHaveBeenCalledWith(
      files[0].id,
      expect.objectContaining({ isShared: true }),
    );
    expect(updateUserFile).toHaveBeenCalledWith(
      files[1].id,
      expect.objectContaining({ isShared: true }),
    );

    failureMessages.forEach((message, index) => {
      const combination = combinations[index];
      if (!combination) {
        throw new Error('Expected each failed request to map to a combination');
      }
      expect(showToast).toHaveBeenCalledWith(
        `Failed to share file: "${combination.file.fileName}"`,
        message,
        MessageSeverity.error,
      );
    });
    expect(showToast).toHaveBeenCalledWith(
      'File Share',
      'Files shared successfully',
      MessageSeverity.success,
    );
    expect(showToast).toHaveBeenCalledTimes(failureMessages.size + 1);

    files.forEach((file) => {
      expect(loadingFileIds.has(file.id)).toBe(false);
      expect(
        setLoading.mock.calls.filter(
          ([fileId, loading]) => fileId === file.id && !loading,
        ),
      ).toHaveLength(recipients.length);
    });
  });

  it('clears loading and reports errors when every share request fails', async () => {
    const files = [
      createAppFile(96, 'first-failed-file.txt'),
      createAppFile(97, 'second-failed-file.txt'),
    ];
    const recipients: AddShareRequest[] = [
      {
        UserNameToShareWith: 'first-recipient@example.test',
        AccessMode: ShareAccessMode.ReadOnly,
      },
      {
        UserNameToShareWith: 'second-recipient@example.test',
        AccessMode: ShareAccessMode.ReadWrite,
      },
    ];
    const combinations = files.flatMap((file) =>
      recipients.map((shareRequest) => ({ file, shareRequest })),
    );
    const failureMessages = combinations.map(
      (_, index) => `Share request ${index + 1} denied`,
    );
    shareModalResult = Promise.resolve(recipients);

    const resultPromise = service.shareFilesWithFeedback(files);
    await expect(resultPromise).resolves.toBeUndefined();

    expect(loadingFileIds).toEqual(new Set(files.map((file) => file.id)));
    const posts = httpTesting.match((request) => request.method === 'POST');
    expect(posts).toHaveLength(combinations.length);
    posts.forEach((post, index) => {
      const combination = combinations[index];
      if (!combination) {
        throw new Error('Expected each POST to map to a file-recipient pair');
      }
      expect(post.request.url).toBe(`${sharesUrl}/${combination.file.id}`);
      expect(post.request.body).toEqual(combination.shareRequest);
    });

    posts.forEach((post, index) => {
      const failureMessage = failureMessages[index];
      if (!failureMessage) {
        throw new Error('Expected a failure message for each POST request');
      }
      post.flush(failureMessage, {
        status: 403,
        statusText: 'Forbidden',
      });
    });

    expect(updateUserFile).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledTimes(combinations.length);
    combinations.forEach((combination, index) => {
      const failureMessage = failureMessages[index];
      if (!failureMessage) {
        throw new Error('Expected a failure message for each combination');
      }
      expect(showToast).toHaveBeenCalledWith(
        `Failed to share file: "${combination.file.fileName}"`,
        failureMessage,
        MessageSeverity.error,
      );
    });
    expect(showToast).not.toHaveBeenCalledWith(
      'File Share',
      expect.any(String),
      MessageSeverity.success,
    );

    files.forEach((file) => {
      expect(loadingFileIds.has(file.id)).toBe(false);
      expect(
        setLoading.mock.calls.filter(
          ([fileId, loading]) => fileId === file.id && !loading,
        ),
      ).toHaveLength(recipients.length);
    });
  });

  it('clears loading for all files when share requests complete without emitting', async () => {
    const files = [
      createAppFile(98, 'empty-first-file.txt'),
      createAppFile(99, 'empty-second-file.txt'),
    ];
    shareModalResult = Promise.resolve([
      {
        UserNameToShareWith: 'recipient@example.test',
        AccessMode: ShareAccessMode.ReadOnly,
      },
    ]);
    const shareFile = vi
      .spyOn(service, 'shareFile')
      .mockReturnValue(EMPTY);

    await expect(service.shareFilesWithFeedback(files)).resolves.toBeUndefined();

    expect(shareFile).toHaveBeenCalledTimes(files.length);
    expect(loadingFileIds).toEqual(new Set<number>());
    files.forEach((file) => {
      expect(setLoading).toHaveBeenCalledWith(file.id, true);
      expect(setLoading).toHaveBeenCalledWith(file.id, false);
      expect(
        setLoading.mock.calls.filter(
          ([fileId, loading]) => fileId === file.id && !loading,
        ),
      ).toHaveLength(1);
    });
    expect(updateUserFile).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    httpTesting.expectNone((request) => request.method === 'POST');
  });

  it('merges overlapping finite expirations against the latest file state', async () => {
    const file = {
      ...createAppFile(88, 'overlapping-shares.txt'),
      isShared: true,
      sharedUntil: '2027-06-01T00:00:00.000Z',
    };
    const laterRequest: AddShareRequest = {
      UserNameToShareWith: 'later@example.test',
      AccessMode: ShareAccessMode.ReadOnly,
      ShareValidTo: new Date('2027-12-01T00:00:00.000Z'),
    };
    const earlierRequest: AddShareRequest = {
      UserNameToShareWith: 'earlier@example.test',
      AccessMode: ShareAccessMode.ReadOnly,
      ShareValidTo: new Date('2027-10-01T00:00:00.000Z'),
    };
    const startWorkflow = async (request: AddShareRequest) => {
      shareModalResult = Promise.resolve([request]);
      await service.shareFilesWithFeedback([file]);
      const post = httpTesting.expectOne(`${sharesUrl}/${file.id}`);
      expect(post.request.body).toEqual(request);
      return post;
    };

    const laterPost = await startWorkflow(laterRequest);
    const earlierPost = await startWorkflow(earlierRequest);

    laterPost.flush({
      shareId: 121,
      sharedWithUserName: laterRequest.UserNameToShareWith,
      accessMode: laterRequest.AccessMode,
      validUntil: '2027-12-01T00:00:00.000Z',
    } satisfies Share);
    earlierPost.flush({
      shareId: 122,
      sharedWithUserName: earlierRequest.UserNameToShareWith,
      accessMode: earlierRequest.AccessMode,
      validUntil: '2027-10-01T00:00:00.000Z',
    } satisfies Share);

    expect(updateUserFile).toHaveBeenNthCalledWith(1, file.id, {
      isShared: true,
      sharedUntil: '2027-12-01T00:00:00.000Z',
    });
    expect(updateUserFile).toHaveBeenNthCalledWith(2, file.id, {
      isShared: true,
      sharedUntil: '2027-12-01T00:00:00.000Z',
    });
    expect(currentUserFiles.find((current) => current.id === file.id)).toEqual(
      expect.objectContaining({
        isShared: true,
        sharedUntil: '2027-12-01T00:00:00.000Z',
      }),
    );
  });

  it('keeps an indefinite aggregate when a finite overlapping share succeeds later', async () => {
    const file = createAppFile(89, 'indefinite-first.txt');
    const indefiniteRequest: AddShareRequest = {
      UserNameToShareWith: 'indefinite@example.test',
      AccessMode: ShareAccessMode.ReadOnly,
    };
    const finiteRequest: AddShareRequest = {
      UserNameToShareWith: 'finite@example.test',
      AccessMode: ShareAccessMode.ReadOnly,
      ShareValidTo: new Date('2027-10-01T00:00:00.000Z'),
    };
    const startWorkflow = async (request: AddShareRequest) => {
      shareModalResult = Promise.resolve([request]);
      await service.shareFilesWithFeedback([file]);
      const post = httpTesting.expectOne(`${sharesUrl}/${file.id}`);
      expect(post.request.body).toEqual(request);
      return post;
    };

    const indefinitePost = await startWorkflow(indefiniteRequest);
    const finitePost = await startWorkflow(finiteRequest);

    indefinitePost.flush({
      shareId: 123,
      sharedWithUserName: indefiniteRequest.UserNameToShareWith,
      accessMode: indefiniteRequest.AccessMode,
      validUntil: null,
    } satisfies Share);
    finitePost.flush({
      shareId: 124,
      sharedWithUserName: finiteRequest.UserNameToShareWith,
      accessMode: finiteRequest.AccessMode,
      validUntil: '2027-10-01T00:00:00.000Z',
    } satisfies Share);

    expect(updateUserFile).toHaveBeenNthCalledWith(1, file.id, {
      isShared: true,
      sharedUntil: null,
    });
    expect(updateUserFile).toHaveBeenNthCalledWith(2, file.id, {
      isShared: true,
      sharedUntil: null,
    });
    expect(currentUserFiles.find((current) => current.id === file.id)).toEqual(
      expect.objectContaining({ isShared: true, sharedUntil: null }),
    );
  });

  it('sets the aggregate to indefinite when an overlapping indefinite share succeeds last', async () => {
    const file = createAppFile(90, 'indefinite-last.txt');
    const finiteRequest: AddShareRequest = {
      UserNameToShareWith: 'finite@example.test',
      AccessMode: ShareAccessMode.ReadOnly,
      ShareValidTo: new Date('2027-10-01T00:00:00.000Z'),
    };
    const indefiniteRequest: AddShareRequest = {
      UserNameToShareWith: 'indefinite@example.test',
      AccessMode: ShareAccessMode.ReadOnly,
    };
    const startWorkflow = async (request: AddShareRequest) => {
      shareModalResult = Promise.resolve([request]);
      await service.shareFilesWithFeedback([file]);
      const post = httpTesting.expectOne(`${sharesUrl}/${file.id}`);
      expect(post.request.body).toEqual(request);
      return post;
    };

    const finitePost = await startWorkflow(finiteRequest);
    const indefinitePost = await startWorkflow(indefiniteRequest);

    finitePost.flush({
      shareId: 125,
      sharedWithUserName: finiteRequest.UserNameToShareWith,
      accessMode: finiteRequest.AccessMode,
      validUntil: '2027-10-01T00:00:00.000Z',
    } satisfies Share);
    indefinitePost.flush({
      shareId: 126,
      sharedWithUserName: indefiniteRequest.UserNameToShareWith,
      accessMode: indefiniteRequest.AccessMode,
      validUntil: null,
    } satisfies Share);

    expect(updateUserFile).toHaveBeenNthCalledWith(1, file.id, {
      isShared: true,
      sharedUntil: '2027-10-01T00:00:00.000Z',
    });
    expect(updateUserFile).toHaveBeenNthCalledWith(2, file.id, {
      isShared: true,
      sharedUntil: null,
    });
    expect(currentUserFiles.find((current) => current.id === file.id)).toEqual(
      expect.objectContaining({ isShared: true, sharedUntil: null }),
    );
  });

  it('generates and copies a download link successfully', async () => {
    const fileIds = [91, 92];
    const downloadUrl = `${environment.apiUrl}/Download/url?fileIds=91&fileIds=92`;
    const generatedUrl = 'https://files.example.test/download/token';
    copyModalResult = Promise.resolve(true);

    const resultPromise = service.generateShareLinkWithFeedback(fileIds);
    const request = httpTesting.expectOne(downloadUrl);

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    request.flush({ url: generatedUrl });
    await expect(resultPromise).resolves.toBeUndefined();

    expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith(
      { textToCopy: generatedUrl, title: 'Share Link' },
      true,
    );
    expect(closeAllModals).toHaveBeenCalledExactlyOnceWith();
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Copied to Clipboard',
      'Share link has been copied to clipboard',
      MessageSeverity.success,
    );
  });

  it('does not close modals or show success feedback when link copying is canceled', async () => {
    const fileIds = [93];
    const generatedUrl = 'https://files.example.test/download/canceled';
    copyModalResult = Promise.resolve(false);

    const resultPromise = service.generateShareLinkWithFeedback(fileIds, false);
    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Download/url?fileIds=93`,
    );
    request.flush({ url: generatedUrl });
    await expect(resultPromise).resolves.toBeUndefined();

    expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith(
      { textToCopy: generatedUrl, title: 'Share Link' },
      false,
    );
    expect(closeAllModals).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('shows download-link errors without opening the copy modal', async () => {
    const resultPromise = service.generateShareLinkWithFeedback([94]);
    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Download/url?fileIds=94`,
    );
    request.flush('Link service unavailable', {
      status: 500,
      statusText: 'Server Error',
    });

    await expect(resultPromise).resolves.toBeUndefined();

    expect(copyToClipboard).not.toHaveBeenCalled();
    expect(closeAllModals).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Link Generation Failed',
      'Link service unavailable',
      MessageSeverity.error,
    );
  });

  it('handles an empty download-link observable without rejecting', async () => {
    const fileIds = [95];
    const getDownloadLink = vi
      .spyOn(TestBed.inject(DownloadService), 'getDownloadLink')
      .mockReturnValue(EMPTY);

    await expect(
      service.generateShareLinkWithFeedback(fileIds),
    ).resolves.toBeUndefined();

    expect(getDownloadLink).toHaveBeenCalledExactlyOnceWith(fileIds);
    expect(copyToClipboard).not.toHaveBeenCalled();
    expect(closeAllModals).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Link Generation Failed',
      'EmptyError: no elements in sequence',
      MessageSeverity.error,
    );
    httpTesting.expectNone((request) => request.method === 'POST');
  });
});
