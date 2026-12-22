import { db } from '@/database/client';
import {
  appSchema,
  callSchema,
  channelSchema,
  fileSchema,
  mailSchema,
  messageSchema,
  projectSchema,
  SubApp,
  ticketSchema,
  userSchema,
} from '@/vespa/src/types';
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
      const row = await db.message.findFirst({ where: { messageId, isDeleted: false }, select: { messageId: true } });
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
  // A transcript document goes when its call is deleted or its transcript is unlinked from the call.
  [SubApp.TRANSCRIPT]: {
    table: 'Call',
    find: async (id) => await db.call.findFirst({ where: { id, transcript: { not: null } }, select }),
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

/** A file job that names no sub-app may be any kind of file: every file table is looked at once. */
function rowLookups(schema: string, app?: string | null): RowLookup[] {
  if (schema !== fileSchema) {
    const lookup = SCHEMA_ROWS[schema];
    return lookup ? [lookup] : [];
  }
  if (app) {
    const lookup = FILE_ROWS[app as SubApp];
    return lookup ? [lookup] : [];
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
 * built from is still there. Delete jobs are queued after their row is deleted or soft-deleted, so one that arrives
 * while the row exists is not for this document. A schema with no table (memory, SAM transcript) leaves the delete to
 * run. The row is looked up in every workspace: the job does not say reliably which one it is in.
 */
export async function indexDeleteSkipReason(job: IndexDeleteJob): Promise<string | null> {
  const lookups = rowLookups(job.schema, job.app);
  if (lookups.length === 0) {
    return null;
  }
  const rows = await asSystem(
    lookups.map((lookup) => lookup.table),
    'index delete: whether the row a document id is built from still exists, whichever workspace it is in',
    async () => await Promise.all(lookups.map((lookup) => lookup.find(job.docId))),
  );
  return rows.some((row) => row !== null) ? `row of ${job.schema}/${job.docId} still exists` : null;
}
