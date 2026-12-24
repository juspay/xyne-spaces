// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SideSheet, type SideSheetChangeDetails } from './SideSheet';

type XProps = {
  open?: boolean;
  modal?: boolean;
  swipeDirection?: string;
  onOpenChange?: (open: boolean, details: SideSheetChangeDetails) => void;
};
const xProps: { current: XProps | undefined } = { current: undefined };
const contentProps: { current: Record<string, unknown> | undefined } = { current: undefined };

// The package's sheet is replaced by a stand-in that records the props the wrapper hands it.
vi.mock('@xyne/ui/components/drawer', () => ({
  Drawer: (props: XProps & { children?: ReactNode }) => {
    xProps.current = props;
    return props.children;
  },
  DrawerContent: (props: Record<string, unknown>) => {
    contentProps.current = props;
    return null;
  },
  DrawerDescription: () => null,
  DrawerTitle: () => null,
  DrawerTrigger: () => null,
}));

const overlayCalls: boolean[] = [];
const scopeCalls: boolean[] = [];
vi.mock('../../../machines/stateMachine', () => ({
  useOverlayEffect: (on: boolean): void => {
    overlayCalls.push(on);
  },
}));
vi.mock('../../../shortcuts', () => ({
  useScope: (_scope: string, on: boolean): void => {
    scopeCalls.push(on);
  },
}));
// ui/Drawer (the phone bottom drawer) is replaced by a stand-in that records what the sheet hands it.
const phoneDrawer: { current: Record<string, unknown> | undefined } = { current: undefined };
vi.mock('../Drawer/Drawer', () => ({
  Drawer: (props: Record<string, unknown> & { children?: ReactNode }) => {
    phoneDrawer.current = props;
    return props.children;
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const mount = (
  onOpenChange: (open: boolean, details?: SideSheetChangeDetails) => void,
  extra: {
    width?: string;
    zIndexClassName?: string;
    overlayProps?: Record<`data-${string}`, string>;
    mobileVariant?: 'drawer' | 'sheet';
    claimKeyboard?: boolean;
  } = {},
  open = true,
): void => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root?.render(
      createElement(
        SideSheet,
        { open, onOpenChange, title: 'Sheet', ...extra },
        createElement('p', null, 'Inside'),
      ),
    );
  });
};

const details = (
  reason: string,
): SideSheetChangeDetails & {
  cancel: ReturnType<typeof vi.fn>;
  allowPropagation: ReturnType<typeof vi.fn>;
} => ({
  reason,
  event: new Event('keydown'),
  cancel: vi.fn(),
  allowPropagation: vi.fn(),
});

const addPopup = (selector: 'menu' | 'tooltip'): void => {
  const el = document.createElement('div');
  if (selector === 'menu') el.setAttribute('data-radix-menu-content', '');
  else {
    el.setAttribute('data-slot', 'tooltip-content');
    el.setAttribute('data-open', '');
  }
  document.body.append(el);
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.replaceChildren();
  xProps.current = undefined;
  contentProps.current = undefined;
});

