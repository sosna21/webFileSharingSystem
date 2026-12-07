import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseFile, FileStatus } from '../models/base-file.model';
import { FileOperationsService } from './file-operations.service';
import { FileMoveDragDropService } from './file-move-drag-drop.service';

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

const createDataTransfer = (): DataTransfer => ({
  types: [],
  items: new EmptyDataTransferItemList(),
  files: new EmptyFileList(),
  dropEffect: 'none',
  effectAllowed: 'none',
  clearData: vi.fn<DataTransfer['clearData']>(),
  getData: vi.fn<DataTransfer['getData']>(() => ''),
  setData: vi.fn<DataTransfer['setData']>(),
  setDragImage: vi.fn<DataTransfer['setDragImage']>(),
});

const createDragEvent = (dataTransfer: DataTransfer | null): DragEvent =>
  Object.assign(new Event('drag'), { dataTransfer }) as DragEvent;

const createFile = (id: number): BaseFile => ({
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
});

describe('FileMoveDragDropService', () => {
  let service: FileMoveDragDropService;
  let moveFilesWithFeedback: ReturnType<
    typeof vi.fn<FileOperationsService['moveFilesWithFeedback']>
  >;

  beforeEach(() => {
    moveFilesWithFeedback =
      vi.fn<FileOperationsService['moveFilesWithFeedback']>();

    TestBed.configureTestingModule({
      providers: [
        FileMoveDragDropService,
        {
          provide: FileOperationsService,
          useValue: { moveFilesWithFeedback } satisfies Pick<
            FileOperationsService,
            'moveFilesWithFeedback'
          >,
        },
      ],
    });

    service = TestBed.inject(FileMoveDragDropService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('recognizes internal drags only while files are stored and a transfer is present', () => {
    const event = createDragEvent(createDataTransfer());
    const files = [createFile(1), createFile(2)];

    expect(service.allowAppFiles(event)).toBe(false);

    service.startDrag(files);

    expect(service.draggedFiles()).toEqual(files);
    expect(service.allowAppFiles(event)).toBe(true);
    expect(service.allowAppFiles(createDragEvent(null))).toBe(false);

    service.clearDragState();

    expect(service.draggedFiles()).toEqual([]);
    expect(service.allowAppFiles(event)).toBe(false);
  });

  it('sets the transfer effect for allowed and denied drops and ignores missing transfers', () => {
    const dataTransfer = createDataTransfer();
    const event = createDragEvent(dataTransfer);

    service.setDropEffect(event, true);
    expect(dataTransfer.dropEffect).toBe('move');

    service.setDropEffect(event, false);
    expect(dataTransfer.dropEffect).toBe('none');

    expect(() =>
      service.setDropEffect(createDragEvent(null), true),
    ).not.toThrow();
  });

  it('delegates the stored files and destination and resolves after dispatch', async () => {
    const files = [createFile(1), createFile(2)];
    service.startDrag(files);

    const result = service.moveDraggedFiles(42, 'Destination');

    expect(moveFilesWithFeedback).toHaveBeenCalledExactlyOnceWith(
      files,
      42,
      'Destination',
    );
    await expect(result).resolves.toBeUndefined();
  });
});
