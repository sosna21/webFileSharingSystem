import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DBkeys } from './storage-keys';
import { StateService, ThemeMode, ViewMode } from './state.service';

describe('StateService', () => {
  let service: StateService;
  let prefersDark: boolean;
  let originalMatchMediaDescriptor: PropertyDescriptor | undefined;
  let originalThemeAttribute: string | null;

  beforeEach(() => {
    localStorage.clear();
    prefersDark = false;
    originalMatchMediaDescriptor = Object.getOwnPropertyDescriptor(
      window,
      'matchMedia',
    );
    originalThemeAttribute =
      document.documentElement.getAttribute('data-bs-theme');

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string): MediaQueryList => ({
        matches: prefersDark,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => true,
      }),
    });

    TestBed.configureTestingModule({
      providers: [StateService],
    });
  });

  afterEach(() => {
    localStorage.clear();

    if (originalMatchMediaDescriptor) {
      Object.defineProperty(
        window,
        'matchMedia',
        originalMatchMediaDescriptor,
      );
    } else {
      Reflect.deleteProperty(window, 'matchMedia');
    }

    if (originalThemeAttribute === null) {
      document.documentElement.removeAttribute('data-bs-theme');
    } else {
      document.documentElement.setAttribute(
        'data-bs-theme',
        originalThemeAttribute,
      );
    }
  });

  it('initializes defaults and persists the default view mode', () => {
    service = TestBed.inject(StateService);

    expect(service.selectedTheme()).toBe('auto');
    expect(service.viewMode()).toBe('list');
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe(
      'light',
    );

    TestBed.tick();

    expect(localStorage.getItem(DBkeys.VIEW_MODE)).toBe(
      JSON.stringify('list'),
    );
    expect(localStorage.getItem(DBkeys.THEME)).toBeNull();
  });

  it('restores persisted theme and view mode values', () => {
    const theme: ThemeMode = 'dark';
    const viewMode: ViewMode = 'grid';
    localStorage.setItem(DBkeys.THEME, JSON.stringify(theme));
    localStorage.setItem(DBkeys.VIEW_MODE, JSON.stringify(viewMode));

    service = TestBed.inject(StateService);

    expect(service.selectedTheme()).toBe(theme);
    expect(service.viewMode()).toBe(viewMode);
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe(
      'dark',
    );

    TestBed.tick();

    expect(localStorage.getItem(DBkeys.VIEW_MODE)).toBe(
      JSON.stringify(viewMode),
    );
  });

  it.each([
    { theme: 'light', prefersDark: false, effectiveTheme: 'light' },
    { theme: 'dark', prefersDark: false, effectiveTheme: 'dark' },
    { theme: 'auto', prefersDark: false, effectiveTheme: 'light' },
    { theme: 'auto', prefersDark: true, effectiveTheme: 'dark' },
  ] satisfies ReadonlyArray<{
    theme: ThemeMode;
    prefersDark: boolean;
    effectiveTheme: 'light' | 'dark';
  }>)(
    'applies and persists the $theme theme with $effectiveTheme appearance',
    ({ theme, prefersDark: darkPreference, effectiveTheme }) => {
      prefersDark = darkPreference;
      service = TestBed.inject(StateService);

      service.changeTheme(theme);

      expect(service.selectedTheme()).toBe(theme);
      expect(localStorage.getItem(DBkeys.THEME)).toBe(JSON.stringify(theme));
      expect(document.documentElement.getAttribute('data-bs-theme')).toBe(
        effectiveTheme,
      );
    },
  );

  it.each(['grid', 'list'] satisfies ViewMode[])(
    'persists the %s view mode after its signal updates',
    (viewMode) => {
      service = TestBed.inject(StateService);

      service.viewMode.set(viewMode);

      expect(service.viewMode()).toBe(viewMode);

      TestBed.tick();

      expect(localStorage.getItem(DBkeys.VIEW_MODE)).toBe(
        JSON.stringify(viewMode),
      );
    },
  );
});