describe('SideSheet', () => {
  it('is a modal sheet that slides from the right and follows `open`', () => {
    vi.useFakeTimers();
    mount(vi.fn());
    act(() => void vi.advanceTimersByTime(100)); // a sheet mounted open opens after two frames
    vi.useRealTimers();
    expect(xProps.current).toMatchObject({ open: true, modal: true, swipeDirection: 'right' });
    act(() => root?.unmount());
    root = undefined;
    host?.remove();
    mount(vi.fn(), {}, false);
    expect(xProps.current?.open).toBe(false);
  });

  it('hands `width` to the popup as its width variable', () => {
    mount(vi.fn(), { width: 'min(100%, 32rem)' });
    expect(contentProps.current?.style).toEqual({ '--drawer-content-width': 'min(100%, 32rem)' });
  });

  it('puts a layer class on the viewport and the backdrop, and none by default', () => {
    mount(vi.fn(), { zIndexClassName: 'z-70' });
    expect(contentProps.current?.viewportClassName).toBe('z-70');
    expect(contentProps.current?.overlayProps).toEqual({ className: 'z-70' });
    act(() => root?.unmount());
    root = undefined;
    host?.remove();
    mount(vi.fn());
    expect(contentProps.current).not.toHaveProperty('viewportClassName');
    expect(contentProps.current).not.toHaveProperty('overlayProps');
  });

  it('keeps the data attributes a site passes next to the layer class', () => {
    mount(vi.fn(), { zIndexClassName: 'z-70', overlayProps: { 'data-track-name': 'x' } });
    expect(contentProps.current?.overlayProps).toEqual({
      'data-track-name': 'x',
      className: 'z-70',
    });
  });

  it('reports a close from the close button, a swipe or code, even with a popup open', () => {
    const onOpenChange = vi.fn();
    mount(onOpenChange);
    addPopup('menu');
    for (const reason of ['close-press', 'swipe', 'imperative-action', 'none']) {
      const d = details(reason);
      xProps.current?.onOpenChange?.(false, d);
      expect(d.cancel).not.toHaveBeenCalled();
    }
    expect(onOpenChange).toHaveBeenCalledTimes(4);
  });

  it('a plain Escape closes the sheet when nothing is open on top', () => {
    const onOpenChange = vi.fn();
    mount(onOpenChange);
    const d = details('escape-key');
    xProps.current?.onOpenChange?.(false, d);
    expect(d.cancel).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false, d);
  });

  it('a plain press outside closes the sheet when nothing is open on top', () => {
    const onOpenChange = vi.fn();
    mount(onOpenChange);
    const d = details('outside-press');
    xProps.current?.onOpenChange?.(false, d);
    expect(d.cancel).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false, d);
  });

  it('Escape with a popup open closes the popup, not the sheet', () => {
    const onOpenChange = vi.fn();
    mount(onOpenChange);
    addPopup('menu');
    const d = details('escape-key');
    xProps.current?.onOpenChange?.(false, d);
    expect(d.cancel).toHaveBeenCalled();
    expect(d.allowPropagation).toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('Escape with a tooltip open closes the tooltip, not the sheet', () => {
    const onOpenChange = vi.fn();
    mount(onOpenChange);
    addPopup('tooltip');
    const d = details('escape-key');
    xProps.current?.onOpenChange?.(false, d);
    expect(d.cancel).toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('a press on an open popup is not an outside press for the sheet', () => {
    const onOpenChange = vi.fn();
    mount(onOpenChange);
    addPopup('menu');
    const d = details('outside-press');
    xProps.current?.onOpenChange?.(false, d);
    expect(d.cancel).toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('an open request passes straight through', () => {
    const onOpenChange = vi.fn();
    mount(onOpenChange);
    const d = details('trigger-press');
    xProps.current?.onOpenChange?.(true, d);
    expect(onOpenChange).toHaveBeenCalledWith(true, d);
  });

  describe('mobileVariant', () => {
    const setWidth = (value: number): (() => void) => {
      const width = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value });
      return () =>
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    };

    it("defaults to 'sheet': a phone still gets the side sheet", () => {
      const restore = setWidth(390);
      phoneDrawer.current = undefined;
      mount(vi.fn());
      expect(xProps.current?.swipeDirection).toBe('right');
      expect(phoneDrawer.current).toBeUndefined();
      restore();
    });

    it("'drawer' on a phone hands the content to ui/Drawer, the bottom drawer", () => {
      const restore = setWidth(390);
      phoneDrawer.current = undefined;
      const onOpenChange = vi.fn();
      mount(onOpenChange, { mobileVariant: 'drawer' });
      expect(phoneDrawer.current).toMatchObject({ open: true, title: 'Sheet', onOpenChange });
      expect(document.body.textContent).toContain('Inside');
      restore();
    });

    it("'drawer' from 600px up is still the side sheet", () => {
      const restore = setWidth(1280);
      phoneDrawer.current = undefined;
      mount(vi.fn(), { mobileVariant: 'drawer' });
      expect(xProps.current?.swipeDirection).toBe('right');
      expect(phoneDrawer.current).toBeUndefined();
      restore();
    });
  });

  describe('claimKeyboard', () => {
    it('is off by default and claims the keyboard only when asked, only while open', () => {
      overlayCalls.length = 0;
      scopeCalls.length = 0;
      mount(vi.fn());
      expect(overlayCalls.every(on => on === false)).toBe(true);
      expect(scopeCalls.every(on => on === false)).toBe(true);
      act(() => root?.unmount());
      host?.remove();
      overlayCalls.length = 0;
      scopeCalls.length = 0;
      mount(vi.fn(), { claimKeyboard: true });
      expect(overlayCalls).toContain(true);
      expect(scopeCalls).toContain(true);
    });
  });

  describe('enter transition', () => {
    const frames = (n: number): void => {
      for (let i = 0; i < n; i++) act(() => void vi.advanceTimersByTime(20));
    };

    it('a sheet that mounts already open renders closed first, then opens (so it can slide in)', () => {
      vi.useFakeTimers();
      xProps.current = undefined;
      mount(vi.fn(), {}, true);
      expect(xProps.current?.open).toBe(false);
      frames(6);
      expect(xProps.current?.open).toBe(true);
      vi.useRealTimers();
    });

    it('a sheet that mounts closed opens at once when asked, as before', () => {
      vi.useFakeTimers();
      mount(vi.fn(), {}, false);
      expect(xProps.current?.open).toBe(false);
      act(() => {
        root?.render(
          createElement(SideSheet, { open: true, onOpenChange: vi.fn(), title: 'Sheet' }, 'x'),
        );
      });
      expect(xProps.current?.open).toBe(true);
      vi.useRealTimers();
    });
  });
});
