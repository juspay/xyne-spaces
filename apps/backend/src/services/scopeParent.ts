/**
 * The parent of a queued job: the one DB row the job's work belongs to (a call, a conversation, a
 * ticket, ...), written `kind:id` in the job's scope token. `workspaceOfParent` reads which workspace
 * that row is in, so a job can only be queued for a row of the workspace it is queued from.
 */
import type { Prisma } from '@prisma/client';

/** Each kind of row a job can belong to, with its Prisma model and primary key. */
const ROW_KINDS = {
  /** A call, named by its room name (Call.externalId), as every request about it names it. */
  call: { model: 'Call', idField: 'externalId' },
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
  userGroup: { model: 'UserGroup', idField: 'id' },
  /** A connected mailbox, calendar or social account. */
  source: { model: 'ExternalSource', idField: 'id' },
  /** An agent proactivity episode. */
  proactivityEpisode: { model: 'AgentProactivityDecision', idField: 'id' },
} as const satisfies Record<string, { model: Prisma.ModelName; idField: string }>;

type RowKind = keyof typeof ROW_KINDS;

/**
 * `workspace`: work for a whole workspace. `org`: work for an organization, in no one workspace.
 * `doc`: a y-sweet doc, by the id y-sweet knows it by (a canvas id, or a canvas's legacy view/edit access id).
 */
export type ParentKind = RowKind | 'workspace' | 'org' | 'doc';
export type Parent = { kind: ParentKind; id: string };

const PARENT_KINDS: ReadonlySet<string> = new Set<string>([...Object.keys(ROW_KINDS), 'workspace', 'org', 'doc']);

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
 * 'workspace' -> its id; 'org' -> null; 'doc' -> the workspace of the canvas the doc belongs to.
 */
export async function workspaceOfParent(p: Parent): Promise<string | null> {
  if (p.kind === 'workspace') return p.id;
  if (p.kind === 'org') return null;
  if (p.kind === 'doc') {
    const { resolveYSweetDocWorkspaceId } = await import('@/bypassAcl/ysweetServices');
    return resolveYSweetDocWorkspaceId(p.id);
  }
  const row = ROW_KINDS[p.kind];
  // Loaded on first use: the parent formats above are used where the database client is not.
  const { findWorkspaceOfRow } = await import('@/bypassAcl/scopeParentServices');
  return findWorkspaceOfRow(row.model, row.idField, p.id);
}

/** The organization `workspaceId` is in, read from the DB bypassing ACL (null if not found). */
export async function orgOfWorkspace(workspaceId: string): Promise<string | null> {
  const { findOrgOfWorkspace } = await import('@/bypassAcl/scopeParentServices');
  return findOrgOfWorkspace(workspaceId);
}
