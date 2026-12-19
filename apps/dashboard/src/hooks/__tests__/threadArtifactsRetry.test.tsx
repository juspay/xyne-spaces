// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ConversationArtifact } from '../../services/XyneAI/XyneAIArtifactsService';

const announce = vi.hoisted(() => vi.fn());
const loadFailed = vi.hoisted(() => vi.fn());
const listState = vi.hoisted(() => ({
  current: {
    artifacts: [] as ConversationArtifact[],
    isLoading: false,
    isError: false,
  },
}));

vi.mock('../useThreadArtifactsPane', () => ({
  announceNewThreadArtifact: announce,
  announceThreadBrowser: vi.fn(),
  requestThreadPanel: vi.fn(),
  sendThreadPanelCommand: vi.fn(),
  closeThreadPanel: vi.fn(),
  setThreadArtifactCount: vi.fn(),
  setThreadArtifactsLoadFailed: loadFailed,
}));

vi.mock('../useShowChannelAgentThreads', () => ({
  useShowChannelAgentThreads: () => ({
    showChannelAgentThreads: true,
    setShowChannelAgentThreads: vi.fn(),
  }),
}));

vi.mock('../../services/clients/apiClient', () => ({ apiInstance: { get: vi.fn() } }));

vi.mock('../../components/AIScreen/Workspace/useConversationArtifacts', () => ({
  useConversationArtifacts: () => ({ ...listState.current, retry: vi.fn(), patch: vi.fn() }),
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

function render(state: typeof listState.current): void {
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
  expect(announce).toHaveBeenCalledWith('thread-1', 'new', expect.any(String));
});

it('keeps what it knew when a refetch fails, so nothing reopens after it recovers', () => {
  const existing = artifact('old', '2026-12-19T10:00:00Z');
  render({ artifacts: [existing], isLoading: false, isError: false });
  render({ artifacts: [], isLoading: false, isError: true });
  render({ artifacts: [existing], isLoading: false, isError: false });
  expect(announce).not.toHaveBeenCalled();
});
