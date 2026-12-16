import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useParams } from 'react-router-dom';
import { toast } from '@/utils/toast';
import { ReactArtifactView } from '../AIScreen/ReactArtifact/LazyReactArtifactView';
import type { XyneAppContext } from '../AIScreen/ReactArtifact';
import { reportSurfaceFailure, reportSurfaceReady, turnOffOverlayFor } from './surfacesStore';
import { useSurfaceApp } from './useSurfaceApp';
import { useDeclaredSurface } from './useDeclaredSurface';

/**
 * Most a viewer sees of an overlay, whatever it paints. A fully opaque overlay
 * still lets Spaces show through, so the real interface is never hidden.
 */
export const OVERLAY_MAX_OPACITY = 0.85;

/** Wait before mounting an overlay again after it failed. */
const RETRY_DELAY_MS = 3000;

/**
 * The overlay: one app, drawn over the whole window and under dialogs, menus
 * and the shell's own controls.
 *
 * It can never take input. `pointer-events: none` sends every click to Spaces
 * underneath, `inert` keeps it out of the tab order, and `aria-hidden` keeps it
 * from screen readers — it is decoration. An app that wants the pointer asks
 * for it (`onPointerMove`) and the host forwards positions.
 *
 * A failure is retried a few times; then the store switches the overlay off
 * and the viewer is told why.
 */
export const OverlayLayer = ({ appId }: { appId: string }): ReactElement | null => {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const { app, artifact, isGone, transientErrors, refetch } = useSurfaceApp(appId);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const retryTimer = useRef<number | null>(null);
  const title = app?.title ?? 'This overlay';
  const allowed = useDeclaredSurface(appId, 'overlay', artifact, title);

  const transientErrorsRef = useRef(transientErrors);
  transientErrorsRef.current = transientErrors;

  const fail = useCallback((): void => {
    setFailed(true);
    const disabled = reportSurfaceFailure('overlay', appId);
    if (disabled) {
      toast.error(`${title} was turned off`, {
        description: 'The overlay kept failing to load. You can turn it on again in Preferences.',
      });
      return;
    }
    if (retryTimer.current) window.clearTimeout(retryTimer.current);
    retryTimer.current = window.setTimeout(() => {
      if (transientErrorsRef.current > 0) refetch();
      setFailed(false);
      setAttempt(n => n + 1);
    }, RETRY_DELAY_MS);
  }, [appId, title, refetch]);

  // No access, archived, deleted or no build: retrying will not bring it back,
  // so switch it off now rather than leave it on and showing nothing.
  useEffect(() => {
    if (!isGone) return;
    turnOffOverlayFor(appId);
    toast.error(`${title} was turned off`, {
      description: 'It was archived or deleted, or you no longer have access to it.',
    });
    // Once per transition into "gone"; the title is for the message only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGone, appId]);

  // A lookup that failed and may pass (network, server error): a failure like
  // any other, retried and then switched off. Counted per failed lookup.
  useEffect(() => {
    if (transientErrors > 0) fail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transientErrors]);

  useEffect(
    () => (): void => {
      if (retryTimer.current) window.clearTimeout(retryTimer.current);
    },
    [],
  );

  const onHealth = useCallback(
    (state: 'ready' | 'failed'): void => {
      if (state === 'ready') reportSurfaceReady('overlay', appId);
      else fail();
    },
    [appId, fail],
  );

  const hostContext = useMemo(
    (): XyneAppContext => ({
      v: 1,
      appId,
      surface: 'overlay',
      layout: 'overlay',
      ...(workspaceId ? { workspaceId } : {}),
    }),
    [appId, workspaceId],
  );

  if (!artifact || failed || !allowed) return null;

  return (
    <div
      className='pointer-events-none fixed inset-0 z-45 overflow-hidden'
      style={{ opacity: OVERLAY_MAX_OPACITY }}
      aria-hidden='true'
      inert
      data-testid='artifact-overlay'
    >
      <ReactArtifactView
        key={attempt}
        artifact={artifact}
        hostContext={hostContext}
        surfaceMode='overlay'
        onSurfaceHealth={onHealth}
      />
    </div>
  );
};
