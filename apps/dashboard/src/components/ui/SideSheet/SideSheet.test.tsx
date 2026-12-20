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
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const mount = (
  onOpenChange: (open: boolean, details?: SideSheetChangeDetails) => void,
  extra: { width?: string } = {},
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
    mount(vi.fn());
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
});
