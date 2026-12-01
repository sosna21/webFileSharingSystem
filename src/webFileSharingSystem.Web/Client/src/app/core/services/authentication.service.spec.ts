import {
  HttpErrorResponse,
  provideHttpClient,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { User } from '../models/user.model';
import { AuthenticationService } from './authentication.service';
import { JwtTokenService } from './jwt-token.service';
import { LocalStorageManagementService } from './local-storage-management.service';
import { environment } from '../../../environments/environment';

interface LoginResponse {
  user: Omit<PersistedLoginUser, 'token' | 'roles'>;
  tokens: {
    token: string;
    refreshToken: string;
  };
}

interface RefreshResponse {
  token: string;
  refreshToken: string;
}

interface RegistrationResponse {
  userId: number;
}

interface PersistedLoginUser extends User {
  usedSpace: number;
  quota: number;
}

function createAccessToken(expiration: string, role = 'User'): string {
  return `header.${btoa(
    JSON.stringify({
      nameid: '42',
      role,
      exp: expiration,
    }),
  )}.signature`;
}

function createExpiredUser(): User {
  return {
    id: 42,
    userName: 'ada',
    emailAddress: 'ada@example.test',
    token: createAccessToken('1'),
    roles: ['User'],
    photoUrl: null,
    photoMimeType: null,
    photoSize: null,
    photoUpdatedAt: null,
  };
}

describe('AuthenticationService', () => {
  let service: AuthenticationService;
  let jwtTokenService: JwtTokenService;
  let localStorageManager: LocalStorageManagementService;
  let httpTesting: HttpTestingController;

  const routerDouble = {
    navigate: vi.fn<Router['navigate']>(() => Promise.resolve(true)),
  } satisfies Pick<Router, 'navigate'>;

  beforeEach(() => {
    localStorage.clear();
    routerDouble.navigate.mockClear();

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        AuthenticationService,
        JwtTokenService,
        LocalStorageManagementService,
        { provide: Router, useValue: routerDouble },
      ],
    });

    jwtTokenService = TestBed.inject(JwtTokenService);
    localStorageManager = TestBed.inject(LocalStorageManagementService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  const initializeService = (persistedUser?: User) => {
    if (persistedUser) {
      localStorageManager.saveUser(persistedUser);
    }

    service = TestBed.inject(AuthenticationService);
  };

  afterEach(() => {
    httpTesting.verify();
    localStorage.clear();
  });

  it('initializes authentication state and JWT claims from the persisted user', () => {
    const user: User = {
      ...createExpiredUser(),
      token: createAccessToken('4102444800'),
    };
    const setToken = vi.spyOn(jwtTokenService, 'setToken');

    initializeService(user);

    expect(service.currentUser()).toEqual(user);
    expect(service.isAuthenticated()).toBe(true);
    expect(setToken).toHaveBeenCalledExactlyOnceWith(user.token);
    expect(jwtTokenService.isTokenExpired()).toBe(false);
  });

  it('starts unauthenticated without initializing a JWT token when no user is stored', () => {
    const setToken = vi.spyOn(jwtTokenService, 'setToken');

    initializeService();

    expect(service.currentUser()).toBeNull();
    expect(service.isAuthenticated()).toBe(false);
    expect(setToken).not.toHaveBeenCalled();
    expect(jwtTokenService.isTokenExpired()).toBe(false);
  });

  it('updates and persists the current user photo without mutating the original user', () => {
    const originalUser: User = {
      ...createExpiredUser(),
      photoUrl: 'https://photos.example.test/old.png',
      photoMimeType: 'image/png',
      photoSize: 128,
      photoUpdatedAt: '2026-01-01T00:00:00Z',
    };
    const originalUserSnapshot = { ...originalUser };
    initializeService(originalUser);
    const originalCurrentUser = service.currentUser();
    const photoUrl = 'https://photos.example.test/new.png';
    const expectedUser: User = {
      ...originalUser,
      photoUrl,
    };

    service.updateCurrentUserPhoto(photoUrl);

    expect(service.currentUser()).toEqual(expectedUser);
    expect(service.currentUser()).not.toBe(originalCurrentUser);
    expect(localStorageManager.getUser()).toEqual(expectedUser);
    expect(originalUser).toEqual(originalUserSnapshot);
    expect(originalCurrentUser).toEqual(originalUserSnapshot);
  });

  it('clears and persists a null photo URL for the current user', () => {
    const user: User = {
      ...createExpiredUser(),
      photoUrl: 'https://photos.example.test/current.png',
    };
    initializeService(user);
    const expectedUser: User = {
      ...user,
      photoUrl: null,
    };

    service.updateCurrentUserPhoto(null);

    expect(service.currentUser()).toEqual(expectedUser);
    expect(localStorageManager.getUser()).toEqual(expectedUser);
  });

  it('does not persist a photo update when there is no current user', () => {
    initializeService();
    const saveUser = vi.spyOn(localStorageManager, 'saveUser');

    service.updateCurrentUserPhoto('https://photos.example.test/new.png');

    expect(service.currentUser()).toBeNull();
    expect(service.isAuthenticated()).toBe(false);
    expect(localStorageManager.getUser()).toBeNull();
    expect(saveUser).not.toHaveBeenCalled();
  });

  it('authenticates and persists the user after a successful password login', () => {
    initializeService();
    const accessToken = createAccessToken('4102444800');
    const response: LoginResponse = {
      user: {
        id: 42,
        userName: 'ada',
        emailAddress: 'ada@example.test',
        usedSpace: 120,
        quota: 1000,
        photoUrl: null,
        photoMimeType: null,
        photoSize: null,
        photoUpdatedAt: null,
      },
      tokens: {
        token: accessToken,
        refreshToken: 'refresh-token',
      },
    };
    const expectedUser: PersistedLoginUser = {
      ...response.user,
      token: accessToken,
      roles: ['User'],
    };
    const setTokenAndUpdateUserInfo = vi.spyOn(
      jwtTokenService,
      'setTokenAndUpdateUserInfo',
    );

    let returnedUser: User | undefined;
    service.login('ada', 'correct-password').subscribe((user) => {
      returnedUser = user;
    });

    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/Login`,
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      username: 'ada',
      password: 'correct-password',
    });
    expect(request.request.withCredentials).toBe(true);

    request.flush(response);

    expect(returnedUser).toEqual(expectedUser);
    expect(service.currentUser()).toEqual(expectedUser);
    expect(service.isAuthenticated()).toBe(true);
    expect(setTokenAndUpdateUserInfo).toHaveBeenCalledExactlyOnceWith(
      expectedUser,
    );
    expect(localStorageManager.getUser()).toEqual(expectedUser);
  });

  it('propagates a login HTTP failure without setting or persisting a user', () => {
    initializeService();
    const setTokenAndUpdateUserInfo = vi.spyOn(
      jwtTokenService,
      'setTokenAndUpdateUserInfo',
    );
    const setToken = vi.spyOn(jwtTokenService, 'setToken');
    const loginError = vi.fn<(error: unknown) => void>();

    service.login('ada', 'wrong-password').subscribe({
      error: loginError,
    });

    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/Login`,
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.withCredentials).toBe(true);
    request.flush(
      { message: 'Invalid username or password' },
      { status: 400, statusText: 'Bad Request' },
    );

    expect(loginError).toHaveBeenCalledExactlyOnceWith(
      expect.any(HttpErrorResponse),
    );
    const [error] = loginError.mock.calls[0];
    expect(error).toBeInstanceOf(HttpErrorResponse);
    expect(error).toMatchObject({
      status: 400,
      statusText: 'Bad Request',
      error: { message: 'Invalid username or password' },
    });
    expect(service.currentUser()).toBeNull();
    expect(service.isAuthenticated()).toBe(false);
    expect(localStorageManager.getUser()).toBeNull();
    expect(setTokenAndUpdateUserInfo).not.toHaveBeenCalled();
    expect(setToken).not.toHaveBeenCalled();
  });

  it('registers with the supplied details without changing authentication state', () => {
    const user = createExpiredUser();
    initializeService(user);
    const registerRequest = {
      username: 'grace',
      password: 'secure-password',
      email: 'grace@example.test',
    };
    const response: RegistrationResponse = { userId: 84 };
    let returnedResponse: RegistrationResponse | undefined;

    service.register(registerRequest).subscribe((result) => {
      returnedResponse = result;
    });

    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/Register`,
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(registerRequest);
    expect(request.request.withCredentials).toBe(false);
    request.flush(response);

    expect(returnedResponse).toEqual(response);
    expect(service.currentUser()).toEqual(user);
    expect(service.isAuthenticated()).toBe(true);
    expect(localStorageManager.getUser()).toEqual(user);
    expect(jwtTokenService.isTokenExpired()).toBe(true);
  });

  it('sends an empty registration email as null and mutates the request object', () => {
    initializeService();
    const registerRequest = {
      username: 'grace',
      password: 'secure-password',
      email: '',
    };

    service.register(registerRequest).subscribe();

    expect(registerRequest.email).toBeNull();
    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/Register`,
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      username: 'grace',
      password: 'secure-password',
      email: null,
    });
    expect(request.request.withCredentials).toBe(false);
    request.flush({ userId: 85 } satisfies RegistrationResponse);
  });

  it('propagates a registration HTTP failure without changing authentication state', () => {
    const user = createExpiredUser();
    initializeService(user);
    const registrationError = vi.fn<(error: unknown) => void>();

    service
      .register({
        username: 'grace',
        password: 'secure-password',
        email: null,
      })
      .subscribe({ error: registrationError });

    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/Register`,
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      username: 'grace',
      password: 'secure-password',
      email: null,
    });
    expect(request.request.withCredentials).toBe(false);
    request.flush(
      { message: 'Registration failed' },
      { status: 400, statusText: 'Bad Request' },
    );

    expect(registrationError).toHaveBeenCalledExactlyOnceWith(
      expect.any(HttpErrorResponse),
    );
    const [error] = registrationError.mock.calls[0];
    expect(error).toBeInstanceOf(HttpErrorResponse);
    expect(error).toMatchObject({
      status: 400,
      statusText: 'Bad Request',
      error: { message: 'Registration failed' },
    });
    expect(service.currentUser()).toEqual(user);
    expect(service.isAuthenticated()).toBe(true);
    expect(localStorageManager.getUser()).toEqual(user);
    expect(jwtTokenService.isTokenExpired()).toBe(true);
  });

  it('authenticates and persists the user after a successful Google login', () => {
    initializeService();
    const credential = 'representative-google-credential';
    const accessToken = createAccessToken(
      '4102444800',
      'GoogleAuthenticated',
    );
    const response: LoginResponse = {
      user: {
        id: 42,
        userName: 'ada',
        emailAddress: 'ada@example.test',
        usedSpace: 120,
        quota: 1000,
        photoUrl: null,
        photoMimeType: null,
        photoSize: null,
        photoUpdatedAt: null,
      },
      tokens: {
        token: accessToken,
        refreshToken: 'google-refresh-token',
      },
    };
    const expectedUser: PersistedLoginUser = {
      ...response.user,
      token: accessToken,
      roles: ['GoogleAuthenticated'],
    };
    const setTokenAndUpdateUserInfo = vi.spyOn(
      jwtTokenService,
      'setTokenAndUpdateUserInfo',
    );
    let returnedUser: User | undefined;

    service.loginWithGoogle(credential).subscribe((user) => {
      returnedUser = user;
    });

    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/LoginWithGoogle`,
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBe(JSON.stringify(credential));
    expect(request.request.headers.get('Content-Type')).toBe(
      'application/json',
    );
    expect(request.request.withCredentials).toBe(true);
    request.flush(response);

    expect(returnedUser).toEqual(expectedUser);
    expect(service.currentUser()).toEqual(expectedUser);
    expect(service.isAuthenticated()).toBe(true);
    expect(setTokenAndUpdateUserInfo).toHaveBeenCalledExactlyOnceWith(
      expectedUser,
    );
    expect(jwtTokenService.isTokenExpired()).toBe(false);
    expect(localStorageManager.getUser()).toEqual(expectedUser);
  });

  it('propagates a Google login HTTP failure without setting or persisting a user', () => {
    initializeService();
    const setTokenAndUpdateUserInfo = vi.spyOn(
      jwtTokenService,
      'setTokenAndUpdateUserInfo',
    );
    const setToken = vi.spyOn(jwtTokenService, 'setToken');
    const loginError = vi.fn<(error: unknown) => void>();

    service
      .loginWithGoogle('invalid-google-credential')
      .subscribe({ error: loginError });

    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/LoginWithGoogle`,
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBe(
      JSON.stringify('invalid-google-credential'),
    );
    expect(request.request.headers.get('Content-Type')).toBe(
      'application/json',
    );
    expect(request.request.withCredentials).toBe(true);
    request.flush(
      { message: 'Google login failed' },
      { status: 401, statusText: 'Unauthorized' },
    );

    expect(loginError).toHaveBeenCalledExactlyOnceWith(
      expect.any(HttpErrorResponse),
    );
    const [error] = loginError.mock.calls[0];
    expect(error).toBeInstanceOf(HttpErrorResponse);
    expect(error).toMatchObject({
      status: 401,
      statusText: 'Unauthorized',
      error: { message: 'Google login failed' },
    });
    expect(service.currentUser()).toBeNull();
    expect(service.isAuthenticated()).toBe(false);
    expect(localStorageManager.getUser()).toBeNull();
    expect(setTokenAndUpdateUserInfo).not.toHaveBeenCalled();
    expect(setToken).not.toHaveBeenCalled();
  });

  it('updates and persists the current user after a successful token refresh', () => {
    const user = createExpiredUser();
    initializeService(user);
    const refreshedToken = createAccessToken('4102444800', 'Administrator');
    const response: RefreshResponse = {
      token: refreshedToken,
      refreshToken: 'rotated-refresh-token',
    };
    const expectedUser: User = {
      ...user,
      token: refreshedToken,
      roles: ['Administrator'],
    };

    expect(service.currentUser()).toEqual(user);
    expect(jwtTokenService.isTokenExpired()).toBe(true);

    let returnedToken: string | undefined;
    service.refreshToken().subscribe((token) => {
      returnedToken = token;
    });

    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/Refresh`,
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ token: user.token });
    expect(request.request.withCredentials).toBe(true);
    request.flush(response);

    expect(returnedToken).toBe(refreshedToken);
    expect(service.currentUser()).toEqual(expectedUser);
    expect(service.isAuthenticated()).toBe(true);
    expect(localStorageManager.getUser()).toEqual(expectedUser);
    expect(jwtTokenService.isTokenExpired()).toBe(false);
  });

  it('clears persisted and JWT state after a successful logout', () => {
    const user = createExpiredUser();
    initializeService(user);

    expect(service.currentUser()).toEqual(user);
    expect(jwtTokenService.isTokenExpired()).toBe(true);

    service.logout().subscribe();

    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/Revoke`,
    );
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({});
    expect(request.request.withCredentials).toBe(true);
    request.flush(null);

    expect(service.currentUser()).toBeNull();
    expect(service.isAuthenticated()).toBe(false);
    expect(localStorageManager.getUser()).toBeNull();
    expect(jwtTokenService.isTokenExpired()).toBe(false);
  });

  it('clears persisted and JWT state when logout fails', () => {
    const user = createExpiredUser();
    initializeService(user);
    const logoutError = vi.fn<(error: unknown) => void>();

    expect(jwtTokenService.isTokenExpired()).toBe(true);

    service.logout().subscribe({ error: logoutError });

    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/Revoke`,
    );
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({});
    expect(request.request.withCredentials).toBe(true);
    request.flush(
      { message: 'Revoke failed' },
      { status: 503, statusText: 'Service Unavailable' },
    );

    expect(logoutError).toHaveBeenCalledExactlyOnceWith(
      expect.any(HttpErrorResponse),
    );
    const [error] = logoutError.mock.calls[0];
    expect(error).toBeInstanceOf(HttpErrorResponse);
    expect(error).toMatchObject({
      status: 503,
      statusText: 'Service Unavailable',
      error: { message: 'Revoke failed' },
    });
    expect(service.currentUser()).toBeNull();
    expect(service.isAuthenticated()).toBe(false);
    expect(localStorageManager.getUser()).toBeNull();
    expect(jwtTokenService.isTokenExpired()).toBe(false);
  });

  it('clears persisted and JWT state when logout is unsubscribed', () => {
    const user = createExpiredUser();
    initializeService(user);

    expect(jwtTokenService.isTokenExpired()).toBe(true);

    const subscription = service.logout().subscribe();
    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/Revoke`,
    );
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({});
    expect(request.request.withCredentials).toBe(true);

    subscription.unsubscribe();

    expect(request.cancelled).toBe(true);
    expect(service.currentUser()).toBeNull();
    expect(service.isAuthenticated()).toBe(false);
    expect(localStorageManager.getUser()).toBeNull();
    expect(jwtTokenService.isTokenExpired()).toBe(false);
  });

  it('clears persisted and JWT state and navigates after refresh fails', () => {
    const user = createExpiredUser();
    initializeService(user);
    const refreshError = vi.fn<(error: unknown) => void>();

    expect(jwtTokenService.isTokenExpired()).toBe(true);

    service.refreshToken().subscribe({ error: refreshError });

    const request = httpTesting.expectOne(
      `${environment.apiUrl}/Auth/Refresh`,
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ token: user.token });
    expect(request.request.withCredentials).toBe(true);
    request.flush(
      { message: 'Refresh failed' },
      { status: 401, statusText: 'Unauthorized' },
    );

    expect(refreshError).toHaveBeenCalledExactlyOnceWith(
      expect.any(HttpErrorResponse),
    );
    const [error] = refreshError.mock.calls[0];
    expect(error).toBeInstanceOf(HttpErrorResponse);
    expect(error).toMatchObject({
      status: 401,
      statusText: 'Unauthorized',
      error: { message: 'Refresh failed' },
    });
    expect(service.currentUser()).toBeNull();
    expect(service.isAuthenticated()).toBe(false);
    expect(localStorageManager.getUser()).toBeNull();
    expect(jwtTokenService.isTokenExpired()).toBe(false);
    expect(routerDouble.navigate).toHaveBeenCalledExactlyOnceWith(['/login']);
  });
});
