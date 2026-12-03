import { ElementRef, signal, WritableSignal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseFile, FileStatus } from '../models/base-file.model';
import { GridSelectionService } from './grid-selection.service';
import { SelectionService } from './selection.service';

describe('GridSelectionService', () => {
  let service: GridSelectionService<BaseFile>;
  let selection: SelectionService<BaseFile>;
  let container: HTMLDivElement;
  const files = signal<BaseFile[]>(
    Array.from({ length: 6 }, (_, index) => ({
      id: index + 1,
      parentId: null,
      fileName: `file-${index + 1}`,
      mimeType: null,
      size: 0,
      isDirectory: false,
      fileStatus: FileStatus.Completed,
      progressStatus: null,
      partialFileInfo: null,
      uploadProgress: null,
      createdBy: 1,
      createdByUserName: 'user',
    })),
  );
  let scrollContainer: WritableSignal<ElementRef<HTMLElement> | undefined>;

  const setGridItemPosition = (
    element: HTMLElement,
    top: number,
    left: number,
  ) => {
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(left, top, 100, 80),
    );
  };

  const select = (id: number) => {
    selection.selectedIds.set(new Set([id]));
    selection.setKeyboardNavigationState(id, id);
  };

  const press = (
    key: string,
    options: KeyboardEventInit = {},
    target: EventTarget = container,
  ) => {
    const event = new KeyboardEvent('keydown', {
      key,
      cancelable: true,
      ...options,
    });
    Object.defineProperty(event, 'target', { value: target });
    service.onKeydown(event, files, scrollContainer);
    return event;
  };

  const selectedIds = () => [...selection.selectedIds()].sort((a, b) => a - b);

  beforeEach(() => {
    container = document.createElement('div');
    const positions = [
      { top: 0, left: 0 },
      { top: 0, left: 100 },
      { top: 0, left: 200 },
      { top: 100, left: 0 },
      { top: 100, left: 100 },
      { top: 100, left: 200 },
    ];

    positions.forEach(({ top, left }) => {
      const item = document.createElement('app-user-file-grid-card');
      setGridItemPosition(item, top, left);
      container.append(item);
    });

    scrollContainer = signal(new ElementRef(container));
    selection = new SelectionService<BaseFile>();
    selection.init(files);
    selection.setScrollContainer(scrollContainer);
    vi.spyOn(selection, 'scrollToId').mockImplementation(() => undefined);
    service = new GridSelectionService(selection);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    container.remove();
  });

  it('moves between measured grid items and wraps at row boundaries', () => {
    select(2);

    press('ArrowRight');
    expect(selectedIds()).toEqual([3]);

    press('ArrowRight');
    expect(selectedIds()).toEqual([4]);

    press('ArrowLeft');
    expect(selectedIds()).toEqual([3]);
  });

  it('moves to the nearest available column when rows have different lengths', () => {
    container.lastElementChild?.remove();
    select(3);

    press('ArrowDown');
    expect(selectedIds()).toEqual([5]);

    press('ArrowUp');
    expect(selectedIds()).toEqual([2]);
  });

  it('moves to the first and last grid items with Home and End', () => {
    select(5);

    press('Home');
    expect(selectedIds()).toEqual([1]);

    press('End');
    expect(selectedIds()).toEqual([6]);
  });

  it('extends and contracts a range while retaining its original anchor', () => {
    select(2);

    press('ArrowRight', { shiftKey: true });
    expect(selectedIds()).toEqual([2, 3]);
    expect(selection.getKeyboardAnchorId()).toBe(2);

    press('ArrowRight', { shiftKey: true });
    expect(selectedIds()).toEqual([2, 3, 4]);
    expect(selection.getKeyboardAnchorId()).toBe(2);

    press('ArrowLeft', { shiftKey: true });
    expect(selectedIds()).toEqual([2, 3]);
    expect(selection.getKeyboardAnchorId()).toBe(2);
  });

  it('ignores navigation keys originating from an input', () => {
    select(2);
    const input = document.createElement('input');

    const event = press('ArrowRight', {}, input);

    expect(selectedIds()).toEqual([2]);
    expect(selection.getKeyboardFocusId()).toBe(2);
    expect(event.defaultPrevented).toBe(false);
  });
});
