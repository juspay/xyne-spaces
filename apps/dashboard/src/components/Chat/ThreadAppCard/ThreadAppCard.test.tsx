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

type Health = (state: 'ready' | 'failed') => void;

const {
  getArtifactApp,
  restoreArtifactAppVersion,
  routeAttachmentOpen,
  openMode,
  previews,
  previewHealth,
  previewGates,
  registered,
  slotEnabled,
} = vi.hoisted(() => ({
  getArtifactApp: vi.fn<(appId: string) => Promise<unknown>>(),
  restoreArtifactAppVersion: vi.fn<(appId: string, versionId: string) => Promise<unknown>>(),
  routeAttachmentOpen: vi.fn<(attachments: unknown[], startIndex: number) => boolean>(),
  openMode: { current: 'dialog' as 'dialog' | 'side-panel' },
  previews: { enabled: false, live: new Set<string>() },
  previewHealth: new Map<string, Health>(),
  previewGates: new Map<string, { current: boolean }>(),
  registered: new Set<string>(),
  slotEnabled: new Map<string, boolean>(),
}));

vi.mock('../../../services/claw/artifactAppsService', () => ({
  getArtifactApp,
  restoreArtifactAppVersion,
}));
vi.mock('../../../machines/attachmentViewerMachine', () => ({ routeAttachmentOpen }));
vi.mock('../../AIScreen/ReactArtifact/LazyReactArtifactView', () => ({
  ReactArtifactView: ({
    artifact,
    surfaceMode,
    onSurfaceHealth,
    actionGateRef,
  }: {
    artifact: ReactArtifactRef;
    surfaceMode?: string;
    onSurfaceHealth?: Health;
    actionGateRef?: { current: boolean };
  }): React.ReactElement => {
    if (onSurfaceHealth) previewHealth.set(artifact.versionId ?? '', onSurfaceHealth);
    if (actionGateRef) previewGates.set(artifact.versionId ?? '', actionGateRef);
    return (
      <div
        data-testid='live-app'
        data-version={artifact.versionId ?? ''}
        data-surface={surfaceMode}
      >
        <iframe title='app' />
      </div>
    );
  },
}));
vi.mock('../../AIScreen/ReactArtifact/LazyReactArtifactDialog', () => ({
  ReactArtifactDialog: ({ artifact }: { artifact: ReactArtifactRef }): React.ReactElement => (
    <div data-testid='dialog' data-version={artifact.versionId ?? ''} />
  ),
}));
vi.mock('../../AppIcon/AppIcon', () => ({ AppIcon: (): null => null }));
vi.mock('../../../utils/agentItemsOpenMode', () => ({
  getAgentItemsOpenMode: (): 'dialog' | 'side-panel' => openMode.current,
}));
vi.mock('../../../utils/liveAppPreviews', () => ({
  useLiveAppPreviews: (): boolean => previews.enabled,
}));
vi.mock('./livePreviewSlots', () => ({
  useLivePreviewSlot: (id: string, _ref: unknown, enabled: boolean): boolean => {
    if (enabled) registered.add(id);
    slotEnabled.set(id, enabled);
    return enabled && previews.live.has(id);
  },
}));

const { ThreadAppCard } = await import('./ThreadAppCard');

const manifest = (title: string): ReactArtifactManifest => ({
  version: 1,
  title,
  entry: '/App.tsx',
  fileCount: 1,
  files: ['/App.tsx'],
  dependencies: [],
  dataRequirements: [],
});
const version = (n: number): ArtifactAppVersionSummary => ({
  id: `ver-${n}`,
  versionNumber: n,
  manifest: manifest(`Build ${n}`),
  sizeBytes: 600,
  createdAt: '2026-12-22T16:00:00.000Z',
});

interface AppShape {
  isOwner?: boolean;
  visibility?: 'PRIVATE' | 'WORKSPACE';
  publishedVersionId?: string | null;
  headVersionId?: string | null;
  pendingVersionId?: string | null;
  versions?: number[];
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
    versions: (shape.versions ?? [3, 2, 1]).map(n => version(n)),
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
const preview = (scope: ParentNode): HTMLElement | null =>
  scope.querySelector('[data-testid="thread-app-preview"]');
const liveApp = (scope: ParentNode): HTMLElement | null =>
  scope.querySelector('[data-testid="live-app"]');
const click = (target: HTMLButtonElement | null | undefined): void => {
  expect(target).toBeTruthy();
  act(() => target?.click());
};
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  getArtifactApp.mockReset();
  restoreArtifactAppVersion.mockReset();
  routeAttachmentOpen.mockReset();
  openMode.current = 'dialog';
  previews.enabled = false;
  previews.live.clear();
  previewHealth.clear();
  previewGates.clear();
  registered.clear();
  slotEnabled.clear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  client.clear();
  vi.restoreAllMocks();
});

