import {
  plainIndexSecurity,
  type BuildDeps,
  type DocFields,
  type IndexJob,
  type IndexSecurity,
  type Shaper,
  type VespaWriter,
} from '@xyne/orchestrator';
import { sealForVespaGateway } from '@/services/encryption/transformForRecipient';
import type { BatchResult } from '@/vespa/src/client/vespaClient';
import {
  appSchema,
  callSchema,
  channelSchema,
  fileSchema,
  mailSchema,
  messageSchema,
  projectSchema,
  ticketSchema,
  userSchema,
  type InsertDocument,
  type VespaSchema,
} from '@/vespa/src/types';
import type { ChannelRow } from './fetchChannel';
import type { MessageRow } from './fetchMessage';
import type { TicketRow, TicketThreadRow } from './fetchTicket';
import { buildChannelDoc } from './buildChannelDoc';
import { applyFileContent, type FileParts } from './fileContent';
import { shapeMessage } from './shapeMessage';
import { shapeTicket, shapeTicketThread } from './shapeTicket';

/*
 * The second half of the pipeline: a fetched row -> its document, shaped, protected for the Vespa gateway and written.
 * It reads no database: in the indexing network the orchestrator runs it on the rows the worker pushes; in one
 * network the worker runs it in process. Messages and tickets are shaped behind the encryption service, files have their
 * content fetched (storage, the encryption service); every other schema arrives as its document, mapped by the worker
 * from the database (Prebuilt).
 */

/** A document the worker mapped whole from the database: nothing in it needs the encryption service or storage. */
export type Prebuilt = { doc: DocFields };

/** Where documents are written: crudService's calls, from the orchestrator or, in one network, the worker. */
export interface VespaTarget {
  insert(documents: InsertDocument[], schema: VespaSchema, options?: { workspaceId?: string }): Promise<BatchResult[]>;
  update(
    updates: { docId: string; fields: DocFields; workspaceId?: string }[],
    schema: VespaSchema,
    options?: { create?: boolean },
  ): Promise<BatchResult[]>;
  delete(docId: string, schema: VespaSchema): Promise<void>;
}

function shapeMessageRow(row: DocFields): Promise<DocFields> {
  return shapeMessage(row as MessageRow);
}

/** A whole ticket, or (from a thread sync) only its thread's fields. */
function shapeTicketRow(row: DocFields): Promise<DocFields> {
  if (row.threadOnly === true) {
    return shapeTicketThread(row as TicketThreadRow);
  }
  return shapeTicket(row as TicketRow);
}

// Channels index no encrypted column, so their documents are built straight from the row.
function buildChannelRow(row: DocFields): DocFields {
  return buildChannelDoc(row as ChannelRow);
}

/** A file's document from the worker, with its content fetched here (storage, the encryption service). */
async function shapeFileParts(row: DocFields): Promise<DocFields> {
  const doc = await applyFileContent(row as FileParts);
  return { ...doc } as DocFields;
}

function prebuiltDoc(row: DocFields): DocFields {
  return (row as Prebuilt).doc;
}

function shapers(): Record<string, Shaper> {
  return {
    [messageSchema]: shapeMessageRow,
    [ticketSchema]: shapeTicketRow,
    [channelSchema]: buildChannelRow,
    [fileSchema]: shapeFileParts,
    [userSchema]: prebuiltDoc,
    [projectSchema]: prebuiltDoc,
    [appSchema]: prebuiltDoc,
    [callSchema]: prebuiltDoc,
    [mailSchema]: prebuiltDoc,
  };
}

/**
 * Shapes as the plain security does; then a document still carrying the encryption service's ciphertext (read as stored,
 * or composed) is re-encrypted to the Vespa gateway, which opens it before hashing.
 */
function gatewaySealed(security: IndexSecurity): IndexSecurity {
  async function protect(job: IndexJob, doc: DocFields): Promise<DocFields> {
    const protectedDoc = await security.protect(job, doc);
    const workspaceId = typeof protectedDoc.workspaceId === 'string' && protectedDoc.workspaceId ? protectedDoc.workspaceId : job.workspaceId;
    return sealForVespaGateway(protectedDoc, { workspaceId });
  }
  return { ...security, protect };
}

/** The workspace of the row a document was built from. */
function workspaceOfRow(schema: string, row: DocFields): string | undefined {
  if (schema === messageSchema) {
    return (row as MessageRow).message.workspaceId;
  }
  if (schema === ticketSchema) {
    return (row as TicketRow).ticket.workspaceId;
  }
  if (schema === channelSchema) {
    return (row as ChannelRow).workspaceId;
  }
  const doc = (row as Prebuilt).doc as { workspaceId?: string | null } | undefined;
  return doc?.workspaceId || undefined;
}

/**
 * The workspace a document is written under, sent so the encryption gateway need not read Vespa. As the Vespa worker
 * picks it: the document's own workspaceId, else its row's; the job's only when neither has one.
 */
function writeWorkspaceOf(job: IndexJob, doc: DocFields, row: DocFields): string | undefined {
  if (typeof doc.workspaceId === 'string' && doc.workspaceId) {
    return doc.workspaceId;
  }
  const rowWorkspace = workspaceOfRow(job.schema, row);
  if (rowWorkspace) {
    return rowWorkspace;
  }
  if (job.workspaceId) {
    return job.workspaceId;
  }
  return undefined;
}

/** Writes as the Vespa worker does: a feed inserts, an update assigns (upserting with `create`), a delete removes. */
function vespaWriter(target: VespaTarget): VespaWriter {
  async function write(job: IndexJob, doc: DocFields, row: DocFields): Promise<void> {
    const schema = job.schema as VespaSchema;
    const workspaceId = writeWorkspaceOf(job, doc, row);

    let result;
    if (job.jobType === 'update') {
      const update: { docId: string; fields: DocFields; workspaceId?: string } = { docId: job.docId, fields: doc };
      if (workspaceId) {
        update.workspaceId = workspaceId;
      }
      const updateOptions = job.create ? { create: true } : undefined;
      [result] = await target.update([update], schema, updateOptions);
    } else {
      [result] = await target.insert([doc as unknown as InsertDocument], schema, { workspaceId });
    }

    if (!result?.success) {
      throw new Error(`Failed to write ${schema}/${job.docId}: ${result?.error}`);
    }
  }

  async function remove(job: IndexJob): Promise<void> {
    await target.delete(job.docId, job.schema as VespaSchema);
  }

  return { write, delete: remove };
}

/** What buildDocument needs to shape, protect and write to `target`. */
export function documentBuildDeps(target: VespaTarget): BuildDeps {
  return { security: gatewaySealed(plainIndexSecurity(shapers())), vespa: vespaWriter(target) };
}
