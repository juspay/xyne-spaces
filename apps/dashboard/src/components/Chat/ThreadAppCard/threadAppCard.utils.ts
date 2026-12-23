import type { ReactArtifactManifest } from '../XyneAISidebar/utils/XyneAITypes';
import type {
  ArtifactAppDetail,
  ArtifactAppVersionSummary,
} from '../../../services/claw/artifactAppsService';
import { ClawApiError } from '../../../services/claw/clawRequest';
import type { ThreadAppLink } from '../../../utils/clawLiveArtifacts';

export type ThreadAppCardState =
  | { kind: 'loading' }
  | { kind: 'locked' }
  | { kind: 'failed' }
  | {
      kind: 'ready';
      isOwner: boolean;
      published: boolean;
      waiting: boolean;
      manifest: ReactArtifactManifest;
      openVersionId: string | undefined;
      versionNumber: number;
      pictureVersionId: string | null;
      needsCapture: boolean;
    };

export interface ThreadAppData {
  app: ArtifactAppDetail;
  versions: ArtifactAppVersionSummary[];
}

const isRefusal = (error: unknown): boolean =>
  error instanceof ClawApiError && (error.status === 403 || error.status === 404);

export function threadAppCardState(
  link: ThreadAppLink,
  data: ThreadAppData | undefined,
  error: unknown,
): ThreadAppCardState {
  if (!data) {
    if (isRefusal(error)) return { kind: 'locked' };
    return error ? { kind: 'failed' } : { kind: 'loading' };
  }
  const { app, versions } = data;
  const published = app.visibility === 'WORKSPACE' && Boolean(app.publishedVersionId);
  if (!app.isOwner && !published) return { kind: 'locked' };
  const versionOf = (id: string | null | undefined): ArtifactAppVersionSummary | undefined =>
    id ? versions.find(version => version.id === id) : undefined;
  const openVersionId = app.isOwner ? link.versionId : (app.publishedVersionId ?? undefined);
  const manifest = (
    versionOf(openVersionId) ??
    versionOf(app.publishedVersionId) ??
    versionOf(app.headVersionId)
  )?.manifest;
  if (!manifest) return { kind: 'failed' };
  const shown = versionOf(openVersionId);
  const waiting =
    app.isOwner && app.pendingVersionId === link.versionId && link.versionId !== app.headVersionId;
  return {
    kind: 'ready',
    isOwner: app.isOwner,
    published,
    waiting,
    manifest,
    openVersionId,
    versionNumber: shown?.versionNumber ?? link.versionNumber,
    pictureVersionId: shown?.hasPicture ? shown.id : null,
    needsCapture: app.isOwner && shown !== undefined && !shown.hasPicture,
  };
}

export function threadAppMeta(link: ThreadAppLink, state: ThreadAppCardState): string {
  if (state.kind !== 'ready') return `App · Version ${link.versionNumber}`;
  return `${state.published ? 'Published' : 'App'} · Version ${state.versionNumber}`;
}
