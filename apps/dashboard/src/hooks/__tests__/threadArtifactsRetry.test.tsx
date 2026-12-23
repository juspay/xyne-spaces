// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AGENT_ITEMS_OPEN_MODE_KEY } from '../../utils/agentItemsOpenMode';
import type {
  ConversationArtifact,
  PanelFocusCommand,
  ThreadPreference,
} from '../../services/XyneAI/XyneAIArtifactsService';

const announce = vi.hoisted(() => vi.fn());
const loadFailed = vi.hoisted(() => vi.fn());
const browser = vi.hoisted(() => vi.fn());
const setSidebar = vi.hoisted(() => vi.fn());

interface ListState {
  artifacts: ConversationArtifact[];
  isLoading: boolean;
  isError: boolean;
  commands?: PanelFocusCommand[];
  preference?: ThreadPreference | null;
}

const listState = vi.hoisted(() => ({
  current: { artifacts: [], isLoading: false, isError: false } as ListState,
}));

vi.mock('../useThreadArtifactsPane', () => ({
  announceNewThreadArtifact: announce,
  announceThreadBrowser: browser,
  requestThreadPanel: vi.fn(),
  sendThreadPanelCommand: vi.fn(),
  closeThreadPanel: vi.fn(),
  setThreadArtifactCount: vi.fn(),
  setThreadArtifactsLoadFailed: loadFailed,
}));

vi.mock('../useShowChannelAgentThreads', () => ({
  useShowChannelAgentThreads: () => ({
    showChannelAgentThreads: true,
    setShowChannelAgentThreads: setSidebar,
  }),
}));

vi.mock('../../services/clients/apiClient', () => ({ apiInstance: { get: vi.fn() } }));

vi.mock('../../components/AIScreen/Workspace/useConversationArtifacts', () => ({
  useConversationArtifacts: () => ({
    commands: [],
    preference: null,
    ...listState.current,
    retry: vi.fn(),
    patch: vi.fn(),
  }),
}));

const { useThreadArtifacts } = await import('../useThreadArtifacts');

const artifact = (id: string, createdAt: string): ConversationArtifact =>
  ({ id, kind: 'FILE', title: `${id}.md`, createdAt }) as ConversationArtifact;

function Probe(): null {
  useThreadArtifacts('thread-1', 100);
  return null;
}

let container: HTMLDivElement;
let root: Root;
const client = new QueryClient();

function render(state: ListState): void {
  listState.current = state;
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  root = createRoot(container);
  announce.mockClear();
  loadFailed.mockClear();
  browser.mockClear();
  setSidebar.mockClear();
  const stored = new Map<string, string>([[AGENT_ITEMS_OPEN_MODE_KEY, 'side-panel']]);
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
  });
});

afterEach(() => {
  act(() => root.unmount());
});

it('treats the first good load after a failed one as a first load, then opens real new items', () => {
  render({ artifacts: [], isLoading: true, isError: false });
  render({ artifacts: [], isLoading: false, isError: true });
  expect(loadFailed).toHaveBeenCalledWith('thread-1');

  const existing = artifact('old', '2026-12-19T10:00:00Z');
  render({ artifacts: [existing], isLoading: false, isError: false });
  expect(announce).not.toHaveBeenCalled();

  const fresh = artifact('new', '2026-12-19T11:00:00Z');
  render({ artifacts: [existing, fresh], isLoading: false, isError: false });
  expect(announce).toHaveBeenCalledTimes(1);
  expect(announce).toHaveBeenCalledWith('thread-1', 'new');
});

it('opens every item one refresh brings, oldest first, and leaves uploads alone', () => {
  const existing = artifact('old', '2026-12-19T10:00:00Z');
  render({ artifacts: [existing], isLoading: false, isError: false });
  const later = artifact('later', '2026-12-19T12:00:00Z');
  const earlier = artifact('earlier', '2026-12-19T11:00:00Z');
  const upload = { ...artifact('upload', '2026-12-19T13:00:00Z'), kind: 'UPLOAD' } as const;
  render({ artifacts: [existing, later, upload, earlier], isLoading: false, isError: false });
  expect(announce.mock.calls).toEqual([
    ['thread-1', 'earlier'],
    ['thread-1', 'later'],
  ]);
});

it('never opens a new page or link by itself', () => {
  const existing = artifact('old', '2026-12-19T10:00:00Z');
  render({ artifacts: [existing], isLoading: false, isError: false });
  const page = { ...artifact('page', '2026-12-19T11:00:00Z'), kind: 'PAGE' } as const;
  const link = { ...artifact('link', '2026-12-19T12:00:00Z'), kind: 'LINK' } as const;
  const doc = artifact('doc', '2026-12-19T13:00:00Z');
  render({ artifacts: [existing, page, link, doc], isLoading: false, isError: false });
  expect(announce.mock.calls).toEqual([['thread-1', 'doc']]);
});

it('opens nothing by itself for someone who keeps agent items in a dialog', () => {
  window.localStorage.setItem(AGENT_ITEMS_OPEN_MODE_KEY, 'dialog');
  const existing = artifact('old', '2026-12-19T10:00:00Z');
  render({ artifacts: [existing], isLoading: false, isError: false });
  render({
    artifacts: [existing, artifact('new', '2026-12-19T11:00:00Z')],
    isLoading: false,
    isError: false,
  });
  expect(announce).not.toHaveBeenCalled();
});

it('keeps what it knew when a refetch fails, so nothing reopens after it recovers', () => {
  const existing = artifact('old', '2026-12-19T10:00:00Z');
  render({ artifacts: [existing], isLoading: false, isError: false });
  render({ artifacts: [], isLoading: false, isError: true });
  render({ artifacts: [existing], isLoading: false, isError: false });
  expect(announce).not.toHaveBeenCalled();
});

it('applies a panel command from the fetched data once, even when the same data comes back', () => {
  const commands: PanelFocusCommand[] = [{ id: 'cmd-1', at: 50, target: { browser: true } }];
  render({ artifacts: [], isLoading: false, isError: false, commands });
  expect(browser).toHaveBeenCalledWith('thread-1');
  render({ artifacts: [], isLoading: false, isError: false, commands: [...commands] });
  expect(browser).toHaveBeenCalledTimes(1);
});

it('applies a newer sidebar preference from the fetched data', () => {
  render({
    artifacts: [],
    isLoading: false,
    isError: false,
    preference: { showChannelAgentThreads: false, at: 70 },
  });
  expect(setSidebar).toHaveBeenCalledWith(false);
});
