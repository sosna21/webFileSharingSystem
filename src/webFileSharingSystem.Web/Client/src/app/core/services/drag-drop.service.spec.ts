import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseFile, FileStatus } from '../models/base-file.model';
import { Breadcrumb } from '../models/breadcrumb.model';
import { ShareAccessMode } from '../models/share-access-mode.model';
import { FileOperationsService } from './file-operations.service';
import { FileMoveDragDropService } from './file-move-drag-drop.service';
import { FileUploadDragDropService } from './file-upload-drag-drop.service';
import { FileViewService } from './file-view.service';
import { DragDropService } from './drag-drop.service';
import { ToastService } from './toast.service';

class EmptyDataTransferItemList implements DataTransferItemList {
  readonly length = 0;
  [index: number]: DataTransferItem;

  add(data: string, type: string): DataTransferItem | null;
  add(data: File): DataTransferItem | null;
  add(_data: string | File, _type?: string): DataTransferItem | null {
    return null;
  }

  clear(): void {}

  remove(_index: number): void {}

  [Symbol.iterator](): IterableIterator<DataTransferItem> {
    return [][Symbol.iterator]();
  }
}

class EmptyFileList implements FileList {
  readonly length = 0;
  [index: number]: File;

  item(_index: number): File | null {
    return null;
  }

  [Symbol.iterator](): IterableIterator<File> {
    return [][Symbol.iterator]();
  }
}

const createDataTransfer = (types: string[]): DataTransfer => ({
  types,
  items: new EmptyDataTransferItemList(),
  files: new EmptyFileList(),
  dropEffect: 'none',
  effectAllowed: 'none',
  clearData: vi.fn<DataTransfer['clearData']>(),
  getData: vi.fn<DataTransfer['getData']>(() => ''),
  setData: vi.fn<DataTransfer['setData']>(),
  setDragImage: vi.fn<DataTransfer['setDragImage']>(),
});

const createDragEvent = (types: string[] = []) =>
  Object.assign(new Event('drag', { bubbles: true, cancelable: true }), {
    dataTransfer: createDataTransfer(types),
    ctrlKey: false,
    shiftKey: false,
  }) as DragEvent;

const createDragLeaveEvent = (
  currentTarget: HTMLElement,
  relatedTarget: EventTarget | null,
): DragEvent => {
  const event = new Event('dragleave', { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    currentTarget: { value: currentTarget },
    relatedTarget: { value: relatedTarget },
  });
  return event as DragEvent;
};

const createFile = (
  id: number,
  overrides: Partial<BaseFile> = {},
): BaseFile => ({
  id,
  parentId: null,
  fileName: `file-${id}.txt`,
  mimeType: 'text/plain',
  size: 10,
  isDirectory: false,
  fileStatus: FileStatus.Completed,
  progressStatus: null,
  partialFileInfo: null,
  uploadProgress: null,
  createdBy: 1,
  createdByUserName: 'Owner',
  ...overrides,
});

const createBreadcrumb = (
  id: number | null,
  fileName: string,
  accessMode?: ShareAccessMode,
): Breadcrumb => ({
  id,
  fileName,
  level: id === null ? 0 : 1,
  accessMode,
});

