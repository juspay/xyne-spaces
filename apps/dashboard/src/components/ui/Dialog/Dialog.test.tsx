// @vitest-environment jsdom
import { act, createElement, createRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../Select/Select';

// The wrapper's page-level hooks pull in app config and stores; they are not what these tests cover.
vi.mock('../../../machines/stateMachine', () => ({
  useOverlayEffect: (): void => undefined,
  // ui/Select reaches the click tracker, whose auth machine sends to this actor.
  stateMachineActor: { send: (): void => undefined },
}));
vi.mock('../../../shortcuts', () => ({ useScope: () => undefined }));
// The phone sheet is replaced by a stand-in that records the props the wrapper hands it.
const drawerProps: {
  current: { onOpenChange?: (open: boolean, details?: unknown) => void } | undefined;
} = {
  current: undefined,
};
vi.mock('../Drawer', () => ({
  default: (props: { onOpenChange?: (open: boolean, details?: unknown) => void }) => {
    drawerProps.current = props;
    return null;
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const mount = async (
  props: Record<string, unknown>,
  children = createElement('button', { id: 'inside' }, 'Inside'),
): Promise<void> => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(createElement(Dialog, { open: true, ...props } as never, children));
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 30));
  });
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
});

/** A Radix popup the way the dashboard draws one: in <body>, outside the dialog, closing on the same event. */
const addRadixPopup = (closeOn: 'keydown' | 'pointerdown'): HTMLElement => {
  const popup = document.createElement('div');
  popup.setAttribute('data-radix-select-content', '');
  document.body.appendChild(popup);
  // Radix removes its popup from a capture listener on the document, ahead of the dialog's own handler.
  document.addEventListener(closeOn, () => popup.remove(), { capture: true, once: true });
  return popup;
};

describe('ui/Dialog modal semantics', () => {
  it('the popup claims aria-modal while the dialog is modal (what the composer autofocus guard reads)', async () => {
    await mount({ open: true });
    expect(document.querySelector('[role=dialog]')?.getAttribute('aria-modal')).toBe('true');
  });

  it('a dialog that is not open has no popup claiming aria-modal', async () => {
    await mount({ open: false });
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  });
});

describe('ui/Dialog content pass-throughs', () => {
  it('puts backdropClassName on the backdrop, after the package look, and leaves the default alone', async () => {
    await mount({ backdropClassName: 'z-56' });
    const backdrop = document.querySelector('[data-slot=dialog-overlay]');
    expect(backdrop?.className).toContain('z-56');
    expect(backdrop?.className).not.toContain('z-50');
    act(() => root?.unmount());
    host?.remove();
    document.body.innerHTML = '';
    await mount({});
    expect(document.querySelector('[data-slot=dialog-overlay]')?.className).toContain('z-50');
  });

  it('keeps overlayProps data attributes next to backdropClassName', async () => {
    await mount({ backdropClassName: 'z-56', overlayProps: { 'data-track-name': 'x' } });
    const backdrop = document.querySelector('[data-slot=dialog-overlay]');
    expect(backdrop?.getAttribute('data-track-name')).toBe('x');
    expect(backdrop?.className).toContain('z-56');
  });

  it('hands style, data markers and pointer handlers to the popup', async () => {
    const onMouseEnter = vi.fn();
    await mount({
      style: { backgroundSize: 'cover' },
      contentProps: { 'data-prevent-drawer': 'true', onMouseEnter },
    });
    const popup = document.querySelector('[role=dialog]') as HTMLElement;
    expect(popup.style.backgroundSize).toBe('cover');
    expect(popup.getAttribute('data-prevent-drawer')).toBe('true');
    act(() => {
      popup.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(onMouseEnter).toHaveBeenCalled();
  });
});

describe('ui/Dialog with a Radix popup open on top (R1)', () => {
  it('Escape closes only the popup: the popup is gone by the time the dialog decides', async () => {
    const onOpenChange = vi.fn();
    await mount({ onOpenChange });
    addRadixPopup('keydown');
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('Escape with nothing open on top still closes the dialog', async () => {
    const onOpenChange = vi.fn();
    await mount({ onOpenChange });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 350)); // past the snapshot window of any earlier test
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('ui/Dialog on a phone (the sheet) with a Radix popup open on top (R1)', () => {
  it('an Escape that closes the popup does not close the sheet; a bare Escape does', async () => {
    const onOpenChange = vi.fn();
    const width = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      await mount({ onOpenChange });
      const escape = (): {
        reason: string;
        event: Event;
        cancel: () => void;
        allowPropagation: () => void;
      } => ({
        reason: 'escape-key',
        event: new KeyboardEvent('keydown', { key: 'Escape' }),
        cancel: vi.fn(),
        allowPropagation: vi.fn(),
      });
      addRadixPopup('keydown');
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      });
      const withPopup = escape();
      drawerProps.current?.onOpenChange?.(false, withPopup);
      expect(withPopup.cancel).toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();

      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 350));
      });
      drawerProps.current?.onOpenChange?.(false, escape());
      expect(onOpenChange).toHaveBeenCalledWith(false);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    }
  });
});

