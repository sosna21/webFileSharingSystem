import { inject, Injectable, Injector } from '@angular/core';
import { AppFile } from '../models/app-file.model';
import { ModalService } from './modal.service';
import { environment } from '../../../environments/environment';
import { HttpClient } from '@angular/common/http';
import { AddShareRequest } from '../models/add-share-request.model';
import { bulkAction } from '../utils/bulk-action-util';
import { MessageSeverity } from '../models/toast-info.model';
import { FileOperationsService } from './file-operations.service';
import { FileViewService } from './file-view.service';
import { ToastService } from './toast.service';
import { Share } from '../models/share.model';
import { UpdateFileShareRequest } from '../models/update-share-request.model';
import { lastValueFrom } from 'rxjs';
import { DownloadService } from './download.service';

@Injectable()
export class FileShareService {
  readonly sharesUrl = `${environment.apiUrl}/Share`;
  private readonly http = inject(HttpClient);
  private readonly fileOperations = inject(FileOperationsService);
  private readonly fileView = inject(FileViewService);
  private readonly toast = inject(ToastService);
  private readonly modalService = inject(ModalService);
  private readonly downloadService = inject(DownloadService);
  private readonly injector = inject(Injector);

  shareFile(file: AppFile, shareRequest: AddShareRequest) {
    const api = `${this.sharesUrl}/${file.id}`;
    return this.http.post<Share>(api, shareRequest);
  }

  updateFileShare(shareId: number, updateShareRequest: UpdateFileShareRequest) {
    const api = `${this.sharesUrl}/${shareId}`;
    return this.http.put<Share>(api, updateShareRequest);
  }

  deleteFileShare(shareId: number) {
    const api = `${this.sharesUrl}/${shareId}`;
    return this.http.delete(api);
  }

  async deleteSharesWithFeedback(
    sharesToDelete: Share[],
    onSuccess?: (share: Share) => void,
    closeOtherModals: boolean = true,
  ): Promise<boolean> {
    if (sharesToDelete.length === 0) {
      return false;
    }
    const totalShares = sharesToDelete.length;

    let confirmText = '';
    if (totalShares === 1) {
      confirmText = $localize`Are you sure you want to cancel share to user '${sharesToDelete[0].sharedWithUserName}'`;
    } else {
      confirmText = $localize`Are you sure you want to cancel these shares?`;
    }

    const confirmationResult = await this.modalService.confirmChoice(
      {
        title: $localize`Confirm Share Cancellation`,
        message: confirmText,
        confirmText: $localize`Cancel Share(s)`,
        cancelText: $localize`Cancel`,
        showPermanentWarning: true,
      },
      closeOtherModals,
    );
    if (!confirmationResult) return false;

    bulkAction<Share>({
      items: sharesToDelete,
      action: (share) => this.deleteFileShare(share.shareId),
      onSuccess: onSuccess ?? (() => {}),
      onError: (_, err) => {
        const errorMessage =
          err &&
          typeof err === 'object' &&
          'error' in err &&
          err.error
            ? String(err.error)
            : String(err);
        this.toast.show(
          $localize`Share cancellation`,
          errorMessage,
          MessageSeverity.error,
        );
      },
      toast: (title, msg, severity) => this.toast.show(title, msg, severity),
      successMessage: (count) => ({
        title: $localize`Share Cancellation`,
        message: $localize`Cancelled ${count} share(s) successfully`,
      }),
    });
    return true;
  }

  async editFileShareWithFeedback(
    shareToEdit: Share,
    sharedFile: AppFile,
    closeOtherModals: boolean = true,
  ) {
    const editedShareData = await this.modalService.editFileShareModal(
      {
        title: $localize`Edit Share for '${sharedFile.fileName}'`,
        shareToModify: shareToEdit,
      },
      closeOtherModals,
      this.injector,
    );
    if (!editedShareData) return;

    try {
      const result = await lastValueFrom(
        this.updateFileShare(shareToEdit.shareId, editedShareData),
      );
      this.toast.show(
        $localize`File share modified successfully`,
        $localize`Updated share with user '${shareToEdit.sharedWithUserName}'`,
        MessageSeverity.success,
      );
      return result;
    } catch (err: any) {
      const error = err.error || String(err);
      this.toast.show(
        $localize`Failed to modify file share`,
        error || $localize`Unknown error`,
        MessageSeverity.error,
      );
      return null;
    }
  }

