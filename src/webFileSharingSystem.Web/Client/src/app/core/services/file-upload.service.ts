import { HttpClient, HttpEvent, HttpEventType } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { environment } from '../../../environments/environment';
import {
  from,
  concatMap,
  retry,
  tap,
  catchError,
  throwError,
  finalize,
  of,
  EMPTY,
  defer,
  endWith,
  ignoreElements,
  mergeMap,
  toArray,
  switchMap,
  Observable,
  Subject,
  takeUntil,
} from 'rxjs';
import { PartialFileInfo } from '../models/partial-file-info.model';
import { ToastService } from './toast.service';
import {
  UploadProgressInfo,
  UploadStatus,
} from '../models/upload-progress-info.model';
import { MessageSeverity } from '../models/toast-info.model';
import { UploadFileInfo } from '../models/upload-file-info.model';
import { AppFile } from '../models/app-file.model';
import { FileViewService } from './file-view.service';
import { BaseFile } from '../models/base-file.model';
import { SharedFile } from '../models/shared-file.model';
import { StorageService } from './storage.service';

type UploadStage =
  | 'Starting'
  | 'Uploading'
  | 'Pausing'
  | 'Paused'
  | 'Completing'
  | 'Completed'
  | 'Canceled'
  | 'Failed';

interface UploadState {
  stage: UploadStage;
  fileId?: number;
  parentId: number | null;
  file?: File;
  partial?: PartialFileInfo;
  generation: number;
  cancel$: Subject<void>;
}

@Injectable()
export class FileUploadService {
  private readonly numberOfConcurrentFileUploads = 4;
  private readonly numberOfConcurrentChunkUploads = 2;
  private readonly http = inject(HttpClient);
  private readonly storage = inject(StorageService);
  private readonly toast = inject(ToastService);
  private readonly fileView = inject(FileViewService);

  private readonly uploads = new Map<number, UploadState>();
  public readonly uploadProgresses = signal<Record<number, UploadProgressInfo>>(
    {},
  );

  public readonly activeUploads = computed(() =>
    Object.values(this.uploadProgresses()).filter(
      (p) =>
        p.status === UploadStatus.InProgress ||
        p.status === UploadStatus.Resumed ||
        p.status === UploadStatus.Started,
    ),
  );

  public readonly activeUploadsInCurrentFolder = computed(() =>
    this.activeUploads().filter(
      (pi) => pi.parentId === this.fileView.parentId(),
    ),
  );
  public readonly isUploading = computed(() => this.activeUploads().length > 0);

