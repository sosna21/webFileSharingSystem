import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { User } from '../models/user.model';
import { LocalStorageManagementService } from './local-storage-management.service';
import { DBkeys } from './storage-keys';
import { ThemeMode, ViewMode } from './state.service';

describe('LocalStorageManagementService', () => {
  let service: LocalStorageManagementService;

  const user: User = {
    id: 42,
    userName: 'Ada',
    emailAddress: 'ada@example.test',
    token: 'access-token',
    roles: ['User'],
    photoUrl: null,
    photoMimeType: null,
    photoSize: null,
    photoUpdatedAt: null,
  };
  const theme: ThemeMode = 'dark';
  const viewMode: ViewMode = 'grid';

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [LocalStorageManagementService],
    });
    service = TestBed.inject(LocalStorageManagementService);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('round-trips the user, theme, and view mode using their declared keys', () => {
    service.saveUser(user);
    service.saveTheme(theme);
    service.saveViewMode(viewMode);

    expect(localStorage.getItem(DBkeys.CURRENT_USER)).toBe(
      JSON.stringify(user),
    );
    expect(localStorage.getItem(DBkeys.THEME)).toBe(JSON.stringify(theme));
    expect(localStorage.getItem(DBkeys.VIEW_MODE)).toBe(
      JSON.stringify(viewMode),
    );
    expect(service.getUser()).toEqual(user);
    expect(service.getTheme()).toBe(theme);
    expect(service.getViewMode()).toBe(viewMode);
  });

  it('returns null when the user, theme, and view-mode keys are missing', () => {
    expect(service.getUser()).toBeNull();
    expect(service.getTheme()).toBeNull();
    expect(service.getViewMode()).toBeNull();
  });

  it('removes only the user value when removeUser is called', () => {
    service.saveUser(user);
    service.saveTheme(theme);
    service.saveViewMode(viewMode);

    service.removeUser();

    expect(localStorage.getItem(DBkeys.CURRENT_USER)).toBeNull();
    expect(service.getUser()).toBeNull();
    expect(service.getTheme()).toBe(theme);
    expect(service.getViewMode()).toBe(viewMode);
  });

  it('removes the requested key without affecting other stored values', () => {
    service.saveUser(user);
    service.saveTheme(theme);

    service.removeFromStorage(DBkeys.THEME);

    expect(localStorage.getItem(DBkeys.THEME)).toBeNull();
    expect(service.getTheme()).toBeNull();
    expect(service.getUser()).toEqual(user);
  });

  it('clears all origin storage, including unrelated keys', () => {
    service.saveUser(user);
    service.saveTheme(theme);
    service.saveViewMode(viewMode);
    localStorage.setItem('unrelated-key', 'unrelated-value');

    service.clearAllStorage();

    expect(localStorage.getItem(DBkeys.CURRENT_USER)).toBeNull();
    expect(localStorage.getItem(DBkeys.THEME)).toBeNull();
    expect(localStorage.getItem(DBkeys.VIEW_MODE)).toBeNull();
    expect(localStorage.getItem('unrelated-key')).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('throws when the stored user contains malformed JSON', () => {
    localStorage.setItem(DBkeys.CURRENT_USER, '{');

    expect(() => service.getUser()).toThrow(SyntaxError);
  });

  it('throws when the stored theme contains malformed JSON', () => {
    localStorage.setItem(DBkeys.THEME, '{');

    expect(() => service.getTheme()).toThrow(SyntaxError);
  });

  it('throws when the stored view mode contains malformed JSON', () => {
    localStorage.setItem(DBkeys.VIEW_MODE, '{');

    expect(() => service.getViewMode()).toThrow(SyntaxError);
  });
});
