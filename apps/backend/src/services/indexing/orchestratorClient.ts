import {
  createOrchestratorClient,
  FILE_INDEX_PATH,
  INDEX_PATH,
  type DocFields,
  type IndexJob,
  type OrchestratorClient,
  type WriteItem,
} from '@xyne/orchestrator';
import { config } from '@/config/env';
import vespaClient from '@/vespa/client';
import { fileSchema, type InsertDocument, type VespaSchema } from '@/vespa/src/types';
import { encodeRow } from './wireRow';

/*
 * The app network's way to Vespa. With ORCHESTRATOR_URL (indexing in its own network), the lanes send each fetched row
 * to the orchestrator, which builds the document and writes it (buildInOrchestrator), and every other Vespa write and
 * document read goes there too (orchestratorWrites). Two ways in, each with its own window per process: files to
 * POST /index-files (ORCHESTRATOR_FILE_PUSH_WINDOW), everything else to POST /index (ORCHESTRATOR_PUSH_WINDOW).
 * Without it, everything is written to Vespa from this process.
 */

let normalClient: OrchestratorClient | null = null;
let fileClient: OrchestratorClient | null = null;

/** The orchestrator's way in for a schema: files apart from the normal flow. Null when ORCHESTRATOR_URL is unset. */
function orchestratorClient(schema: string): OrchestratorClient | null {
  const url = config.vespa.orchestratorUrl;
  if (!url) {
    return null;
  }
  const token = config.vespa.orchestratorToken;
  if (schema === fileSchema) {
    fileClient ??= createOrchestratorClient({ url, token, window: config.vespa.orchestratorFilePushWindow, path: FILE_INDEX_PATH });
    return fileClient;
  }
  normalClient ??= createOrchestratorClient({ url, token, window: config.vespa.orchestratorPushWindow, path: INDEX_PATH });
  return normalClient;
}

/** Whether documents are built and written by the orchestrator rather than in this process. */
export function buildsInOrchestrator(): boolean {
  return Boolean(config.vespa.orchestratorUrl);
}

function remote(schema: string): OrchestratorClient {
  const target = orchestratorClient(schema);
  if (!target) {
    throw new Error('ORCHESTRATOR_URL is not set');
  }
  return target;
}

/** Sends a fetched row to the orchestrator to build (shape, protect, write); resolves once it is written. */
export function buildInOrchestrator(job: IndexJob, row: DocFields): Promise<void> {
  return remote(job.schema).push({ op: 'build', schema: job.schema, docId: job.docId, job, row: encodeRow(row) });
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
    return item;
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
    return item;
  });
  return pushAll(target, items);
}

async function remove(docId: string, schema: VespaSchema): Promise<void> {
  const target = orchestratorClient(schema);
  if (!target) {
    await vespaClient.crudService.delete(docId, schema);
    return;
  }
  await target.push({ op: 'delete', schema, docId });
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
