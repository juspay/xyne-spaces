// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactArtifactRef } from './ReactArtifact.types';

const frames = vi.hoisted(() => ({ urls: [] as string[] }));

vi.mock('@codesandbox/sandpack-react', async importOriginal => ({
  ...(await importOriginal<typeof import('@codesandbox/sandpack-react')>()),
  SandpackProvider: ({
    options,
    children,
  }: {
    options?: { bundlerURL?: string };
    children: React.ReactNode;
  }): React.ReactElement => {
    frames.urls.push(options?.bundlerURL ?? '');
    return <div data-testid='sandpack'>{children}</div>;
  },
  SandpackLayout: ({ children }: { children: React.ReactNode }): React.ReactElement => (
    <>{children}</>
  ),
  SandpackPreview: (): null => null,
}));
vi.mock('./ReactArtifact.utils', () => {
  const payload = {
    version: 1,
    title: 'Board',
    entry: '/App.tsx',
    files: { '/App.tsx': 'export default () => null;' },
    dependencies: [],
    dataRequirements: [],
  };
  return {
    SANDPACK_ENTRY: '/index.tsx',
    sandpackThemeName: (): 'light' => 'light',
    toSandpackFiles: (): Record<string, string> => ({}),
    withImplicitPeerDeps: (): Record<string, string> => ({}),
    loadArtifactPayload: vi.fn(() => Promise.resolve(payload)),
    loadSavedArtifactPayload: vi.fn(() => Promise.resolve(payload)),
  };
});
vi.mock('./useArtifactDataBridge', () => ({ useArtifactDataBridge: (): void => undefined }));
vi.mock('./useArtifactAgentBridge', () => ({ useArtifactAgentBridge: (): void => undefined }));
vi.mock('./useArtifactDirectoryBridge', () => ({
  useArtifactDirectoryBridge: (): void => undefined,
}));
vi.mock('./useArtifactRequestBridge', () => ({ useArtifactRequestBridge: (): void => undefined }));
vi.mock('./useArtifactContextBridge', () => ({ useArtifactContextBridge: (): void => undefined }));
vi.mock('./useArtifactSurfaceBridge', () => ({ useArtifactSurfaceBridge: (): void => undefined }));
vi.mock('./ArtifactApproval', () => ({ ArtifactApproval: (): null => null }));
vi.mock('./ArtifactBootOverlay', () => ({ ArtifactBootOverlay: (): null => null }));
vi.mock('./ArtifactErrorOverlay', () => ({ ArtifactErrorOverlay: (): null => null }));
vi.mock('./ArtifactSurfaceHealth', () => ({ ArtifactSurfaceHealth: (): null => null }));
vi.mock('./ArtifactSavedIndicator', () => ({ ArtifactSavedIndicator: (): null => null }));
vi.mock('../../../hooks/useAuth', () => ({
  useAuthContextValues: (): { userID: string } => ({ userID: 'user-1' }),
}));
vi.mock('../../../hooks/usePageCoverage', () => ({
  UnmountWhenCovered: ({ children }: { children: React.ReactNode }): React.ReactElement => (
    <>{children}</>
  ),
}));

const { ReactArtifactView } = await import('./ReactArtifactView');
const { appFrameKey, appFrameUrl } = await import('./appFrameUrl');

const app = (savedAppId: string): ReactArtifactRef => ({
  attachmentId: '',
  savedAppId,
  manifest: {
    version: 1,
    title: 'Board',
    entry: '/App.tsx',
    fileCount: 1,
    files: ['/App.tsx'],
    dependencies: [],
    dataRequirements: [],
  },
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  frames.urls = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function show(element: React.ReactElement, frameCount: number): Promise<void> {
  act(() => root.render(element));
  for (let tick = 0; tick < 20; tick += 1) {
    if (container.querySelectorAll('[data-testid="sandpack"]').length === frameCount) return;
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
    });
  }
  expect(container.querySelectorAll('[data-testid="sandpack"]')).toHaveLength(frameCount);
}

describe('ReactArtifactView frame origin', () => {
  it('runs each app on its own origin, in a card and in a panel alike', async () => {
    await show(
      <>
        <ReactArtifactView artifact={app('app-1')} surfaceMode='widget' />
        <ReactArtifactView artifact={app('app-2')} fill />
      </>,
      2,
    );
    const expected = await Promise.all(
      ['app-1', 'app-2'].map(id => appFrameUrl(appFrameKey({ savedAppId: id, attachmentId: '' }))),
    );
    const origins = [...new Set(frames.urls)].map(url => new URL(url).origin);
    expect(origins.sort()).toEqual(expected.map(url => new URL(url).origin).sort());
    expect(new Set(origins).size).toBe(2);
    expect(origins).not.toContain(window.location.origin);
  });
});
