// Saved & published artifact apps, served by claw-auth at
// `/claw/api/v1/artifact-apps`. Goes through `clawRequest` rather than
// `apiInstance` because the rows live in claw-auth's database alongside the chat
// attachment each app is promoted from — there is no Spaces-side record to proxy.

import { CLAW_API_BASE, clawRequest } from './clawRequest';
import type { ReactArtifactManifest } from '../../components/Chat/XyneAISidebar/utils/XyneAITypes';

const BASE = '/api/v1/artifact-apps';

export type ArtifactAppVisibility = 'PRIVATE' | 'WORKSPACE';

/** Gallery row. Renders from `manifest` alone — no payload fetch. */
export interface ArtifactAppSummary {
  id: string;
  title: string;
  description: string | null;
  visibility: ArtifactAppVisibility;
  ownerUserId: string;
  /** Display name of whoever created the app. Null when the id could not be
   *  resolved — a deleted user, or no Spaces DB connection — so the UI must
   *  treat the label as optional rather than assume it is always present. */
  ownerName: string | null;
  /** Xyne icon id, or null for the fallback mark. */
  icon: string | null;
  publishedAt: string | null;
  /** When it was archived. Set only on `archived` listings. */
  archivedAt?: string | null;
  updatedAt: string;
  manifest: ReactArtifactManifest | null;
}

export interface ArtifactAppVersionSummary {
  id: string;
  versionNumber: number;
  manifest: ReactArtifactManifest;
  sizeBytes: number;
  createdAt: string;
  hasPicture?: boolean;
}

/**
 * One recorded restore: head moved backward at a point in time.
 *
 * The move itself is invisible after the fact — `headVersionId` is a pointer, so
 * a restored app looks exactly like one that was always on that version. This is
 * what lets the thread say what happened, and when.
 */
export interface ArtifactAppRestoreEvent {
  id: string;
  versionId: string;
  versionNumber: number;
  fromVersionId: string | null;
  fromVersionNumber: number | null;
  userId: string;
  createdAt: string;
}

export interface ArtifactAppDetail {
  id: string;
  title: string;
  description: string | null;
  visibility: ArtifactAppVisibility;
  ownerUserId: string;
  publishedVersionId: string | null;
  /** The build the owner and the agent are currently on. Moves forward on every
   *  generation and BACKWARD on restore — which is why staleness is measured
   *  against this and not against the highest version number. Null for apps
   *  saved before head tracking. */
  headVersionId: string | null;
  pendingVersionId?: string | null;
  /** Xyne icon id chosen by the agent on the first build, or by the owner
   *  since. Null renders the fallback mark. */
  icon: string | null;
  publishedAt: string | null;
  isOwner: boolean;
  createdAt: string;
  updatedAt: string;
  /** Display name of whoever created the app, resolved the same way the gallery
   *  resolves it. Only `GET /:id` joins it — the write routes return the row on
   *  its own — so a caller must treat it as possibly absent, not just null. */
  ownerName?: string | null;
}

/** Save a chat artifact as a new app. `attachmentId` must belong to the caller. */
export async function saveArtifactApp(input: {
  attachmentId: string;
  title: string;
  description?: string;
}): Promise<{ app: ArtifactAppDetail }> {
  return clawRequest(BASE, { method: 'POST', body: JSON.stringify(input) });
}

/**
 * Create an app with a name and nothing built yet, so its id can go into the
 * `spaces app init --app-id` command. The first `spaces app push` adds v1.
 */
export async function createBlankArtifactApp(input: {
  title: string;
  description: string;
  icon?: string;
}): Promise<{ app: ArtifactAppDetail }> {
  return clawRequest(`${BASE}/blank`, { method: 'POST', body: JSON.stringify(input) });
}

/** Append a regenerated build. Byte-identical content is deduped server-side. */
export async function addArtifactAppVersion(
  appId: string,
  attachmentId: string,
): Promise<{ version: ArtifactAppVersionSummary; deduped?: boolean }> {
  return clawRequest(`${BASE}/${encodeURIComponent(appId)}/versions`, {
    method: 'POST',
    body: JSON.stringify({ attachmentId }),
  });
}

/** Pin a version and open it to the workspace. */
export async function publishArtifactApp(
  appId: string,
  versionId: string,
): Promise<{ app: ArtifactAppDetail }> {
  return clawRequest(`${BASE}/${encodeURIComponent(appId)}/publish`, {
    method: 'POST',
    body: JSON.stringify({ versionId }),
  });
}

/**
 * Move HEAD back to an earlier version. A pointer move, not a copy: every
 * version stays in the list, so restoring is reversible — including restoring
 * back to the build you just left.
 *
 * Does not touch the published pin. Head is what the owner and the agent work
 * on; rolling back a draft must not silently republish to the workspace.
 */
export async function restoreArtifactAppVersion(
  appId: string,
  versionId: string,
): Promise<{ app: ArtifactAppDetail; versionId: string; versionNumber: number }> {
  return clawRequest(`${BASE}/${encodeURIComponent(appId)}/restore`, {
    method: 'POST',
    body: JSON.stringify({ versionId }),
  });
}

