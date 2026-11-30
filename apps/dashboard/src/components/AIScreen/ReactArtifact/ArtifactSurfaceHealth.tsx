import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { useSandpack } from '@codesandbox/sandpack-react';
import { isAppArtifactMessage } from './artifactData.constants';
import type { PreviewClientRef } from './useArtifactDataBridge';

export type ArtifactSurfaceHealthState = 'ready' | 'failed';

/** A boot that has not painted by then counts as a failure. */
const BOOT_TIMEOUT_MS = 45_000;

/**
 * How long an app must stay up after painting before it counts as healthy and
 * its failure count is cleared. Painting alone is not enough: an app that paints
 * and then throws (an unhandled rejection is enough) would otherwise clear its
 * count on every boot and be retried forever.
 */
const STABLE_MS = 30_000;

/**
 * Reports whether an overlay or widget started, in place of the boot and error
 * overlays a page gets. Neither fits there: an overlay must never cover the
 * window with a loader or an error card, and a widget shows its own card from
 * the shell.
 *
 * The same signals as those overlays: the bundler's `done` (painted), its error
 * or timeout, and the app's own error report from its root boundary. At most one
 * failure per mount, however many of those arrive for it (React alone reports a
 * render error twice); `ready` only once the app has stayed up for STABLE_MS.
 * The shell remounts the sandbox to try again, which starts a new mount.
 */
export const ArtifactSurfaceHealth = ({
  previewRef,
  healthRef,
}: {
  previewRef: MutableRefObject<PreviewClientRef | null>;
  healthRef: MutableRefObject<((state: ArtifactSurfaceHealthState) => void) | null>;
}): null => {
  const { sandpack, listen } = useSandpack();
  const failed = useRef(false);
  const stableTimer = useRef<number | null>(null);

  const fail = useCallback((): void => {
    if (stableTimer.current) window.clearTimeout(stableTimer.current);
    stableTimer.current = null;
    if (failed.current) return;
    failed.current = true;
    healthRef.current?.('failed');
  }, [healthRef]);

  useEffect(() => {
    const bootTimer = window.setTimeout(fail, BOOT_TIMEOUT_MS);
    const unsubscribe = listen(message => {
      if (message.type !== 'done') return;
      window.clearTimeout(bootTimer);
      if (failed.current || stableTimer.current) return;
      stableTimer.current = window.setTimeout(() => {
        stableTimer.current = null;
        if (!failed.current) healthRef.current?.('ready');
      }, STABLE_MS);
    });
    // The app's own report from its root boundary, which also arrives after
    // `done` when the app throws later on.
    const onMessage = (event: MessageEvent): void => {
      const frame = previewRef.current?.getClient()?.iframe?.contentWindow;
      if (!frame || event.source !== frame) return;
      if (isAppArtifactMessage(event.data) && event.data.type === 'error') fail();
    };
    window.addEventListener('message', onMessage);
    return (): void => {
      window.clearTimeout(bootTimer);
      if (stableTimer.current) window.clearTimeout(stableTimer.current);
      stableTimer.current = null;
      unsubscribe();
      window.removeEventListener('message', onMessage);
    };
  }, [listen, previewRef, healthRef, fail]);

  useEffect(() => {
    // Also after `done`: a later bundler error is a failure all the same.
    if (sandpack.error || sandpack.status === 'timeout') fail();
  }, [sandpack.error, sandpack.status, fail]);

  return null;
};
