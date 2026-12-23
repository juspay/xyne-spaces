// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactArtifactRef } from '../../AIScreen/ReactArtifact/ReactArtifact.types';
import type { ThreadAppLink } from '../../../utils/clawLiveArtifacts';
import { ClawApiError } from '../../../services/claw/clawRequest';
import type {
  ArtifactAppDetail,
  ArtifactAppVersionSummary,
} from '../../../services/claw/artifactAppsService';
import type { ReactArtifactManifest } from '../XyneAISidebar/utils/XyneAITypes';

type CaptureDone = (picture: Blob | null) => void;

const {
  getArtifactApp,
  restoreArtifactAppVersion,
  uploadArtifactAppPicture,
  routeAttachmentOpen,
  openMode,
  captures,
} = vi.hoisted(() => ({
  getArtifactApp: vi.fn<(appId: string) => Promise<unknown>>(),
  restoreArtifactAppVersion: vi.fn<(appId: string, versionId: string) => Promise<unknown>>(),
  uploadArtifactAppPicture:
    vi.fn<(appId: string, versionId: string, picture: Blob) => Promise<unknown>>(),
  routeAttachmentOpen: vi.fn<(attachments: unknown[], startIndex: number) => boolean>(),
  openMode: { current: 'dialog' as 'dialog' | 'side-panel' },
  captures: { done: new Map<string, CaptureDone>() },
}));

vi.mock('../../../services/claw/artifactAppsService', () => ({
  getArtifactApp,
  restoreArtifactAppVersion,
  uploadArtifactAppPicture,
  artifactAppPictureUrl: (appId: string, versionId: string): string =>
    `/pictures/${appId}/${versionId}`,
}));
vi.mock('../../../machines/attachmentViewerMachine', () => ({ routeAttachmentOpen }));
vi.mock('../../AIScreen/ReactArtifact/LazyArtifactCaptureFrame', () => ({
  ArtifactCaptureFrame: ({
    versionId,
    onDone,
  }: {
    appId: string;
    versionId: string;
    onDone: CaptureDone;
  }): React.ReactElement => {
    captures.done.set(versionId, onDone);
    return <div data-testid='capture' data-version={versionId} />;
  },
}));
vi.mock('../../AIScreen/ReactArtifact/ReactArtifactDialog', () => ({
  ReactArtifactDialog: ({ artifact }: { artifact: ReactArtifactRef }): React.ReactElement => (
    <div data-testid='dialog' data-version={artifact.versionId ?? ''} />
  ),
}));
vi.mock('../../AppIcon/AppIcon', () => ({ AppIcon: (): null => null }));
vi.mock('../../../utils/agentItemsOpenMode', () => ({
  getAgentItemsOpenMode: (): 'dialog' | 'side-panel' => openMode.current,
}));

const { ThreadAppCard } = await import('./ThreadAppCard');
const { resetThreadAppCaptures } = await import('./threadAppCapture');

const manifest = (title: string): ReactArtifactManifest => ({
  version: 1,
  title,
  entry: '/App.tsx',
  fileCount: 1,
  files: ['/App.tsx'],
  dependencies: [],
  dataRequirements: [],
});
const version = (n: number, pictured: number[]): ArtifactAppVersionSummary => ({
  id: `ver-${n}`,
  versionNumber: n,
  manifest: manifest(`Build ${n}`),
  sizeBytes: 600,
  createdAt: '2026-12-22T16:00:00.000Z',
  hasPicture: pictured.includes(n),
});

interface AppShape {
  isOwner?: boolean;
  visibility?: 'PRIVATE' | 'WORKSPACE';
  publishedVersionId?: string | null;
  headVersionId?: string | null;
  pendingVersionId?: string | null;
  versions?: number[];
  pictured?: number[];
}

function appData(shape: AppShape = {}): {
  app: ArtifactAppDetail;
  versions: ArtifactAppVersionSummary[];
  restores: [];
} {
  return {
    app: {
      id: 'app-1',
      title: 'Tiny To-Do',
      description: null,
      visibility: shape.visibility ?? 'PRIVATE',
      ownerUserId: 'owner-1',
      publishedVersionId: shape.publishedVersionId ?? null,
      headVersionId: shape.headVersionId ?? 'ver-2',
      pendingVersionId: shape.pendingVersionId ?? null,
      icon: null,
      publishedAt: null,
      isOwner: shape.isOwner ?? true,
      createdAt: '2026-12-22T16:00:00.000Z',
      updatedAt: '2026-12-22T16:00:00.000Z',
    },
    versions: (shape.versions ?? [3, 2, 1]).map(n => version(n, shape.pictured ?? [])),
    restores: [],
  };
}

