// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './Select';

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

const tree = (
  props: Record<string, unknown>,
  triggerProps: Record<string, unknown> = {},
): ReactNode =>
  createElement(
    Select,
    props,
    createElement(
      SelectTrigger,
      { id: 'trigger', ...triggerProps },
      createElement(SelectValue, { placeholder: 'Pick one' }),
    ),
    createElement(
      SelectContent,
      null,
      createElement(SelectItem, { value: 'a' }, 'Alpha label'),
      createElement(SelectItem, { value: 'b' }, 'Beta label'),
    ),
  );

const trigger = (): HTMLElement => document.getElementById('trigger') as HTMLElement;

describe('ui/Select on @xyne/ui', () => {
  it('shows the chosen item label in the closed trigger without an items prop', async () => {
    await mount(tree({ value: 'b', onValueChange: () => {} }));
    expect(trigger().textContent).toContain('Beta label');
  });

  it('shows the placeholder for an empty string value', async () => {
    await mount(tree({ value: '', onValueChange: () => {} }));
    expect(trigger().textContent).toContain('Pick one');
  });

  it('draws the 36px trigger by default and takes the size ladder', async () => {
    await mount(tree({ value: 'a', onValueChange: () => {} }));
    expect(trigger().getAttribute('data-size')).toBe('lg');
    act(() => root?.unmount());
    host?.remove();
    await mount(tree({ value: 'a', onValueChange: () => {} }, { size: 'sm' }));
    expect(trigger().getAttribute('data-size')).toBe('sm');
  });

  it('keeps analytics and aria attributes on the trigger', async () => {
    await mount(
      tree(
        { value: 'a', onValueChange: () => {} },
        { 'data-track-name': 'x', 'data-track-category': 'y', 'aria-label': 'Status' },
      ),
    );
    expect(trigger().getAttribute('data-track-name')).toBe('x');
    expect(trigger().getAttribute('data-track-category')).toBe('y');
    expect(trigger().getAttribute('aria-label')).toBe('Status');
  });

  it('reports the picked value as a plain string and opens a listbox of the items', async () => {
    const onValueChange = vi.fn();
    await mount(tree({ value: 'a', onValueChange }));
    await act(async () => {
      trigger().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      trigger().click();
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    const options = [...document.querySelectorAll('[role=option]')] as HTMLElement[];
    expect(options.map(o => o.textContent)).toEqual(
      expect.arrayContaining(['Alpha label', 'Beta label']),
    );
    await act(async () => {
      options.find(o => o.textContent?.includes('Beta'))?.click();
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(onValueChange).toHaveBeenCalledWith('b');
  });

  it('skips onValueChange when the selected row is picked again, and reports a different row', async () => {
    const onValueChange = vi.fn();
    await mount(tree({ value: 'a', onValueChange }));
    const open = async (): Promise<HTMLElement[]> => {
      await act(async () => {
        trigger().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        trigger().click();
        await new Promise(resolve => setTimeout(resolve, 50));
      });
      return [...document.querySelectorAll('[role=option]')] as HTMLElement[];
    };
    const pick = async (label: string): Promise<void> => {
      const options = await open();
      await act(async () => {
        options.find(o => o.textContent?.includes(label))?.click();
        await new Promise(resolve => setTimeout(resolve, 50));
      });
    };
    await pick('Alpha');
    expect(onValueChange).not.toHaveBeenCalled();
    await pick('Beta');
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith('b');
  });
});
