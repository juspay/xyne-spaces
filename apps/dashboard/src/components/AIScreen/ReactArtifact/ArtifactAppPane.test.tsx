// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppCreationMode } from './useAppCreationMode';

const { publishArtifactApp, unpublishArtifactApp } = vi.hoisted(() => ({
  publishArtifactApp: vi.fn<(appId: string, versionId: string) => Promise<unknown>>(),
  unpublishArtifactApp: vi.fn<(appId: string) => Promise<unknown>>(),
}));

vi.mock('../../../services/claw/artifactAppsService', () => ({
  publishArtifactApp,
  unpublishArtifactApp,
}));
vi.mock('./ReactArtifactDisabled', () => ({
  ReactArtifactView: ({
    titleSlot,
    headerActions,
  }: {
    titleSlot: React.ReactNode;
    headerActions?: React.ReactNode;
  }) => (
    <div>
      {titleSlot}
      <div data-testid='header-actions'>{headerActions}</div>
    </div>
  ),
}));
vi.mock('./ArtifactAppSettings', () => ({ ArtifactAppSettings: () => null }));
vi.mock('../../AppIcon/IconPicker', () => ({ IconPicker: () => null }));
vi.mock('../../AppIcon/AppIcon', () => ({ AppIcon: () => null }));

const { ArtifactAppPane } = await import('./ArtifactAppPane');

const version = (n: number) => ({ id: `ver-${n}`, versionNumber: n, manifest: { title: 'Board' } });
const viewVersion = vi.fn();
const restoreVersion = vi.fn();

interface AppChanges {
  pendingVersionId?: string | null;
  visibility?: 'PRIVATE' | 'WORKSPACE';
  publishedVersionId?: string | null;
}

function mode(changes: Partial<AppCreationMode> & AppChanges): AppCreationMode {
  const {
    pendingVersionId = 'ver-3',
    visibility = 'PRIVATE',
    publishedVersionId = null,
    ...rest
  } = changes;
  const isOwner = rest.isOwner ?? true;
  return {
    appId: 'app-1',
    viewing: version(2),
    versions: [version(3), version(2), version(1)],
    headVersionId: 'ver-2',
    app: {
      id: 'app-1',
      headVersionId: 'ver-2',
      pendingVersionId,
      isOwner,
      visibility,
      publishedVersionId,
    },
    title: 'Board',
    icon: null,
    isOwner,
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
let client: QueryClient;

function render(m: AppCreationMode): void {
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <ArtifactAppPane mode={m} />
      </QueryClientProvider>,
    ),
  );
}

function button(label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find(b => b.textContent === label);
}

function headerLabels(): string[] {
  return [
    ...(container.querySelector('[data-testid="header-actions"]')?.querySelectorAll('button') ??
      []),
  ].map(b => b.textContent ?? '');
}

async function press(label: string): Promise<void> {
  const target = button(label);
  expect(target).toBeDefined();
  await act(async () => {
    target?.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  viewVersion.mockClear();
  restoreVersion.mockClear();
  publishArtifactApp.mockReset();
  unpublishArtifactApp.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  client.clear();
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

it('offers the owner Publish for the version on screen', async () => {
  publishArtifactApp.mockResolvedValue({});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(mode({ viewing: version(1), pendingVersionId: null }));
  expect(headerLabels()).toEqual(['Publish']);
  await press('Publish');
  expect(publishArtifactApp).toHaveBeenCalledWith('app-1', 'ver-1');
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['artifact-app', 'app-1'] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['artifact-apps'] });
});

it('hides Publish while the owner looks at a build that is still waiting', () => {
  render(mode({ viewing: version(3), pendingVersionId: 'ver-3' }));
  expect(headerLabels()).toEqual([]);
});

it('shows no Publish to someone who does not own the app', () => {
  render(mode({ isOwner: false, visibility: 'WORKSPACE', publishedVersionId: 'ver-2' }));
  expect(headerLabels()).toEqual([]);
});

it('lets the owner unpublish the version that is published', async () => {
  unpublishArtifactApp.mockResolvedValue({});
  render(mode({ visibility: 'WORKSPACE', publishedVersionId: 'ver-2', pendingVersionId: null }));
  expect(headerLabels()).toEqual(['Unpublish']);
  await press('Unpublish');
  expect(unpublishArtifactApp).toHaveBeenCalledWith('app-1');
  expect(publishArtifactApp).not.toHaveBeenCalled();
});

it('publishes the version on screen, not the one already published', async () => {
  publishArtifactApp.mockResolvedValue({});
  render(
    mode({
      viewing: version(3),
      visibility: 'WORKSPACE',
      publishedVersionId: 'ver-1',
      pendingVersionId: null,
    }),
  );
  expect(headerLabels()).toEqual(['Unpublish', 'Publish this version']);
  await press('Publish this version');
  expect(publishArtifactApp).toHaveBeenCalledWith('app-1', 'ver-3');
});

it('says why when publishing fails', async () => {
  publishArtifactApp.mockRejectedValue(new Error('This version is archived.'));
  render(mode({ pendingVersionId: null }));
  await press('Publish');
  expect(container.textContent).toContain('This version is archived.');
});