const link = (versionNumber: number): ThreadAppLink => ({
  appId: 'app-1',
  versionId: `ver-${versionNumber}`,
  versionNumber,
  title: 'Tiny To-Do',
});

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
};

async function render(cards: Array<{ id: string; link: ThreadAppLink }>): Promise<void> {
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        {cards.map(card => (
          <ThreadAppCard
            key={card.id}
            attachmentId={card.id}
            fileName='artifact.json'
            mimeType='application/json'
            fileSize={630}
            link={card.link}
            conversationId='thread-1'
            channelId='channel-1'
          />
        ))}
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(client.isFetching()).toBe(0), { timeout: 3000 });
  await settle();
}

const cards = (): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('[data-testid="thread-app-card"]'),
];
const buttonIn = (scope: ParentNode, label: string): HTMLButtonElement | undefined =>
  [...scope.querySelectorAll('button')].find(button => button.textContent?.trim() === label);
const pictureIn = (scope: ParentNode): HTMLImageElement | null => scope.querySelector('img');
const captureFrames = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="capture"]'),
];
const click = (target: HTMLButtonElement | null | undefined): void => {
  expect(target).toBeTruthy();
  act(() => target?.click());
};
const finishCapture = async (versionId: string, picture: Blob | null): Promise<void> => {
  const done = captures.done.get(versionId);
  expect(done).toBeDefined();
  await act(async () => {
    done?.(picture);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));
  await settle();
};
const png = (): Blob => new Blob(['png'], { type: 'image/png' });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  getArtifactApp.mockReset();
  restoreArtifactAppVersion.mockReset();
  uploadArtifactAppPicture.mockReset();
  routeAttachmentOpen.mockReset();
  captures.done.clear();
  openMode.current = 'dialog';
  resetThreadAppCaptures();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  client.clear();
});