/** Owner-only. `null` clears the icon back to the fallback mark. */
export async function updateArtifactAppIcon(
  appId: string,
  icon: string | null,
): Promise<{ app: ArtifactAppDetail }> {
  return clawRequest(`${BASE}/${encodeURIComponent(appId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ icon }),
  });
}

export async function unpublishArtifactApp(appId: string): Promise<{ app: ArtifactAppDetail }> {
  return clawRequest(`${BASE}/${encodeURIComponent(appId)}/unpublish`, { method: 'POST' });
}

/**
 * Hide an app everywhere without deleting it. Versions, storage and the publish
 * pin are kept, so unarchiving restores it exactly. Owner only; idempotent.
 */
export async function archiveArtifactApp(appId: string): Promise<{ app: ArtifactAppDetail }> {
  return clawRequest(`${BASE}/${encodeURIComponent(appId)}/archive`, { method: 'POST' });
}

/** Bring an archived app back as it was (still published if it was). Owner only. */
export async function unarchiveArtifactApp(appId: string): Promise<{ app: ArtifactAppDetail }> {
  return clawRequest(`${BASE}/${encodeURIComponent(appId)}/unarchive`, { method: 'POST' });
}

/**
 * `mine` = everything I saved; `workspace` = what others have published;
 * `archived` = my own archived apps (nothing else ever lists them).
 */
export async function listArtifactApps(
  scope: 'mine' | 'workspace' | 'archived',
): Promise<{ apps: ArtifactAppSummary[] }> {
  return clawRequest(`${BASE}?scope=${scope}`);
}

export async function getArtifactApp(appId: string): Promise<{
  app: ArtifactAppDetail;
  versions: ArtifactAppVersionSummary[];
  /** Oldest first. Empty for non-owners — restore history describes drafts they
   *  are not served. */
  restores: ArtifactAppRestoreEvent[];
}> {
  return clawRequest(`${BASE}/${encodeURIComponent(appId)}`);
}

/**
 * URL of the project files for a saved app. Non-owners are always served the
 * pinned version — the server ignores `versionId` for them — so this is safe to
 * call without knowing whether the caller owns the app.
 */
export function artifactAppPayloadUrl(appId: string, versionId?: string): string {
  const q = versionId ? `?versionId=${encodeURIComponent(versionId)}` : '';
  return `${BASE}/${encodeURIComponent(appId)}/payload${q}`;
}

/** Ranges the analytics endpoint accepts; anything else falls back to 30. */
export type ArtifactAppsAnalyticsDays = 7 | 30 | 90;

/** One IST calendar day of activity. Every day in the window is present, quiet ones as zeros. */
export interface ArtifactAppsAnalyticsDay {
  /** YYYY-MM-DD, an IST calendar day. */
  date: string;
  appsCreated: number;
  versions: number;
  runsCompleted: number;
  runsFailed: number;
  runsCancelled: number;
}

export interface ArtifactAppsAnalytics {
  range: { days: ArtifactAppsAnalyticsDays; from: string; to: string };
  /** True when a table had more rows than one request reads; figures cover the most recent only. */
  truncated: boolean;
  /** All time, across every app in the workspace (counts only). */
  totals: {
    apps: number;
    published: number;
    builders: number;
    versions: number;
    storageRecords: number;
  };
  /** Within the range. */
  period: {
    appsCreated: number;
    versions: number;
    restores: number;
    archived: number;
    agentRuns: {
      total: number;
      completed: number;
      failed: number;
      cancelled: number;
      inProgress: number;
    };
    /** Failed share of finished runs; null when none finished in the range. */
    failureRate: number | null;
  };
  /** Every app in exactly one part: the parts add up to all apps. */
  composition: { published: number; private: number; empty: number; archived: number };
  daily: ArtifactAppsAnalyticsDay[];
  /** Most active apps the caller can open (their own, or published). */
  topApps: {
    id: string;
    title: string;
    icon: string | null;
    visibility: ArtifactAppVisibility;
    isMine: boolean;
    ownerName: string | null;
    versions: number;
    agentRuns: number;
    failedRuns: number;
    storageRecords: number;
    updatedAt: string;
  }[];
  /** Latest failed agent runs the caller started, on apps they can open; one-line summaries. */
  recentErrors: {
    appId: string;
    appTitle: string;
    at: string;
    source: 'dispatch' | 'run';
    message: string;
  }[];
}

/** Apps Marketplace analytics for the caller's workspace, counted in IST calendar days. */
export async function getArtifactAppsAnalytics(
  days: ArtifactAppsAnalyticsDays,
): Promise<ArtifactAppsAnalytics> {
  return clawRequest(`${BASE}/analytics?days=${days}`);
}

export function artifactAppPictureUrl(appId: string, versionId: string): string {
  return `${CLAW_API_BASE}${BASE}/${encodeURIComponent(appId)}/versions/${encodeURIComponent(versionId)}/picture`;
}

const PICTURE_UPLOAD_TIMEOUT_MS = 30_000;

export async function uploadArtifactAppPicture(
  appId: string,
  versionId: string,
  picture: Blob,
): Promise<{ hasPicture: true }> {
  return clawRequest(
    `${BASE}/${encodeURIComponent(appId)}/versions/${encodeURIComponent(versionId)}/picture`,
    {
      method: 'PUT',
      body: picture,
      headers: { 'Content-Type': picture.type || 'image/png' },
      signal: AbortSignal.timeout(PICTURE_UPLOAD_TIMEOUT_MS),
    },
  );
}