describe('ThreadAppCard', () => {
  it('shows a plain card with Open when live previews are off', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(card?.textContent).toContain('Tiny To-Do');
    expect(card?.textContent).toContain('App · Version 2');
    expect(buttonIn(card!, 'Open')).toBeDefined();
    expect(preview(card!)).toBeNull();
    expect(registered.size).toBe(0);
  });

  it('opens the card’s build in a dialog', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    click(buttonIn(cards()[0]!, 'Open'));
    expect(container.querySelector('[data-testid="dialog"]')?.getAttribute('data-version')).toBe(
      'ver-2',
    );
  });

  it('keeps an empty preview area until the card gets a live slot', async () => {
    previews.enabled = true;
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(registered.has('att-1')).toBe(true);
    expect(preview(card!)?.dataset.live).toBe('false');
    expect(liveApp(card!)).toBeNull();
  });

  it('runs the owner’s build live once the card gets a slot', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(preview(card!)?.dataset.live).toBe('true');
    expect(liveApp(card!)?.dataset.version).toBe('ver-2');
    expect(liveApp(card!)?.dataset.surface).toBe('widget');
    expect(buttonIn(card!, 'Open')).toBeDefined();
  });

  it('runs only the cards that hold a slot', async () => {
    previews.enabled = true;
    previews.live.add('att-2');
    getArtifactApp.mockResolvedValue(appData());
    await render([
      { id: 'att-1', link: link(1) },
      { id: 'att-2', link: link(2) },
    ]);
    expect(cards().map(card => liveApp(card)?.dataset.version ?? null)).toEqual([null, 'ver-2']);
  });

  it('says so when a preview cannot start and still offers Open', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    act(() => previewHealth.get('ver-2')?.('failed'));
    const [card] = cards();
    expect(liveApp(card!)).toBeNull();
    expect(card?.textContent).toContain('This preview couldn’t start.');
    expect(buttonIn(card!, 'Open')).toBeDefined();
  });

  it('gives up its slot after a failure and starts again on Try again', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    act(() => previewHealth.get('ver-2')?.('failed'));
    const [card] = cards();
    expect(slotEnabled.get('att-1')).toBe(false);
    expect(preview(card!)?.dataset.live).toBe('false');
    click(buttonIn(card!, 'Try again'));
    expect(slotEnabled.get('att-1')).toBe(true);
    expect(liveApp(card!)?.dataset.version).toBe('ver-2');
  });

  it('tries a preview that failed while the user was away again when they come back', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    act(() => previewHealth.get('ver-2')?.('failed'));
    expect(liveApp(cards()[0]!)).toBeNull();
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(liveApp(cards()[0]!)?.dataset.version).toBe('ver-2');
  });

  it('keeps a failed preview stopped while the page is hidden', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    act(() => previewHealth.get('ver-2')?.('failed'));
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(cards()[0]?.textContent).toContain('This preview couldn’t start.');
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(liveApp(cards()[0]!)?.dataset.version).toBe('ver-2');
  });

  it('does not keep retrying a preview that failed while the user was watching', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => previewHealth.get('ver-2')?.('failed'));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(liveApp(cards()[0]!)).toBeNull();
    expect(buttonIn(cards()[0]!, 'Try again')).toBeDefined();
  });

  it('lets a preview make changes only after the user clicks into it', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    const gate = previewGates.get('ver-2');
    expect(gate?.current).toBe(false);
    act(() => {
      liveApp(cards()[0]!)?.querySelector('iframe')?.focus();
    });
    expect(gate?.current).toBe(true);
  });

  it('stays locked when the app moves focus into itself without a click', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      value: { isActive: false },
    });
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    act(() => {
      liveApp(cards()[0]!)?.querySelector('iframe')?.focus();
    });
    expect(previewGates.get('ver-2')?.current).toBe(false);
    Object.defineProperty(navigator, 'userActivation', { configurable: true, value: undefined });
  });

  it('asks for a new click after the preview stops and starts again', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    act(() => {
      liveApp(cards()[0]!)?.querySelector('iframe')?.focus();
    });
    const gate = previewGates.get('ver-2');
    expect(gate?.current).toBe(true);
    act(() => previewHealth.get('ver-2')?.('failed'));
    expect(gate?.current).toBe(false);
  });

  it('shows no preview when the browser asks to save data', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: true },
    });
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    expect(preview(cards()[0]!)).toBeNull();
    Object.defineProperty(navigator, 'connection', { configurable: true, value: undefined });
  });

  it('shows a teammate no way in to an unpublished app', async () => {
    getArtifactApp.mockRejectedValue(new ClawApiError(404, 'App not found'));
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(card?.textContent).toContain('Only the owner can open this until it’s published');
    expect(card?.textContent).toContain('Tiny To-Do');
    expect(card?.querySelectorAll('button')).toHaveLength(0);
  });

  it('treats a readable private app of someone else as locked too', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    getArtifactApp.mockResolvedValue(appData({ isOwner: false }));
    await render([{ id: 'att-1', link: link(2) }]);
    expect(cards()[0]?.textContent).toContain('Only the owner can open this');
    expect(preview(cards()[0]!)).toBeNull();
    expect(cards()[0]?.querySelectorAll('button')).toHaveLength(0);
  });

  it('runs the published version for a teammate and opens that version', async () => {
    previews.enabled = true;
    previews.live.add('att-1');
    getArtifactApp.mockResolvedValue(
      appData({
        isOwner: false,
        visibility: 'WORKSPACE',
        publishedVersionId: 'ver-1',
        versions: [1],
      }),
    );
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(card?.textContent).toContain('Published · Version 1');
    expect(liveApp(card!)?.dataset.version).toBe('ver-1');
    click(buttonIn(card!, 'Open'));
    expect(container.querySelector('[data-testid="dialog"]')?.getAttribute('data-version')).toBe(
      'ver-1',
    );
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
    getArtifactApp.mockResolvedValue(appData());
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
    getArtifactApp.mockResolvedValue(appData());
    await act(async () => {
      buttonIn(cards()[0]!, 'Try again')?.click();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await vi.waitFor(() => expect(buttonIn(cards()[0]!, 'Open')).toBeDefined());
  });
});
