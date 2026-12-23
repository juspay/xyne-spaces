import { memo, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import {
  SandpackLayout,
  SandpackPreview,
  SandpackProvider,
  useSandpack,
} from '@codesandbox/sandpack-react';
import { logger, Event as LogEvent } from '../../../utils/logger';
import { loadSavedArtifactPayload, withImplicitPeerDeps } from './ReactArtifact.utils';
import type { ReactArtifactPayload } from './ReactArtifact.types';
import { SANDPACK_FILL_CSS } from './ReactArtifactView';
import { isAppArtifactMessage } from './artifactData.constants';
import type { PreviewClientRef } from './useArtifactDataBridge';
import { useArtifactCaptureBridge } from './useArtifactCaptureBridge';
import {
  CAPTURE_DEPENDENCIES,
  XYNE_CAPTURE_ENTRY,
  pngFromDataUrl,
  toCaptureFiles,
} from './xyneCaptureRuntime';

export const CAPTURE_WIDTH = 960;
export const CAPTURE_HEIGHT = 420;
const SETTLE_MS = 300;
const BOOT_TIMEOUT_MS = 90_000;
const RESULT_TIMEOUT_MS = 30_000;
const SANDPACK_OPTIONS = { initMode: 'immediate' as const };

interface CaptureResult {
  source: 'xyne-artifact';
  type: 'capture-result';
  requestId: string;
  dataUrl?: string;
  error?: string;
}

function isCaptureResult(value: unknown, requestId: string): value is CaptureResult {
  if (!value || typeof value !== 'object') return false;
  const message = value as Partial<CaptureResult>;
  return (
    message.source === 'xyne-artifact' &&
    message.type === 'capture-result' &&
    message.requestId === requestId
  );
}

function CaptureDriver({
  previewRef,
  payload,
  onDone,
}: {
  previewRef: React.MutableRefObject<PreviewClientRef | null>;
  payload: ReactArtifactPayload;
  onDone: (picture: Blob | null) => void;
}): null {
  const { listen } = useSandpack();
  const listenRef = useRef(listen);
  useEffect(() => {
    listenRef.current = listen;
  }, [listen]);
  useArtifactCaptureBridge({ previewRef, requirements: payload.dataRequirements });

  useEffect(() => {
    const requestId = `capture-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const appWindow = (): Window | null =>
      previewRef.current?.getClient()?.iframe?.contentWindow ?? null;
    let settled = false;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let resultTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (picture: Blob | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(bootTimer);
      clearTimeout(settleTimer);
      clearTimeout(resultTimer);
      onDone(picture);
    };
    const fail = (reason: string): void => {
      if (settled) return;
      logger.warn(LogEvent.FRONTEND_ERROR, { type: 'artifact_capture_failed', message: reason });
      finish(null);
    };
    const bootTimer = setTimeout(() => fail('The app did not finish loading.'), BOOT_TIMEOUT_MS);

    const unsubscribe = listenRef.current(message => {
      if (message.type === 'done') {
        if (message.compilatonError) {
          fail('The app did not compile.');
          return;
        }
        if (settleTimer !== undefined) return;
        settleTimer = setTimeout(() => {
          appWindow()?.postMessage(
            {
              source: 'xyne-artifact-host',
              type: 'capture',
              requestId,
              width: CAPTURE_WIDTH,
              height: CAPTURE_HEIGHT,
            },
            '*',
          );
          resultTimer = setTimeout(() => fail('No picture came back.'), RESULT_TIMEOUT_MS);
        }, SETTLE_MS);
      } else if (message.type === 'action' && message.action === 'show-error') {
        fail('The app showed an error.');
      }
    });

    const onMessage = (event: MessageEvent): void => {
      if (event.source !== appWindow()) return;
      if (isAppArtifactMessage(event.data) && event.data.type === 'error') {
        fail(`The app reported an error: ${event.data.message}`);
      } else if (isCaptureResult(event.data, requestId)) {
        const picture = event.data.dataUrl ? pngFromDataUrl(event.data.dataUrl) : null;
        if (picture) finish(picture);
        else fail(event.data.error ?? 'The picture was empty.');
      }
    };
    window.addEventListener('message', onMessage);

    return (): void => {
      settled = true;
      clearTimeout(bootTimer);
      clearTimeout(settleTimer);
      clearTimeout(resultTimer);
      unsubscribe();
      window.removeEventListener('message', onMessage);
    };
  }, [previewRef, onDone]);

  return null;
}

const CaptureSandpack = memo(
  ({
    payload,
    onDone,
  }: {
    payload: ReactArtifactPayload;
    onDone: (picture: Blob | null) => void;
  }): ReactElement => {
    const previewRef = useRef<PreviewClientRef | null>(null);
    const files = useMemo(() => toCaptureFiles(payload), [payload]);
    const customSetup = useMemo(
      () => ({
        dependencies: { ...withImplicitPeerDeps(payload.dependencies), ...CAPTURE_DEPENDENCIES },
        entry: XYNE_CAPTURE_ENTRY,
      }),
      [payload],
    );
    return (
      <SandpackProvider
        template='react-ts'
        theme='light'
        files={files}
        customSetup={customSetup}
        options={SANDPACK_OPTIONS}
      >
        <SandpackLayout>
          <SandpackPreview
            ref={previewRef}
            showOpenInCodeSandbox={false}
            showRefreshButton={false}
            showSandpackErrorOverlay={false}
          />
        </SandpackLayout>
        <CaptureDriver previewRef={previewRef} payload={payload} onDone={onDone} />
      </SandpackProvider>
    );
  },
);
CaptureSandpack.displayName = 'CaptureSandpack';

export interface ArtifactCaptureFrameProps {
  appId: string;
  versionId: string;
  onDone: (picture: Blob | null) => void;
}

export function ArtifactCaptureFrame({
  appId,
  versionId,
  onDone,
}: ArtifactCaptureFrameProps): ReactElement | null {
  const [payload, setPayload] = useState<ReactArtifactPayload | null>(null);
  const doneRef = useRef(onDone);
  useEffect(() => {
    doneRef.current = onDone;
  }, [onDone]);
  const [report] = useState(
    () =>
      (picture: Blob | null): void =>
        doneRef.current(picture),
  );

  useEffect(() => {
    let cancelled = false;
    setPayload(null);
    loadSavedArtifactPayload(appId, versionId)
      .then(loaded => {
        if (!cancelled) setPayload(loaded);
      })
      .catch(() => {
        if (!cancelled) report(null);
      });
    return (): void => {
      cancelled = true;
    };
  }, [appId, versionId, report]);

  if (!payload) return null;

  return createPortal(
    <div
      aria-hidden='true'
      inert
      className='xyne-artifact-sandpack'
      data-testid='artifact-capture-frame'
      style={{
        position: 'fixed',
        left: 0,
        top: 0,
        width: CAPTURE_WIDTH,
        height: CAPTURE_HEIGHT,
        opacity: 0,
        pointerEvents: 'none',
        zIndex: -1,
        overflow: 'hidden',
        ['--sp-layout-height' as string]: '100%',
      }}
    >
      <style>{SANDPACK_FILL_CSS}</style>
      <CaptureSandpack payload={payload} onDone={report} />
    </div>,
    document.body,
  );
}
