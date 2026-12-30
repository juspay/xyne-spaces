import {
  createOrchestratorClient,
  FILE_INDEX_PATH,
  INDEX_PATH,
  type DocFields,
  type IndexItem,
  type IndexJob,
  type OrchestratorClient,
  type WriteItem,
} from '@xyne/orchestrator';
import { config } from '@/config/env';
import vespaClient from '@/vespa/client';
import { fileSchema, type InsertDocument, type VespaSchema } from '@/vespa/src/types';
import { sealForVespaGateway } from '@/services/encryption/transformForRecipient';
import { orchestratorSigner } from './orchestratorSigner';
import { scopeTokenFor } from '@/services/scopeHeaders';
import { encodeRow } from './wireRow';

/*
 * The app network's way to Vespa. With ORCHESTRATOR_URL (indexing in its own network), the lanes send each fetched row
 * to the orchestrator, which builds the document and writes it (buildInOrchestrator), and every other Vespa write and
 * document read goes there too (orchestratorWrites). Two ways in: files to POST /index-files
 * (ORCHESTRATOR_FILE_PUSH_WINDOW), everything else to POST /index (ORCHESTRATOR_PUSH_WINDOW); lane builds and other
 * writes (thread syncs, memory, ...) each have their own window of that size, so a big thread sync never holds up
 * live indexing.
 * Without it, everything is written to Vespa from this process.
 */

/**
 * How long one file may take: Enc's extraction alone may take EXTRACTOR_FILE_TIMEOUT_MS (5 minutes by default), then
 * the gateway embeds every chunk and Enc turns the twins into DEK. Waiting less makes the worker give up and redo a
 * file the orchestrator is still writing.
 */
const FILE_TIMEOUT_MS = 15 * 60 * 1000;

/** What a request is for: lane builds and every other write each have their own window, so neither waits on the other. */
type Use = 'build' | 'write';

const clients = new Map<string, OrchestratorClient>();

/**
 * The orchestrator's way in for a schema and use: files go to POST /index-files with ORCHESTRATOR_FILE_PUSH_WINDOW and
 * a longer timeout, everything else to POST /index with ORCHESTRATOR_PUSH_WINDOW. Null when ORCHESTRATOR_URL is unset.
 */
function orchestratorClient(schema: string, use: Use = 'write'): OrchestratorClient | null {
  const url = config.vespa.orchestratorUrl;
  if (!url) {
    return null;
  }
  const isFile = schema === fileSchema;
  const key = `${use}:${isFile ? 'file' : 'normal'}`;
  let client = clients.get(key);
  if (!client) {
    const signer = orchestratorSigner();
    const access = { ...(config.vespa.orchestratorToken ? { token: config.vespa.orchestratorToken } : {}), ...(signer ? { signer } : {}) };
    if (isFile) {
      client = createOrchestratorClient({ url, ...access, window: config.vespa.orchestratorFilePushWindow, path: FILE_INDEX_PATH, timeoutMs: FILE_TIMEOUT_MS });
    } else {
      client = createOrchestratorClient({ url, ...access, window: config.vespa.orchestratorPushWindow, path: INDEX_PATH });
    }
    clients.set(key, client);
  }
  return client;
}

/** Whether documents are built and written by the orchestrator rather than in this process. */
export function buildsInOrchestrator(): boolean {
  return Boolean(config.vespa.orchestratorUrl);
}

function remote(schema: string): OrchestratorClient {
  const target = orchestratorClient(schema, 'build');
  if (!target) {
    throw new Error('ORCHESTRATOR_URL is not set');
  }
  return target;
}

/** Sends a fetched row to the orchestrator to build (shape, protect, write); resolves once it is written. */
export function buildInOrchestrator(job: IndexJob, row: DocFields): Promise<void> {
  return remote(job.schema).push(withScope({ op: 'build', schema: job.schema, docId: job.docId, job, row: encodeRow(row) }, job.workspaceId));
}

/**
 * `item` with the token of the work sending it (scopeTokenFor: the running job's, or one signed here for the job's or
 * scope's record; the request user's access token only when there is no record to sign for), which the orchestrator
 * passes on with every call the item makes. Throws when the item names another workspace than the job.
 */
function withScope<T extends IndexItem>(item: T, workspaceId: string | undefined): T {
  const scope = scopeTokenFor({ workspaceId: workspaceId || undefined, noUserToken: true });
  return scope ? { ...item, scope } : item;
}

type DocumentUpdate = { docId: string; fields: DocFields; workspaceId?: string };
type WriteResult = { docId: string; success: boolean; error?: string };

