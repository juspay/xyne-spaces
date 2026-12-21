// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@xyne/shared/hooks', () => ({
  useUserGroupSearch: () => [{ id: 'g1', name: 'alpha' }],
}));

import { SearchUserGroups } from './SearchUserGroups';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('SearchUserGroups Escape', () => {
  it('keeps focus in the input', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        createElement(SearchUserGroups, { selectedGroups: [], onGroupsChange: () => {} }),
      );
    });
    const input = document.querySelector('input') as HTMLInputElement;
    input.focus();
    const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    act(() => {
      proto?.set?.call(input, 'alp');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(document.activeElement).toBe(input);
  });
});
