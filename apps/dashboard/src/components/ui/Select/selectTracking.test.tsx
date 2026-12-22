// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { globalClickTracker } from '../../../services/Analytics/globalClickTracker';
import * as Select from './Select';
import * as Parts from './SelectParts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const spy = vi.spyOn(globalClickTracker, 'trackManualEvent');

beforeEach(() => {
  spy.mockReset();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

const mount = async (node: ReactNode): Promise<void> => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root?.render(node);
  });
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 30));
  });
};

/** A press as the browser makes it: pointerdown of a type, then the click that follows (detail 1). */
const press = (el: Element, pointerType: string): void => {
  act(() => {
    const down = new MouseEvent('pointerdown', { bubbles: true, button: 0 });
    Object.defineProperty(down, 'pointerType', { value: pointerType });
    el.dispatchEvent(down);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
};
/** The click a keyboard open, or Base UI's own `click()` after a drag-release, makes (detail 0). */
const bareClick = (el: Element): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  });
};

const trigger = (): HTMLElement => document.getElementById('t') as HTMLElement;
const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role=option]')];

const wrapper = (triggerProps: Record<string, unknown>, value = 'b', open = false): ReactNode =>
  createElement(
    Select.Select,
    { value, onValueChange: () => {}, ...(open && { open: true }) },
    createElement(
      Select.SelectTrigger,
      { id: 't', ...triggerProps },
      createElement(Select.SelectValue, null),
    ),
    createElement(
      Select.SelectContent,
      null,
      createElement(
        Select.SelectItem,
        {
          value: 'a',
          'data-track-category': 'T',
          'data-track-name': 'Pick',
          'data-track-metadata': '{"x":1}',
        },
        'Alpha label',
      ),
      createElement(Select.SelectItem, { value: 'b' }, 'Beta label'),
    ),
  );

const parts = (triggerProps: Record<string, unknown>, open = false): ReactNode =>
  createElement(
    Parts.Root,
    { value: 'b', onValueChange: () => {}, ...(open && { open: true }) },
    createElement(Parts.Trigger, { id: 't', ...triggerProps }, createElement(Parts.Value, null)),
    createElement(
      Parts.Portal,
      null,
      createElement(
        Parts.Content,
        null,
        createElement(
          Parts.Item,
          {
            value: 'a',
            'data-track-category': 'T',
            'data-track-name': 'Pick',
            'data-track-metadata': '{"x":1}',
          },
          createElement(Parts.ItemText, null, 'Alpha label'),
        ),
        createElement(
          Parts.Item,
          { value: 'b' },
          createElement(Parts.ItemText, null, 'Beta label'),
        ),
      ),
    ),
  );

const tracked = { 'data-track-category': 'T', 'data-track-name': 'Open' };

describe.each([
  ['ui/Select', wrapper],
  ['SelectParts', (p: Record<string, unknown>, _v?: string, open?: boolean) => parts(p, open)],
] as const)('tracked Select analytics, %s', (_name, build) => {
  it('sends nothing for a mouse click or a keyboard open, as Radix did', async () => {
    await mount(build({ ...tracked, 'aria-label': 'My label' }));
    press(trigger(), 'mouse');
    bareClick(trigger());
    expect(spy).not.toHaveBeenCalled();
  });

  it('sends exactly one CLICK for a touch or pen tap, with the same category, name and label', async () => {
    await mount(build({ ...tracked, 'aria-label': 'My label' }));
    press(trigger(), 'touch');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('T', 'Open', 'My label', undefined);
    press(trigger(), 'pen');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('computes the label in the tracker order', async () => {
    await mount(build({ ...tracked, 'data-track-label': 'Explicit', 'aria-label': 'Aria' }));
    press(trigger(), 'touch');
    expect(spy.mock.calls[0]?.[2]).toBe('Explicit');
    act(() => root?.unmount());
    host?.remove();
    spy.mockReset();
    await mount(build({ ...tracked }));
    press(trigger(), 'touch');
    // No aria-label: the text the trigger shows (the chosen value), as the tracker reads it.
    expect(spy.mock.calls[0]?.[2]).toBe('Beta label');
  });

  it('keeps the caller attributes and adds only data-track-managed', async () => {
    await mount(build({ ...tracked, 'aria-label': 'My label', 'data-track-metadata': '{"a":1}' }));
    expect(trigger().getAttribute('data-track-category')).toBe('T');
    expect(trigger().getAttribute('data-track-name')).toBe('Open');
    expect(trigger().getAttribute('aria-label')).toBe('My label');
    expect(trigger().getAttribute('data-track-metadata')).toBe('{"a":1}');
    expect(trigger().hasAttribute('data-track-managed')).toBe(true);
    press(trigger(), 'touch');
    expect(spy).toHaveBeenCalledWith('T', 'Open', 'My label', { a: 1 });
  });

  it('leaves an untracked trigger alone', async () => {
    await mount(build({ 'aria-label': 'Plain' }));
    expect(trigger().hasAttribute('data-track-managed')).toBe(false);
    press(trigger(), 'touch');
    expect(spy).not.toHaveBeenCalled();
  });

  it('sends one event for a real click on a tracked row, and none for the click after a drag-release', async () => {
    await mount(build({ ...tracked }, 'b', true));
    const alpha = rows().find(r => r.textContent?.includes('Alpha label')) as HTMLElement;
    expect(alpha.hasAttribute('data-track-managed')).toBe(true);
    bareClick(alpha);
    expect(spy).not.toHaveBeenCalled();
    press(alpha, 'mouse');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('T', 'Pick', 'Alpha label', { x: 1 });
  });

  it('sends one event per interaction: a tap to open, then a pick, is two events', async () => {
    await mount(build({ ...tracked, 'aria-label': 'My label' }, 'b', true));
    press(trigger(), 'touch');
    const alpha = rows().find(r => r.textContent?.includes('Alpha label')) as HTMLElement;
    press(alpha, 'touch');
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
