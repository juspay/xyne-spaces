/**
 * The parent of a queued job: the one DB row the job's work belongs to (a call, a conversation, a
 * ticket, ...), written `kind:id` in the job's scope token. `workspaceOfParent` reads which workspace
 * that row is in, so a job can only be queued for a row of the workspace it is queued from.
 */
import type { Prisma } from '@prisma/client';

/** Each kind of row a job can belong to, with its Prisma model and the column that names it. */
const ROW_KINDS = {
  /** A call, named by its room name (Call.externalId), as every request about it names it. */
  call: { model: 'Call', idField: 'externalId' },
  /** A call by its row id (Call.id), as its search documents (call, transcript) name it. */
  callRow: { model: 'Call', idField: 'id' },
  conversation: { model: 'Conversation', idField: 'conversationId' },
  ticket: { model: 'Ticket', idField: 'id' },
  message: { model: 'Message', idField: 'messageId' },
  recording: { model: 'CallRecording', idField: 'id' },
  canvas: { model: 'Canvas', idField: 'id' },
  email: { model: 'Email', idField: 'id' },
  /** A collection (knowledge base) an import or index job fills. */
  collection: { model: 'Collection', idField: 'id' },
  /** A file in a collection. */
  file: { model: 'CollectionItem', idField: 'id' },
  /** A file in a collection by its file id, shared by all its versions, as its search document names it. */
  collectionFile: { model: 'CollectionItem', idField: 'fileId' },
  /** A file attached to a message or ticket. */
  attachment: { model: 'MessageAttachment', idField: 'id' },
  /** A run of a workflow or automation. */
  workflowRun: { model: 'WorkflowExecution', idField: 'id' },
  /** A workflow or automation rule: its cron schedule and backfills. */
  workflow: { model: 'Workflow', idField: 'id' },
  scheduledMessage: { model: 'ScheduledMessage', idField: 'id' },
  delayedMessage: { model: 'DelayedMessage', idField: 'id' },
  notification: { model: 'Notification', idField: 'id' },
  /** A workspace member (users are per workspace). */
  user: { model: 'User', idField: 'id' },
  channel: { model: 'Channel', idField: 'id' },
  board: { model: 'Board', idField: 'id' },
  project: { model: 'Project', idField: 'id' },
  /** A Xyne App. */
  app: { model: 'Apps', idField: 'id' },
  rca: { model: 'RCA', idField: 'id' },
  userGroup: { model: 'UserGroup', idField: 'id' },
  /** A connected mailbox, calendar or social account. */
  source: { model: 'ExternalSource', idField: 'id' },
  /** An agent proactivity episode. */
  proactivityEpisode: { model: 'AgentProactivityDecision', idField: 'id' },
  /** A workspace login (an auth session's access row): only the sign-out cleanup of its keys names it. */
  workspaceLogin: { model: 'AuthSessionWorkspaceAccess', idField: 'id' },
} as const satisfies Record<string, { model: Prisma.ModelName; idField: string }>;

type RowKind = keyof typeof ROW_KINDS;

/**
 * A row kind, or `doc`: a y-sweet doc, by the id y-sweet knows it by (a canvas id, or a canvas's legacy view/edit
 * access id). A parent is always one record: never a whole workspace or org.
 */
export type ParentKind = RowKind | 'doc';
export type Parent = { kind: ParentKind; id: string };

/** The kind only sign-out names: no job is queued for it and no token is derived for it (jobScopeHooks, scope-token). */
export const SIGN_OUT_PARENT_KIND = 'workspaceLogin' satisfies ParentKind;

const PARENT_KINDS: ReadonlySet<string> = new Set<string>([...Object.keys(ROW_KINDS), 'doc']);

export function isParentKind(kind: string): kind is ParentKind {
  return PARENT_KINDS.has(kind);
}

export function formatParent(p: Parent): string {
  return `${p.kind}:${p.id}`;
}

/** The inverse of formatParent; null for an unknown kind or a malformed value. */
export function parseParent(s: string): Parent | null {
  const at = s.indexOf(':');
  if (at <= 0 || at === s.length - 1) return null;
  const kind = s.slice(0, at);
  const id = s.slice(at + 1);
  if (!isParentKind(kind) || id.trim() !== id) return null;
  return { kind, id };
}

/**
 * The workspace the parent row is in, read from the DB bypassing ACL (null if not found).
 * 'doc' -> the workspace of the canvas the doc belongs to.
 */
export async function workspaceOfParent(p: Parent): Promise<string | null> {
  if (p.kind === 'doc') {
    const { resolveYSweetDocWorkspaceId } = await import('@/bypassAcl/ysweetServices');
    return resolveYSweetDocWorkspaceId(p.id);
  }
  const row = ROW_KINDS[p.kind];
  // Loaded on first use: the parent formats above are used where the database client is not.
  const { findWorkspaceOfRow } = await import('@/bypassAcl/scopeParentServices');
  return findWorkspaceOfRow(row.model, row.idField, p.id);
}