/** A row menu whose item opens the wrapper Dialog, the way the rename and delete sites do. */
const MenuThenDialog = (): React.ReactElement => {
  const [dialogOpen, setDialogOpen] = useState(false);
  const input = createRef<HTMLInputElement>();
  return createElement(
    'div',
    null,
    createElement(
      DropdownMenu,
      { defaultOpen: true },
      createElement(DropdownMenuTrigger, { id: 'menu-trigger' }, 'Actions'),
      createElement(
        DropdownMenuContent,
        null,
        createElement(
          DropdownMenuItem,
          { id: 'rename-item', onSelect: () => setDialogOpen(true) },
          'Rename',
        ),
      ),
    ),
    createElement(
      Dialog,
      { open: dialogOpen, onOpenChange: setDialogOpen, focusRef: input },
      createElement('input', { id: 'name', ref: input }),
      createElement('button', { id: 'cancel' }, 'Cancel'),
    ),
  );
};

describe('ui/Dialog opened from a Radix DropdownMenu item (R2)', () => {
  it('focus lands in the dialog and stays there once the menu has finished closing', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(MenuThenDialog));
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    const triggerFocus = vi.spyOn(document.getElementById('menu-trigger') as HTMLElement, 'focus');
    await act(async () => {
      document.getElementById('rename-item')?.click();
      await new Promise(resolve => setTimeout(resolve, 600));
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.id).toBe('name');
    expect(document.activeElement?.id).not.toBe('menu-trigger');
    // Radix's hand-back of focus to the trigger is skipped while a dialog is up.
    expect(triggerFocus).not.toHaveBeenCalled();
  });
});

/** A row menu that lives inside an already-open dialog (settings dialogs, sheets with a menu). */
const MenuInsideDialog = (): React.ReactElement =>
  createElement(
    Dialog,
    { open: true },
    createElement(
      DropdownMenu,
      { defaultOpen: true },
      createElement(DropdownMenuTrigger, { id: 'inner-trigger' }, 'More'),
      createElement(
        DropdownMenuContent,
        null,
        createElement(DropdownMenuItem, { id: 'plain-item' }, 'Plain item'),
      ),
    ),
  );

describe('ui/dropdown-menu inside an open dialog (focus return kept)', () => {
  it('Escape closes only the menu and focus goes back to its trigger', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(MenuInsideDialog));
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 80));
    });
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    await act(async () => {
      document
        .querySelector('[role="menu"]')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      await new Promise(resolve => setTimeout(resolve, 300));
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.activeElement?.id).toBe('inner-trigger');
  });
});

/** The reminder dialog: a real ui/Select (Base UI) inside the wrapper Dialog. */
const SelectInDialog = (): React.ReactElement =>
  createElement(
    Select,
    { defaultValue: '09:00' },
    createElement(
      SelectTrigger,
      { id: 'time' },
      createElement(SelectValue, { placeholder: 'Select time' }),
    ),
    createElement(
      SelectContent,
      null,
      createElement(SelectItem, { value: '09:00' }, '9:00 AM'),
      createElement(SelectItem, { value: '10:00' }, '10:00 AM'),
    ),
  );

describe('ui/Dialog with a real ui/Select open on top (R1)', () => {
  it('one Escape closes only the select', async () => {
    const onOpenChange = vi.fn();
    Element.prototype.scrollIntoView = function (this: void): void {};
    Element.prototype.hasPointerCapture = function (this: void): boolean {
      return false;
    };
    Element.prototype.releasePointerCapture = function (this: void): void {};
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    await mount({ onOpenChange }, createElement(SelectInDialog));
    const trigger = document.getElementById('time') as HTMLElement;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
      await new Promise(resolve => setTimeout(resolve, 100));
    });
    expect(document.querySelector('[role=listbox]')).not.toBeNull();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 350));
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await new Promise(resolve => setTimeout(resolve, 100));
    });
    // Base UI keeps the popup mounted through its exit animation (jsdom never ends it), so the closed
    // state is read off the trigger.
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(onOpenChange).not.toHaveBeenCalledWith(false, expect.anything());
    expect(document.querySelector('[role=dialog]')).not.toBeNull();
  });
});

describe('ui/Dialog keeps focus inside when the focused element is removed', () => {
  const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

  it('puts focus on the dialog after a removal, but not over a field the press is about to focus', async () => {
    await mount(
      {},
      createElement(
        'div',
        null,
        createElement('button', { id: 'gone' }, 'Gone'),
        createElement('input', { id: 'next' }),
      ),
    );
    const popup = document.querySelector<HTMLElement>('[role=dialog]');
    const gone = document.getElementById('gone');
    const next = document.getElementById('next');
    gone?.focus();
    await act(async () => {
      gone?.remove();
      await wait(30);
    });
    expect(document.activeElement).toBe(popup);

    // A press outside a closing popover: the removal lands first, the field takes focus after.
    const extra = document.createElement('button');
    next?.parentElement?.appendChild(extra);
    extra.focus();
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      extra.remove();
      await wait(10);
      next?.focus();
      document.body.dispatchEvent(new Event('pointerup', { bubbles: true }));
      await wait(30);
    });
    expect(document.activeElement).toBe(next);
  });
});
