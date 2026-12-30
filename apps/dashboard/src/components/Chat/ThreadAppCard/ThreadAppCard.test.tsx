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

const { getArtifactApp, restoreArtifactAppVersion, routeAttachmentOpen, openMode, liveViews } =
  vi.hoisted(() => ({
    getArtifactApp: vi.fn<(appId: string) => Promise<unknown>>(),
    restoreArtifactAppVersion: vi.fn<(appId: string, versionId: string) => Promise<unknown>>(),
    routeAttachmentOpen: vi.fn<(attachments: unknown[], startIndex: number) => boolean>(),
    openMode: { current: 'dialog' as 'dialog' | 'side-panel' },
    liveViews: {
      count: 0,
      report: null as ((health: 'ready' | 'failed') => void) | null,
    },
  }));
const switches = vi.hoisted(() => ({ appsOn: false, personClick: true }));

vi.mock('../../../services/claw/artifactAppsService', () => ({
  getArtifactApp,
  restoreArtifactAppVersion,
}));
vi.mock('../../../machines/attachmentViewerMachine', () => ({ routeAttachmentOpen }));
vi.mock('../../AIScreen/ReactArtifact/LazyReactArtifactView', () => ({
  get ARTIFACT_APPS_ON(): boolean {
    return switches.appsOn;
  },
  ReactArtifactView: ({
    artifact,
    onSurfaceHealth,
  }: {
    artifact: ReactArtifactRef;
    onSurfaceHealth?: (health: 'ready' | 'failed') => void;
  }): React.ReactElement => {
    liveViews.count += 1;
    liveViews.report = onSurfaceHealth ?? null;
    return <div data-testid='live-view' data-version={artifact.versionId ?? ''} />;
  },
}));
vi.mock('./threadAppCard.utils', async importOriginal => ({
  ...(await importOriginal<typeof import('./threadAppCard.utils')>()),
  isPersonClick: (): boolean => switches.personClick,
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
const { ThreadAppCard } = await import('./ThreadAppCard');
const { LIVE_APP_PREVIEWS_KEY, setLiveAppPreviews } =
  await import('../../../utils/liveAppPreviews');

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

class FakeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

const setHidden = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
};

const cover = (card: HTMLElement): HTMLButtonElement | null =>
  card.querySelector<HTMLButtonElement>('[data-testid="thread-app-preview"] > button');
const liveIn = (card: HTMLElement): HTMLElement | null =>
  card.querySelector<HTMLElement>('[data-testid="live-view"]');
const labelsIn = (card: HTMLElement): string[] =>
  [...card.querySelectorAll('button')].map(button => button.textContent?.trim() ?? '');

const cards = (): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('[data-testid="thread-app-card"]'),
];
const buttonIn = (scope: ParentNode, label: string): HTMLButtonElement | undefined =>
  [...scope.querySelectorAll('button')].find(button => button.textContent?.trim() === label);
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
  liveViews.count = 0;
  liveViews.report = null;
  switches.appsOn = false;
  switches.personClick = true;
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ThreadAppCard', () => {
  it('shows a plain card with Open and runs no app inside it', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(card?.textContent).toContain('Tiny To-Do');
    expect(card?.textContent).toContain('App · Version 2');
    expect(buttonIn(card!, 'Open')).toBeDefined();
    expect(card?.querySelector('iframe')).toBeNull();
    expect(liveViews.count).toBe(0);
  });

  it('opens the card’s build in a dialog', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    click(buttonIn(cards()[0]!, 'Open'));
    expect(container.querySelector('[data-testid="dialog"]')?.getAttribute('data-version')).toBe(
      'ver-2',
    );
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
    getArtifactApp.mockResolvedValue(appData({ isOwner: false }));
    await render([{ id: 'att-1', link: link(2) }]);
    expect(cards()[0]?.textContent).toContain('Only the owner can open this');
    expect(cards()[0]?.querySelectorAll('button')).toHaveLength(0);
  });

  it('opens the published version for a teammate', async () => {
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

describe('ThreadAppCard live preview', () => {
  beforeEach(() => {
    switches.appsOn = true;
    setHidden(false);
  });

  it('draws the cover when the setting was never changed', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    expect(cover(cards()[0]!)).not.toBeNull();
  });

  it('keeps the plain card and loads no app while the setting is off', async () => {
    localStorage.setItem(LIVE_APP_PREVIEWS_KEY, 'false');
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(card?.querySelector('[data-testid="thread-app-preview"]')).toBeNull();
    expect(labelsIn(card!)).toEqual(['Open']);
    expect(liveViews.count).toBe(0);
  });

  it('stops a running preview at once when the setting is turned off', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([
      { id: 'att-1', link: link(2) },
      { id: 'att-2', link: link(2) },
      { id: 'att-3', link: link(2) },
    ]);
    click(cover(cards()[0]!));
    click(cover(cards()[1]!));
    await settle();
    act(() => setLiveAppPreviews(false));
    expect(cards().map(card => liveIn(card) !== null)).toEqual([false, false, false]);
    expect(container.querySelector('[data-testid="thread-app-preview"]')).toBeNull();
    expect(buttonIn(cards()[0]!, 'Stop')).toBeUndefined();
    act(() => setLiveAppPreviews(true));
    expect(cards().every(card => cover(card) !== null && liveIn(card) === null)).toBe(true);
    click(cover(cards()[2]!));
    click(cover(cards()[1]!));
    await settle();
    expect(cards().map(card => liveIn(card) !== null)).toEqual([false, true, true]);
  });

  it('draws no cover while artifact apps are turned off', async () => {
    switches.appsOn = false;
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    expect(container.querySelector('[data-testid="thread-app-preview"]')).toBeNull();
    expect(liveViews.count).toBe(0);
  });

  it('shows our own cover and runs nothing until it is clicked', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    expect(cover(card!)?.textContent).toContain('Run here');
    expect(cover(card!)?.getAttribute('aria-label')).toBe('Run Tiny To-Do here');
    expect(liveIn(card!)).toBeNull();
    expect(liveViews.count).toBe(0);
    expect(labelsIn(card!)).toEqual(['Run hereRuns with your access', 'Open']);
  });

  it('ignores a click that a script made', async () => {
    switches.personClick = false;
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    click(cover(cards()[0]!));
    expect(liveIn(cards()[0]!)).toBeNull();
    expect(liveViews.count).toBe(0);
  });

  it('runs the card’s build after a person clicks, and stops on Stop', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    const [card] = cards();
    click(cover(card!));
    await settle();
    expect(liveIn(card!)?.getAttribute('data-version')).toBe('ver-2');
    expect(labelsIn(card!)).toEqual(['Stop', 'Open']);
    click(buttonIn(card!, 'Stop'));
    expect(liveIn(card!)).toBeNull();
    expect(cover(card!)).not.toBeNull();
  });

  it('runs at most two cards and stops the one started first', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([
      { id: 'att-1', link: link(2) },
      { id: 'att-2', link: link(2) },
      { id: 'att-3', link: link(2) },
    ]);
    for (const card of cards()) click(cover(card));
    await settle();
    expect(cards().map(card => liveIn(card) !== null)).toEqual([false, true, true]);
  });

  it('stops running cards when the tab is hidden and waits for a click to run again', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    click(cover(cards()[0]!));
    await settle();
    expect(liveIn(cards()[0]!)).not.toBeNull();
    setHidden(true);
    expect(liveIn(cards()[0]!)).toBeNull();
    setHidden(false);
    expect(liveIn(cards()[0]!)).toBeNull();
    expect(cover(cards()[0]!)).not.toBeNull();
  });

  it('says so when the app cannot start and runs again on the next click', async () => {
    getArtifactApp.mockResolvedValue(appData());
    await render([{ id: 'att-1', link: link(2) }]);
    click(cover(cards()[0]!));
    await settle();
    act(() => liveViews.report?.('failed'));
    const [card] = cards();
    expect(liveIn(card!)).toBeNull();
    expect(cover(card!)?.textContent).toContain('This app couldn’t start');
    expect(cover(card!)?.getAttribute('aria-label')).toBe('Try running Tiny To-Do again');
    expect(buttonIn(card!, 'Stop')).toBeUndefined();
    click(cover(card!));
    await settle();
    expect(liveIn(card!)).not.toBeNull();
  });

  it('runs the build that waits for the owner and keeps View and Accept', async () => {
    getArtifactApp.mockResolvedValue(appData({ pendingVersionId: 'ver-3' }));
    await render([{ id: 'att-1', link: link(3) }]);
    const [card] = cards();
    click(cover(card!));
    await settle();
    expect(liveIn(card!)?.getAttribute('data-version')).toBe('ver-3');
    expect(labelsIn(card!)).toEqual(['Stop', 'View', 'Accept']);
  });

  it('runs the published version for a teammate', async () => {
    getArtifactApp.mockResolvedValue(
      appData({
        isOwner: false,
        visibility: 'WORKSPACE',
        publishedVersionId: 'ver-1',
        versions: [1],
      }),
    );
    await render([{ id: 'att-1', link: link(2) }]);
    click(cover(cards()[0]!));
    await settle();
    expect(liveIn(cards()[0]!)?.getAttribute('data-version')).toBe('ver-1');
  });

  it('stops the run and frees its place when the app can no longer be opened', async () => {
    const published = appData({
      isOwner: false,
      visibility: 'WORKSPACE',
      publishedVersionId: 'ver-1',
      versions: [1],
    });
    const unpublishedApps = new Set<string>();
    getArtifactApp.mockImplementation(appId =>
      Promise.resolve({
        ...published,
        app: {
          ...published.app,
          id: appId,
          ...(unpublishedApps.has(appId) ? { publishedVersionId: null } : {}),
        },
      }),
    );
    const linkTo = (appId: string): ThreadAppLink => ({ ...link(1), appId });
    await render([
      { id: 'att-1', link: linkTo('app-1') },
      { id: 'att-2', link: linkTo('app-2') },
      { id: 'att-3', link: linkTo('app-3') },
    ]);
    click(cover(cards()[1]!));
    click(cover(cards()[0]!));
    await settle();
    unpublishedApps.add('app-1');
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['artifact-app', 'app-1'] });
    });
    await vi.waitFor(() => expect(cards()[0]?.textContent).toContain('Only the owner can open'));
    click(cover(cards()[2]!));
    await settle();
    expect(cards().map(card => liveIn(card) !== null)).toEqual([false, true, true]);
  });

  it('draws no cover on a card that cannot be opened', async () => {
    getArtifactApp.mockRejectedValue(new ClawApiError(404, 'App not found'));
    await render([{ id: 'att-1', link: link(2) }]);
    expect(container.querySelector('[data-testid="thread-app-preview"]')).toBeNull();
  });
});
