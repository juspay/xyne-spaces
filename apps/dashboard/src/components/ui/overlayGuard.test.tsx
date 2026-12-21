// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { PACKAGE_POPUP_SELECTOR } from './overlayGuard';
import * as Popover from './Popover/PopoverParts';
import * as Select from './Select/SelectParts';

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
    await new Promise(resolve => setTimeout(resolve, 80));
  });
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
});

describe('PACKAGE_POPUP_SELECTOR (the page guards that used to look for a Radix popper wrapper)', () => {
  it('matches nothing while no package popup is open', async () => {
    await mount(createElement('div', null, 'idle'));
    expect(document.querySelector(PACKAGE_POPUP_SELECTOR)).toBeNull();
  });

  it('matches an open package Popover', async () => {
    await mount(
      createElement(
        Popover.Root,
        { open: true },
        createElement(
          Popover.Portal,
          null,
          createElement(Popover.Content, null, createElement('span', { id: 'inner' }, 'x')),
        ),
      ),
    );
    const inner = document.getElementById('inner');
    expect(inner?.closest(PACKAGE_POPUP_SELECTOR)).not.toBeNull();
  });

  it('matches an open package Select list', async () => {
    await mount(
      createElement(
        Select.Root,
        { open: true, value: 'a' },
        createElement(Select.Trigger, null, createElement(Select.Value, null)),
        createElement(
          Select.Portal,
          null,
          createElement(
            Select.Content,
            null,
            createElement(
              Select.Viewport,
              null,
              createElement(
                Select.Item,
                { value: 'a', id: 'item' },
                createElement(Select.ItemText, null, 'A'),
              ),
            ),
          ),
        ),
      ),
    );
    expect(document.getElementById('item')?.closest(PACKAGE_POPUP_SELECTOR)).not.toBeNull();
  });
});
