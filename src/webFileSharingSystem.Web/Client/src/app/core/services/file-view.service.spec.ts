import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  provideHttpClientTesting,
  HttpTestingController,
} from '@angular/common/http/testing';
import {
  ApplicationRef,
  createEnvironmentInjector,
  EnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  Event as RouterEvent,
  NavigationEnd,
  NavigationStart,
  Router,
} from '@angular/router';
import { Subject } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AppFile } from '../models/app-file.model';
import {
  BaseFile,
  FileStatus,
  ProgressStatus,
} from '../models/base-file.model';
import { Breadcrumb } from '../models/breadcrumb.model';
import { FileResponse } from '../models/file-response.model';
import { ShareAccessMode } from '../models/share-access-mode.model';
import { SharedFile } from '../models/shared-file.model';
import { UploadStatus } from '../models/upload-progress-info.model';
import { User } from '../models/user.model';
import { AuthenticationService } from './authentication.service';
import { FileViewService } from './file-view.service';

const fileUrl = `${environment.apiUrl}/File`;
const activeUploadsUrl = `${environment.apiUrl}/upload/active`;

function createBaseFile(
  id: number,
  fileName: string,
  overrides: Partial<BaseFile> = {},
): BaseFile {
  return {
    id,
    parentId: null,
    fileName,
    mimeType: null,
    size: 12,
    isDirectory: false,
    fileStatus: FileStatus.Completed,
    progressStatus: null,
    partialFileInfo: null,
    uploadProgress: null,
    createdBy: 1,
    createdByUserName: 'Test user',
    ...overrides,
  };
}

function createAppFile(
  id: number,
  fileName: string,
  overrides: Partial<AppFile> = {},
): AppFile {
  return {
    ...createBaseFile(id, fileName, overrides),
    isFavourite: false,
    isShared: false,
    sharedUntil: null,
    modificationDate: '2026-01-01',
    ...overrides,
  };
}

function createSharedFile(
  id: number,
  fileName: string,
  overrides: Partial<SharedFile> = {},
): SharedFile {
  return {
    ...createBaseFile(id, fileName, overrides),
    userId: 2,
    shareId: null,
    sharedUserName: 'Shared user',
    sharedUserPhotoUrl: null,
    ...overrides,
  };
}

function createResponse<T extends BaseFile>(
  items: T[],
  overrides: Partial<FileResponse<T>> = {},
): FileResponse<T> {
  return {
    items,
    pageIndex: 1,
    totalPages: 1,
    totalCount: items.length,
    ...overrides,
  };
}

function createUser(id: number): User {
  return {
    id,
    userName: 'Test user',
    emailAddress: 'test@example.com',
    token: 'test-token',
    roles: [],
    photoUrl: null,
    photoMimeType: null,
    photoSize: null,
    photoUpdatedAt: null,
  };
}