describe('ThreadAppCard', () => {
  it('shows the owner a plain card and captures this version', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(card?.textContent).toContain('Tiny To-Do');
    expect(card?.textContent).toContain('App · Version 2');
    expect(pictureIn(card!)).toBeNull();
    expect(buttonIn(card!, 'Open')).toBeDefined();
    expect(captureFrames().map(frame => frame.dataset.version)).toEqual(['ver-2']);
  });

  it('uploads the capture, refreshes the app and shows the picture', async () => {
    getArtifactApp.mockResolvedValueOnce(appData());
    getArtifactApp.mockResolvedValue(appData({ pictured: [2] }));
    uploadArtifactAppPicture.mockResolvedValue({ success: true, hasPicture: true });
    await render([{ id: 'att-1', link: link(2) }]);
    const picture = png();
    await finishCapture('ver-2', picture);
    expect(uploadArtifactAppPicture).toHaveBeenCalledWith('app-1', 'ver-2', picture);
    expect(getArtifactApp).toHaveBeenCalledTimes(2);
    expect(pictureIn(cards()[0]!)?.getAttribute('src')).toBe('/pictures/app-1/ver-2');
    expect(captureFrames()).toHaveLength(0);
  });

  it('captures one version at a time and never the same version twice', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([
      { id: 'att-1', link: link(1) },
      { id: 'att-2', link: link(2) },
      { id: 'att-3', link: link(2) },
    ]);
    expect(captureFrames().map(frame => frame.dataset.version)).toEqual(['ver-1']);
    await finishCapture('ver-1', null);
    expect(captureFrames().map(frame => frame.dataset.version)).toEqual(['ver-2']);
    await finishCapture('ver-2', null);
    expect(captureFrames()).toHaveLength(0);
    expect(uploadArtifactAppPicture).not.toHaveBeenCalled();
  });

  it('moves the queue on when another tab saves the picture first', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([
      { id: 'att-1', link: link(1) },
      { id: 'att-2', link: link(2) },
    ]);
    expect(captureFrames().map(frame => frame.dataset.version)).toEqual(['ver-1']);
    getArtifactApp.mockResolvedValue(appData({ pictured: [1] }));
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['artifact-app', 'app-1'] });
    });
    await settle();
    expect(captureFrames().map(frame => frame.dataset.version)).toEqual(['ver-2']);
  });

  it('lets the next card capture while an upload is still on its way', async () => {
    getArtifactApp.mockResolvedValue(appData());
    uploadArtifactAppPicture.mockReturnValue(new Promise(() => undefined));
    await render([
      { id: 'att-1', link: link(1) },
      { id: 'att-2', link: link(2) },
    ]);
    const done = captures.done.get('ver-1');
    await act(async () => {
      done?.(png());
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(captureFrames().map(frame => frame.dataset.version)).toEqual(['ver-2']);
  });

  it('drops the capture when the thread closes and tries again on the next view', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    expect(captureFrames()).toHaveLength(1);
    await render([]);
    expect(captureFrames()).toHaveLength(0);
    await render([{ id: 'att-1', link: link(2) }]);
    expect(captureFrames().map(frame => frame.dataset.version)).toEqual(['ver-2']);
  });

  it('keeps the plain card when the upload fails', async () => {
    getArtifactApp.mockResolvedValue(appData());
    uploadArtifactAppPicture.mockRejectedValue(new Error('upload failed'));
    await render([{ id: 'att-1', link: link(2) }]);
    await finishCapture('ver-2', png());
    expect(pictureIn(cards()[0]!)).toBeNull();
    expect(buttonIn(cards()[0]!, 'Open')).toBeDefined();
    expect(captureFrames()).toHaveLength(0);
  });

  it('opens the app from the picture', async () => {
    getArtifactApp.mockResolvedValue(appData({ pictured: [2] }));
    await render([{ id: 'att-1', link: link(2) }]);
    expect(captureFrames()).toHaveLength(0);
    click(cards()[0]?.querySelector<HTMLButtonElement>('button[aria-label="Open Tiny To-Do"]'));
    expect(container.querySelector('[data-testid="dialog"]')?.getAttribute('data-version')).toBe(
      'ver-2',
    );
  });

  it('falls back to the plain card when the picture does not load', async () => {
    getArtifactApp.mockResolvedValue(appData({ pictured: [2] }));
    await render([{ id: 'att-1', link: link(2) }]);
    act(() => {
      pictureIn(cards()[0]!)?.dispatchEvent(new Event('error'));
    });
    expect(pictureIn(cards()[0]!)).toBeNull();
    expect(buttonIn(cards()[0]!, 'Open')).toBeDefined();
  });

  it('shows a teammate no way in to an unpublished app', async () => {
    getArtifactApp.mockRejectedValue(new ClawApiError(404, 'App not found'));
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(card?.textContent).toContain('Only the owner can open this until it’s published');
    expect(card?.textContent).toContain('Tiny To-Do');
    expect(pictureIn(card!)).toBeNull();
    expect(card?.querySelectorAll('button')).toHaveLength(0);
    expect(captureFrames()).toHaveLength(0);
  });

  it('treats a readable private app of someone else as locked too', async () => {
    getArtifactApp.mockResolvedValue(appData({ isOwner: false, pictured: [2] }));
    await render([{ id: 'att-1', link: link(2) }]);
    expect(cards()[0]?.textContent).toContain('Only the owner can open this');
    expect(pictureIn(cards()[0]!)).toBeNull();
    expect(cards()[0]?.querySelectorAll('button')).toHaveLength(0);
  });

  it('shows a teammate the published version’s picture and never captures', async () => {
    getArtifactApp.mockResolvedValue(
      appData({
        isOwner: false,
        visibility: 'WORKSPACE',
        publishedVersionId: 'ver-1',
        versions: [1],
        pictured: [1],
      }),
    );
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(card?.textContent).toContain('Published · Version 1');
    expect(pictureIn(card!)?.getAttribute('src')).toBe('/pictures/app-1/ver-1');
    expect(captureFrames()).toHaveLength(0);
    click(buttonIn(card!, 'Open'));
    expect(container.querySelector('[data-testid="dialog"]')?.getAttribute('data-version')).toBe(
      'ver-1',
    );
  });

  it('never captures for a teammate even when the published picture is missing', async () => {
    getArtifactApp.mockResolvedValue(
      appData({
        isOwner: false,
        visibility: 'WORKSPACE',
        publishedVersionId: 'ver-1',
        versions: [1],
      }),
    );
    await render([{ id: 'att-1', link: link(1) }]);
    expect(pictureIn(cards()[0]!)).toBeNull();
    expect(buttonIn(cards()[0]!, 'Open')).toBeDefined();
    expect(captureFrames()).toHaveLength(0);
  });

  it('asks the owner to accept a build that waits for them', async () => {
    getArtifactApp.mockResolvedValue(appData({ pendingVersionId: 'ver-3' }));
    restoreArtifactAppVersion.mockResolvedValue({});
    await render([{ id: 'att-1', link: link(3) }]);
    const [card] = cards();
    expect(card?.textContent).toContain('Waiting for you to accept');
    const labels = [...card!.querySelectorAll('button')].map(button => button.textContent?.trim());
    expect(labels).toEqual(['View', 'Accept']);
    click(buttonIn(card!, 'View'));
    expect(container.querySelector('[data-testid="dialog"]')?.getAttribute('data-version')).toBe(
      'ver-3',
    );
    await act(async () => {
      buttonIn(card!, 'Accept')?.click();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(restoreArtifactAppVersion).toHaveBeenCalledWith('app-1', 'ver-3');
  });

  it('says so when accepting fails', async () => {
    getArtifactApp.mockResolvedValue(appData({ pendingVersionId: 'ver-3' }));
    restoreArtifactAppVersion.mockRejectedValue(new Error('nope'));
    await render([{ id: 'att-1', link: link(3) }]);
    await act(async () => {
      buttonIn(cards()[0]!, 'Accept')?.click();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await vi.waitFor(() =>
      expect(cards()[0]?.textContent).toContain('Couldn’t accept this version.'),
    );
  });

  it('does not ask again for a build that is already head', async () => {
    getArtifactApp.mockResolvedValue(
      appData({ pendingVersionId: 'ver-3', headVersionId: 'ver-3' }),
    );
    await render([{ id: 'att-1', link: link(3) }]);
    expect(cards()[0]?.textContent).not.toContain('Waiting for you to accept');
    expect(buttonIn(cards()[0]!, 'Open')).toBeDefined();
  });

  it('opens in the thread panel when agent items open there', async () => {
    openMode.current = 'side-panel';
    routeAttachmentOpen.mockReturnValue(true);
    getArtifactApp.mockResolvedValue(appData({ pictured: [2] }));
    await render([{ id: 'att-1', link: link(2) }]);
    click(buttonIn(cards()[0]!, 'Open'));
    expect(routeAttachmentOpen).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          attachmentId: 'att-1',
          conversationId: 'thread-1',
          sharedByAgent: true,
          liveArtifact: { kind: 'REACT_APP', refId: 'app-1' },
        }),
      ],
      0,
    );
    expect(container.querySelector('[data-testid="dialog"]')).toBeNull();
  });

  it('falls back to the dialog when the panel cannot take it', async () => {
    openMode.current = 'side-panel';
    routeAttachmentOpen.mockReturnValue(false);
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    click(buttonIn(cards()[0]!, 'Open'));
    expect(container.querySelector('[data-testid="dialog"]')).not.toBeNull();
  });

  it('offers a retry when the app fails to load', async () => {
    getArtifactApp.mockRejectedValue(new Error('network down'));
    await render([{ id: 'att-1', link: link(2) }]);
    await vi.waitFor(() => expect(cards()[0]?.textContent).toContain('Couldn’t load this app.'), {
      timeout: 4000,
    });
    expect(getArtifactApp).toHaveBeenCalledTimes(2);
    getArtifactApp.mockResolvedValue(appData({ pictured: [2] }));
    await act(async () => {
      buttonIn(cards()[0]!, 'Try again')?.click();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await vi.waitFor(() => expect(buttonIn(cards()[0]!, 'Open')).toBeDefined());
    expect(pictureIn(cards()[0]!)).not.toBeNull();
  });
});