  async shareFilesWithFeedback(
    files: AppFile[],
    closeOtherModals: boolean = true,
  ) {
    const shareTitle =
      files.length === 1
        ? $localize`Share '${files[0].fileName}'`
        : $localize`Share ${files.length} files`;
    const shareResults: AddShareRequest[] | null =
      await this.modalService.addFileShareModal(
        {
          title: shareTitle,
          filesToShare: files,
        },
        closeOtherModals,
        this.injector,
      );
    if (!shareResults) return;

    // Combine each shareResult with each file
    const shareRequests: { file: AppFile; shareRequest: AddShareRequest }[] =
      files.flatMap((file) =>
        shareResults.map((sr) => ({ file, shareRequest: sr })),
      );

    bulkAction<{ file: AppFile; shareRequest: AddShareRequest }>({
      items: shareRequests,
      action: (item) => this.shareFile(item.file, item.shareRequest),
      beforeStart: (item) => this.fileOperations.setLoading(item.file.id, true),
      onSuccess: (item) => {
        const currentFile =
          this.fileView.userFiles().find((file) => file.id === item.file.id) ??
          item.file;
        this.fileOperations.updateUserFile(item.file.id, {
          isShared: true,
          sharedUntil: this.mergeSharedTo(
            currentFile.sharedUntil,
            item.shareRequest.ShareValidTo,
            currentFile.isShared,
          ),
        });
        this.fileOperations.setLoading(item.file.id, false);
      },
      onError: (item, err) => {
        const errorMessage =
          err &&
          typeof err === 'object' &&
          'error' in err &&
          err.error
            ? String(err.error)
            : String(err);
        this.toast.show(
          $localize`Failed to share file: "${item.file.fileName}"`,
          errorMessage,
          MessageSeverity.error,
        );
        this.fileOperations.setLoading(item.file.id, false);
      },
      toast: (title, msg, severity) => this.toast.show(title, msg, severity),
      successMessage: (count, updated) => {
        if (count === 1) {
          return {
            title: $localize`File Share`,
            message: $localize`Shared '${updated[0].file.fileName}' with ${updated[0].shareRequest.UserNameToShareWith}`,
          };
        }
        return {
          title: $localize`File Share`,
          message: $localize`Files shared successfully`,
        };
      },
    });
  }

  async generateShareLinkWithFeedback(
    fileIds: number[],
    closeOtherModals: boolean = true,
  ) {
    const downloadLink = await lastValueFrom(
      this.downloadService.getDownloadLink(fileIds),
    ).catch((error) => {
      this.toast.show(
        $localize`Link Generation Failed`,
        error?.error || String(error),
        MessageSeverity.error,
      );
      return null;
    });
    if (!downloadLink) return;

    const result = await this.modalService.copyToClipboard(
      {
        textToCopy: downloadLink.url,
        title: $localize`Share Link`,
      },
      closeOtherModals,
    );

    if (!result) return;
    this.modalService.closeAll();
    this.toast.show(
      $localize`Copied to Clipboard`,
      $localize`Share link has been copied to clipboard`,
      MessageSeverity.success,
    );
  }

  private mergeSharedTo(
    currentSharedTo: string | null,
    newShareValidTo: Date | undefined,
    fallbackIsShared: boolean,
  ): string | null {
    if (!newShareValidTo) {
      return null;
    }

    if (!currentSharedTo) {
      return fallbackIsShared ? null : newShareValidTo.toISOString();
    }

    return new Date(currentSharedTo) > newShareValidTo
      ? currentSharedTo
      : newShareValidTo.toISOString();
  }
}
