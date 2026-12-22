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

type RowWorkspace = { workspaceId: string | null } | null;
type RowLookup = { table: TableName; find: (docId: string) => Promise<RowWorkspace> };

const select = { workspaceId: true } as const;

/** The row behind a document id, per schema, as fetchDataBySchema reads it. A soft-deleted row is not returned. */
const SCHEMA_ROWS: Record<string, RowLookup> = {
  [userSchema]: { table: 'User', find: async (id) => await db.user.findUnique({ where: { id }, select }) },
  [channelSchema]: { table: 'Channel', find: async (id) => await db.channel.findUnique({ where: { id }, select }) },
  [messageSchema]: {
    table: 'Message',
    find: async (messageId) => await db.message.findFirst({ where: { messageId, isDeleted: false }, select }),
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
  [SubApp.TRANSCRIPT]: { table: 'Call', find: async (id) => await db.call.findUnique({ where: { id }, select }) },
  [SubApp.RCA]: { table: 'RCA', find: async (id) => await db.rCA.findUnique({ where: { id }, select }) },
  [SubApp.COLLECTIONS]: {
    table: 'CollectionItem',
    find: async (fileId) =>
      await db.collectionItem.findFirst({ where: { fileId, isLatest: true, deletedAt: null }, select }),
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
  workspaceId?: string | null;
}

/**
 * Why a delete job must not remove its document from the search index, or null when it may: the document's row is
 * still there and belongs to a workspace other than the job's. A row that is gone or soft-deleted, a row in the job's
 * own workspace, and a schema with no table (memory, SAM transcript) all leave the delete to run. The row is looked up
 * in every workspace, since the job's scope would hide exactly the row this is about.
 */
export async function indexDeleteSkipReason(job: IndexDeleteJob): Promise<string | null> {
  const lookups = rowLookups(job.schema, job.app);
  if (lookups.length === 0) {
    return null;
  }
  const rows = await asSystem(
    lookups.map((lookup) => lookup.table),
    'index delete: find the workspace of the row a document id still belongs to, whichever workspace that is',
    async () => await Promise.all(lookups.map((lookup) => lookup.find(job.docId))),
  );
  const jobWorkspaceId = job.workspaceId || null;
  for (const row of rows) {
    if (row?.workspaceId && row.workspaceId !== jobWorkspaceId) {
      return `row of ${job.schema}/${job.docId} still exists in workspace ${row.workspaceId}; job workspace: ${jobWorkspaceId ?? 'none'}`;
    }
  }
  return null;
}
