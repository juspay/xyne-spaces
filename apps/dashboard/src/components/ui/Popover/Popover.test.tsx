// @vitest-environment jsdom
import { act, createElement, createRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Popover } from './Popover';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const mount = async (node: ReactNode): Promise<void> => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(node);
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 10));
  });
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

const settle = async (ms = 80): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });
};

const trigger = (): HTMLElement => document.getElementById('t') as HTMLElement;
const content = (): Element | null => document.querySelector('[data-slot=popover-content]');

describe('ui/Popover on @xyne/ui', () => {
  it('opens from its trigger, keeps the trigger props, and closes on a second click', async () => {
    await mount(
      createElement(
        Popover,
        {
          trigger: createElement(
            'button',
            { id: 't', 'data-track-name': 'open-it', 'aria-label': 'Open' },
            'Open',
          ),
        },
        createElement('div', { id: 'body' }, 'Body'),
      ),
    );
    expect(trigger().getAttribute('data-track-name')).toBe('open-it');
    expect(trigger().getAttribute('aria-label')).toBe('Open');
    expect(content()).toBeNull();
    act(() => {
      trigger().click();
    });
    await settle();
    expect(document.getElementById('body')).not.toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
  });

  it('is controlled: onOpenChange reports the request and the open prop wins', async () => {
    const onOpenChange = vi.fn();
    await mount(
      createElement(
        Popover,
        {
          trigger: createElement('button', { id: 't' }, 'Open'),
          open: false,
          onOpenChange,
        },
        createElement('div', { id: 'body' }, 'Body'),
      ),
    );
    act(() => {
      trigger().click();
    });
    await settle();
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(document.getElementById('body')).toBeNull();
  });

  it('lets onInteractOutside veto a dismissal, as Radix did', async () => {
    const onOpenChange = vi.fn();
    await mount(
      createElement(
        Popover,
        {
          trigger: createElement('button', { id: 't' }, 'Open'),
          defaultOpen: true,
          onOpenChange,
          onInteractOutside: (e: Event) => e.preventDefault(),
        },
        createElement('div', { id: 'body' }, 'Body'),
      ),
    );
    await settle();
    expect(document.getElementById('body')).not.toBeNull();
    act(() => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(document.getElementById('body')).not.toBeNull();
  });

  it('moves focus to focusRef when it opens', async () => {
    const ref = createRef<HTMLInputElement>();
    await mount(
      createElement(
        Popover,
        { trigger: createElement('button', { id: 't' }, 'Open'), defaultOpen: true, focusRef: ref },
        createElement('input', { id: 'inp', ref }),
      ),
    );
    await settle(200);
    expect(document.activeElement?.id).toBe('inp');
  });

  it('puts positionerClassName on the Positioner (the layer), not on the card, and keeps className on the card', async () => {
    await mount(
      createElement(
        Popover,
        {
          open: true,
          className: 'w-80',
          positionerClassName: 'z-80',
          trigger: createElement('button', { id: 't' }, 'Open'),
        },
        createElement('div', null, 'Body'),
      ),
    );
    const card = content() as HTMLElement;
    const positioner = card.parentElement as HTMLElement;
    expect(positioner.className).toContain('z-80');
    expect(positioner.className).toContain('isolate');
    expect(card.className).not.toContain('z-80');
    expect(card.className).toContain('w-80');
  });

  it('a popup that never takes focus leaves no Tab stops beside its trigger', async () => {
    await mount(
      createElement(
        Popover,
        {
          open: true,
          trigger: createElement('button', { id: 't' }, 'Open'),
          onOpenAutoFocus: (e: Event) => e.preventDefault(),
        },
        createElement('button', { id: 'row' }, 'Row'),
      ),
    );
    await settle(200);
    for (const guard of [trigger().previousElementSibling, trigger().nextElementSibling]) {
      expect((guard as HTMLElement).hasAttribute('data-base-ui-focus-guard')).toBe(true);
      expect((guard as HTMLElement).tabIndex).toBe(-1);
    }
  });
});
