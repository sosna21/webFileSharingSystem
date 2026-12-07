import { Injector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppFile } from '../models/app-file.model';
import { BaseFile, FileStatus } from '../models/base-file.model';
import { Share } from '../models/share.model';
import { ShareAccessMode } from '../models/share-access-mode.model';
import { DateUtils } from '../utils/date-utils';
import { ConfirmationModalComponent } from '../../features/modals/confirmation-modal/confirmation-modal.component';
import { DatePickerModalComponent } from '../../features/modals/date-picker-modal/date-picker-modal.component';
import { DirectoryCreationModalComponent } from '../../features/modals/directory-creation-modal/directory-creation-modal.component';
import { EditFileShareModalComponent } from '../../features/modals/edit-file-share-modal/edit-file-share-modal.component';
import { FileRenameModalComponent } from '../../features/modals/file-rename-modal/file-rename-modal.component';
import { FileShareModalComponent } from '../../features/modals/file-share-modal/file-share-modal.component';
import { ModalService } from './modal.service';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createModalRef(
  componentInstance: object,
  result: Promise<unknown>,
): NgbModalRef {
  return { componentInstance, result } as NgbModalRef;
}

function createAppFile(id: number): AppFile {
  const baseFile: BaseFile = {
    id,
    parentId: null,
    fileName: `file-${id}.txt`,
    mimeType: 'text/plain',
    size: 12,
    isDirectory: false,
    fileStatus: FileStatus.Completed,
    progressStatus: null,
    partialFileInfo: null,
    uploadProgress: null,
    createdBy: 1,
    createdByUserName: 'Owner',
  };
  return {
    ...baseFile,
    isFavourite: false,
    isShared: false,
    sharedUntil: null,
    modificationDate: '2026-01-01',
  };
}

const sampleShare: Share = {
  shareId: 7,
  sharedWithUserName: 'reader',
  accessMode: ShareAccessMode.ReadOnly,
  validUntil: null,
};

interface OpenFailureCase {
  name: string;
  invoke: (service: ModalService) => Promise<unknown>;
  fallback: boolean | null;
}

const openFailureCases: OpenFailureCase[] = [
  {
    name: 'confirmation',
    invoke: (service) => service.confirmChoice({}),
    fallback: false,
  },
  {
    name: 'share management',
    invoke: (service) =>
      service.manageSharesModal({ sharedFile: createAppFile(1) }),
    fallback: null,
  },
  {
    name: 'add-share',
    invoke: (service) => service.addFileShareModal({ filesToShare: [] }),
    fallback: null,
  },
  {
    name: 'edit-share',
    invoke: (service) =>
      service.editFileShareModal({ shareToModify: sampleShare }),
    fallback: null,
  },
  {
    name: 'date picker',
    invoke: (service) => service.pickDateTime({}),
    fallback: null,
  },
  {
    name: 'clipboard',
    invoke: (service) => service.copyToClipboard({ textToCopy: '' }),
    fallback: false,
  },
  {
    name: 'directory name',
    invoke: (service) => service.getNewDirectoryName({}),
    fallback: null,
  },
  {
    name: 'file name',
    invoke: (service) => service.getNewFileName({}),
    fallback: null,
  },
  {
    name: 'keyboard shortcuts',
    invoke: (service) => service.keyboardShortcutsModal(),
    fallback: false,
  },
];

