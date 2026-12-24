// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PanelRequest } from '../../components/SharedWorkspacePanel/SharedWorkspacePanel.types';
import {
  announceNewThreadArtifact,
  announceThreadLink,
  consumeThreadPanelQueue,
  dropThreadPanelRequests,
  sendThreadPanelCommand,
  useThreadArtifactsPane,
} from '../useThreadArtifactsPane';

let root: Root;
let pending: readonly PanelRequest[] = [];

function Probe({ id }: { id: string }): null {
  pending = useThreadArtifactsPane(id).panelQueue;
  return null;
}

const describeRequest = (request: PanelRequest): string => {
  if (request.kind === 'artifact') return `artifact:${request.artifactId}`;
  if (request.kind === 'link') return `link:${request.url ?? ''}`;
  if (request.kind === 'command') return `command:${JSON.stringify(request.command)}`;
  return request.kind;
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  pending = [];
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  });
  root = createRoot(document.createElement('div'));
});

afterEach(() => {
  act(() => root.unmount());
});

it('keeps every new artifact until the panel has opened it', () => {
  act(() => root.render(<Probe id='queue-thread' />));
  act(() => {
    announceNewThreadArtifact('queue-thread', 'first');
    announceNewThreadArtifact('queue-thread', 'second');
  });
  expect(pending.map(describeRequest)).toEqual(['artifact:first', 'artifact:second']);

  const [first] = pending;
  act(() => consumeThreadPanelQueue('queue-thread', first?.seq ?? 0));
  expect(pending.map(describeRequest)).toEqual(['artifact:second']);

  act(() => announceNewThreadArtifact('queue-thread', 'third'));
  act(() => consumeThreadPanelQueue('queue-thread', pending[pending.length - 1]?.seq ?? 0));
  expect(pending).toEqual([]);
});

it('keeps every link when several arrive together', () => {
  act(() => root.render(<Probe id='links-thread' />));
  act(() => {
    announceThreadLink('links-thread', 'https://a.example');
    announceThreadLink('links-thread', 'https://b.example');
    announceThreadLink('links-thread', 'https://c.example');
  });
  expect(pending.map(describeRequest)).toEqual([
    'link:https://a.example',
    'link:https://b.example',
    'link:https://c.example',
  ]);
});

it('keeps tab commands, links and artifacts in the order they were sent', () => {
  act(() => root.render(<Probe id='order-thread' />));
  act(() => {
    sendThreadPanelCommand('order-thread', { closeTab: 'this' });
    announceNewThreadArtifact('order-thread', 'report');
    announceThreadLink('order-thread', 'https://a.example');
  });
  expect(pending.map(describeRequest)).toEqual([
    'command:{"closeTab":"this"}',
    'artifact:report',
    'link:https://a.example',
  ]);
  expect(pending.map(request => request.seq)).toEqual(
    [...pending.map(request => request.seq)].sort((a, b) => a - b),
  );
});

it('drops only the one-shot requests when asked', () => {
  act(() => root.render(<Probe id='drop-thread' />));
  act(() => {
    announceThreadLink('drop-thread', 'https://a.example');
    announceNewThreadArtifact('drop-thread', 'kept');
  });
  act(() => dropThreadPanelRequests('drop-thread', new Set(['link', 'file', 'card'])));
  expect(pending.map(describeRequest)).toEqual(['artifact:kept']);
});

it('ignores a consume for requests already gone', () => {
  act(() => root.render(<Probe id='stale-thread' />));
  act(() => announceNewThreadArtifact('stale-thread', 'only'));
  const before = pending;
  act(() => consumeThreadPanelQueue('stale-thread', 0));
  expect(pending).toBe(before);
});
