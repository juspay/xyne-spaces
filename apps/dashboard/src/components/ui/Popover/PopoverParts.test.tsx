// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as Popover from './PopoverParts';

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

const settle = async (ms = 80): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

const tree = (
  rootProps: Record<string, unknown>,
  contentProps: Record<string, unknown> = {},
): ReactNode =>
  createElement(
    Popover.Root,
    rootProps,
    createElement(
      Popover.Trigger,
      { asChild: true },
      createElement('button', { id: 't', 'data-track-name': 'tr' }, 'Open'),
    ),
    createElement(
      Popover.Portal,
      null,
      createElement(
        Popover.Content,
        { 'data-testid': 'content', className: 'p-0', ...contentProps },
        createElement('div', { id: 'body' }, 'Body'),
      ),
    ),
  );

describe('ui/Popover/PopoverParts (Radix-shaped parts on @xyne/ui)', () => {
  it('opens from an asChild trigger that keeps its own id and attributes', async () => {
    await mount(tree({}));
    const trigger = document.getElementById('t') as HTMLElement;
    expect(trigger.getAttribute('data-track-name')).toBe('tr');
    act(() => {
      trigger.click();
    });
    await settle();
    expect(document.getElementById('body')).not.toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-testid=content]')).not.toBeNull();
  });

  it('is controlled and reports open requests through onOpenChange', async () => {
    const onOpenChange = vi.fn();
    await mount(tree({ open: false, onOpenChange }));
    act(() => {
      (document.getElementById('t') as HTMLElement).click();
    });
    await settle();
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(document.getElementById('body')).toBeNull();
  });

  it('lets onInteractOutside veto a dismissal, as Radix did', async () => {
    const onOpenChange = vi.fn();
    await mount(
      tree(
        { defaultOpen: true, onOpenChange },
        { onInteractOutside: (e: Event) => e.preventDefault() },
      ),
    );
    await settle();
    act(() => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(document.getElementById('body')).not.toBeNull();
  });

  it('draws the package card, so a site keeps only layout classes', async () => {
    await mount(tree({ defaultOpen: true }, { className: 'w-64 p-0' }));
    await settle();
    const card = document.querySelector('[data-testid=content]') as HTMLElement;
    expect(card.getAttribute('data-slot')).toBe('popover-content');
    expect(card.className).toContain('rounded-md');
    expect(card.className).toContain('w-64');
  });

  it('with only an Anchor (an input), closing does not hand focus back to it', async () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    const focus = vi.spyOn(input, 'focus');
    const render = (open: boolean): ReactNode =>
      createElement(
        Popover.Root,
        { open },
        createElement(Popover.Anchor, { virtualRef: { current: input } }),
        createElement(
          Popover.Content,
          { 'data-testid': 'content' },
          createElement('div', { id: 'body' }, 'Body'),
        ),
      );
    await mount(render(true));
    await settle();
    focus.mockClear();
    act(() => root?.render(render(false)));
    await settle(200);
    expect(focus).not.toHaveBeenCalled();
    input.remove();
  });

  it('after an outside press focus stays where the press put it; Escape still returns it to the trigger', async () => {
    await mount(
      createElement('div', null, tree({}), createElement('button', { id: 'other' }, 'Other')),
    );
    const trigger = document.getElementById('t') as HTMLElement;
    const other = document.getElementById('other') as HTMLElement;
    act(() => trigger.click());
    await settle();
    expect(document.getElementById('body')).not.toBeNull();
    // A press on another control: it takes focus after the popover has started closing.
    await act(async () => {
      other.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      other.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      other.focus();
      other.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      other.click();
      await new Promise(resolve => setTimeout(resolve, 200));
    });
    expect(document.activeElement).toBe(other);

    act(() => trigger.click());
    await settle();
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await new Promise(resolve => setTimeout(resolve, 200));
    });
    expect(document.activeElement).toBe(trigger);
  });

  it('a popup that never takes focus leaves no Tab stops in front of the field that opens it', async () => {
    await mount(
      createElement(
        Popover.Root,
        { open: true },
        createElement(
          Popover.Trigger,
          { asChild: true },
          createElement('div', { id: 'wrap' }, createElement('input', { id: 'field' })),
        ),
        createElement(
          Popover.Content,
          { onOpenAutoFocus: (e: Event) => e.preventDefault() },
          createElement('button', { id: 'row' }, 'Row'),
        ),
      ),
    );
    await settle(200);
    const wrap = document.getElementById('wrap') as HTMLElement;
    // The wrapper is not a tab stop of its own, and neither are the guards on either side of it.
    expect(wrap.tabIndex).toBe(-1);
    const guards = [...document.querySelectorAll<HTMLElement>('[data-base-ui-focus-guard]')];
    const trigger = wrap;
    for (const guard of [trigger.previousElementSibling, trigger.nextElementSibling]) {
      expect((guard as HTMLElement).tabIndex).toBe(-1);
    }
    expect(guards.length).toBeGreaterThan(0);
  });

  it('a popup that never takes focus closes when focus lands outside its field, through onInteractOutside', async () => {
    const onInteractOutside = vi.fn();
    const onOpenChange = vi.fn();
    await mount(
      createElement(
        'div',
        null,
        createElement(
          Popover.Root,
          { open: true, onOpenChange },
          createElement(
            Popover.Anchor,
            { asChild: true },
            createElement('div', null, createElement('input', { id: 'field' })),
          ),
          createElement(
            Popover.Content,
            { onOpenAutoFocus: (e: Event) => e.preventDefault(), onInteractOutside },
            createElement('button', { id: 'row' }, 'Row'),
          ),
        ),
        createElement('button', { id: 'other' }, 'Other'),
      ),
    );
    await settle(200);
    act(() => (document.getElementById('field') as HTMLElement).focus());
    expect(onInteractOutside).not.toHaveBeenCalled();
    act(() => (document.getElementById('other') as HTMLElement).focus());
    expect(onInteractOutside).toHaveBeenCalledTimes(1);
  });

  it('an input inside the Trigger keeps focus when the popover closes', async () => {
    const render = (open: boolean): ReactNode =>
      createElement(
        Popover.Root,
        { open },
        createElement(
          Popover.Trigger,
          { asChild: true },
          createElement('div', null, createElement('input', { id: 'field' })),
        ),
        createElement(Popover.Content, null, createElement('div', null, 'Body')),
      );
    await mount(render(true));
    await settle();
    const input = document.getElementById('field') as HTMLInputElement;
    input.focus();
    act(() => root?.render(render(false)));
    await settle(200);
    expect(document.activeElement).toBe(input);
  });

  it('Escape in a field that stops keydown propagation still closes the popover', async () => {
    const onOpenChange = vi.fn();
    await mount(
      createElement(
        Popover.Root,
        { defaultOpen: true, onOpenChange },
        createElement(Popover.Trigger, null, 'Open'),
        createElement(
          Popover.Content,
          null,
          createElement('input', {
            id: 'field',
            onKeyDown: (e: { stopPropagation: () => void }) => e.stopPropagation(),
          }),
        ),
      ),
    );
    await settle();
    const input = document.getElementById('field') as HTMLInputElement;
    input.focus();
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    await settle(200);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('keeps the card clickable under a Radix modal that sets pointer-events: none on the body', async () => {
    await mount(tree({ defaultOpen: true }));
    await settle();
    const card = document.querySelector('[data-testid=content]') as HTMLElement;
    expect(card.className).toContain('pointer-events-auto');
  });
});