  uploadFiles(
    directories: {
      path: string;
    }[],
    files: {
      file: File;
      path: string;
    }[],
    destinationFolderId: number | null = null,
  ) {
    const dirMap = new Map<string, number>();
    const directoriesWithFiles = { directories, files };

    return of(directoriesWithFiles).pipe(
      switchMap(({ directories, files }) => {
        let successCount = 0;
        let failCount = 0;

        // Create directories sequentially first
        return from(
          directories.sort((a, b) => a.path.length - b.path.length),
        ).pipe(
          concatMap((dir) =>
            this.ensureDirectoryExists(dir.path, destinationFolderId).pipe(
              tap((directoryFile) => {
                if (
                  destinationFolderId === this.fileView.parentId() &&
                  dir.path.split('/').length === 2
                ) {
                  this.addUploadedFile(directoryFile!);
                }
                dirMap.set(dir.path, directoryFile!.id);
              }),
              catchError((err) => {
                this.toast.show(
                  $localize`Upload error`,
                  $localize`Failed to create folder '${dir.path}'\nUpload cancelled`,
                  MessageSeverity.error,
                );
                return EMPTY;
              }),
            ),
          ),
          toArray(), // Wait until all directories created
          switchMap(() =>
            from(files).pipe(
              mergeMap(({ file, path }) => {
                const filePath = path.substring(
                  0,
                  path.lastIndexOf('/', path.length) + 1,
                );
                const parentId = dirMap.get(filePath) ?? destinationFolderId;

                return this.upload(file, parentId).pipe(
                  tap(() => successCount++),
                  catchError((err) => {
                    failCount++;
                    var errorMessage =
                      err.error[0] ===
                      'File does not exist or you do not have access'
                        ? $localize`Upload was cancelled by directory owner`
                        : '';
                    this.toast.show(
                      $localize`Upload error`,
                      $localize`Failed to upload file '${file.name}'${errorMessage ? `. ${errorMessage}` : ''}`,
                      MessageSeverity.error,
                    );
                    return EMPTY;
                  }),
                );
              }, this.numberOfConcurrentFileUploads),
              finalize(() => {
                const totalFiles = files.length;

                if (successCount > 0) {
                  let successMsg: string;

                  if (failCount > 0) {
                    if (successCount === 1 && failCount === 1) {
                      successMsg = $localize`1 file uploaded successfully, 1 file failed.`;
                    } else if (successCount === 1) {
                      successMsg = $localize`1 file uploaded successfully, ${failCount} files failed.`;
                    } else if (failCount === 1) {
                      successMsg = $localize`${successCount} files uploaded successfully, 1 file failed.`;
                    } else {
                      successMsg = $localize`${successCount} files uploaded successfully, ${failCount} files failed.`;
                    }
                  } else if (successCount === 1) {
                    successMsg = $localize`1 file uploaded successfully.`;
                  } else {
                    successMsg = $localize`${successCount} files uploaded successfully.`;
                  }
                  this.toast.show(
                    $localize`Upload complete`,
                    successMsg,
                    MessageSeverity.success,
                  );
                } else if (failCount > 0) {
                  this.toast.show(
                    $localize`Upload failed`,
                    totalFiles === 1
                      ? $localize`The file failed to upload.`
                      : $localize`All ${totalFiles} files failed to upload.`,
                    MessageSeverity.error,
                  );
                }
              }),
            ),
          ),
        );
      }),
    );
  }

  public upload(file: File, parentId: number | null) {
    return defer(() => {
      const state: UploadState = {
        stage: 'Starting',
        parentId,
        file,
        generation: 0,
        cancel$: new Subject<void>(),
      };
      let failed = false;

      return this.startFileUpload(file, parentId).pipe(
        concatMap((appFile) => {
          if (state.stage === 'Canceled' || file.size === 0) return EMPTY;

          const partial = appFile.partialFileInfo!;
          state.fileId = partial.fileId;
          state.partial = partial;
          state.stage = 'Uploading';
          state.generation++;
          this.uploads.set(partial.fileId, state);

          if (this.fileView.mode() !== 'GetSharedWithMe') {
            this.storage.updateCurrentUserUsedSpace(file.size);
          }

          this.updateStateProgress(state, {
            status: UploadStatus.Started,
            parentId,
            fileId: partial.fileId,
            progress: 0,
          });

          if (parentId === this.fileView.parentId()) {
            this.addUploadedFile(appFile);
          }

          return this.uploadChunksAndComplete(
            state,
            file,
            partial,
            this.createChunks(partial),
            state.generation,
          ).pipe(
            catchError((err: unknown) => {
              failed = true;
              if (state.stage !== 'Canceled') state.stage = 'Failed';
              this.toast.show(
                $localize`Upload error`,
                $localize`"${file.name}" failed`,
                MessageSeverity.error,
              );
              console.error(err);
              return throwError(() => err);
            }),
          );
        }),
        takeUntil(state.cancel$),
        finalize(() => this.finalizeUploadState(state, failed)),
      );
    });
  }

  public pause(fileId: number) {
    const state = this.uploads.get(fileId);
    if (!state || state.stage !== 'Uploading') return;
    state.stage = 'Pausing';
    const prev = this.uploadProgresses()[fileId];
    this.updateStateProgress(state, {
      status: UploadStatus.Stopping,
      parentId: prev?.parentId ?? null,
      fileId,
      progress: prev?.progress ?? null,
    });
  }

  public cancel(fileId: number) {
    const state = this.uploads.get(fileId);
    if (!state || state.stage === 'Completed') return;
    this.cancelUpload(state);
  }

