// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  announceNewThreadArtifact,
  consumeNewThreadArtifacts,
  useThreadArtifactsPane,
  type NewThreadArtifact,
} from '../useThreadArtifactsPane';

let root: Root;
let pending: readonly NewThreadArtifact[] = [];

function Probe({ id }: { id: string }): null {
  pending = useThreadArtifactsPane(id).newArtifacts;
  return null;
}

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
  expect(pending.map(request => request.id)).toEqual(['first', 'second']);

  const [first] = pending;
  act(() => consumeNewThreadArtifacts('queue-thread', first?.seq ?? 0));
  expect(pending.map(request => request.id)).toEqual(['second']);

  act(() => announceNewThreadArtifact('queue-thread', 'third'));
  act(() => consumeNewThreadArtifacts('queue-thread', pending[pending.length - 1]?.seq ?? 0));
  expect(pending).toEqual([]);
});

it('ignores a consume for requests already gone', () => {
  act(() => root.render(<Probe id='stale-thread' />));
  act(() => announceNewThreadArtifact('stale-thread', 'only'));
  const before = pending;
  act(() => consumeNewThreadArtifacts('stale-thread', 0));
  expect(pending).toBe(before);
});
