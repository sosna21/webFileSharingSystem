import { TestBed } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileUploadDragDropService } from './file-upload-drag-drop.service';
import { FileUploadService } from './file-upload.service';

const createEntryBase = (
  name: string,
  isFile: boolean,
  isDirectory: boolean,
): Pick<
  FileSystemEntry,
  'filesystem' | 'fullPath' | 'isFile' | 'isDirectory' | 'name' | 'getParent'
> => ({
  filesystem: null!,
  fullPath: `/${name}`,
  isFile,
  isDirectory,
  name,
  getParent: () => undefined,
});

const createFileEntry = (file: File): FileSystemFileEntry => ({
  ...createEntryBase(file.name, true, false),
  file: (successCallback) => successCallback(file),
});

const createDirectoryEntry = (
  name: string,
  batches: FileSystemEntry[][],
) => {
  let batchIndex = 0;
  const readEntries = vi.fn<FileSystemDirectoryReader['readEntries']>(
    (successCallback) => {
      successCallback(batches[batchIndex] ?? []);
      batchIndex += 1;
    },
  );
  const reader = { readEntries } satisfies FileSystemDirectoryReader;
  const entry: FileSystemDirectoryEntry = {
    ...createEntryBase(name, false, true),
    createReader: () => reader,
    getDirectory: () => undefined,
    getFile: () => undefined,
  };

  return { entry, readEntries };
};

const createTransferItem = (entry: FileSystemEntry): DataTransferItem => ({
  kind: 'file',
  type: 'application/octet-stream',
  getAsFile: () => null,
  getAsString: () => undefined,
  webkitGetAsEntry: () => entry,
});

class MockDataTransferItemList implements DataTransferItemList {
  readonly length: number;
  [index: number]: DataTransferItem;

  constructor(private readonly items: DataTransferItem[]) {
    this.length = items.length;
    items.forEach((item, index) => {
      this[index] = item;
    });
  }

  add(data: string, type: string): DataTransferItem | null;
  add(data: File): DataTransferItem | null;
  add(_data: string | File, _type?: string): DataTransferItem | null {
    return null;
  }

  clear(): void {}

  remove(_index: number): void {}

  [Symbol.iterator](): IterableIterator<DataTransferItem> {
    return this.items[Symbol.iterator]();
  }
}

describe('FileUploadDragDropService', () => {
  let service: FileUploadDragDropService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        FileUploadDragDropService,
        {
          provide: FileUploadService,
          useValue: {
            uploadFiles: () => EMPTY,
          } satisfies Pick<FileUploadService, 'uploadFiles'>,
        },
      ],
    });

    service = TestBed.inject(FileUploadDragDropService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('reads every batch from a directory in encounter order', async () => {
    const firstFile = new File(['first'], 'first.txt');
    const secondFile = new File(['second'], 'second.txt');
    const thirdFile = new File(['third'], 'third.txt');
    const directory = createDirectoryEntry('documents', [
      [createFileEntry(firstFile), createFileEntry(secondFile)],
      [createFileEntry(thirdFile)],
      [],
    ]);
    const items = new MockDataTransferItemList([
      createTransferItem(directory.entry),
    ]);

    const result = await service.getAllFiles(items);

    expect(result.directories).toEqual([{ path: 'documents/' }]);
    expect(
      result.files.map(({ file, path }) => ({ fileName: file.name, path })),
    ).toEqual([
      { fileName: 'first.txt', path: 'documents/first.txt' },
      { fileName: 'second.txt', path: 'documents/second.txt' },
      { fileName: 'third.txt', path: 'documents/third.txt' },
    ]);
    expect(directory.readEntries).toHaveBeenCalledTimes(3);
  });

  it('reads multiple batches recursively while preserving depth-first paths and order', async () => {
    const firstFile = new File(['first'], 'first.txt');
    const nestedFirstFile = new File(['nested first'], 'nested-first.txt');
    const nestedSecondFile = new File(['nested second'], 'nested-second.txt');
    const lastFile = new File(['last'], 'last.txt');
    const nestedDirectory = createDirectoryEntry('nested', [
      [createFileEntry(nestedFirstFile)],
      [createFileEntry(nestedSecondFile)],
      [],
    ]);
    const parentDirectory = createDirectoryEntry('parent', [
      [createFileEntry(firstFile), nestedDirectory.entry],
      [createFileEntry(lastFile)],
      [],
    ]);
    const items = new MockDataTransferItemList([
      createTransferItem(parentDirectory.entry),
    ]);

    const result = await service.getAllFiles(items);

    expect(result.directories).toEqual([
      { path: 'parent/' },
      { path: 'parent/nested/' },
    ]);
    expect(
      result.files.map(({ file, path }) => ({ fileName: file.name, path })),
    ).toEqual([
      { fileName: 'first.txt', path: 'parent/first.txt' },
      {
        fileName: 'nested-first.txt',
        path: 'parent/nested/nested-first.txt',
      },
      {
        fileName: 'nested-second.txt',
        path: 'parent/nested/nested-second.txt',
      },
      { fileName: 'last.txt', path: 'parent/last.txt' },
    ]);
    expect(parentDirectory.readEntries).toHaveBeenCalledTimes(3);
    expect(nestedDirectory.readEntries).toHaveBeenCalledTimes(3);
  });
});