describe('FileViewService', () => {
  let service: FileViewService;
  let httpTesting: HttpTestingController;
  let routerUrl: string;
  let routerEvents: Subject<RouterEvent>;
  let routerNavigate: ReturnType<typeof vi.fn<Router['navigate']>>;
  let navigationId: number;

  function setup(
    initialUrl: string,
    currentUserId: number | null = null,
    injectService = true,
  ) {
    routerUrl = initialUrl;
    routerEvents = new Subject<RouterEvent>();
    routerNavigate = vi.fn<Router['navigate']>();
    navigationId = 0;

    const router = {
      get url() {
        return routerUrl;
      },
      events: routerEvents,
      navigate: routerNavigate,
    } satisfies Pick<Router, 'url' | 'events' | 'navigate'>;
    const currentUser = signal<User | null>(
      currentUserId === null ? null : createUser(currentUserId),
    ).asReadonly();

    TestBed.configureTestingModule({
      providers: [
        FileViewService,
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: Router, useValue: router },
        {
          provide: AuthenticationService,
          useValue: {
            currentUser,
          } satisfies Pick<AuthenticationService, 'currentUser'>,
        },
      ],
    });

    if (injectService) service = TestBed.inject(FileViewService);
    httpTesting = TestBed.inject(HttpTestingController);
  }

  function flushBreadcrumbs(parentId: number) {
    httpTesting.expectOne(`${fileUrl}/GetFilePath/${parentId}`).flush([]);
  }

  function navigateTo(url: string) {
    routerUrl = url;
    routerEvents.next(new NavigationEnd(++navigationId, url, url));
    TestBed.tick();
  }

  function startNavigationTo(url: string) {
    routerUrl = url;
    routerEvents.next(new NavigationStart(++navigationId, url));
    TestBed.tick();
  }

  async function flushNavigationRequests(breadcrumbs: Breadcrumb[] = []) {
    TestBed.tick();
    const fileRequests = httpTesting.match(
      (req) => req.url.startsWith(`${fileUrl}/Get`) && req.url.includes('?'),
    );
    fileRequests.forEach((request) =>
      request.flush(createResponse<AppFile>([])),
    );

    const breadcrumbRequests = httpTesting.match((req) =>
      req.url.startsWith(`${fileUrl}/GetFilePath/`),
    );
    breadcrumbRequests.forEach((request) => request.flush(breadcrumbs));
    await stabilize();
  }

  async function loadUserFiles(
    files: AppFile[],
    response: Partial<FileResponse<AppFile>> = {},
  ) {
    TestBed.tick();
    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(createResponse(files, response));
    await stabilize();
  }

  async function loadSharedFiles(
    files: SharedFile[],
    response: Partial<FileResponse<SharedFile>> = {},
  ) {
    TestBed.tick();
    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetSharedWithMe?`))
      .flush(createResponse(files, response));
    await stabilize();
  }

  async function stabilize() {
    await TestBed.inject(ApplicationRef).whenStable();
    TestBed.tick();
  }

  async function flushHttpResourceEffects() {
    await Promise.resolve();
    TestBed.tick();
    await Promise.resolve();
    TestBed.tick();
  }

  async function advancePollingInterval() {
    await vi.advanceTimersByTimeAsync(3000);
    TestBed.tick();
  }

  afterEach(() => {
    httpTesting?.verify();
    vi.useRealTimers();
  });

  it.each([
    ['/disc/home', 'GetAll'],
    ['/disc/shared-by-me', 'GetSharedByMe'],
    ['/disc/favourite', 'GetFavourites'],
    ['/disc/recent', 'GetRecent'],
    ['/disc/shared-with-me', 'GetSharedWithMe'],
  ] as const)('maps URL %s to mode %s', async (url, mode) => {
    setup('/disc/home');
    await flushNavigationRequests();

    navigateTo(url);

    expect(service.mode()).toBe(mode);
    await flushNavigationRequests();
  });

  it('updates view mode and search state only after NavigationEnd', async () => {
    setup('/disc/home?search=first');
    await flushNavigationRequests();

    startNavigationTo('/disc/shared-with-me?search=second');
    expect(service.mode()).toBe('GetAll');
    expect(service.searchedPhrase()).toBe('first');
    httpTesting.expectNone((req) => req.url.startsWith(`${fileUrl}/Get`));

    navigateTo('/disc/shared-with-me?search=second');

    expect(service.mode()).toBe('GetSharedWithMe');
    expect(service.searchedPhrase()).toBe('second');
    await flushNavigationRequests();
  });

  it('updates the parent ID when moving between folders and returning to root', async () => {
    setup('/disc/home');
    await flushNavigationRequests();
    expect(service.parentId()).toBeNull();

    navigateTo('/disc/home/folder/12');
    expect(service.parentId()).toBe(12);
    await flushNavigationRequests([
      { id: 12, fileName: 'First folder', level: 1 },
    ]);

    navigateTo('/disc/home/folder/27');
    expect(service.parentId()).toBe(27);
    await flushNavigationRequests([
      { id: 27, fileName: 'Second folder', level: 1 },
    ]);

    navigateTo('/disc/home');
    expect(service.parentId()).toBeNull();
    await flushNavigationRequests();

    navigateTo('/disc/home/folder/not-a-number');
    expect(service.parentId()).toBeNull();
    await flushNavigationRequests();
  });

  it('builds the home breadcrumb at the root', async () => {
    setup('/disc/home');
    await flushNavigationRequests();

    expect(service.breadCrumbs().map((crumb) => crumb.fileName)).toEqual([
      'Home',
    ]);
    expect(service.parentName()).toBe('Home');
  });

  it('adds a search-result breadcrumb for a non-empty search phrase', async () => {
    setup('/disc/home?search=%20quarterly%20');
    await flushNavigationRequests();

    expect(service.searchedPhrase()).toBe(' quarterly ');
    expect(service.breadCrumbs().map((crumb) => crumb.fileName)).toEqual([
      'Home',
      'Search result',
    ]);
  });

  it('builds nested breadcrumbs and updates parent information after navigation', async () => {
    setup('/disc/home/folder/23');
    TestBed.tick();

    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(createResponse<AppFile>([]));
    httpTesting.expectOne(`${fileUrl}/GetFilePath/23`).flush([
      {
        id: 10,
        fileName: 'Parent folder',
        level: 1,
        accessMode: ShareAccessMode.ReadWrite,
      },
      {
        id: 23,
        fileName: 'Current folder',
        level: 2,
        accessMode: ShareAccessMode.ReadOnly,
      },
    ]);
    await stabilize();

    expect(service.breadCrumbs().map((crumb) => crumb.fileName)).toEqual([
      'Home',
      'Parent folder',
      'Current folder',
    ]);
    expect(service.parentId()).toBe(23);
    expect(service.parentName()).toBe('Current folder');
    expect(service.parentBreadcrumb()).toMatchObject({
      id: 23,
      fileName: 'Current folder',
      accessMode: ShareAccessMode.ReadOnly,
    });
    expect(service.isParentMinWriteAccess()).toBe(false);

    navigateTo('/disc/home/folder/24');
    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(createResponse<AppFile>([]));
    httpTesting.expectOne(`${fileUrl}/GetFilePath/24`).flush([
      {
        id: 24,
        fileName: 'Next folder',
        level: 1,
        accessMode: ShareAccessMode.FullAccess,
      },
    ]);
    await stabilize();

    expect(service.breadCrumbs().map((crumb) => crumb.fileName)).toEqual([
      'Home',
      'Next folder',
    ]);
    expect(service.parentName()).toBe('Next folder');
    expect(service.isParentMinWriteAccess()).toBe(true);
  });

  it('uses the home breadcrumb when a nested breadcrumb response is empty', async () => {
    setup('/disc/home/folder/99');
    TestBed.tick();

    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(createResponse<AppFile>([]));
    httpTesting.expectOne(`${fileUrl}/GetFilePath/99`).flush([]);
    await stabilize();

    expect(service.breadCrumbs().map((crumb) => crumb.fileName)).toEqual([
      'Home',
    ]);
    expect(service.parentName()).toBe('Home');
  });

  it('allows minimum write access when the active parent is read-write', async () => {
    setup('/disc/home/folder/31');
    TestBed.tick();

    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(createResponse<AppFile>([]));
    httpTesting.expectOne(`${fileUrl}/GetFilePath/31`).flush([
      {
        id: 31,
        fileName: 'Writable folder',
        level: 1,
        accessMode: ShareAccessMode.ReadWrite,
      },
    ]);
    await stabilize();

    expect(service.parentBreadcrumb()).toMatchObject({
      id: 31,
      accessMode: ShareAccessMode.ReadWrite,
    });
    expect(service.isParentMinWriteAccess()).toBe(true);
  });

  it('exposes breadcrumb API errors and falls back to the home breadcrumb', async () => {
    setup('/disc/home/folder/51');
    TestBed.tick();

    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(createResponse<AppFile>([]));
    httpTesting.expectOne(`${fileUrl}/GetFilePath/51`).flush('Failed', {
      status: 500,
      statusText: 'Server Error',
    });
    await stabilize();

    expect(service.breadCrumbsResource.status()).toBe('error');
    expect(service.breadCrumbsResource.error()).toBeInstanceOf(
      HttpErrorResponse,
    );
    expect(service.breadCrumbs().map((crumb) => crumb.fileName)).toEqual([
      'Home',
    ]);
    expect(service.parentName()).toBe('Home');
  });

  it('navigates to folders and roots using the active view route', async () => {
    setup('/disc/shared-by-me');
    await flushNavigationRequests();

    service.goToFolder(8);
    expect(routerNavigate).toHaveBeenLastCalledWith([
      '/disc',
      'home',
      'folder',
      8,
    ]);
    service.goToFolder(null);
    expect(routerNavigate).toHaveBeenLastCalledWith(['/disc', 'shared-by-me']);

    navigateTo('/disc/shared-with-me');
    await flushNavigationRequests();
    service.goToFolder(14);
    expect(routerNavigate).toHaveBeenLastCalledWith([
      '/disc',
      'shared-with-me',
      'folder',
      14,
    ]);
  });

  it('uses filename ascending as the default ordering without an active sort option', async () => {
    setup('/disc/home');
    const files = [
      createAppFile(1, 'zeta.txt'),
      createAppFile(2, 'alpha.txt'),
      createAppFile(3, 'mu.txt'),
    ];

    await loadUserFiles(files);

    expect(service.sortOption()).toBeNull();
    expect(
      service.fileResource.value()?.items.map((file) => file.fileName),
    ).toEqual(['zeta.txt', 'alpha.txt', 'mu.txt']);
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'alpha.txt',
      'mu.txt',
      'zeta.txt',
    ]);
  });

  it('sorts by a selected column, toggles direction, and resets direction on a new column', async () => {
    setup('/disc/home');
    await loadUserFiles([
      createAppFile(1, 'zeta.txt', { size: 30 }),
      createAppFile(2, 'alpha.txt', { size: 10 }),
      createAppFile(3, 'mu.txt', { size: 20 }),
    ]);

    service.toggleSort('size');
    expect(service.sortOption()).toEqual({ column: 'size', direction: 'asc' });
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'alpha.txt',
      'mu.txt',
      'zeta.txt',
    ]);

    service.toggleSort('size');
    expect(service.sortOption()).toEqual({ column: 'size', direction: 'desc' });
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'zeta.txt',
      'mu.txt',
      'alpha.txt',
    ]);

    service.toggleSort('fileName');
    expect(service.sortOption()).toEqual({
      column: 'fileName',
      direction: 'asc',
    });
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'alpha.txt',
      'mu.txt',
      'zeta.txt',
    ]);
  });

  it('supports descending-first sorting and toggles back through ascending to no sort', async () => {
    setup('/disc/home');
    await loadUserFiles([
      createAppFile(1, 'small.txt', { size: 1 }),
      createAppFile(2, 'large.txt', { size: 9 }),
      createAppFile(3, 'medium.txt', { size: 5 }),
    ]);

    service.toggleSort('size', true);
    expect(service.sortOption()).toEqual({ column: 'size', direction: 'desc' });
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'large.txt',
      'medium.txt',
      'small.txt',
    ]);

    service.toggleSort('size', true);
    expect(service.sortOption()).toEqual({ column: 'size', direction: 'asc' });
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'small.txt',
      'medium.txt',
      'large.txt',
    ]);

    service.toggleSort('size', true);
    expect(service.sortOption()).toBeNull();
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'large.txt',
      'medium.txt',
      'small.txt',
    ]);
  });

  it('sorts user files by user-only columns and ignores shared-only columns', async () => {
    setup('/disc/home');
    await loadUserFiles([
      createAppFile(1, 'charlie.txt', { isFavourite: true }),
      createAppFile(2, 'beta.txt', { isFavourite: false }),
      createAppFile(3, 'alpha.txt', { isFavourite: true }),
    ]);

    service.toggleSort('favourite');
    expect(service.sortOption()).toEqual({
      column: 'favourite',
      direction: 'asc',
    });
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'beta.txt',
      'alpha.txt',
      'charlie.txt',
    ]);

    service.toggleSort('accessMode');
    expect(service.sortOption()).toEqual({
      column: 'favourite',
      direction: 'asc',
    });
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'beta.txt',
      'alpha.txt',
      'charlie.txt',
    ]);
  });

  it('sorts shared files by shared-only columns and ignores user-only columns', async () => {
    setup('/disc/shared-with-me');
    TestBed.tick();
    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetSharedWithMe?`))
      .flush(
        createResponse([
          createSharedFile(1, 'write.txt', {
            accessMode: ShareAccessMode.ReadWrite,
          }),
          createSharedFile(2, 'read.txt', {
            accessMode: ShareAccessMode.ReadOnly,
          }),
          createSharedFile(3, 'full.txt', {
            accessMode: ShareAccessMode.FullAccess,
          }),
        ]),
      );
    await stabilize();

    service.toggleSort('accessMode');
    expect(service.sortOption()).toEqual({
      column: 'accessMode',
      direction: 'asc',
    });
    expect(service.sharedFiles().map((file) => file.fileName)).toEqual([
      'read.txt',
      'write.txt',
      'full.txt',
    ]);

    service.toggleSort('favourite');
    expect(service.sortOption()).toEqual({
      column: 'accessMode',
      direction: 'asc',
    });
    expect(service.sharedFiles().map((file) => file.fileName)).toEqual([
      'read.txt',
      'write.txt',
      'full.txt',
    ]);
  });

  it('keeps sorting applied to a new resource response without sorting the resource data', async () => {
    setup('/disc/home');
    await loadUserFiles([
      createAppFile(1, 'initial-large.txt', { size: 30 }),
      createAppFile(2, 'initial-small.txt', { size: 10 }),
    ]);
    service.toggleSort('size');

    service.reloadCurrentList();
    TestBed.tick();
    const reloadRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    reloadRequest.flush(
      createResponse([
        createAppFile(3, 'new-large.txt', { size: 30 }),
        createAppFile(4, 'new-small.txt', { size: 10 }),
        createAppFile(5, 'new-medium.txt', { size: 20 }),
      ]),
    );
    await stabilize();

    expect(service.sortOption()).toEqual({ column: 'size', direction: 'asc' });
    expect(
      service.fileResource.value()?.items.map((file) => file.fileName),
    ).toEqual(['new-large.txt', 'new-small.txt', 'new-medium.txt']);
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'new-small.txt',
      'new-medium.txt',
      'new-large.txt',
    ]);
  });

  it('requests changed page and page size and reflects the returned user totals', async () => {
    setup('/disc/home');
    await loadUserFiles([], {
      pageIndex: 1,
      totalPages: 12,
      totalCount: 111,
    });
    expect(service.pagainationData()).toEqual({
      currentPage: 1,
      itemsPerPage: 9999,
      totalItems: 111,
      totalPages: 12,
    });

    service.currentPage.set(4);
    TestBed.tick();
    const pageRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    let query = new URL(pageRequest.request.urlWithParams, 'http://localhost')
      .searchParams;
    expect(query.get('PageNumber')).toBe('4');
    expect(query.get('PageSize')).toBe('9999');
    pageRequest.flush(
      createResponse([], {
        pageIndex: 4,
        totalPages: 12,
        totalCount: 111,
      }),
    );
    await stabilize();

    service.itemsPerPage.set(25);
    TestBed.tick();
    const pageSizeRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    query = new URL(pageSizeRequest.request.urlWithParams, 'http://localhost')
      .searchParams;
    expect(query.get('PageNumber')).toBe('4');
    expect(query.get('PageSize')).toBe('25');
    pageSizeRequest.flush(
      createResponse([], {
        pageIndex: 4,
        totalPages: 5,
        totalCount: 111,
      }),
    );
    await stabilize();

    expect(service.pagainationData()).toEqual({
      currentPage: 4,
      itemsPerPage: 25,
      totalItems: 111,
      totalPages: 5,
    });
  });

  it('loads user files with the current page, parent, and search parameters', async () => {
    setup('/disc/home/folder/42?search=invoice');
    service.currentPage.set(3);
    service.itemsPerPage.set(25);
    TestBed.tick();

    const request = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    const query = new URL(request.request.urlWithParams, 'http://localhost')
      .searchParams;

    expect(query.get('PageNumber')).toBe('3');
    expect(query.get('PageSize')).toBe('25');
    expect(query.get('ParentId')).toBe('42');
    expect(query.get('SearchedPhrase')).toBe('invoice');
    expect(service.fileResource.isLoading()).toBe(true);

    flushBreadcrumbs(42);
    request.flush(
      createResponse([createAppFile(1, 'invoice.pdf')], {
        pageIndex: 3,
        totalPages: 8,
        totalCount: 187,
      }),
    );
    await stabilize();

    expect(service.fileResource.status()).toBe('resolved');
    expect(service.fileResource.isLoading()).toBe(false);
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'invoice.pdf',
    ]);
    expect(service.pagainationData()).toEqual({
      currentPage: 3,
      itemsPerPage: 25,
      totalItems: 187,
      totalPages: 8,
    });
  });

  it('loads shared files and exposes the shared resource response totals', async () => {
    setup('/disc/shared-with-me/folder/17?search=report');
    service.currentPage.set(2);
    service.itemsPerPage.set(10);
    TestBed.tick();

    const request = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetSharedWithMe?`),
    );
    const query = new URL(request.request.urlWithParams, 'http://localhost')
      .searchParams;

    expect(query.get('PageNumber')).toBe('2');
    expect(query.get('PageSize')).toBe('10');
    expect(query.get('ParentId')).toBe('17');
    expect(query.get('SearchedPhrase')).toBe('report');
    expect(service.sharedFilesResource.isLoading()).toBe(true);

    flushBreadcrumbs(17);
    request.flush(
      createResponse([createSharedFile(2, 'report.pdf')], {
        pageIndex: 2,
        totalPages: 4,
        totalCount: 35,
      }),
    );
    await stabilize();

    expect(service.sharedFilesResource.status()).toBe('resolved');
    expect(service.sharedFiles().map((file) => file.fileName)).toEqual([
      'report.pdf',
    ]);
    expect(service.sharedFilesResource.value()).toMatchObject({
      pageIndex: 2,
      totalPages: 4,
      totalCount: 35,
    });
  });

  it('exposes an empty user result and its zero pagination totals', async () => {
    setup('/disc/home');
    TestBed.tick();

    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(createResponse([], { totalPages: 0, totalCount: 0 }));
    await stabilize();

    expect(service.fileResource.status()).toBe('resolved');
    expect(service.userFiles()).toEqual([]);
    expect(service.pagainationData()).toEqual({
      currentPage: 1,
      itemsPerPage: 9999,
      totalItems: 0,
      totalPages: 0,
    });
  });

  it('reports reload errors and recovers on a subsequent reload', async () => {
    setup('/disc/home/folder/42');
    TestBed.tick();

    const initialRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    flushBreadcrumbs(42);
    initialRequest.flush(
      createResponse([createAppFile(1, 'existing.txt')], {
        totalPages: 2,
        totalCount: 11,
      }),
    );
    await stabilize();

    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'existing.txt',
    ]);

    service.reloadCurrentList();
    TestBed.tick();
    const reloadRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    expect(service.fileResource.isLoading()).toBe(true);

    reloadRequest.flush('Request failed', {
      status: 500,
      statusText: 'Server Error',
    });
    await stabilize();

    expect(service.fileResource.status()).toBe('error');
    expect(service.fileResource.error()).toBeInstanceOf(HttpErrorResponse);
    expect(service.fileResource.isLoading()).toBe(false);
    expect(() => service.userFiles()).toThrow();
    expect(() => service.pagainationData()).toThrow();

    service.reloadCurrentList();
    TestBed.tick();
    const retryRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    expect(service.fileResource.isLoading()).toBe(true);

    retryRequest.flush(createResponse([createAppFile(2, 'recovered.txt')]));
    await stabilize();

    expect(service.fileResource.status()).toBe('resolved');
    expect(service.fileResource.isLoading()).toBe(false);
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'recovered.txt',
    ]);
  });

  it('reloads and resolves the active user resource again', async () => {
    setup('/disc/home');
    TestBed.tick();

    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(createResponse([createAppFile(1, 'before.txt')]));
    await stabilize();

    service.reloadCurrentList();
    TestBed.tick();
    const reloadRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    reloadRequest.flush(createResponse([createAppFile(2, 'after.txt')]));
    await stabilize();

    expect(service.fileResource.status()).toBe('resolved');
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'after.txt',
    ]);
  });

  it('reloads the active shared resource while preserving view state and sorting refreshed data', async () => {
    setup('/disc/shared-with-me/folder/17?search=archive');
    service.currentPage.set(3);
    service.itemsPerPage.set(10);
    TestBed.tick();

    const initialRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetSharedWithMe?`),
    );
    const initialBreadcrumbs = httpTesting.expectOne(
      `${fileUrl}/GetFilePath/17`,
    );
    initialRequest.flush(
      createResponse([
        createSharedFile(1, 'old-large.txt', { size: 30 }),
        createSharedFile(2, 'old-small.txt', { size: 10 }),
      ]),
    );
    initialBreadcrumbs.flush([]);
    await stabilize();

    service.toggleSort('size');
    expect(service.sharedFiles().map((file) => file.fileName)).toEqual([
      'old-small.txt',
      'old-large.txt',
    ]);

    service.reloadCurrentList();
    TestBed.tick();
    const reloadRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetSharedWithMe?`),
    );
    const query = new URL(
      reloadRequest.request.urlWithParams,
      'http://localhost',
    ).searchParams;

    expect(query.get('PageNumber')).toBe('3');
    expect(query.get('PageSize')).toBe('10');
    expect(query.get('ParentId')).toBe('17');
    expect(query.get('SearchedPhrase')).toBe('archive');
    expect(service.mode()).toBe('GetSharedWithMe');
    expect(service.parentId()).toBe(17);
    expect(service.searchedPhrase()).toBe('archive');
    expect(service.currentPage()).toBe(3);
    expect(service.itemsPerPage()).toBe(10);
    expect(service.sortOption()).toEqual({ column: 'size', direction: 'asc' });
    expect(service.sharedFilesResource.isLoading()).toBe(true);
    httpTesting.expectNone(`${fileUrl}/GetFilePath/17`);

    reloadRequest.flush(
      createResponse([
        createSharedFile(3, 'new-large.txt', { size: 30 }),
        createSharedFile(4, 'new-small.txt', { size: 10 }),
      ]),
    );
    await stabilize();

    expect(service.sharedFilesResource.status()).toBe('resolved');
    expect(service.sharedFiles().map((file) => file.fileName)).toEqual([
      'new-small.txt',
      'new-large.txt',
    ]);
    expect(
      service.sharedFilesResource.value()?.items.map((file) => file.fileName),
    ).toEqual(['new-large.txt', 'new-small.txt']);
  });

  it('cancels a pending user request when navigation changes its parameters', async () => {
    setup('/disc/home?search=old');
    TestBed.tick();

    const supersededRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    expect(service.fileResource.isLoading()).toBe(true);

    navigateTo('/disc/home/folder/17?search=latest');
    expect(supersededRequest.cancelled).toBe(true);

    const activeRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    const breadcrumbRequest = httpTesting.expectOne(
      `${fileUrl}/GetFilePath/17`,
    );
    const query = new URL(
      activeRequest.request.urlWithParams,
      'http://localhost',
    ).searchParams;
    expect(query.get('ParentId')).toBe('17');
    expect(query.get('SearchedPhrase')).toBe('latest');
    expect(service.fileResource.isLoading()).toBe(true);

    breadcrumbRequest.flush([]);
    activeRequest.flush(createResponse([createAppFile(1, 'latest.txt')]));
    await stabilize();

    expect(service.fileResource.status()).toBe('resolved');
    expect(service.fileResource.isLoading()).toBe(false);
    expect(service.fileResource.error()).toBeUndefined();
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'latest.txt',
    ]);
  });

  it('cancels superseded page and page-size requests and resolves the latest page', async () => {
    setup('/disc/home');
    TestBed.tick();

    const initialRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    service.currentPage.set(2);
    TestBed.tick();
    const pageRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    expect(initialRequest.cancelled).toBe(true);

    service.itemsPerPage.set(20);
    TestBed.tick();
    const activeRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    expect(pageRequest.cancelled).toBe(true);

    const query = new URL(
      activeRequest.request.urlWithParams,
      'http://localhost',
    ).searchParams;
    expect(query.get('PageNumber')).toBe('2');
    expect(query.get('PageSize')).toBe('20');
    expect(service.fileResource.isLoading()).toBe(true);

    activeRequest.flush(createResponse([createAppFile(2, 'page-two.txt')]));
    await stabilize();

    expect(service.fileResource.status()).toBe('resolved');
    expect(service.fileResource.error()).toBeUndefined();
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'page-two.txt',
    ]);
  });

  it('adds user files once, updates matching entries, and removes only selected IDs', async () => {
    setup('/disc/home');
    await loadUserFiles([]);
    expect(service.userFiles()).toEqual([]);

    service.addUserFileIfNotExists(
      createAppFile(1, 'zeta-folder', { isDirectory: true }),
    );
    expect(service.userFiles().map((file) => file.id)).toEqual([1]);
    expect(service.userFiles()[0].isDirectory).toBe(true);

    service.addUserFileIfNotExists(createAppFile(1, 'duplicate.txt'));
    expect(service.userFiles().find((file) => file.id === 1)).toMatchObject({
      fileName: 'zeta-folder',
      isDirectory: true,
    });
    service.addUserFileIfNotExists(createAppFile(2, 'alpha.txt'));
    service.addUserFileIfNotExists(createAppFile(3, 'beta.txt'));
    expect(service.userFiles().map((file) => file.id)).toEqual([2, 3, 1]);

    service.updateUserFile(1, { fileName: 'gamma.txt', isFavourite: true });
    service.updateUserFile(99, { fileName: 'missing.txt' });
    expect(service.userFiles().map((file) => file.fileName)).toEqual([
      'alpha.txt',
      'beta.txt',
      'gamma.txt',
    ]);
    expect(service.userFiles().find((file) => file.id === 1)?.isFavourite).toBe(
      true,
    );

    service.removeUserFiles(new Set([2, 99]));
    expect(service.userFiles().map((file) => file.id)).toEqual([3, 1]);
    expect(service.userFiles().find((file) => file.id === 3)?.fileName).toBe(
      'beta.txt',
    );
  });

  it('adds shared files once, updates matching entries, and removes only selected IDs', async () => {
    setup('/disc/shared-with-me');
    await loadSharedFiles([]);
    expect(service.sharedFiles()).toEqual([]);

    service.addSharedFileIfNotExists(createSharedFile(10, 'zeta.txt'));
    service.addSharedFileIfNotExists(createSharedFile(10, 'duplicate.txt'));
    expect(service.sharedFiles().find((file) => file.id === 10)?.fileName).toBe(
      'zeta.txt',
    );
    service.addSharedFileIfNotExists(createSharedFile(11, 'alpha.txt'));
    service.addSharedFileIfNotExists(createSharedFile(12, 'beta.txt'));
    expect(service.sharedFiles().map((file) => file.id)).toEqual([11, 12, 10]);

    service.updateSharedFile(10, {
      fileName: 'gamma.txt',
      accessMode: ShareAccessMode.ReadWrite,
    });
    service.updateSharedFile(99, { fileName: 'missing.txt' });
    expect(service.sharedFiles().map((file) => file.fileName)).toEqual([
      'alpha.txt',
      'beta.txt',
      'gamma.txt',
    ]);
    expect(
      service.sharedFiles().find((file) => file.id === 10)?.accessMode,
    ).toBe(ShareAccessMode.ReadWrite);

    service.removeSharedFiles(new Set([11, 99]));
    expect(service.sharedFiles().map((file) => file.id)).toEqual([12, 10]);
    expect(service.sharedFiles().find((file) => file.id === 12)?.fileName).toBe(
      'beta.txt',
    );
  });

  it('updates user upload progress and completion without adding missing files', async () => {
    setup('/disc/home');
    await loadUserFiles([
      createAppFile(1, 'upload.bin', {
        fileStatus: FileStatus.Incomplete,
        progressStatus: ProgressStatus.Stopped,
      }),
      createAppFile(2, 'other.bin'),
    ]);

    service.updateFileUploadProgress({
      fileId: 1,
      progress: 45,
      status: UploadStatus.InProgress,
    });
    expect(service.userFiles().find((file) => file.id === 1)).toMatchObject({
      uploadProgress: 45,
      progressStatus: ProgressStatus.Started,
    });

    service.updateFileUploadProgress({
      fileId: 1,
      progress: 60,
      status: UploadStatus.Stopping,
    });
    expect(service.userFiles().find((file) => file.id === 1)).toMatchObject({
      uploadProgress: 60,
      progressStatus: ProgressStatus.Stopping,
    });

    service.updateFileUploadProgress({
      fileId: 99,
      progress: 100,
      status: UploadStatus.InProgress,
    });
    service.updateFileUploadProgress({
      fileId: null,
      progress: 100,
      status: UploadStatus.InProgress,
    });
    expect(service.userFiles()).toHaveLength(2);
    expect(service.userFiles().find((file) => file.id === 1)).toMatchObject({
      uploadProgress: 60,
      progressStatus: ProgressStatus.Stopping,
      fileStatus: FileStatus.Incomplete,
    });
    expect(
      service.userFiles().find((file) => file.id === 2)?.uploadProgress,
    ).toBe(null);

    service.completeUploadFile(1);
    service.completeUploadFile(99);
    expect(service.userFiles().find((file) => file.id === 1)).toMatchObject({
      uploadProgress: 60,
      progressStatus: ProgressStatus.Stopping,
      fileStatus: FileStatus.Completed,
    });
    expect(service.userFiles()).toHaveLength(2);

    service.updateFileUploadProgress({
      fileId: 1,
      progress: null,
      status: UploadStatus.Stopped,
    });
    expect(service.userFiles().find((file) => file.id === 1)).toMatchObject({
      uploadProgress: null,
      progressStatus: ProgressStatus.Stopped,
      fileStatus: FileStatus.Completed,
    });
  });

  it('updates upload progress and completion in the shared list when in shared mode', async () => {
    setup('/disc/shared-with-me');
    await loadSharedFiles([
      createSharedFile(1, 'shared-upload.bin', {
        fileStatus: FileStatus.Incomplete,
      }),
      createSharedFile(2, 'other-shared.bin'),
    ]);

    service.updateFileUploadProgress({
      fileId: 1,
      progress: 70,
      status: UploadStatus.InProgress,
    });
    service.completeUploadFile(1);

    expect(service.sharedFiles().find((file) => file.id === 1)).toMatchObject({
      uploadProgress: 70,
      progressStatus: ProgressStatus.Started,
      fileStatus: FileStatus.Completed,
    });
    expect(
      service.sharedFiles().find((file) => file.id === 2)?.uploadProgress,
    ).toBe(null);
    expect(service.userFiles()).toEqual([]);
  });

  it('polls for active third-party uploads and applies matching progress and completion results', async () => {
    vi.useFakeTimers();
    setup('/disc/home/folder/42', 1);
    TestBed.tick();

    const filesRequest = httpTesting.expectOne((req) =>
      req.url.startsWith(`${fileUrl}/GetAll?`),
    );
    const breadcrumbsRequest = httpTesting.expectOne(
      `${fileUrl}/GetFilePath/42`,
    );
    filesRequest.flush(
      createResponse([
        createAppFile(1, 'active-upload.bin', {
          createdBy: 2,
          fileStatus: FileStatus.Incomplete,
          uploadProgress: 12,
          progressStatus: ProgressStatus.Started,
        }),
        createAppFile(2, 'completed-upload.bin', {
          createdBy: 2,
          fileStatus: FileStatus.Incomplete,
          uploadProgress: 80,
          progressStatus: ProgressStatus.Stopping,
        }),
        createAppFile(3, 'unrelated.txt'),
      ]),
    );
    breadcrumbsRequest.flush([]);
    await flushHttpResourceEffects();

    httpTesting.expectNone(activeUploadsUrl);
    await advancePollingInterval();

    const activeUploadsRequest = httpTesting.expectOne(
      `${activeUploadsUrl}?directoryId=42`,
    );
    activeUploadsRequest.flush([
      {
        fileId: 1,
        persistenceMap: new Uint8Array(),
        uploadProgress: 45,
        status: FileStatus.Incomplete,
      },
      {
        fileId: 2,
        persistenceMap: new Uint8Array(),
        uploadProgress: 100,
        status: FileStatus.Completed,
      },
      {
        fileId: 99,
        persistenceMap: new Uint8Array(),
        uploadProgress: 100,
        status: FileStatus.Completed,
      },
    ]);
    await flushHttpResourceEffects();

    expect(service.userFiles()).toHaveLength(3);
    expect(service.userFiles().find((file) => file.id === 1)).toMatchObject({
      fileStatus: FileStatus.Incomplete,
      uploadProgress: 45,
      progressStatus: ProgressStatus.Stopped,
    });
    expect(service.userFiles().find((file) => file.id === 2)).toMatchObject({
      fileStatus: FileStatus.Completed,
      uploadProgress: 80,
      progressStatus: ProgressStatus.Stopped,
    });
    expect(service.userFiles().find((file) => file.id === 3)).toMatchObject({
      fileStatus: FileStatus.Completed,
      uploadProgress: null,
    });
  });

  it('polls root active third-party uploads and applies returned progress', async () => {
    vi.useFakeTimers();
    setup('/disc/home', 1);
    TestBed.tick();

    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(
        createResponse([
          createAppFile(1, 'root-active-upload.bin', {
            createdBy: 2,
            fileStatus: FileStatus.Incomplete,
            uploadProgress: 15,
            progressStatus: ProgressStatus.Started,
          }),
        ]),
      );
    await flushHttpResourceEffects();

    await advancePollingInterval();

    const activeUploadsRequest = httpTesting.expectOne(activeUploadsUrl);
    expect(activeUploadsRequest.request.method).toBe('GET');
    expect(activeUploadsRequest.request.urlWithParams).toBe(activeUploadsUrl);
    activeUploadsRequest.flush([
      {
        fileId: 1,
        persistenceMap: new Uint8Array(),
        uploadProgress: 65,
        status: FileStatus.Incomplete,
      },
    ]);
    await flushHttpResourceEffects();

    expect(service.userFiles()).toMatchObject([
      {
        id: 1,
        fileStatus: FileStatus.Incomplete,
        uploadProgress: 65,
        progressStatus: ProgressStatus.Stopped,
      },
    ]);
  });

  it('keeps uploads unreported by an empty or later response unchanged', async () => {
    vi.useFakeTimers();
    setup('/disc/home', 1);
    TestBed.tick();
    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(
        createResponse([
          createAppFile(1, 'still-uploading.bin', {
            createdBy: 2,
            fileStatus: FileStatus.Incomplete,
            uploadProgress: 30,
            progressStatus: ProgressStatus.Stopped,
          }),
          createAppFile(2, 'unrelated.txt'),
        ]),
      );
    await flushHttpResourceEffects();

    await advancePollingInterval();
    httpTesting.expectOne(activeUploadsUrl).flush([]);
    await flushHttpResourceEffects();

    expect(service.userFiles().find((file) => file.id === 1)).toMatchObject({
      fileStatus: FileStatus.Incomplete,
      uploadProgress: 30,
      progressStatus: ProgressStatus.Stopped,
    });
    expect(service.userFiles().find((file) => file.id === 2)?.fileName).toBe(
      'unrelated.txt',
    );

    await advancePollingInterval();
    httpTesting
      .expectOne(activeUploadsUrl)
      .flush([
        {
          fileId: 99,
          persistenceMap: new Uint8Array(),
          uploadProgress: 100,
          status: FileStatus.Completed,
        },
      ]);
    await flushHttpResourceEffects();

    expect(service.userFiles()).toHaveLength(2);
    expect(service.userFiles().find((file) => file.id === 1)).toMatchObject({
      fileStatus: FileStatus.Incomplete,
      uploadProgress: 30,
      progressStatus: ProgressStatus.Stopped,
    });
  });

  it('continues polling after an active-upload API error without changing existing files', async () => {
    vi.useFakeTimers();
    setup('/disc/home', 1);
    TestBed.tick();
    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(
        createResponse([
          createAppFile(1, 'active-upload.bin', {
            createdBy: 2,
            fileStatus: FileStatus.Incomplete,
            uploadProgress: 20,
            progressStatus: ProgressStatus.Started,
          }),
        ]),
      );
    await flushHttpResourceEffects();

    await advancePollingInterval();
    httpTesting
      .expectOne(activeUploadsUrl)
      .flush('Upload polling failed', {
        status: 500,
        statusText: 'Server Error',
      });
    await flushHttpResourceEffects();

    expect(service.userFiles()).toMatchObject([
      {
        id: 1,
        fileStatus: FileStatus.Incomplete,
        uploadProgress: 20,
        progressStatus: ProgressStatus.Stopped,
      },
    ]);

    await advancePollingInterval();
    const nextPoll = httpTesting.expectOne(activeUploadsUrl);
    nextPoll.flush([]);
    await flushHttpResourceEffects();
    expect(service.userFiles()).toHaveLength(1);
  });

  it('does not request active uploads when no incomplete third-party upload is present', async () => {
    vi.useFakeTimers();
    setup('/disc/home', 1);
    TestBed.tick();
    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(
        createResponse([
          createAppFile(1, 'own-upload.bin', {
            createdBy: 1,
            fileStatus: FileStatus.Incomplete,
          }),
          createAppFile(2, 'completed.txt'),
        ]),
      );
    await flushHttpResourceEffects();

    await advancePollingInterval();

    httpTesting.expectNone(activeUploadsUrl);
    expect(service.userFiles()).toHaveLength(2);
  });

  it('stops active-upload polling after the service injection context is destroyed', async () => {
    vi.useFakeTimers();
    setup('/disc/home', 1, false);
    const serviceInjector = createEnvironmentInjector(
      [FileViewService],
      TestBed.inject(EnvironmentInjector),
    );
    service = serviceInjector.get(FileViewService);
    TestBed.tick();
    httpTesting
      .expectOne((req) => req.url.startsWith(`${fileUrl}/GetAll?`))
      .flush(
        createResponse([
          createAppFile(1, 'active-upload.bin', {
            createdBy: 2,
            fileStatus: FileStatus.Incomplete,
          }),
        ]),
      );
    await flushHttpResourceEffects();

    await advancePollingInterval();
    httpTesting.expectOne(activeUploadsUrl).flush([]);
    await flushHttpResourceEffects();

    serviceInjector.destroy();
    await vi.advanceTimersByTimeAsync(6000);

    httpTesting.expectNone(activeUploadsUrl);
  });

  it('sorts incomplete third-party uploads ahead of other user files', async () => {
    setup('/disc/home', 1);
    await loadUserFiles([
      createAppFile(1, 'alpha-own-upload.bin', {
        createdBy: 1,
        fileStatus: FileStatus.Incomplete,
      }),
      createAppFile(2, 'beta-complete.bin', {
        createdBy: 1,
        fileStatus: FileStatus.Completed,
      }),
      createAppFile(3, 'zeta-third-party-upload.bin', {
        createdBy: 2,
        fileStatus: FileStatus.Incomplete,
      }),
    ]);

    expect(service.userFiles().map((file) => file.id)).toEqual([3, 1, 2]);
  });
});
