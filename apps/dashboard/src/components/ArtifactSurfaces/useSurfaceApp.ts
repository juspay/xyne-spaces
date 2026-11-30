import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getArtifactApp, type ArtifactAppDetail } from '../../services/claw/artifactAppsService';
import { ClawApiError } from '../../services/claw/clawRequest';
import type { ReactArtifactRef } from '../AIScreen/ReactArtifact/ReactArtifact.types';

interface SurfaceApp {
  app: ArtifactAppDetail | undefined;
  /** What the view loads. Null until the app is known, or when it has no build. */
  artifact: ReactArtifactRef | null;
  isLoading: boolean;
  /**
   * For good: no access, archived or deleted (403 / 404), or no build to run.
   * Retrying will not help, so the surface is switched off at once.
   */
  isGone: boolean;
  /**
   * Failed lookups that may pass (network, 5xx), counted up on each one — so a
   * repeat failure is seen even while the query stays in its error state.
   */
  transientErrors: number;
  /** Either of the above. */
  isError: boolean;
  /** Looks the app up again (after a transient failure). */
  refetch: () => void;
}

const GONE_STATUSES = new Set([403, 404, 410]);

/**
 * An app as an overlay or widget runs it. Same query key as ArtifactAppHost, so
 * an app that is also open as a page shares the cache, and the same build: the
 * owner's head, everyone else's published pin. The payload route enforces that
 * pin on its own; this only picks the manifest to describe it.
 */
export const useSurfaceApp = (appId: string): SurfaceApp => {
  const { data, isLoading, error, errorUpdateCount, refetch } = useQuery({
    queryKey: ['artifact-app', appId],
    queryFn: () => getArtifactApp(appId),
    enabled: Boolean(appId),
    retry: 1,
  });

  const app = data?.app;
  const artifact = useMemo((): ReactArtifactRef | null => {
    if (!app || !data) return null;
    const preferred = app.isOwner
      ? (app.headVersionId ?? app.publishedVersionId)
      : app.publishedVersionId;
    const shown = data.versions.find(v => v.id === preferred) ?? data.versions[0];
    if (!shown) return null;
    return { attachmentId: '', manifest: shown.manifest, savedAppId: app.id };
  }, [app, data]);

  const lookUpAgain = useCallback((): void => void refetch(), [refetch]);

  const deniedOrMissing = error instanceof ClawApiError && GONE_STATUSES.has(error.status);
  return {
    app,
    artifact,
    isLoading,
    isGone: deniedOrMissing || (!!data && !artifact),
    transientErrors: error && !deniedOrMissing ? errorUpdateCount : 0,
    isError: !!error || (!!data && !artifact),
    refetch: lookUpAgain,
  };
};
