// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlowScreenManager } from './FlowScreenManager';
import { Dialog } from '../ui/Dialog';

vi.mock('../../machines/stateMachine', () => ({
  useOverlayEffect: (): void => undefined,
  stateMachineActor: { send: (): void => undefined },
}));
vi.mock('../../shortcuts', () => ({ useScope: () => undefined }));
vi.mock('../ui/Drawer', () => ({ default: () => null }));
vi.mock('../../hooks/useEphemeralMessages', () => ({
  dismissEphemeralMessage: (): void => undefined,
}));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// The popup screen holds a viewer, the way a PR or widget node opens one from inside the popup.
vi.mock('./FlowRenderer', () => ({
  FlowRenderer: (props: {
    flow: { screenId: string };
    onAppAction: (response: unknown) => void;
  }) => {
    const [viewer, setViewer] = useState(false);
    if (props.flow.screenId === 'inline') {
      return createElement(
        'button',
        {
          id: 'open-popup',
          onClick: () =>
            props.onAppAction({
              type: 'open_screen',
              flowJSON: { screenId: 'popup', title: 'Popup', components: [] },
            }),
        },
        'Open popup',
      );
    }
    return createElement(
      'div',
      null,
      createElement('button', { id: 'open-viewer', onClick: () => setViewer(true) }, 'Open viewer'),
      createElement(
        Dialog,
        {
          open: viewer,
          onOpenChange: setViewer,
          title: 'Viewer',
          mobileVariant: 'dialog',
        } as never,
        createElement('p', { id: 'viewer-body' }, 'Viewer'),
      ),
    );
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 60));
  });
};
const click = async (id: string): Promise<void> => {
  act(() => {
    document.getElementById(id)?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
};
const escape = async (): Promise<void> => {
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
  await settle();
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
});

describe('FlowScreenManager popup', () => {
  it('closes a viewer opened from the popup on one Escape and the popup on the next', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        createElement(FlowScreenManager, {
          flow: { screenId: 'inline', components: [] } as never,
          messageId: 'm',
          conversationId: 'c',
        }),
      );
    });
    await settle();
    await click('open-popup');
    expect(document.getElementById('open-viewer')).not.toBeNull();
    await click('open-viewer');
    expect(document.getElementById('viewer-body')).not.toBeNull();

    await escape();
    expect(document.getElementById('viewer-body')).toBeNull();
    expect(document.getElementById('open-viewer')).not.toBeNull();

    await escape();
    expect(document.getElementById('open-viewer')).toBeNull();
  });
});
