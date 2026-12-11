/**
 * Spaces canvases, calls, knowledge-base files and workflows, read through their Claw routes
 * (/api/canvas/claw, /api/calls/claw, /api/collections/claw, /api/automations/claw): typed reads
 * with the caller's ACL, of the `canvas`, `call`, `callParticipant`,
 * `collectionItem`, `workflow` and `workflowExecution` models.
 */

import type { SpacesAuthContext } from "../xyne-spaces-client.js";
import { byIdChunks, chunks, clawGet, orNull, queryString } from "./read.js";

/** Id lookups go in chunks of this many (the routes' limit), to keep each URL short. */
const ID_CHUNK = 200;

// ── Canvases (/api/canvas/claw) ──────────────────────────────────────

export interface ClawCanvas {
  id: string;
  /** A keyed canvas's blob is encrypted under this workspace's key. */
  workspaceId: string;
  /** Sealed in Spaces. */
  title: string | null;
  /** Canvas or Quarto. */
  docType: string;
  visibility: string;
  channelId: string | null;
  createdBy: string;
  viewAccessId: string | null;
  lastEditedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** `metadata.source`: what made a generated canvas (call_prd, xyne_auto_rca, ...); null on a person's. */
  source: string | null;
  /** With `withContent`: the stored document (BlockNote JSON, or a keyed canvas's encrypted blob). */
  content?: unknown;
}

/** Which canvases: every filter given must match. */
export interface ClawCanvasFilters {
  /** At most 200 (getClawCanvasesByIds takes any number); every match is returned, `limit` and `offset` do not apply. */
  ids?: string[] | undefined;
  /** At most 200 (getClawCanvasesByViewAccessIds takes any number), like `ids`. */
  viewAccessIds?: string[] | undefined;
  channelId?: string | undefined;
  projectId?: string | undefined;
  /** `none`: the canvases in no folder. */
  folderId?: string | undefined;
  visibility?: "PUBLIC" | "PRIVATE" | undefined;
  createdBy?: string | undefined;
  /** Canvases this user is an OWNER or EDITOR participant of. */
  editorId?: string | undefined;
  /** Only the canvases the caller starred. */
  starred?: boolean | undefined;
  updatedFrom?: string | Date | undefined;
  updatedTo?: string | Date | undefined;
}

export interface ClawCanvasListParams extends ClawCanvasFilters {
  /** Leave out generated canvases with these `source`s (checked over the 1000 latest matches). */
  excludeSources?: string[] | undefined;
  withContent?: boolean | undefined;
  /** 1–200, default 50. */
  limit?: number | undefined;
  offset?: number | undefined;
}

/** One page of the canvases the caller can read that match, last updated first (GET /api/canvas/claw). */
export async function listClawCanvases(params: ClawCanvasListParams = {}, auth?: SpacesAuthContext): Promise<ClawCanvas[]> {
  // No ids is no canvases, never every canvas.
  if (params.ids?.length === 0 || params.viewAccessIds?.length === 0) return [];
  return (await clawGet<{ canvases: ClawCanvas[] }>(`/api/canvas/claw${queryString({ ...params })}`, auth)).canvases;
}

/** How many canvases the caller can read match (GET /api/canvas/claw/count). */
export async function countClawCanvases(filters: ClawCanvasFilters = {}, auth?: SpacesAuthContext): Promise<number> {
  if (filters.ids?.length === 0 || filters.viewAccessIds?.length === 0) return 0;
  return (await clawGet<{ count: number }>(`/api/canvas/claw/count${queryString({ ...filters })}`, auth)).count;
}

async function canvasesBy(key: "ids" | "viewAccessIds", ids: Iterable<string>, auth?: SpacesAuthContext): Promise<ClawCanvas[]> {
  const pages = await Promise.all(
    chunks(ids, ID_CHUNK).map((chunk) => listClawCanvases(key === "ids" ? { ids: chunk } : { viewAccessIds: chunk }, auth)),
  );
  return pages.flat();
}

/** The given canvases the caller can read, any number of ids (in chunks). */
export async function getClawCanvasesByIds(ids: Iterable<string>, auth?: SpacesAuthContext): Promise<ClawCanvas[]> {
  return canvasesBy("ids", ids, auth);
}

/** The canvases the given view links open, that the caller can read, any number of them (in chunks). */
export async function getClawCanvasesByViewAccessIds(
  viewAccessIds: Iterable<string>,
  auth?: SpacesAuthContext,
): Promise<ClawCanvas[]> {
  return canvasesBy("viewAccessIds", viewAccessIds, auth);
}

// ── Calls (/api/calls/claw) ──────────────────────────────────────────

export interface ClawCallParticipant {
  userId: string;
  /** An external guest's name. */
  displayName: string | null;
  isExternal: boolean;
  /** INVITED, REQUESTED, ACCEPTED; null once declined or left. */
  response: string | null;
  meetingStatus: string;
}

export interface ClawCall {
  id: string;
  /** The id the call links and the transcript and recording routes take. */
  externalId: string;
  /** Sealed in Spaces. */
  title: string | null;
  description: string | null;
  /** VIDEO, AUDIO, HEADLESS (a recording). */
  callType: string;
  status: string;
  channelId: string | null;
  organizerId: string | null;
  createdByUserId: string;
  /** Sealed in Spaces. */
  aiSummary: string | null;
  /** A transcript is stored: /api/calls/claw/<externalId>/download-transcript reads it. */
  hasTranscript: boolean;
  startsAt: string | null;
  endsAt: string | null;
  startedAt: string;
  lastActivityAt: string;
  isRecurring: boolean;
  recurrenceRule: string | null;
  roomLink: string | null;
  /** The call's Spaces thread (`metadata.conversationId`), when it has one. */
  conversationId: string | null;
  participants: ClawCallParticipant[];
}

