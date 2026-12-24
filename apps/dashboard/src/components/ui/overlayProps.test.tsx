// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog/Dialog';
import { Drawer } from './Drawer/Drawer';
import { SideSheet } from './SideSheet/SideSheet';

vi.mock('../../machines/stateMachine', () => ({ useOverlayEffect: (): void => undefined }));
vi.mock('../../shortcuts', () => ({ useScope: () => undefined }));
vi.mock('../../hooks/useNativeDrawerBridge', () => ({
  useNativeDrawerBridge: (): void => undefined,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const track = { 'data-track-category': 'TEST', 'data-track-name': 'CLOSE_TEST_BACKDROP' };

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const mount = async (node: unknown): Promise<void> => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(node as never);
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

const press = async (el: Element): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 30));
  });
};

describe('overlayProps: click-tracking attributes on the area outside a sheet or dialog', () => {
  it('Dialog puts them on the backdrop, and a press there still closes the dialog', async () => {
    const onOpenChange = vi.fn();
    await mount(createElement(Dialog, { open: true, onOpenChange, overlayProps: track }, 'Body'));
    const backdrop = document.querySelector('[data-slot="dialog-overlay"]');
    expect(backdrop?.getAttribute('data-track-name')).toBe('CLOSE_TEST_BACKDROP');
    expect(backdrop?.getAttribute('data-track-category')).toBe('TEST');
    const seen: Array<string | null | undefined> = [];
    document.addEventListener('click', e => {
      seen.push(
        (e.target as Element).closest('[data-track-name]')?.getAttribute('data-track-name'),
      );
    });
    await press(backdrop as Element);
    expect(seen).toContain('CLOSE_TEST_BACKDROP');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('Drawer puts them on the backdrop, and a press there still closes the sheet', async () => {
    const onOpenChange = vi.fn();
    await mount(createElement(Drawer, { open: true, onOpenChange, overlayProps: track }, 'Body'));
    const hit = document.querySelector('[data-slot="drawer-overlay"]');
    expect(hit?.getAttribute('data-track-name')).toBe('CLOSE_TEST_BACKDROP');
    // Inside the sheet nothing carries the attribute, so a tap on its content is not counted as a backdrop tap.
    const popup = document.querySelector('[data-slot="drawer-popup"]');
    expect(popup?.closest('[data-track-name]')).toBeNull();
    expect(document.querySelector('[data-slot="drawer-viewport"]')?.className).toContain(
      'pointer-events-none',
    );
    const seen: Array<string | null | undefined> = [];
    document.addEventListener('click', e => {
      seen.push(
        (e.target as Element).closest('[data-track-name]')?.getAttribute('data-track-name'),
      );
    });
    await press(hit as Element);
    expect(seen).toContain('CLOSE_TEST_BACKDROP');
    expect(onOpenChange).toHaveBeenCalled();
    expect(onOpenChange.mock.calls[0]?.[0]).toBe(false);
  });

  it('Drawer without overlayProps keeps the viewport taking outside presses', async () => {
    const onOpenChange = vi.fn();
    await mount(createElement(Drawer, { open: true, onOpenChange }, 'Body'));
    const viewport = document.querySelector('[data-slot="drawer-viewport"]');
    expect(viewport?.className).toContain('data-[modal=true]:pointer-events-auto');
    await press(viewport as Element);
    expect(onOpenChange).toHaveBeenCalled();
  });

  it('SideSheet carries them the same way', async () => {
    await mount(
      createElement(
        SideSheet,
        { open: true, onOpenChange: vi.fn(), title: 'Sheet', overlayProps: track },
        'Body',
      ),
    );
    // A sheet that mounts open renders closed for two frames first (so it can slide in).
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100));
    });
    expect(
      document.querySelector('[data-slot="drawer-overlay"]')?.getAttribute('data-track-name'),
    ).toBe('CLOSE_TEST_BACKDROP');
  });

  it('an aria-label on the backdrop reaches it (the click tracker reads it as the event label)', async () => {
    await mount(
      createElement(
        SideSheet,
        {
          open: true,
          onOpenChange: vi.fn(),
          title: 'Sheet',
          overlayProps: { ...track, 'aria-label': 'Close transcript' },
        },
        'Body',
      ),
    );
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 100));
    });
    const backdrop = document.querySelector('[data-slot="drawer-overlay"]');
    expect(backdrop?.getAttribute('aria-label')).toBe('Close transcript');
    expect(backdrop?.getAttribute('data-track-name')).toBe('CLOSE_TEST_BACKDROP');
  });
});
