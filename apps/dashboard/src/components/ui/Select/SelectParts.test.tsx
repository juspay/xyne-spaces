// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as Select from './SelectParts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReactRoot | undefined;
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

const tree = (rootProps: Record<string, unknown>): ReactNode =>
  createElement(
    Select.Root,
    rootProps,
    createElement(Select.Trigger, { id: 't' }, createElement(Select.Value, null)),
    createElement(
      Select.Portal,
      null,
      createElement(
        Select.Content,
        null,
        createElement(
          Select.Viewport,
          { className: 'p-1' },
          createElement(
            Select.Item,
            { value: 'a' },
            createElement(Select.ItemText, null, 'Alpha label'),
          ),
          createElement(
            Select.Item,
            { value: 'b' },
            createElement(Select.ItemText, null, 'Beta label'),
          ),
        ),
      ),
    ),
  );

describe('ui/Select/SelectParts (Radix-shaped parts on @xyne/ui)', () => {
  it('shows the chosen item text in the closed trigger, as Radix did', async () => {
    await mount(tree({ value: 'b', onValueChange: () => {} }));
    expect(document.getElementById('t')?.textContent).toContain('Beta label');
  });

  it('reports a picked value as a plain string', async () => {
    const onValueChange = vi.fn();
    await mount(tree({ value: 'a', onValueChange }));
    await act(async () => {
      (document.getElementById('t') as HTMLElement).click();
      await new Promise(resolve => setTimeout(resolve, 60));
    });
    const options = [...document.querySelectorAll('[role=option]')] as HTMLElement[];
    expect(options.length).toBe(2);
    await act(async () => {
      options.find(o => o.textContent?.includes('Beta'))?.click();
      await new Promise(resolve => setTimeout(resolve, 60));
    });
    expect(onValueChange).toHaveBeenCalledWith('b');
  });

  it('draws the package list with its 4px inset once, not doubled by the site viewport', async () => {
    await mount(tree({ defaultOpen: true, value: 'a', onValueChange: () => {} }));
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 60));
    });
    const list = document.querySelector('[role=listbox]') as HTMLElement;
    expect(list.className).toContain('p-1');
    expect(list.querySelector('div.p-1')).toBeNull();
  });

  it('positions the list with fixed positioning, so its first off-screen layout cannot widen a phone viewport', async () => {
    await mount(tree({ defaultOpen: true, value: 'a', onValueChange: () => {} }));
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 60));
    });
    const positioner = document.querySelector('[data-slot=select-content]')
      ?.parentElement as HTMLElement;
    expect(positioner.style.position).toBe('fixed');
  });
});