  private selectUserFile(): Promise<File> {
    return new Promise<File>((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.style.display = 'none';

      input.onchange = () => {
        if (!input.files || input.files.length === 0) {
          this.toast.show(
            $localize`Cancellation`,
            $localize`No file selected for resuming upload`,
            MessageSeverity.info,
          );
          return;
        }
        resolve(input.files[0]);
        document.body.removeChild(input);
      };

      input.oncancel = () => {
        this.toast.show(
          $localize`Cancellation`,
          $localize`File selection cancelled`,
          MessageSeverity.info,
        );
        document.body.removeChild(input);
      };

      document.body.appendChild(input);
      input.click();
    });
  }

  public async resume(file: BaseFile, parentId: number | null = null) {
    const fileId = file.id;
    let state = this.uploads.get(fileId);
    if (state && state.stage !== 'Paused' && state.stage !== 'Failed') return;
    if (!state) {
      state = {
        stage: 'Paused',
        fileId,
        parentId,
        partial: file.partialFileInfo ?? undefined,
        generation: 0,
        cancel$: new Subject<void>(),
      };
      this.uploads.set(fileId, state);
    }

    const generation = ++state.generation;
    state.stage = 'Starting';
    state.parentId = parentId;
    state.cancel$ = new Subject<void>();

    let uploadFile = state.file;
    const partial = state.partial ?? file.partialFileInfo ?? undefined;
    if (!uploadFile) {
      try {
        uploadFile = await this.selectUserFile();
        if (!this.isCurrentUpload(state, generation)) return;

        if (
          file.fileName !== uploadFile.name ||
          file.size !== uploadFile.size ||
          file.mimeType !== uploadFile.type
        ) {
          this.toast.show(
            $localize`File mismatch`,
            $localize`The selected file does not match the original file for resuming upload.`,
            MessageSeverity.error,
          );
          this.removeUploadState(state);
          return;
        }
      } catch (err) {
        if (this.isCurrentUpload(state, generation)) {
          this.toast.show(
            $localize`Cancellation`,
            $localize`File selection cancelled`,
            MessageSeverity.info,
          );
          this.removeUploadState(state);
        }
        return;
      }
    }

    if (!this.isCurrentUpload(state, generation) || !uploadFile || !partial) {
      if (this.isCurrentUpload(state, generation)) {
        this.removeUploadState(state);
      }
      return;
    }

    state.file = uploadFile;
    state.partial = partial;
    let failed = false;
    this.getMissingChunks(fileId)
      .pipe(
        concatMap((missing) => {
          if (!this.isCurrentUpload(state, generation)) return EMPTY;
          state.stage = 'Uploading';
          this.updateStateProgress(state, {
            status: UploadStatus.Resumed,
            parentId,
            fileId,
            progress: file.uploadProgress,
          });

          const chunks = new Map<number, [number, number, number]>();
          missing.forEach((x) => {
            const start = partial.chunkSize * x;
            const end =
              start +
              (x === partial.numberOfChunks - 1
                ? partial.lastChunkSize
                : partial.chunkSize);
            chunks.set(x, [start, end, 0]);
          });

          return this.uploadChunksAndComplete(
            state,
            uploadFile,
            partial,
            chunks,
            generation,
          );
        }),
        catchError((err: unknown) => {
          failed = true;
          if (state!.stage !== 'Canceled') state!.stage = 'Failed';
          this.toast.show(
            $localize`Upload error`,
            $localize`"${uploadFile!.name}" failed during resume`,
            MessageSeverity.error,
          );
          console.error(err);
          return throwError(() => err);
        }),
        takeUntil(state.cancel$),
        finalize(() => this.finalizeUploadState(state!, failed)),
      )
      .subscribe({
        error: (err: unknown) => console.error('Resume upload error', err),
      });
  }

  private updateProgress(p: UploadProgressInfo) {
    this.uploadProgresses.update((prev) => ({
      ...prev,
      [p.fileId as number]: p,
    }));
    this.fileView.updateFileUploadProgress(p);
  }

