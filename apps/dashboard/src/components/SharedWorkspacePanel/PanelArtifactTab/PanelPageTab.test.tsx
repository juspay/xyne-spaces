// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceItem } from '../../workspaceItems';

const loaded = vi.hoisted(() => vi.fn());

vi.mock('../../AIScreen/Workspace/AiBrowserItemView', () => ({
  AiBrowserItemView: ({ item, pageTools }: { item: WorkspaceItem; pageTools?: boolean }) => {
    loaded(item.url, pageTools);
    return <div>{item.url}</div>;
  },
}));

const { PanelPageTab } = await import('./PanelPageTab');

const ADDRESS = 'https://example.com/a/very/long/path?with=query&and=more#section';
const page = (id: string): WorkspaceItem =>
  ({ id, kind: 'page', title: 'Example', url: ADDRESS }) as WorkspaceItem;

let container: HTMLDivElement;
let root: Root;

function render(item: WorkspaceItem): void {
  act(() => root.render(<PanelPageTab item={item} shown />));
}

function openButton(): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find(
    button => button.textContent === 'Open page',
  );
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  root = createRoot(container);
  loaded.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
});

it('shows the full address and loads nothing until the person opens it', () => {
  render(page('page-1'));
  expect(container.textContent).toContain(ADDRESS);
  expect(loaded).not.toHaveBeenCalled();

  act(() => openButton()?.click());
  expect(loaded).toHaveBeenCalledWith(ADDRESS, false);
});

it('remembers a page the person already opened', () => {
  render(page('page-2'));
  act(() => openButton()?.click());
  act(() => root.unmount());
  root = createRoot(container);
  loaded.mockClear();
  render(page('page-2'));
  expect(openButton()).toBeUndefined();
  expect(loaded).toHaveBeenCalledWith(ADDRESS, false);
});

it('asks again for a different page', () => {
  render(page('page-3'));
  expect(openButton()).toBeDefined();
  expect(loaded).not.toHaveBeenCalled();
});