/** A user the calls name (organizer, creator, participant) that the caller can see. */
export interface ClawCallUser {
  id: string;
  name: string;
  email: string;
}

export interface ClawCallListParams {
  channelId?: string | undefined;
  /** Any of these: PENDING, SCHEDULED, ACTIVE, IN_PROGRESS, ENDED, CANCELLED. */
  status?: string[] | undefined;
  callType?: "VIDEO" | "AUDIO" | "HEADLESS" | undefined;
  callOrigin?: "CHANNEL" | "CONVERSATION" | "GOOGLE_CALENDAR" | "MICROSOFT_CALENDAR" | undefined;
  organizerId?: string | undefined;
  createdByUserId?: string | undefined;
  /** Calls someone else started; ignored with `createdByUserId`. */
  notCreatedByUserId?: string | undefined;
  /** Calls this user is a participant of. */
  participantId?: string | undefined;
  /** Started at or after. */
  startedFrom?: string | Date | undefined;
  /** Started at or before. */
  startedTo?: string | Date | undefined;
  isRecurring?: boolean | undefined;
  /** 1–100, default 50. */
  limit?: number | undefined;
  offset?: number | undefined;
}

/** One page of the calls the caller can see that match, latest activity first, with their participants (GET /api/calls/claw). */
export async function listClawCalls(
  params: ClawCallListParams = {},
  auth?: SpacesAuthContext,
): Promise<{ calls: ClawCall[]; users: ClawCallUser[] }> {
  return (await clawGet(`/api/calls/claw${queryString({ ...params })}`, auth)) as {
    calls: ClawCall[];
    users: ClawCallUser[];
  };
}

/** One call by its id or its externalId (GET /api/calls/claw/:callId); null when the caller can see none. */
export async function getClawCall(
  callId: string,
  auth?: SpacesAuthContext,
): Promise<{ call: ClawCall; users: ClawCallUser[] } | null> {
  return orNull(clawGet<{ call: ClawCall; users: ClawCallUser[] }>(`/api/calls/claw/${encodeURIComponent(callId)}`, auth));
}

// ── Knowledge-base files (/api/collections/claw) ─────────────────────

export interface ClawCollectionItem {
  /** The id the KB file viewer, downloads and picker take. */
  id: string;
  /** The stable file id shared by every version (Vespa's doc id). */
  fileId: string;
}

/** The current version of each file (by `fileId`) the caller can read, any number of ids (GET /api/collections/claw/items, in chunks). */
export function getClawCollectionItemsByFileIds(fileIds: Iterable<string>, auth?: SpacesAuthContext): Promise<ClawCollectionItem[]> {
  return byIdChunks<ClawCollectionItem>("/api/collections/claw/items", "fileIds", fileIds, ID_CHUNK, "items", auth);
}

// ── Workflows and automations (/api/automations/claw) ────────────────

export interface ClawWorkflow {
  id: string;
  workflowName: string | null;
  status: string;
  /** The trigger's event; `NO_OP` on a workflow that is not an automation. */
  eventType: string;
  /** An automation's trigger type and the channels it is scoped to; null when the config has no trigger. */
  trigger: { type: string; channelIds: string[] } | null;
  stepCount: number;
  /** Who wrote this version (an edit of an approved automation is a new version, stamped with the editor). */
  authorId: string | null;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClawWorkflowListParams {
  /** The name, ignoring case. */
  name?: string | undefined;
  /** Part of the name, ignoring case. */
  nameContains?: string | undefined;
  /** Only workflows with a name. */
  named?: boolean | undefined;
  workflowType?: string | undefined;
  /** Any of these statuses. */
  statuses?: string[] | undefined;
  /** Any of these trigger events. */
  eventTypes?: string[] | undefined;
  /** Workflows whose config mentions this id anywhere (a text match). */
  referencesId?: string | undefined;
  /** Which timestamp `from` and `to` apply to (default createdAt). */
  dateField?: "createdAt" | "updatedAt" | undefined;
  from?: string | Date | undefined;
  to?: string | Date | undefined;
  /** 1–500, default 50. */
  limit?: number | undefined;
  offset?: number | undefined;
}

/** One page of the workspace's workflows that match, last updated first (GET /api/automations/claw/workflows). */
export async function listClawWorkflows(
  params: ClawWorkflowListParams = {},
  auth?: SpacesAuthContext,
): Promise<ClawWorkflow[]> {
  return (await clawGet<{ workflows: ClawWorkflow[] }>(`/api/automations/claw/workflows${queryString({ ...params })}`, auth)).workflows;
}

export interface ClawWorkflowStats {
  /** Exact: counted in the database. */
  totalRuns: number;
  /** Most runs first. */
  byStatus: Array<{ status: string; count: number }>;
  /** The ten users who started the most runs. */
  topUsers: Array<{ userId: string; count: number }>;
  firstRunAt: string | null;
  lastRunAt: string | null;
}

/**
 * The runs since `since` of the given workflows (at most 50) or of a workflow type, top-level only
 * unless `includeChildren` (GET /api/automations/claw/workflow-stats).
 */
export async function getClawWorkflowStats(
  params: {
    workflowIds?: string[] | undefined;
    workflowType?: string | undefined;
    since: string | Date;
    includeChildren?: boolean | undefined;
  },
  auth?: SpacesAuthContext,
): Promise<ClawWorkflowStats> {
  return (await clawGet(`/api/automations/claw/workflow-stats${queryString({ ...params })}`, auth)) as ClawWorkflowStats;
}