/** The workspace a document names in its own `workspaceId` field, as the gateway reads it. */
function ownWorkspace(fields: DocFields): string | undefined {
  const workspaceId = fields.workspaceId;
  if (typeof workspaceId === 'string' && workspaceId) {
    return workspaceId;
  }
  return undefined;
}

/** Every item pushed at once (the client windows them); one result per item, a failed one never failing the rest. */
async function pushAll(target: OrchestratorClient, items: WriteItem[]): Promise<WriteResult[]> {
  const settled = await Promise.allSettled(items.map(item => target.push(item)));
  return settled.map((outcome, index) => {
    const docId = items[index].docId;
    if (outcome.status === 'fulfilled') {
      return { docId, success: true };
    }
    const reason = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
    return { docId, success: false, error: reason };
  });
}

async function insert(documents: InsertDocument[], schema: VespaSchema, options?: { workspaceId?: string }): Promise<WriteResult[]> {
  const target = orchestratorClient(schema);
  if (!target) {
    return vespaClient.crudService.insert(documents, schema, options);
  }
  const items = documents.map(document => {
    const fields = document as unknown as DocFields;
    const item: WriteItem = { op: 'put', schema, docId: document.docId, fields };
    const workspaceId = options?.workspaceId ?? ownWorkspace(fields);
    if (workspaceId) {
      item.workspaceId = workspaceId;
    }
    return withScope(item, workspaceId);
  });
  return pushAll(target, items);
}

async function update(updates: DocumentUpdate[], schema: VespaSchema, options?: { create?: boolean }): Promise<WriteResult[]> {
  const target = orchestratorClient(schema);
  if (!target) {
    return vespaClient.crudService.update(updates, schema, options);
  }
  const items = updates.map(({ docId, fields, workspaceId }) => {
    const item: WriteItem = { op: 'update', schema, docId, fields };
    const workspace = workspaceId ?? ownWorkspace(fields);
    if (workspace) {
      item.workspaceId = workspace;
    }
    if (options?.create) {
      item.create = true;
    }
    return withScope(item, workspace);
  });
  return pushAll(target, items);
}

/** `workspaceId`: the workspace it is deleted for. The orchestrator refuses a document of another one. */
async function remove(docId: string, schema: VespaSchema, workspaceId: string | undefined): Promise<void> {
  const target = orchestratorClient(schema);
  if (!target) {
    await vespaClient.crudService.delete(docId, schema);
    return;
  }
  await target.push({ op: 'delete', schema, docId, ...(workspaceId ? { workspaceId } : {}) });
}

export { BRAIN_SCHEMAS } from './brainSchemas';

type BrainWrite =
  | { op: 'put'; fields: DocFields }
  | { op: 'delete'; ownerId: string };

/**
 * A Brain document write under its explicit id: to the orchestrator when ORCHESTRATOR_URL is set (it seals the
 * fields for the gateway and writes them), else from this process through the gateway. `fields` may carry the
 * encryption service's ciphertext (sealed values); the local path re-wraps it for the gateway first.
 */
export async function writeBrainDocument(
  schema: string,
  id: string,
  write: BrainWrite,
  options: { namespace: string; workspaceId: string },
): Promise<void> {
  const target = orchestratorClient(schema);
  if (target) {
    const item: WriteItem = { op: write.op, schema, docId: id, workspaceId: options.workspaceId };
    if (write.op === 'delete') {
      item.ownerId = write.ownerId;
    } else {
      item.fields = write.fields;
    }
    await target.push(withScope(item, options.workspaceId));
    return;
  }
  if (write.op === 'delete') {
    await vespaClient.vespaClient.removeDocument(schema, id, options);
    return;
  }
  // Sealed text the gateway can't open is refused, not indexed: without the orchestrator this process needs the
  // gateway's transit key (VESPA_GATEWAY_TRANSIT_KEY_VERSION), or the ciphertext itself would be hashed and embedded.
  const fields = await sealForVespaGateway(write.fields, { workspaceId: options.workspaceId });
  await vespaClient.vespaClient.putDocument(schema, id, fields as Record<string, unknown>, options);
}

/** crudService.getDocument: the document as Vespa's document API gives it, null when it does not exist. */
async function getDocument(docId: string, schema: VespaSchema): Promise<any> {
  const target = orchestratorClient(schema);
  if (!target) {
    return vespaClient.crudService.getDocument(docId, schema);
  }
  return target.get(schema, docId);
}

/**
 * crudService's insert, update, delete and getDocument, for every Vespa writer of the app's network: sent to the
 * orchestrator when ORCHESTRATOR_URL is set (it seals each document for the gateway, which turns the twins into DEK,
 * then writes it), else to Vespa from this process. Same calls and answers as crudService.
 */
export const orchestratorWrites = { insert, update, delete: remove, getDocument };