  private addUploadedFile(file: AppFile | SharedFile) {
    if (this.fileView.mode() === 'GetSharedWithMe') {
      if ('userId' in file) this.fileView.addSharedFileIfNotExists(file);
    } else if ('isFavourite' in file) {
      this.fileView.addUserFileIfNotExists(file);
    }
  }

  private removeProgress(fileId: number) {
    this.uploadProgresses.update((prev) => {
      const { [fileId]: _, ...rest } = prev;
      return rest;
    });
  }

  // ---------------- internal helpers ----------------

  private getMissingChunks(fileId: number) {
    return this.http.get<number[]>(
      `${environment.apiUrl}/Upload/${fileId}/MissingChunks`,
    );
  }

  private startFileUpload(file: File, parentId: number | null) {
    const data: UploadFileInfo = {
      fileName: file.name,
      size: file.size,
      lastModificationDate: new Date(file.lastModified),
      mimeType: file.type,
      parentId,
    };
    return this.http.post<AppFile | SharedFile>(
      `${environment.apiUrl}/Upload/Start`,
      data,
    );
  }

  private completeFileUpload(
    state: UploadState,
    generation: number,
  ): Observable<unknown> {
    const fileId = state.fileId!;
    return this.http
      .put<unknown>(`${environment.apiUrl}/Upload/${fileId}/Complete`, {})
      .pipe(
        tap({
          next: () => {
            if (
              this.isCurrentUpload(state, generation) &&
              state.stage === 'Completing'
            ) {
              state.stage = 'Completed';
              this.fileView.completeUploadFile(fileId);
            }
          },
        }),
      );
  }

  private sendFileChunks(
    file: File,
    chunks: Map<number, [number, number, number]>,
    partial: PartialFileInfo,
    state: UploadState,
    generation: number,
    onProgress: (p: UploadProgressInfo) => void,
  ) {
    const activeChunks = new Set<number>();

    const update = (event: HttpEvent<unknown>, idx: number) => {
      if (!this.isCurrentUpload(state, generation)) return;
      const chunkProgress = chunks.get(idx);
      if (!chunkProgress) return;

      switch (event.type) {
        case HttpEventType.UploadProgress:
          const percentDone = event.loaded / (event.total ?? 1);
          chunkProgress[2] = percentDone;
          break;
        case HttpEventType.Response:
          chunkProgress[2] = 1;
          activeChunks.delete(idx);
          break;
      }

      const numberOfAlreadyUploadedChunks =
        partial.numberOfChunks - chunks.size;
      const progress =
        ([...chunks.values()].reduce((a, b) => a + b[2], 0) +
          numberOfAlreadyUploadedChunks) /
        partial.numberOfChunks;

      let status: UploadStatus;

      if (state.stage === 'Pausing') {
        status =
          activeChunks.size === 0
            ? UploadStatus.Stopped
            : UploadStatus.Stopping;
      } else {
        status = UploadStatus.InProgress;
      }

      onProgress({ status, fileId: partial.fileId, progress });
    };

    const entries = Array.from(chunks.entries());
    return from(entries).pipe(
      mergeMap(([index, [start, end]]) => {
        if (
          !this.isCurrentUpload(state, generation) ||
          state.stage === 'Pausing'
        ) {
          return EMPTY;
        }

        activeChunks.add(index);
        return this.sendChunk(
          file.slice(start, end),
          partial.fileId,
          index,
        ).pipe(
          tap((event) => update(event, index)),
          retry(4),
          finalize(() => activeChunks.delete(index)),
        );
      }, this.numberOfConcurrentChunkUploads),
    );
  }

  private createChunks(partial: PartialFileInfo) {
    const chunks = new Map<number, [number, number, number]>();
    for (let i = 0; i < partial.numberOfChunks; i++) {
      const start = partial.chunkSize * i;
      const end =
        start +
        (i === partial.numberOfChunks - 1
          ? partial.lastChunkSize
          : partial.chunkSize);
      chunks.set(i, [start, end, 0]);
    }
    return chunks;
  }

