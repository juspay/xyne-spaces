// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Drawer, type DrawerChangeDetails } from './Drawer';

type XProps = { onOpenChange?: (open: boolean, details: DrawerChangeDetails) => void };
const xProps: { current: XProps | undefined } = { current: undefined };

// The package's sheet is replaced by a stand-in that records the props the wrapper hands it.
vi.mock('@xyne/ui/components/drawer', () => ({
  Drawer: (props: XProps & { children?: unknown }) => {
    xProps.current = props;
    return null;
  },
  DrawerContent: () => null,
  DrawerDescription: () => null,
  DrawerTitle: () => null,
  DrawerTrigger: () => null,
}));
vi.mock('../../../hooks/useNativeDrawerBridge', () => ({
  useNativeDrawerBridge: (): void => undefined,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const mount = (onOpenChange: (open: boolean, details?: DrawerChangeDetails) => void): void => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root?.render(
      createElement(Drawer, { open: true, onOpenChange }, createElement('p', null, 'Inside')),
    );
  });
};

const details = (
  reason: string,
): DrawerChangeDetails & {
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
});

describe('Drawer dismiss guard', () => {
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

  it('a plain Escape closes the sheet when nothing is open on top', () => {
    const onOpenChange = vi.fn();
    mount(onOpenChange);
    const d = details('escape-key');
    xProps.current?.onOpenChange?.(false, d);
    expect(d.cancel).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false, d);
  });

  it('swipe, close button and code closes are never vetoed, even with a popup open', () => {
    const onOpenChange = vi.fn();
    mount(onOpenChange);
    addPopup('menu');
    for (const reason of ['swipe', 'close-press', 'imperative-action', 'none']) {
      const d = details(reason);
      xProps.current?.onOpenChange?.(false, d);
      expect(d.cancel).not.toHaveBeenCalled();
    }
    expect(onOpenChange).toHaveBeenCalledTimes(4);
  });
});