describe('ModalService', () => {
  let service: ModalService;
  let openModal: ReturnType<typeof vi.fn<NgbModal['open']>>;
  let dismissAll: ReturnType<typeof vi.fn<NgbModal['dismissAll']>>;

  beforeEach(() => {
    openModal = vi.fn<NgbModal['open']>();
    dismissAll = vi.fn<NgbModal['dismissAll']>();

    TestBed.configureTestingModule({
      providers: [
        ModalService,
        {
          provide: NgbModal,
          useValue: { open: openModal, dismissAll } satisfies Pick<
            NgbModal,
            'open' | 'dismissAll'
          >,
        },
      ],
    });

    service = TestBed.inject(ModalService);
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('opens confirmation with supplied inputs and resolves true on close', async () => {
    const result = deferred<unknown>();
    const inputs = {
      title: signal(''),
      message: signal(''),
      confirmText: signal(''),
      cancelText: signal(''),
      showPermanentWarning: signal(false),
    };
    openModal.mockReturnValueOnce(createModalRef(inputs, result.promise));

    const promise = service.confirmChoice({
      title: 'Delete files',
      message: 'Continue?',
      confirmText: 'Delete',
      cancelText: 'Keep',
      showPermanentWarning: true,
    });

    expect(dismissAll).toHaveBeenCalledExactlyOnceWith(null);
    expect(openModal).toHaveBeenCalledExactlyOnceWith(
      ConfirmationModalComponent,
      { centered: true },
    );
    expect(inputs.title()).toBe('Delete files');
    expect(inputs.message()).toBe('Continue?');
    expect(inputs.confirmText()).toBe('Delete');
    expect(inputs.cancelText()).toBe('Keep');
    expect(inputs.showPermanentWarning()).toBe(true);

    result.resolve(true);
    await expect(promise).resolves.toBe(true);
  });

  it('resolves false when confirmation is dismissed', async () => {
    const result = deferred<unknown>();
    openModal.mockReturnValueOnce(
      createModalRef(
        {
          title: signal(''),
          message: signal(''),
          confirmText: signal(''),
          cancelText: signal(''),
          showPermanentWarning: signal(false),
        },
        result.promise,
      ),
    );

    const promise = service.confirmChoice({});
    result.reject('cancelled');

    await expect(promise).resolves.toBe(false);
  });

  it('does not dismiss existing modals when confirmation is opened with closeOtherModals false', async () => {
    const result = deferred<unknown>();
    openModal.mockReturnValueOnce(
      createModalRef(
        {
          title: signal(''),
          message: signal(''),
          confirmText: signal(''),
          cancelText: signal(''),
          showPermanentWarning: signal(false),
        },
        result.promise,
      ),
    );

    const promise = service.confirmChoice({}, false);
    result.resolve(true);

    await expect(promise).resolves.toBe(true);
    expect(dismissAll).not.toHaveBeenCalled();
  });

  it('forwards directory-name options, returns the entered name, and maps dismissal to null', async () => {
    const result = deferred<unknown>();
    const startDirName = signal('');
    const blacklistedNames = signal<Set<string>>(new Set());
    openModal.mockReturnValueOnce(
      createModalRef({ startDirName, blacklistedNames }, result.promise),
    );

    const options = {
      startName: 'New folder',
      blacklistedNames: new Set(['Existing']),
    };
    const promise = service.getNewDirectoryName(options);

    expect(openModal).toHaveBeenCalledWith(DirectoryCreationModalComponent, {
      centered: true,
    });
    expect(startDirName()).toBe('New folder');
    expect(blacklistedNames()).toBe(options.blacklistedNames);

    result.resolve('New folder');
    await expect(promise).resolves.toBe('New folder');

    const dismissal = deferred<unknown>();
    openModal.mockReturnValueOnce(
      createModalRef(
        {
          startDirName: signal(''),
          blacklistedNames: signal(new Set<string>()),
        },
        dismissal.promise,
      ),
    );
    const dismissedPromise = service.getNewDirectoryName({});
    dismissal.reject('cancelled');

    await expect(dismissedPromise).resolves.toBeNull();
  });

  it('forwards filename options, returns the entered name, and maps dismissal to null', async () => {
    const result = deferred<unknown>();
    const startFileName = signal('');
    const blacklistedNames = signal<Set<string>>(new Set());
    openModal.mockReturnValueOnce(
      createModalRef({ startFileName, blacklistedNames }, result.promise),
    );

    const options = {
      startName: 'report.txt',
      blacklistedNames: new Set(['taken.txt']),
    };
    const promise = service.getNewFileName(options);

    expect(openModal).toHaveBeenCalledWith(FileRenameModalComponent, {
      centered: true,
    });
    expect(startFileName()).toBe('report.txt');
    expect(blacklistedNames()).toBe(options.blacklistedNames);

    result.resolve('renamed.txt');
    await expect(promise).resolves.toBe('renamed.txt');

    const dismissal = deferred<unknown>();
    openModal.mockReturnValueOnce(
      createModalRef(
        {
          startFileName: signal(''),
          blacklistedNames: signal(new Set<string>()),
        },
        dismissal.promise,
      ),
    );
    const dismissedPromise = service.getNewFileName({});
    dismissal.reject('cancelled');

    await expect(dismissedPromise).resolves.toBeNull();
  });

  it('opens the nested add-share modal with its injector and maps dismissal to null', async () => {
    const result = deferred<unknown>();
    const filesToShare = signal<AppFile[]>([]);
    const title = signal('');
    openModal.mockReturnValueOnce(
      createModalRef({ filesToShare, title }, result.promise),
    );
    const injector = Injector.create({ providers: [] });
    const files = [createAppFile(1)];

    const promise = service.addFileShareModal(
      { filesToShare: files, title: 'Share file' },
      false,
      injector,
    );

    expect(dismissAll).not.toHaveBeenCalled();
    expect(openModal).toHaveBeenCalledExactlyOnceWith(
      FileShareModalComponent,
      { centered: true, injector },
    );
    expect(filesToShare()).toBe(files);
    expect(title()).toBe('Share file');

    result.reject('cancelled');
    await expect(promise).resolves.toBeNull();
  });

  it('opens the nested edit-share modal with its injector and maps dismissal to null', async () => {
    const result = deferred<unknown>();
    const shareToModify = signal<Share | null>(null);
    const title = signal('');
    openModal.mockReturnValueOnce(
      createModalRef({ shareToModify, title }, result.promise),
    );
    const injector = Injector.create({ providers: [] });

    const promise = service.editFileShareModal(
      { shareToModify: sampleShare, title: 'Edit share' },
      false,
      injector,
    );

    expect(dismissAll).not.toHaveBeenCalled();
    expect(openModal).toHaveBeenCalledExactlyOnceWith(
      EditFileShareModalComponent,
      { centered: true, injector },
    );
    expect(shareToModify()).toBe(sampleShare);
    expect(title()).toBe('Edit share');

    result.reject('cancelled');
    await expect(promise).resolves.toBeNull();
  });

  it('converts provided date options to ng-bootstrap structs and maps dismissal to null', async () => {
    const result = deferred<unknown>();
    const inputs = {
      date: signal<{ year: number; month: number; day: number } | null>(null),
      minDate: signal<{ year: number; month: number; day: number } | null>(
        null,
      ),
      maxDate: signal<{ year: number; month: number; day: number } | null>(
        null,
      ),
      pickTime: signal(true),
      time: signal<{ hour: number; minute: number; second: number } | null>(
        null,
      ),
      title: signal(''),
    };
    openModal.mockReturnValueOnce(createModalRef(inputs, result.promise));

    const options = {
      title: 'Choose expiry',
      initialDate: new Date(2026, 4, 12),
      minDate: new Date(2026, 4, 1),
      maxDate: new Date(2026, 5, 1),
      pickTime: false,
      initialTime: { hour: 9, minute: 30, second: 15 },
    };
    const promise = service.pickDateTime(options);

    expect(openModal).toHaveBeenCalledExactlyOnceWith(
      DatePickerModalComponent,
      { centered: true },
    );
    expect(inputs.title()).toBe('Choose expiry');
    expect(inputs.date()).toEqual(DateUtils.dateToStruct(options.initialDate));
    expect(inputs.minDate()).toEqual(DateUtils.dateToStruct(options.minDate));
    expect(inputs.maxDate()).toEqual(DateUtils.dateToStruct(options.maxDate));
    expect(inputs.pickTime()).toBe(false);
    expect(inputs.time()).toEqual(options.initialTime);

    result.reject('cancelled');
    await expect(promise).resolves.toBeNull();
  });

  it('uses the documented date and time defaults when date options are omitted', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-08T10:11:12.000Z'));

    const result = deferred<unknown>();
    const inputs = {
      date: signal<{ year: number; month: number; day: number } | null>(null),
      minDate: signal<{ year: number; month: number; day: number } | null>(
        null,
      ),
      maxDate: signal<{ year: number; month: number; day: number } | null>(
        null,
      ),
      pickTime: signal(false),
      time: signal<{ hour: number; minute: number; second: number } | null>(
        null,
      ),
      title: signal(''),
    };
    openModal.mockReturnValueOnce(createModalRef(inputs, result.promise));

    const promise = service.pickDateTime({});

    expect(inputs.date()).toEqual(
      DateUtils.dateToStruct(new Date('2026-07-08T10:11:12.000Z')),
    );
    expect(inputs.minDate()).toBeNull();
    expect(inputs.maxDate()).toBeNull();
    expect(inputs.pickTime()).toBe(true);
    expect(inputs.time()).toEqual({ hour: 12, minute: 0, second: 0 });

    result.reject('cancelled');
    await expect(promise).resolves.toBeNull();
  });

  it.each(openFailureCases)(
    'settles with the $name fallback when NgbModal.open throws',
    async ({ invoke, fallback }) => {
      openModal.mockImplementation(() => {
        throw new Error('open failed');
      });

      await expect(invoke(service)).resolves.toBe(fallback);
    },
  );

  it('settles with the fallback when setting modal component inputs throws', async () => {
    const failure = new Error('input setup failed');
    openModal.mockReturnValueOnce(
      createModalRef(
        {
          startDirName: {
            set: (_value: string) => {
              throw failure;
            },
          },
        },
        Promise.resolve('ignored'),
      ),
    );

    await expect(
      service.getNewDirectoryName({ startName: 'folder' }),
    ).resolves.toBeNull();
  });
});
