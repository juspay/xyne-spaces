// @vitest-environment jsdom
import React, { act, forwardRef, useImperativeHandle, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactArtifactPayload } from './ReactArtifact.types';

type SandpackMessage = { type: string; compilatonError?: boolean; action?: string };
type Listener = (message: SandpackMessage) => void;

const { sandpack, loadSavedArtifactPayload, warn } = vi.hoisted(() => {
  const listeners = new Set<Listener>();
  const renders = new Set<() => void>();
  return {
    sandpack: {
      listeners,
      renders,
      generation: 0,
      iframe: null as HTMLIFrameElement | null,
      emit(message: SandpackMessage): void {
        [...listeners].forEach(listener => listener(message));
      },
      rerender(): void {
        sandpack.generation += 1;
        renders.forEach(notify => notify());
      },
    },
    loadSavedArtifactPayload: vi.fn<(appId: string, versionId: string) => Promise<unknown>>(),
    warn: vi.fn<(event: string, details: unknown) => void>(),
  };
});

vi.mock('@codesandbox/sandpack-react', () => ({
  SandpackProvider: ({ children }: { children: React.ReactNode }): React.ReactElement => (
    <>{children}</>
  ),
  SandpackLayout: ({ children }: { children: React.ReactNode }): React.ReactElement => (
    <>{children}</>
  ),
  SandpackPreview: forwardRef(function SandpackPreview(_props, ref): null {
    useImperativeHandle(ref, () => ({ getClient: () => ({ iframe: sandpack.iframe }) }));
    return null;
  }),
  useSandpack: (): { listen: (listener: Listener) => () => void } => {
    useSyncExternalStore(
      notify => {
        sandpack.renders.add(notify);
        return (): void => {
          sandpack.renders.delete(notify);
        };
      },
      () => sandpack.generation,
    );
    return {
      listen: (listener: Listener): (() => void) => {
        sandpack.listeners.add(listener);
        return (): void => {
          sandpack.listeners.delete(listener);
        };
      },
    };
  },
}));
vi.mock('./ReactArtifact.utils', () => ({
  loadSavedArtifactPayload,
  withImplicitPeerDeps: (dependencies: Record<string, string>): Record<string, string> =>
    dependencies,
}));
vi.mock('./ReactArtifactView', () => ({ SANDPACK_FILL_CSS: '' }));
vi.mock('./xyneCaptureRuntime', async importOriginal => ({
  ...(await importOriginal<typeof import('./xyneCaptureRuntime')>()),
  toCaptureFiles: (): Record<string, { code: string }> => ({}),
}));
vi.mock('../../../utils/logger', () => ({
  logger: { warn },
  Event: { FRONTEND_ERROR: 'FRONTEND_ERROR' },
}));

const { ArtifactCaptureFrame } = await import('./ArtifactCaptureFrame');

const payload: ReactArtifactPayload = {
  version: 1,
  title: 'Board',
  entry: '/App.tsx',
  template: 'react-ts',
  files: [],
  dependencies: {},
  dataRequirements: [],
};

let container: HTMLDivElement;
let root: Root;
let posted: ReturnType<typeof vi.fn<(message: unknown, origin: string) => void>>;
const onDone = vi.fn<(picture: Blob | null) => void>();

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const fromApp = (data: Record<string, unknown>): void => {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { source: 'xyne-artifact', v: 1, ...data },
        source: sandpack.iframe?.contentWindow ?? null,
      }),
    );
  });
};

const captureRequest = (): { requestId: string } | undefined =>
  posted.mock.calls
    .map(([message]) => message as { type?: string; requestId: string })
    .find(message => message.type === 'capture');

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  sandpack.listeners.clear();
  sandpack.iframe = document.createElement('iframe');
  document.body.appendChild(sandpack.iframe);
  posted = vi.fn<(message: unknown, origin: string) => void>();
  Object.defineProperty(sandpack.iframe.contentWindow, 'postMessage', {
    value: posted,
    configurable: true,
  });
  loadSavedArtifactPayload.mockReset();
  loadSavedArtifactPayload.mockResolvedValue(payload);
  onDone.mockReset();
  warn.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<ArtifactCaptureFrame appId='app-1' versionId='ver-1' onDone={onDone} />));
  await flush();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sandpack.iframe?.remove();
  vi.useRealTimers();
});

describe('ArtifactCaptureFrame', () => {
  it('asks for the picture after the app settles, even when Sandpack re-renders', () => {
    act(() => sandpack.emit({ type: 'done', compilatonError: false }));
    act(() => sandpack.rerender());
    act(() => sandpack.emit({ type: 'resize' }));
    act(() => sandpack.rerender());
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(captureRequest()).toMatchObject({ width: 960, height: 420 });
    fromApp({
      type: 'capture-result',
      requestId: captureRequest()?.requestId,
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0]?.[0]?.type).toBe('image/png');
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives up and says why when the app does not compile', () => {
    act(() => sandpack.emit({ type: 'done', compilatonError: true }));
    expect(onDone).toHaveBeenCalledWith(null);
    expect(warn).toHaveBeenCalledWith('FRONTEND_ERROR', {
      type: 'artifact_capture_failed',
      message: 'The app did not compile.',
    });
    expect(captureRequest()).toBeUndefined();
  });

  it('gives up when the picture comes back empty', () => {
    act(() => sandpack.emit({ type: 'done', compilatonError: false }));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    fromApp({ type: 'capture-result', requestId: captureRequest()?.requestId, error: 'boom' });
    expect(onDone).toHaveBeenCalledWith(null);
    expect(warn).toHaveBeenCalledWith('FRONTEND_ERROR', {
      type: 'artifact_capture_failed',
      message: 'boom',
    });
  });

  it('gives up when no picture comes back in time', () => {
    act(() => sandpack.emit({ type: 'done', compilatonError: false }));
    act(() => {
      vi.advanceTimersByTime(300 + 30_000);
    });
    expect(onDone).toHaveBeenCalledWith(null);
  });

  it('reports a failure when the payload cannot be loaded', async () => {
    act(() => root.unmount());
    root = createRoot(container);
    loadSavedArtifactPayload.mockRejectedValue(new Error('gone'));
    act(() =>
      root.render(<ArtifactCaptureFrame appId='app-1' versionId='ver-2' onDone={onDone} />),
    );
    await flush();
    expect(onDone).toHaveBeenCalledWith(null);
  });
});