  private sendChunk(
    chunk: Blob,
    fileId: number,
    index: number,
  ): Observable<HttpEvent<unknown>> {
    const form = new FormData();
    form.append('chunk', chunk);
    return this.http.put<unknown>(
      `${environment.apiUrl}/Upload/${fileId}/Chunk/${index}`,
      form,
      {
        reportProgress: true,
        observe: 'events',
      },
    );
  }

  private uploadChunksAndComplete(
    state: UploadState,
    file: File,
    partial: PartialFileInfo,
    chunks: Map<number, [number, number, number]>,
    generation: number,
  ): Observable<unknown> {
    return this.sendFileChunks(
      file,
      chunks,
      partial,
      state,
      generation,
      (progress) => {
        progress.parentId = state.parentId;
        this.updateStateProgress(state, progress, generation);
      },
    ).pipe(
      ignoreElements(),
      endWith(null),
      concatMap(() => {
        if (!this.isCurrentUpload(state, generation)) return EMPTY;

        if (state.stage === 'Pausing') {
          state.stage = 'Paused';
          const progress = this.uploadProgresses()[partial.fileId];
          if (progress?.status !== UploadStatus.Stopped) {
            this.updateStateProgress(
              state,
              {
                status: UploadStatus.Stopped,
                parentId: state.parentId,
                fileId: partial.fileId,
                progress: progress?.progress ?? null,
              },
              generation,
            );
          }
          return EMPTY;
        }

        if (state.stage !== 'Uploading') return EMPTY;
        state.stage = 'Completing';

        return this.completeFileUpload(state, generation).pipe(
          tap(() => {
            if (
              !this.isCurrentUpload(state, generation) ||
              state.stage !== 'Completed'
            ) {
              return;
            }

            this.updateStateProgress(
              state,
              {
                status: UploadStatus.Completed,
                parentId: state.parentId,
                fileId: partial.fileId,
                progress: 1,
              },
              generation,
            );
            this.removeUploadState(state);
          }),
        );
      }),
    );
  }

  private updateStateProgress(
    state: UploadState,
    progress: UploadProgressInfo,
    generation = state.generation,
  ) {
    if (!this.isCurrentUpload(state, generation)) return;
    this.updateProgress(progress);
  }

  private isCurrentUpload(state: UploadState, generation: number) {
    return (
      state.stage !== 'Canceled' &&
      state.generation === generation &&
      state.fileId !== undefined &&
      this.uploads.get(state.fileId) === state
    );
  }

  private cancelUpload(state: UploadState) {
    if (state.stage === 'Canceled' || state.stage === 'Completed') return;

    state.stage = 'Canceled';
    state.generation++;
    const fileId = state.fileId;
    if (fileId !== undefined) {
      if (this.uploads.get(fileId) === state) this.uploads.delete(fileId);
      this.updateProgress({
        status: UploadStatus.Stopped,
        parentId: state.parentId,
        fileId,
        progress: null,
      });
      this.removeProgress(fileId);
    }
    state.file = undefined;
    state.partial = undefined;
    state.cancel$.next();
    state.cancel$.complete();
  }

  private removeUploadState(state: UploadState) {
    if (
      state.fileId !== undefined &&
      this.uploads.get(state.fileId) === state
    ) {
      this.uploads.delete(state.fileId);
    }
    state.file = undefined;
    state.partial = undefined;
  }

  private finalizeUploadState(state: UploadState, failed: boolean) {
    if (state.stage === 'Paused' || failed) return;
    if (state.stage === 'Completed') {
      this.removeUploadState(state);
      return;
    }
    this.cancelUpload(state);
  }

  public ensureDirectoryExists(path: string, parentId: number | null) {
    if (path.startsWith('/')) path = path.slice(1);
    const folders = path.split('/').slice(0, -1);
    if (folders.length === 0) return of(null);
    return this.http.post<AppFile | SharedFile | null>(
      `${environment.apiUrl}/Upload/EnsureDirectory`,
      { parentId, folders },
    );
  }
}
