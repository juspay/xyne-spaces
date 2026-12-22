// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useThreadArtifactsPane } from '../useThreadArtifactsPane';
import { hasStoredPanelTabs } from '../../components/SharedWorkspacePanel/panelTabsStorage';

const stored = new Map<string, string>();
let root: Root;
let container: HTMLDivElement;
let seen: { isOpen: boolean; hasLinks: boolean } | null = null;

function Probe({ id }: { id: string }): null {
  const pane = useThreadArtifactsPane(id);
  seen = { isOpen: pane.isOpen, hasLinks: pane.hasLinks };
  return null;
}

const save = (id: string, tabs: unknown[]): void => {
  stored.set(`xyne:shared-workspace-panel:${id}`, JSON.stringify({ tabs, activeId: 'a' }));
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  stored.clear();
  seen = null;
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
  });
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

it('finds saved tabs other than Home', () => {
  save('t-links', [
    { id: 'h', kind: 'home' },
    { id: 'a', kind: 'browser', url: 'https://example.com' },
  ]);
  save('t-home', [{ id: 'h', kind: 'home' }]);
  stored.set('xyne:shared-workspace-panel:t-bad', '{not json');
  save('t-junk', [{ id: 'x', kind: 'bogus' }]);

  expect(hasStoredPanelTabs('t-links')).toBe(true);
  expect(hasStoredPanelTabs('t-home')).toBe(false);
  expect(hasStoredPanelTabs('t-none')).toBe(false);
  expect(hasStoredPanelTabs('t-bad')).toBe(false);
  expect(hasStoredPanelTabs('t-junk')).toBe(false);
});

it('keeps a links-only panel reachable after a reload', () => {
  save('reload-links', [
    { id: 'h', kind: 'home' },
    { id: 'a', kind: 'browser', url: 'https://example.com' },
  ]);

  act(() => root.render(<Probe id='reload-links' />));

  expect(seen).toEqual({ isOpen: true, hasLinks: true });
});

it('leaves a thread with only a Home tab closed', () => {
  save('reload-home', [{ id: 'h', kind: 'home' }]);

  act(() => root.render(<Probe id='reload-home' />));

  expect(seen).toEqual({ isOpen: false, hasLinks: false });
});
