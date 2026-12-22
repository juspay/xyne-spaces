import { db } from '@/database/client';
import {
  appSchema,
  callSchema,
  channelSchema,
  fileSchema,
  mailSchema,
  memorySchema,
  messageSchema,
  projectSchema,
  samTranscriptSchema,
  SubApp,
  ticketSchema,
  userSchema,
} from '@/vespa/src/types';
import { CallType } from '@xyne/shared';
import { asSystem, type TableName } from './base';

type Row = { id: string } | null;
type RowLookup = { table: TableName; find: (docId: string) => Promise<Row> };

const select = { id: true } as const;

/** The row a document is built from, per schema, as fetchDataBySchema reads it. A soft-deleted row is not returned. */
const SCHEMA_ROWS: Record<string, RowLookup> = {
  [userSchema]: { table: 'User', find: async (id) => await db.user.findUnique({ where: { id }, select }) },
  [channelSchema]: { table: 'Channel', find: async (id) => await db.channel.findUnique({ where: { id }, select }) },
  [messageSchema]: {
    table: 'Message',
    find: async (messageId) => {
      const row = await db.message.findFirst({ where: { messageId, isDeleted: false, visibleTo: null }, select: { messageId: true } });
      return row ? { id: row.messageId } : null;
    },
  },
  [projectSchema]: { table: 'Project', find: async (id) => await db.project.findUnique({ where: { id }, select }) },
  [ticketSchema]: { table: 'Ticket', find: async (id) => await db.ticket.findUnique({ where: { id }, select }) },
  [callSchema]: { table: 'Call', find: async (id) => await db.call.findUnique({ where: { id }, select }) },
  [mailSchema]: { table: 'Email', find: async (id) => await db.email.findUnique({ where: { id }, select }) },
  [appSchema]: { table: 'Apps', find: async (id) => await db.apps.findUnique({ where: { id }, select }) },
};

const attachmentRow: RowLookup = {
  table: 'MessageAttachment',
  find: async (id) => await db.messageAttachment.findFirst({ where: { id, isDeleted: false }, select }),
};

/** The same for the file schema, per sub-app. */
const FILE_ROWS: Record<SubApp, RowLookup> = {
  [SubApp.CANVAS]: { table: 'Canvas', find: async (id) => await db.canvas.findUnique({ where: { id }, select }) },
  // A transcript document goes when its call is deleted or its transcript is unlinked from the call. A recording has
  // one from the moment it ends, before any transcript.
  [SubApp.TRANSCRIPT]: {
    table: 'Call',
    find: async (id) => {
      const call = await db.call.findUnique({
        where: { id },
        select: { id: true, transcript: true, callType: true, metadata: true },
      });
      if (!call) return null;
      if (call.transcript) return { id: call.id };
      const unlinked = !!(call.metadata as { unlinkedTranscript?: unknown } | null)?.unlinkedTranscript;
      return call.callType === CallType.HEADLESS && !unlinked ? { id: call.id } : null;
    },
  },
  [SubApp.RCA]: { table: 'RCA', find: async (id) => await db.rCA.findUnique({ where: { id }, select }) },
  [SubApp.COLLECTIONS]: {
    table: 'CollectionItem',
    // Deletes name the item by its id; the indexed document is keyed by the file id.
    find: async (docId) =>
      await db.collectionItem.findFirst({
        where: { deletedAt: null, OR: [{ id: docId }, { fileId: docId, isLatest: true }] },
        select,
      }),
  },
  [SubApp.CHAT_ATTACHMENT]: attachmentRow,
  [SubApp.TICKET_ATTACHMENT]: attachmentRow,
};

/** Schemas whose documents are not built from a table: their delete always runs. */
const SCHEMAS_WITHOUT_ROWS: ReadonlySet<string> = new Set([memorySchema, samTranscriptSchema]);

/**
 * The lookups for a job, or null for a schema or sub-app this file does not know. A file job that names no sub-app may
 * be any kind of file: every file table is looked at once.
 */
function rowLookups(schema: string, app?: string | null): RowLookup[] | null {
  if (schema !== fileSchema) {
    const lookup = SCHEMA_ROWS[schema];
    return lookup ? [lookup] : null;
  }
  if (app) {
    const lookup = FILE_ROWS[app as SubApp];
    return lookup ? [lookup] : null;
  }
  return [...new Set(Object.values(FILE_ROWS))];
}

export interface IndexDeleteJob {
  schema: string;
  docId: string;
  app?: string | null;
}

/**
 * Why a delete job must not remove its document from the search index, or null when it may: the row the document is
 * built from is still there. Delete jobs must be queued after their row is deleted or soft-deleted (and that change
 * committed), so one that arrives while the row exists is not for this document. The row is looked up in every
 * workspace: the job does not say reliably which one it is in.
 *
 * A schema with no table (SCHEMAS_WITHOUT_ROWS) leaves the delete to run. Any other schema or sub-app that has no
 * lookup here is refused, so a newly indexed table has to be added to the maps above before its documents can be
 * deleted through a job.
 */
export async function indexDeleteSkipReason(job: IndexDeleteJob): Promise<string | null> {
  if (SCHEMAS_WITHOUT_ROWS.has(job.schema)) {
    return null;
  }
  const lookups = rowLookups(job.schema, job.app);
  if (!lookups) {
    return `no row lookup for ${job.schema}${job.app ? `/${job.app}` : ''}`;
  }
  const rows = await asSystem(
    lookups.map((lookup) => lookup.table),
    'index delete: whether the row a document id is built from still exists, whichever workspace it is in',
    async () => await Promise.all(lookups.map((lookup) => lookup.find(job.docId))),
  );
  return rows.some((row) => row !== null) ? `row of ${job.schema}/${job.docId} still exists` : null;
}

/**
 * Whether a worker leaves a delete job's document in place. A delete that is not allowed fails its earlier attempts,
 * so one queued just before its row's delete committed still removes the document on a retry; on the last attempt it
 * is skipped with a warning.
 */
export async function skipIndexDelete(
  job: { id?: unknown; data: IndexDeleteJob; attemptsMade: number; opts: { attempts?: number } },
  warn: (message: string) => void,
): Promise<boolean> {
  const reason = await indexDeleteSkipReason(job.data);
  if (!reason) {
    return false;
  }
  if (job.attemptsMade + 1 < (job.opts.attempts ?? 1)) {
    throw new Error(`Index delete not allowed yet (Job ID: ${job.id}): ${reason}`);
  }
  warn(`Skipping delete (Job ID: ${job.id}): ${reason}`);
  return true;
}
