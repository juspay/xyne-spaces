// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppCreationMode } from './useAppCreationMode';

vi.mock('./ReactArtifactView', () => ({
  ReactArtifactView: ({ titleSlot }: { titleSlot: React.ReactNode }) => <div>{titleSlot}</div>,
}));
vi.mock('./ArtifactAppSettings', () => ({ ArtifactAppSettings: () => null }));
vi.mock('../../AppIcon/IconPicker', () => ({ IconPicker: () => null }));
vi.mock('../../AppIcon/AppIcon', () => ({ AppIcon: () => null }));

const { ArtifactAppPane } = await import('./ArtifactAppPane');

const version = (n: number) => ({ id: `ver-${n}`, versionNumber: n, manifest: { title: 'Board' } });
const viewVersion = vi.fn();
const restoreVersion = vi.fn();

function mode(
  changes: Partial<AppCreationMode> & { pendingVersionId?: string | null },
): AppCreationMode {
  const { pendingVersionId = 'ver-3', ...rest } = changes;
  return {
    appId: 'app-1',
    viewing: version(2),
    versions: [version(3), version(2), version(1)],
    headVersionId: 'ver-2',
    app: { id: 'app-1', headVersionId: 'ver-2', pendingVersionId },
    title: 'Board',
    icon: null,
    isOwner: true,
    setIcon: vi.fn(),
    viewVersion,
    restoreVersion,
    restoring: false,
    restoreError: null,
    exit: vi.fn(),
    ...rest,
  } as unknown as AppCreationMode;
}

let container: HTMLDivElement;
let root: Root;

function render(m: AppCreationMode): void {
  act(() => root.render(<ArtifactAppPane mode={m} />));
}

function button(label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find(b => b.textContent === label);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  viewVersion.mockClear();
  restoreVersion.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('lets the owner view and accept a build that waits for them', () => {
  render(mode({}));
  expect(container.textContent).toContain('Version 3 was built in a thread');
  act(() => button('View')?.click());
  expect(viewVersion).toHaveBeenCalledWith('ver-3');
  act(() => button('Accept')?.click());
  expect(restoreVersion).toHaveBeenCalledWith('ver-3');
});

it('shows nothing waiting to someone who does not own the app', () => {
  render(mode({ isOwner: false }));
  expect(button('Accept')).toBeUndefined();
});

it('shows nothing once the waiting build is the live one', () => {
  render(mode({ pendingVersionId: 'ver-2' }));
  expect(button('Accept')).toBeUndefined();
  render(mode({ pendingVersionId: null }));
  expect(button('Accept')).toBeUndefined();
});
