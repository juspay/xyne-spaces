// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  announceNewThreadArtifact,
  announceThreadLink,
  onThreadPanelShowRequest,
  requestThreadPanel,
  setThreadPanelsYieldToAskAI,
  useThreadArtifactsPane,
  type ThreadArtifactsPane,
} from '../useThreadArtifactsPane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let pane: ThreadArtifactsPane;
let keySeq = 0;

function Probe({ paneKey }: { paneKey: string }): null {
  pane = useThreadArtifactsPane(paneKey);
  return null;
}

const mount = (): string => {
  keySeq += 1;
  const paneKey = `yield-test-${keySeq}`;
  act(() => root.render(<Probe paneKey={paneKey} />));
  return paneKey;
};

beforeEach(() => {
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => setThreadPanelsYieldToAskAI(false));
  act(() => root.unmount());
});

it('hides an open panel while Ask AI is beside it and brings it back after', () => {
  const paneKey = mount();
  act(() => announceThreadLink(paneKey, 'https://example.com'));
  expect(pane.isOpen).toBe(true);

  act(() => setThreadPanelsYieldToAskAI(true));
  expect(pane.isOpen).toBe(false);

  act(() => setThreadPanelsYieldToAskAI(false));
  expect(pane.isOpen).toBe(true);
});

it('asks Ask AI to step aside when the user opens a link or the panel', () => {
  const paneKey = mount();
  const listener = vi.fn();
  const stop = onThreadPanelShowRequest(listener);

  act(() => announceThreadLink(paneKey, 'https://example.com'));
  expect(listener).toHaveBeenCalledTimes(1);

  act(() => setThreadPanelsYieldToAskAI(true));
  act(() => pane.toggle());
  expect(listener).toHaveBeenCalledTimes(2);

  stop();
});

it('keeps the panel open when its button is pressed while Ask AI hides it', () => {
  const paneKey = mount();
  act(() => announceThreadLink(paneKey, 'https://example.com'));
  act(() => setThreadPanelsYieldToAskAI(true));
  act(() => pane.toggle());
  act(() => setThreadPanelsYieldToAskAI(false));
  expect(pane.isOpen).toBe(true);
});

it('lets a new agent item wait instead of pushing Ask AI away', () => {
  const paneKey = mount();
  const listener = vi.fn();
  const stop = onThreadPanelShowRequest(listener);

  act(() => announceNewThreadArtifact(paneKey, 'report'));
  act(() => requestThreadPanel(paneKey));
  expect(listener).not.toHaveBeenCalled();

  stop();
});
