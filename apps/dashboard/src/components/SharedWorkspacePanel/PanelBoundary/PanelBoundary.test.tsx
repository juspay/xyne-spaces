// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PanelBoundary } from './PanelBoundary';

vi.mock('../../../utils/logger', () => ({
  logger: { error: vi.fn() },
  Logger: { Event: { FRONTEND_ERROR: 'FRONTEND_ERROR' } },
}));

let root: Root;
let container: HTMLDivElement;

function Broken(): never {
  throw new Error('viewer crashed');
}

const trackNames = { retry: 'TAB_FAILED_HOME', close: 'TAB_FAILED_CLOSE' };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
});

it('contains a crashing tab and leaves its siblings working', () => {
  const home = vi.fn();
  const close = vi.fn();
  act(() =>
    root.render(
      <>
        <PanelBoundary
          message="Couldn't show this tab."
          reason='tab-failed'
          retryLabel='Back to Home'
          onRetry={home}
          closeLabel='Close tab'
          onClose={close}
          trackNames={trackNames}
        >
          <Broken />
        </PanelBoundary>
        <PanelBoundary
          message='unused'
          reason='tab-failed'
          onRetry={vi.fn()}
          trackNames={trackNames}
        >
          <p>Other tab</p>
        </PanelBoundary>
      </>,
    ),
  );

  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Couldn't show this tab.",
  );
  expect(container.textContent).toContain('Other tab');

  const buttons = Array.from(container.querySelectorAll('button'));
  expect(buttons.map(button => button.textContent)).toEqual(['Close tab', 'Back to Home']);

  act(() => buttons[1]?.click());
  expect(home).toHaveBeenCalledTimes(1);
  act(() => buttons[0]?.click());
  expect(close).toHaveBeenCalledTimes(1);
});