describe('DragDropService', () => {
  let service: DragDropService<BaseFile>;
  let internal: FileMoveDragDropService;
  let toast: ToastService;
  let moveFilesWithFeedback: ReturnType<
    typeof vi.fn<FileOperationsService['moveFilesWithFeedback']>
  >;
  let uploadDraggedFiles: ReturnType<
    typeof vi.fn<FileUploadDragDropService['uploadDraggedFiles']>
  >;
  let allowExternalFiles: ReturnType<
    typeof vi.fn<FileUploadDragDropService['allowExternalFiles']>
  >;
  let getFileCount: ReturnType<
    typeof vi.fn<FileUploadDragDropService['getFileCount']>
  >;
  let parentBreadcrumb: ReturnType<typeof signal<Breadcrumb | undefined>>;

  beforeEach(() => {
    moveFilesWithFeedback =
      vi.fn<FileOperationsService['moveFilesWithFeedback']>();
    uploadDraggedFiles = vi.fn<
      FileUploadDragDropService['uploadDraggedFiles']
    >(() => Promise.resolve());
    allowExternalFiles = vi.fn<
      FileUploadDragDropService['allowExternalFiles']
    >((event) => event.dataTransfer?.types.includes('Files') ?? false);
    getFileCount = vi.fn<FileUploadDragDropService['getFileCount']>(() => 2);
    parentBreadcrumb = signal<Breadcrumb | undefined>(
      createBreadcrumb(null, 'Home'),
    );

    TestBed.configureTestingModule({
      providers: [
        DragDropService,
        FileMoveDragDropService,
        ToastService,
        {
          provide: FileOperationsService,
          useValue: { moveFilesWithFeedback },
        },
        {
          provide: FileUploadDragDropService,
          useValue: {
            allowExternalFiles,
            getFileCount,
            uploadDraggedFiles,
          } satisfies Pick<
            FileUploadDragDropService,
            'allowExternalFiles' | 'getFileCount' | 'uploadDraggedFiles'
          >,
        },
        {
          provide: FileViewService,
          useValue: { parentBreadcrumb } satisfies Pick<
            FileViewService,
            'parentBreadcrumb'
          >,
        },
      ],
    });

    service = TestBed.inject<DragDropService<BaseFile>>(DragDropService);
    internal = TestBed.inject(FileMoveDragDropService);
    toast = TestBed.inject(ToastService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  const expectDragStateCleared = () => {
    expect(internal.draggedFiles()).toEqual([]);
    expect(service.hoveredTarget()).toBeNull();
    expect(service.filesNb()).toBe(0);
  };

  it('keeps the active row hover when leaving for a descendant', () => {
    const event = createDragEvent(['Files']);
    const row = createFile(10, { isDirectory: true });
    const rowElement = document.createElement('div');
    const childElement = document.createElement('span');
    rowElement.append(childElement);

    service.rowDragEnter(event, row);
    service.rowDragLeave(
      createDragLeaveEvent(rowElement, childElement),
      row,
    );

    expect(service.hoveredTarget()).toEqual({
      type: 'directory',
      dataTransferType: 'external',
      target: row,
    });
    expect(service.filesNb()).toBe(2);
  });

  it('clears the active row hover when the pointer leaves the row', () => {
    const event = createDragEvent(['Files']);
    const row = createFile(10, { isDirectory: true });

    service.rowDragEnter(event, row);
    service.rowDragLeave(
      createDragLeaveEvent(
        document.createElement('div'),
        document.createElement('div'),
      ),
      row,
    );

    expect(service.hoveredTarget()).toBeNull();
    expect(service.filesNb()).toBe(0);
  });

  it('keeps the active hover when a different row is left', () => {
    const event = createDragEvent(['Files']);
    const activeRow = createFile(10, { isDirectory: true });
    const leavingRow = createFile(11, { isDirectory: true });

    service.rowDragEnter(event, activeRow);
    service.rowDragLeave(
      createDragLeaveEvent(
        document.createElement('div'),
        document.createElement('div'),
      ),
      leavingRow,
    );

    expect(service.hoveredTarget()).toEqual({
      type: 'directory',
      dataTransferType: 'external',
      target: activeRow,
    });
    expect(service.filesNb()).toBe(2);
  });

  it('preserves table hover for descendant transitions and clears it on a true exit', () => {
    const event = createDragEvent(['Files']);
    const tableElement = document.createElement('div');
    const childElement = document.createElement('div');
    tableElement.append(childElement);

    service.tableDragEnter(event);

    service.tableDragLeave(
      createDragLeaveEvent(tableElement, childElement),
    );

    expect(service.isHoverTargetATable()).toBe(true);
    expect(service.filesNb()).toBe(2);

    service.tableDragLeave(
      createDragLeaveEvent(
        tableElement,
        document.createElement('div'),
      ),
    );

    expect(service.hoveredTarget()).toBeNull();
    expect(service.filesNb()).toBe(0);
  });

  it('preserves a directory hover when the table is left', () => {
    const event = createDragEvent(['Files']);
    const directory = createFile(10, { isDirectory: true });

    service.rowDragEnter(event, directory);
    service.tableDragLeave(
      createDragLeaveEvent(
        document.createElement('div'),
        document.createElement('div'),
      ),
    );

    expect(service.hoveredTarget()).toEqual({
      type: 'directory',
      dataTransferType: 'external',
      target: directory,
    });
    expect(service.filesNb()).toBe(2);
  });

  it('clears internal drag and hover state when dragging ends without a drop', () => {
    const sourceFile = createFile(1);
    const event = createDragEvent();
    const directory = createFile(20, {
      fileName: 'Destination',
      isDirectory: true,
      accessMode: ShareAccessMode.ReadWrite,
    });

    service.rowDragStart(event, sourceFile, [sourceFile], null);
    service.rowDragEnter(event, directory);

    expect(internal.draggedFiles()).toEqual([sourceFile]);
    expect(service.filesNb()).toBe(2);

    service.rowDragEnd(event);

    expectDragStateCleared();
  });

  it('retains only movable files from a mixed selection and warns about excluded files', () => {
    const movableOwnerFile = createFile(1);
    const movableSharedFile = createFile(2, {
      accessMode: ShareAccessMode.ReadWrite,
    });
    const incompleteFile = createFile(3, {
      fileStatus: FileStatus.Incomplete,
      accessMode: ShareAccessMode.FullAccess,
    });
    const readOnlyFile = createFile(4, {
      accessMode: ShareAccessMode.ReadOnly,
    });
    const files = [
      movableOwnerFile,
      movableSharedFile,
      incompleteFile,
      readOnlyFile,
    ];
    const event = createDragEvent();
    const preview = document.createElement('div');

    service.rowDragStart(event, movableOwnerFile, files, preview);

    expect(internal.draggedFiles()).toEqual([
      movableOwnerFile,
      movableSharedFile,
    ]);
    expect(event.dataTransfer?.setData).toHaveBeenCalledWith(
      'text/plain',
      'internal',
    );
    expect(event.dataTransfer?.effectAllowed).toBe('move');
    expect(event.dataTransfer?.setDragImage).toHaveBeenCalledWith(
      preview,
      0,
      0,
    );
    expect(toast.toasts$()).toHaveLength(1);
    expect(toast.toasts$()[0]).toMatchObject({
      header: 'File move',
      body: 'Some of the selected files cannot be moved and will be ignored',
    });
  });

  it('prevents an internal drag and warns when every selected file is ineligible', () => {
    const incompleteFile = createFile(1, {
      fileStatus: FileStatus.Incomplete,
    });
    const readOnlyFile = createFile(2, {
      accessMode: ShareAccessMode.ReadOnly,
    });
    const event = createDragEvent();

    service.rowDragStart(
      event,
      incompleteFile,
      [incompleteFile, readOnlyFile],
      null,
    );

    expect(event.defaultPrevented).toBe(true);
    expect(internal.draggedFiles()).toEqual([]);
    expect(toast.toasts$()).toHaveLength(1);
    expect(toast.toasts$()[0].body).toBe(
      "You can't move any of the selected files",
    );
  });

  it('uploads an external drop onto a writable directory and clears hover state', async () => {
    const event = createDragEvent(['Files']);
    const directory = createFile(20, {
      fileName: 'Destination',
      isDirectory: true,
      accessMode: ShareAccessMode.ReadWrite,
    });

    service.rowDragEnter(event, directory);

    expect(service.dragTarget()).toEqual({
      id: directory.id,
      name: directory.fileName,
      accessMode: ShareAccessMode.ReadWrite,
    });
    expect(service.isInternalHover()).toBe(false);
    expect(service.filesNb()).toBe(2);
    expect(service.hasMinWriteAccess()).toBe(true);

    await service.rowDrop(event);

    expect(uploadDraggedFiles).toHaveBeenCalledExactlyOnceWith(
      event,
      directory.id,
    );
    expectDragStateCleared();
  });

  it('resolves an external root-breadcrumb drop to a null destination ID', async () => {
    const event = createDragEvent(['Files']);
    const root = createBreadcrumb(null, 'Home');

    service.breadcrumbDragEnter(event, root);

    expect(service.dragTarget()).toEqual({
      id: null,
      name: 'Home',
      accessMode: undefined,
    });
    expect(service.hasMinWriteAccess()).toBe(true);

    await service.rowDrop(event);

    expect(uploadDraggedFiles).toHaveBeenCalledExactlyOnceWith(event, null);
    expectDragStateCleared();
  });

  it('clears drag state when an external upload rejects and propagates the rejection', async () => {
    const event = createDragEvent(['Files']);
    const breadcrumb = createBreadcrumb(
      30,
      'Destination',
      ShareAccessMode.ReadWrite,
    );
    const failure = new Error('upload failed');
    uploadDraggedFiles.mockRejectedValueOnce(failure);

    service.breadcrumbDragEnter(event, breadcrumb);

    await expect(service.rowDrop(event)).rejects.toBe(failure);

    expect(uploadDraggedFiles).toHaveBeenCalledExactlyOnceWith(event, 30);
    expectDragStateCleared();
  });

  it('moves an internal drag to a writable directory and clears drag state', async () => {
    const sourceFile = createFile(1);
    const event = createDragEvent();
    const directory = createFile(20, {
      fileName: 'Destination',
      isDirectory: true,
      accessMode: ShareAccessMode.ReadWrite,
    });

    service.rowDragStart(event, sourceFile, [sourceFile], null);
    service.rowDragEnter(event, directory);

    expect(service.isInternalHover()).toBe(true);
    expect(service.hasMinWriteAccess()).toBe(true);

    await service.rowDrop(event);

    expect(moveFilesWithFeedback).toHaveBeenCalledExactlyOnceWith(
      [sourceFile],
      directory.id,
      directory.fileName,
    );
    expectDragStateCleared();
  });

  it('does not move a directory into itself and still clears drag state', async () => {
    const directory = createFile(20, {
      fileName: 'Directory',
      isDirectory: true,
    });
    const event = createDragEvent();

    service.rowDragStart(event, directory, [directory], null);
    service.rowDragEnter(event, directory);

    await service.rowDrop(event);

    expect(moveFilesWithFeedback).not.toHaveBeenCalled();
    expectDragStateCleared();
  });

  it.each(['external', 'internal'] as const)(
    'denies a %s drop onto a read-only directory and clears drag state',
    async (dragType) => {
      const event = createDragEvent(dragType === 'external' ? ['Files'] : []);
      const directory = createFile(20, {
        fileName: 'Read only',
        isDirectory: true,
        accessMode: ShareAccessMode.ReadOnly,
      });

      if (dragType === 'internal') {
        const sourceFile = createFile(1);
        service.rowDragStart(event, sourceFile, [sourceFile], null);
      }

      service.rowDragEnter(event, directory);

      expect(service.hasMinWriteAccess()).toBe(false);
      await service.rowDrop(event);

      expect(uploadDraggedFiles).not.toHaveBeenCalled();
      expect(moveFilesWithFeedback).not.toHaveBeenCalled();
      expectDragStateCleared();
    },
  );
});
