import { TestBed } from '@angular/core/testing';
import { EMPTY, throwError } from 'rxjs';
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

const createFailingFileEntry = (
  name: string,
  failure: DOMException,
): FileSystemFileEntry => ({
  ...createEntryBase(name, true, false),
  file: (_successCallback, errorCallback) => errorCallback?.(failure),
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

const createFailingDirectoryEntry = (
  name: string,
  failure: DOMException,
) => {
  const readEntries = vi.fn<FileSystemDirectoryReader['readEntries']>(
    (_successCallback, errorCallback) => errorCallback?.(failure),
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

const createNonFileTransferItem = (): DataTransferItem => ({
  kind: 'string',
  type: 'text/plain',
  getAsFile: () => null,
  getAsString: () => undefined,
  webkitGetAsEntry: () => null,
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

const createDropEvent = (
  items: DataTransferItemList | null,
): DragEvent => {
  const dataTransfer =
    items === null ? null : ({ items } satisfies Pick<DataTransfer, 'items'>);
  return Object.assign(new Event('drop'), { dataTransfer }) as DragEvent;
};

describe('FileUploadDragDropService', () => {
  let service: FileUploadDragDropService;
  let uploadFiles: ReturnType<
    typeof vi.fn<FileUploadService['uploadFiles']>
  >;

  beforeEach(() => {
    uploadFiles = vi.fn<FileUploadService['uploadFiles']>(() => EMPTY);
    TestBed.configureTestingModule({
      providers: [
        FileUploadDragDropService,
        {
          provide: FileUploadService,
          useValue: {
            uploadFiles,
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

  it('forwards a root-level file and resolves when the upload observable is empty', async () => {
    const file = new File(['report'], 'report.txt');
    const event = createDropEvent(
      new MockDataTransferItemList([createTransferItem(createFileEntry(file))]),
    );

    await expect(service.uploadDraggedFiles(event, 42)).resolves.toBeUndefined();

    expect(uploadFiles).toHaveBeenCalledExactlyOnceWith(
      [],
      [{ file, path: 'report.txt' }],
      42,
    );
  });

  it('forwards mixed directory and file paths to the root destination', async () => {
    const nestedFile = new File(['nested'], 'nested.txt');
    const rootFile = new File(['root'], 'root.txt');
    const directory = createDirectoryEntry('documents', [
      [createFileEntry(nestedFile)],
      [],
    ]);
    const event = createDropEvent(
      new MockDataTransferItemList([
        createTransferItem(directory.entry),
        createTransferItem(createFileEntry(rootFile)),
      ]),
    );

    uploadFiles.mockReturnValueOnce(EMPTY);

    await expect(
      service.uploadDraggedFiles(event, null),
    ).resolves.toBeUndefined();

    expect(uploadFiles).toHaveBeenCalledExactlyOnceWith(
      [{ path: 'documents/' }],
      [
        { file: nestedFile, path: 'documents/nested.txt' },
        { file: rootFile, path: 'root.txt' },
      ],
      null,
    );
  });

  it('skips non-file transfer items while processing valid entries', async () => {
    const file = new File(['photo'], 'photo.png');
    const event = createDropEvent(
      new MockDataTransferItemList([
        createNonFileTransferItem(),
        createTransferItem(createFileEntry(file)),
      ]),
    );

    await expect(service.uploadDraggedFiles(event, 9)).resolves.toBeUndefined();

    expect(uploadFiles).toHaveBeenCalledExactlyOnceWith(
      [],
      [{ file, path: 'photo.png' }],
      9,
    );
  });

  it('resolves without uploading when the transfer is missing or has no items', async () => {
    const events = [
      createDropEvent(null),
      createDropEvent(new MockDataTransferItemList([])),
    ];

    for (const event of events) {
      await expect(
        service.uploadDraggedFiles(event, 9),
      ).resolves.toBeUndefined();
    }

    expect(uploadFiles).not.toHaveBeenCalled();
  });

  it('rejects with an upload observable error', async () => {
    const file = new File(['report'], 'report.txt');
    const event = createDropEvent(
      new MockDataTransferItemList([createTransferItem(createFileEntry(file))]),
    );
    const failure = new Error('upload stream failed');
    uploadFiles.mockReturnValueOnce(throwError(() => failure));

    await expect(service.uploadDraggedFiles(event, 10)).rejects.toBe(failure);

    expect(uploadFiles).toHaveBeenCalledExactlyOnceWith(
      [],
      [{ file, path: 'report.txt' }],
      10,
    );
  });

  it('rejects file-entry read failures and never starts the upload', async () => {
    const failure = new DOMException('File read failed', 'NotReadableError');
    const fileEntry = createFailingFileEntry('unreadable.txt', failure);
    const items = new MockDataTransferItemList([
      createTransferItem(fileEntry),
    ]);
    const event = createDropEvent(items);

    await expect(service.getAllFiles(items)).rejects.toBe(failure);
    await expect(service.uploadDraggedFiles(event, 10)).rejects.toBe(failure);

    expect(uploadFiles).not.toHaveBeenCalled();
  });

  it('rejects directory-reader failures and never starts the upload', async () => {
    const failure = new DOMException(
      'Directory read failed',
      'NotReadableError',
    );
    const directory = createFailingDirectoryEntry('unreadable', failure);
    const event = createDropEvent(
      new MockDataTransferItemList([createTransferItem(directory.entry)]),
    );

    await expect(service.uploadDraggedFiles(event, null)).rejects.toBe(
      failure,
    );

    expect(directory.readEntries).toHaveBeenCalledOnce();
    expect(uploadFiles).not.toHaveBeenCalled();
  });

  it('does not upload entries collected before a later file read fails', async () => {
    const earlierFile = new File(['available'], 'available.txt');
    const earlierDirectory = createDirectoryEntry('available', [
      [createFileEntry(earlierFile)],
      [],
    ]);
    const failure = new DOMException('File read failed', 'NotReadableError');
    const laterFileEntry = createFailingFileEntry('unreadable.txt', failure);
    const event = createDropEvent(
      new MockDataTransferItemList([
        createTransferItem(earlierDirectory.entry),
        createTransferItem(laterFileEntry),
      ]),
    );

    await expect(service.uploadDraggedFiles(event, 10)).rejects.toBe(failure);

    expect(earlierDirectory.readEntries).toHaveBeenCalledTimes(2);
    expect(uploadFiles).not.toHaveBeenCalled();
  });
});
