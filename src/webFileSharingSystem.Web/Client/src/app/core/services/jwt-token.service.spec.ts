import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { User } from '../models/user.model';
import { JwtTokenService } from './jwt-token.service';

function createToken(payload: Record<string, unknown>): string {
  return `header.${btoa(JSON.stringify(payload))}.signature`;
}

function createUser(token: string): User {
  return {
    id: 42,
    userName: 'Ada',
    emailAddress: 'ada@example.test',
    token,
    roles: ['ExistingRole'],
    photoUrl: 'https://photos.example.test/ada.png',
    photoMimeType: 'image/png',
    photoSize: 128,
    photoUpdatedAt: '2026-01-01T00:00:00Z',
  };
}

describe('JwtTokenService', () => {
  let service: JwtTokenService;
  const now = new Date('2026-01-01T00:00:00.000Z');
  const nowSeconds = now.getTime() / 1000;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    TestBed.configureTestingModule({});
    service = TestBed.inject(JwtTokenService);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('updates a user from a matching token with a single string role', () => {
    const token = createToken({
      nameid: '42',
      role: 'User',
      exp: nowSeconds + 3600,
    });
    const user = createUser(token);

    service.setTokenAndUpdateUserInfo(user);

    expect(user).toEqual({
      id: 42,
      userName: 'Ada',
      emailAddress: 'ada@example.test',
      token,
      roles: ['User'],
      photoUrl: 'https://photos.example.test/ada.png',
      photoMimeType: 'image/png',
      photoSize: 128,
      photoUpdatedAt: '2026-01-01T00:00:00Z',
    });
  });

  it('maps multiple role claims represented as an array', () => {
    const token = createToken({
      nameid: '42',
      role: ['User', 'Administrator'],
      exp: nowSeconds + 3600,
    });
    const user = createUser('previous-token');
    service.setToken(token);

    service.updateUserInfo(user);

    expect(user.token).toBe(token);
    expect(user.roles).toEqual(['User', 'Administrator']);
    expect(user.userName).toBe('Ada');
    expect(user.emailAddress).toBe('ada@example.test');
    expect(user.photoUrl).toBe('https://photos.example.test/ada.png');
  });

  it('uses an empty roles array when the token has no role claim', () => {
    const token = createToken({
      nameid: '42',
      exp: nowSeconds + 3600,
    });
    const user = createUser(token);
    service.setToken(token);

    service.updateUserInfo(user);

    expect(user.roles).toEqual([]);
    expect(user.roles.every((role) => typeof role === 'string')).toBe(true);
  });

  it('filters non-string values from role claims', () => {
    const token = createToken({
      nameid: '42',
      role: ['User', 7, null, { name: 'Administrator' }],
      exp: nowSeconds + 3600,
    });
    const user = createUser(token);
    service.setToken(token);

    service.updateUserInfo(user);

    expect(user.roles).toEqual(['User']);
    expect(user.roles.every((role) => typeof role === 'string')).toBe(true);

    const nonStringRoleToken = createToken({
      nameid: '42',
      role: 7,
      exp: nowSeconds + 3600,
    });
    service.setToken(nonStringRoleToken);
    service.updateUserInfo(user);

    expect(user.roles).toEqual([]);
  });

  it('clears token state and leaves a user unchanged when no token is set', () => {
    service.setToken(
      createToken({ nameid: '42', exp: nowSeconds - 1 }),
    );
    expect(service.isTokenExpired()).toBe(true);

    service.clearToken();

    expect(service.isTokenExpired()).toBe(false);
    const user = createUser('unchanged-token');
    const originalUser: User = { ...user, roles: [...user.roles] };
    service.updateUserInfo(user);

    expect(user).toEqual(originalUser);
  });

  it('does not clear an existing token when setToken receives an empty string', () => {
    service.setToken(createToken({ nameid: '42', exp: nowSeconds - 1 }));

    service.setToken('');

    expect(service.isTokenExpired()).toBe(true);
  });

  it('evaluates valid expiry claims against the current time with a strict five-second threshold', () => {
    service.setToken(
      createToken({ nameid: '42', exp: nowSeconds - 1 }),
    );
    expect(service.isTokenExpired()).toBe(true);

    service.setToken(
      createToken({ nameid: '42', exp: nowSeconds + 4 }),
    );
    expect(service.isTokenExpired()).toBe(true);

    service.setToken(
      createToken({ nameid: '42', exp: nowSeconds + 5 }),
    );
    expect(service.isTokenExpired()).toBe(false);

    service.setToken(
      createToken({ nameid: '42', exp: nowSeconds + 6 }),
    );
    expect(service.isTokenExpired()).toBe(false);

    service.setToken(
      createToken({ nameid: '42', exp: nowSeconds + 10 }),
    );
    expect(service.isTokenExpired()).toBe(false);
    vi.setSystemTime(new Date(now.getTime() + 6000));
    expect(service.isTokenExpired()).toBe(true);
  });

  it('treats malformed tokens and missing or non-numeric expiry as expired', () => {
    service.setToken('malformed-token');
    expect(service.isTokenExpired()).toBe(true);

    service.setToken('header.bm90LWpzb24=.signature');
    expect(service.isTokenExpired()).toBe(true);

    service.setToken(createToken({ nameid: '42' }));
    expect(service.isTokenExpired()).toBe(true);

    service.setToken(createToken({ nameid: '42', exp: 'not-a-number' }));
    expect(service.isTokenExpired()).toBe(true);
  });

  it('restores token state and leaves users unchanged when token validation fails', () => {
    service.setToken(
      createToken({
        nameid: '42',
        role: 'ExistingRole',
        exp: nowSeconds + 3600,
      }),
    );

    const malformedUser = createUser('malformed-token');
    const originalMalformedUser: User = {
      ...malformedUser,
      roles: [...malformedUser.roles],
    };
    expect(() => service.setTokenAndUpdateUserInfo(malformedUser)).toThrow(
      'Token is invalid',
    );
    expect(malformedUser).toEqual(originalMalformedUser);
    expect(service.isTokenExpired()).toBe(false);

    const mismatchedToken = createToken({
      nameid: '7',
      role: 'RejectedRole',
      exp: nowSeconds - 1,
    });
    const mismatchedUser = createUser(mismatchedToken);
    const originalMismatchedUser: User = {
      ...mismatchedUser,
      roles: [...mismatchedUser.roles],
    };

    expect(() => service.setTokenAndUpdateUserInfo(mismatchedUser)).toThrow(
      'Token is invalid',
    );
    expect(mismatchedUser).toEqual(originalMismatchedUser);
    expect(service.isTokenExpired()).toBe(false);
  });
});
