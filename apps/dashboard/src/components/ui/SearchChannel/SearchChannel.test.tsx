// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChannelScopeType } from '@xyne/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { SearchChannel } from './SearchChannel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('SearchChannel Escape', () => {
  it('closes the list and keeps focus in the input', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        createElement(SearchChannel, {
          channels: [{ id: 'c1', name: 'alpha', scopeType: ChannelScopeType.DEFAULT }],
          mode: 'channel',
          selectedChannels: [],
          onChannelsChange: () => {},
          inputTestId: 'field',
        }),
      );
    });
    const input = document.querySelector('[data-testid=field]') as HTMLInputElement;
    input.focus();
    const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    act(() => {
      proto?.set?.call(input, 'alp');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(input.getAttribute('aria-expanded')).toBe('true');
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(input);
  });
});
