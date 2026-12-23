// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtifactDataRequirement } from './artifactData.constants';
import type { PreviewClientRef } from './useArtifactDataBridge';
import {
  CAPTURE_CONTEXT,
  emptySnapshot,
  useArtifactCaptureBridge,
} from './useArtifactCaptureBridge';

const requirements: ArtifactDataRequirement[] = [
  { name: 'tasks', source: { kind: 'ast', model: 'Task' } },
  { name: 'taskCount', source: { kind: 'ast', model: 'Task', operation: 'count' } },
  { name: 'members', source: { kind: 'query', query: 'members' } },
  { name: 'legacy' },
];

let container: HTMLDivElement;
let root: Root;
let iframe: HTMLIFrameElement;
let posted: ReturnType<typeof vi.fn<(message: unknown, origin: string) => void>>;

function Harness(): null {
  const previewRef = useRef<PreviewClientRef | null>({
    getClient: () => ({ iframe }),
  } as unknown as PreviewClientRef);
  useArtifactCaptureBridge({ previewRef, requirements });
  return null;
}

const fromApp = (
  data: Record<string, unknown>,
  source: Window | null = iframe.contentWindow,
): void => {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data: { source: 'xyne-artifact', v: 1, ...data }, source }),
    );
  });
};
const replies = (): Array<Record<string, unknown>> =>
  posted.mock.calls.map(([message]) => message as Record<string, unknown>);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  posted = vi.fn<(message: unknown, origin: string) => void>();
  Object.defineProperty(iframe.contentWindow, 'postMessage', { value: posted, configurable: true });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  iframe.remove();
});

describe('emptySnapshot', () => {
  it('answers every requirement as ready with no rows, and zero for counts', () => {
    expect(emptySnapshot(requirements)).toEqual({
      tasks: { status: 'ready', data: [] },
      taskCount: { status: 'ready', data: 0 },
      members: { status: 'ready', data: [] },
      legacy: { status: 'ready', data: [] },
    });
    expect(emptySnapshot(undefined)).toEqual({});
  });
});

describe('useArtifactCaptureBridge', () => {
  it('sends empty data and an empty directory when the app is ready', () => {
    fromApp({ type: 'ready' });
    expect(replies()).toEqual([
      expect.objectContaining({
        source: 'xyne-artifact-host',
        type: 'data',
        payloads: emptySnapshot(requirements),
      }),
      expect.objectContaining({ type: 'directory', directory: { users: {}, channels: {} } }),
    ]);
  });

  it('answers context, writes, requests and agents with nothing real', () => {
    fromApp({ type: 'context-request' });
    fromApp({ type: 'mutate', requestId: 'm-1', name: 'addTask' });
    fromApp({ type: 'request', requestId: 'r-1', method: 'GET', url: 'https://example.com' });
    fromApp({ type: 'agent-run', runKey: 'k-1', prompt: 'hi' });
    expect(replies()).toEqual([
      expect.objectContaining({ type: 'context', context: CAPTURE_CONTEXT }),
      expect.objectContaining({ type: 'mutate-result', requestId: 'm-1', ok: false }),
      expect.objectContaining({ type: 'request-result', requestId: 'r-1', status: 204, body: '' }),
      expect.objectContaining({ type: 'agent-state', runKey: 'k-1', available: false, agents: [] }),
    ]);
  });

  it('ignores messages from any other window', () => {
    fromApp({ type: 'ready' }, window);
    expect(posted).not.toHaveBeenCalled();
  });
});
