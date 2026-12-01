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
  let confirmChoice: ReturnType<typeof vi.fn<ModalService['confirmChoice']>>;
  let showToast: ReturnType<typeof vi.fn<ToastService['show']>>;
  let editModalResult: Promise<UpdateFileShareRequest | null>;
  let confirmationResult: Promise<boolean>;

  beforeEach(() => {
    editModalResult = Promise.resolve(null);
    confirmationResult = Promise.resolve(false);
    editFileShareModal = vi.fn<ModalService['editFileShareModal']>(
      () => editModalResult,
    );
    confirmChoice = vi.fn<ModalService['confirmChoice']>(
      () => confirmationResult,
    );
    showToast = vi.fn<ToastService['show']>();

    TestBed.configureTestingModule({
      providers: [
        FileShareService,
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: FileOperationsService, useValue: {} },
        { provide: ToastService, useValue: { show: showToast } },
        { provide: ModalService, useValue: { editFileShareModal, confirmChoice } },
        { provide: DownloadService, useValue: {} },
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
});
