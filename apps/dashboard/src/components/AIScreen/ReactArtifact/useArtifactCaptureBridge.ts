import { useEffect, type MutableRefObject } from 'react';
import {
  ARTIFACT_DATA_PROTOCOL_VERSION,
  isAppArtifactMessage,
  type ArtifactDataRequirement,
  type ArtifactDataSnapshot,
  type XyneAppContext,
} from './artifactData.constants';
import type { PreviewClientRef } from './useArtifactDataBridge';

const UNAVAILABLE = 'Not available while the picture is taken.';

export const CAPTURE_CONTEXT: XyneAppContext = {
  v: 1,
  surface: 'chat',
  layout: 'fullscreen',
  visible: true,
  colorScheme: 'light',
};

export function emptySnapshot(
  requirements: readonly ArtifactDataRequirement[] | undefined,
): ArtifactDataSnapshot {
  return Object.fromEntries(
    (requirements ?? []).map(requirement => [
      requirement.name,
      {
        status: 'ready' as const,
        data:
          requirement.source?.kind === 'ast' && requirement.source.operation === 'count' ? 0 : [],
      },
    ]),
  );
}

interface CaptureBridgeArgs {
  previewRef: MutableRefObject<PreviewClientRef | null>;
  requirements: readonly ArtifactDataRequirement[] | undefined;
}

export function useArtifactCaptureBridge({ previewRef, requirements }: CaptureBridgeArgs): void {
  useEffect(() => {
    const appWindow = (): Window | null =>
      previewRef.current?.getClient()?.iframe?.contentWindow ?? null;
    const snapshot = emptySnapshot(requirements);

    const post = (message: Record<string, unknown>): void => {
      try {
        appWindow()?.postMessage(
          { source: 'xyne-artifact-host', v: ARTIFACT_DATA_PROTOCOL_VERSION, ...message },
          '*',
        );
      } catch {
        return;
      }
    };

    const onMessage = (event: MessageEvent): void => {
      if (event.source !== appWindow() || !isAppArtifactMessage(event.data)) return;
      const message = event.data;
      if (message.type === 'ready' || message.type === 'refresh') {
        post({ type: 'data', payloads: snapshot });
        post({ type: 'directory', directory: { users: {}, channels: {} } });
      } else if (message.type === 'context-request') {
        post({ type: 'context', context: CAPTURE_CONTEXT });
      } else if (message.type === 'mutate') {
        post({
          type: 'mutate-result',
          requestId: message.requestId,
          ok: false,
          error: UNAVAILABLE,
        });
      } else if (message.type === 'request') {
        post({
          type: 'request-result',
          requestId: message.requestId,
          status: 204,
          headers: {},
          body: '',
        });
      } else if (message.type === 'agent-attach' || message.type === 'agent-run') {
        post({
          type: 'agent-state',
          runKey: message.runKey,
          available: false,
          agents: [],
          run: {
            runId: null,
            status: 'idle',
            output: '',
            reasoning: '',
            invocations: [],
            label: null,
            error: null,
          },
        });
      }
    };

    window.addEventListener('message', onMessage);
    return (): void => window.removeEventListener('message', onMessage);
  }, [previewRef, requirements]);
}
