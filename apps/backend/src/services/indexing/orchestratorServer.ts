import type { Server } from 'node:http';
import { isCiphertextValue } from '@xyne/shared';
import { createDefaultConfig } from '@xyne/vespa-ts';
import {
  serveOrchestrator,
  type BuildDeps,
  type BuildItem,
  type DocFields,
  type IndexItem,
  type IndexItemResult,
  type WriteItem,
} from '@xyne/orchestrator';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import VespaClient from '@/vespa/src/client/vespaClient';
import { CRUDService } from '@/vespa/src/services/crudService';
import { appSchema, VESPA_SCHEMAS, type VespaSchema } from '@/vespa/src/types';
import vespaSettings, { CLUSTER, NAMESPACE } from '@/vespa/vespaConfig';
import { indexesBehindEncryption, sealForVespaGateway } from '@/services/encryption/transformForRecipient';
import { buildIndexItemInWorkspace, writeIndexItemInWorkspace } from '@/bypassAcl/indexingOrchestratorServices';
import { adoptedScope, runInJobScope, type RunScope } from '@/queues/jobScopeHooks';
import { scopeCompat } from '@/utils/scopeCompat';
import { JobWorkspaceError } from '@/database/tenant/jobWorkspace';
import { documentBuildDeps } from './documentBuild';
import { BRAIN_SCHEMAS } from './brainSchemas';

/**
 * The orchestrator, in the indexing network (src/orchestrator.ts): the one way into Vespa. The
 * worker reads the database and sends each row (POST /index, `build`); here the document is built from it (the
 * encryption service shapes it, storage gives a file's content), sealed for the Vespa gateway (VESPA_GATEWAY_URL:
 * hashed, embedded, `_enc` twins turned into workspace DEK) and written to Vespa. It also takes the pipeline's deletes
 * and thread updates, reads documents (POST /get) and runs the app's searches (POST /search). Every item and search
 * is worked on in the workspace of the scope token it was sent with (scopedItem). It reads no database or queue, and
 * never logs a document or a query.
 */

/** How much of a write's error is sent back: enough to name the problem, never a document's content. */
const ERROR_CHARS = 300;

let server: Server | null = null;

function isSchema(schema: string): schema is VespaSchema {
  return (VESPA_SCHEMAS as string[]).includes(schema);
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, ERROR_CHARS);
}

/** A Brain document's written text: with encryption on it only ever travels as ciphertext. (A folder's name and a source's origin are stored readable.) */
const BRAIN_TEXT_FIELDS = ['title', 'aliases', 'nameKeys', 'identifiers', 'participants', 'oneLiner', 'body', 'embedText', 'owner', 'for', 'chunks'];

/** Why a Brain document must not be written, or null: it is its owner's and its workspace's, as its id and its item say, and its text is sealed. */
function brainDocumentProblem(item: WriteItem): string | null {
  const fields = item.fields ?? {};
  const { ownerId, workspaceId } = fields;
  if (typeof ownerId !== 'string' || !ownerId || !item.docId.startsWith(`${ownerId}~`)) return 'the document is not under its own owner';
  if (!workspaceId || workspaceId !== item.workspaceId) return 'the document is not of the workspace it is written for';
  if (!config.enc.enableDbEncryption) return null;
  const readable = BRAIN_TEXT_FIELDS.find((name) => [fields[name]].flat().some((value) => typeof value === 'string' && value !== '' && !isCiphertextValue(value)));
  return readable ? `${readable} is not encrypted` : null;
}

/** Deletes a Brain document that is its owner's, as its id and Vespa say, and of the item's workspace, as Vespa holds it. One already gone is done. */
async function deleteBrainItem(vespa: VespaClient, item: WriteItem): Promise<IndexItemResult> {
  const { schema, docId, ownerId, workspaceId } = item;
  if (!ownerId || !docId.startsWith(`${ownerId}~`)) return { ok: false, error: `${schema}: the document is not under its own owner` };
  const stored = await vespa.getDocument({ namespace: NAMESPACE, cluster: CLUSTER, schema: schema as VespaSchema, docId });
  if (!stored) return { ok: true };
  if (stored.fields?.ownerId !== ownerId) return { ok: false, error: `${schema}: the document is not its owner's` };
  if (!workspaceId || stored.fields?.workspaceId !== workspaceId) return { ok: false, error: `${schema}: the document is not of the workspace it is deleted for` };
  await vespa.removeDocument(schema, docId, { namespace: NAMESPACE, workspaceId });
  return { ok: true };
}

/** A Brain document under its explicit id (orchestratorClient writeBrainDocument), sealed for the gateway first. */
async function writeBrainItem(vespa: VespaClient, item: WriteItem): Promise<IndexItemResult> {
  try {
    if (item.op === 'delete') return await deleteBrainItem(vespa, item);
    const problem = brainDocumentProblem(item);
    if (problem) return { ok: false, error: `${item.schema}: ${problem}` };
    const fields = (await sealForVespaGateway(item.fields ?? {}, { workspaceId: item.workspaceId })) as Record<string, unknown>;
    // Brain documents are only ever written whole.
    if (item.op !== 'put') return { ok: false, error: `unsupported operation '${item.op}' for ${item.schema}` };
    await vespa.putDocument(item.schema, item.docId, fields, { namespace: NAMESPACE, workspaceId: item.workspaceId });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

/** Whether a document names another workspace than its item does. One that names none (its channel does) is not checked. */
function isOfAnotherWorkspace(fields: DocFields | undefined, item: WriteItem): boolean {
  return Boolean(fields?.workspaceId) && fields?.workspaceId !== item.workspaceId;
}

async function writeItem(crud: CRUDService, vespa: VespaClient, item: WriteItem): Promise<IndexItemResult> {
  if (BRAIN_SCHEMAS.has(item.schema)) {
    return writeBrainItem(vespa, item);
  }
  if (!isSchema(item.schema)) {
    return { ok: false, error: `unknown schema '${item.schema}'` };
  }
  const schema = item.schema;
  try {
    if (item.op === 'delete') {
      // An app is its organisation's: whoever deletes it may be in another workspace than who made it.
      if (item.workspaceId && schema !== appSchema) {
        const stored = await crud.getDocument(item.docId, schema);
        if (isOfAnotherWorkspace(stored?.fields, item)) return { ok: false, error: `${schema}: the document is not of the workspace it is deleted for` };
      }
      await crud.delete(item.docId, schema);
      return { ok: true };
    }
    if (isOfAnotherWorkspace(item.fields, item)) return { ok: false, error: `${schema}: the document is not of the workspace it is written for` };
    const result = await writeIndexItemInWorkspace(crud, item, schema);
    if (!result?.success) {
      return { ok: false, error: (result?.error ?? 'not written').slice(0, ERROR_CHARS) };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

/**
 * The workspace work sent with `scope` is done in: the token's. `named` is what the work itself names (an item's
 * `workspaceId`, a search's X-Workspace-Id); naming another workspace than the token is refused.
 * SCOPE-COMPAT: it goes on in the token's workspace.
 */
function scopedWorkspace(scope: RunScope, named: string | undefined, at: string): string | undefined {
  const pin = scope.workspaceId;
  if (pin && named && named !== pin) {
    // SCOPE-COMPAT: the token's workspace is used.
    scopeCompat('job-other-workspace', 'orchestrator', () => new JobWorkspaceError({ queue: 'orchestrator', workspaceId: pin }, named, at));
  }
  return pin ?? named;
}

/**
 * `item` as it is worked on: in its token's workspace, whatever workspace it names itself. Without a usable token
 * (SCOPE-COMPAT) the item is worked on as sent, in the workspace it names.
 */
function scopedItem(item: IndexItem): { item: IndexItem; scope: RunScope | undefined } {
  const at = `${item.op} ${item.schema}/${item.docId}`;
  const scope = adoptedScope('orchestrator', item.scope, at);
  if (!scope) return { item, scope };
  if (item.op === 'build') {
    const workspaceId = scopedWorkspace(scope, item.job.workspaceId, at);
    return { item: workspaceId ? { ...item, job: { ...item.job, workspaceId } } : item, scope };
  }
  const workspaceId = scopedWorkspace(scope, item.workspaceId, at);
  return { item: workspaceId ? { ...item, workspaceId } : item, scope };
}

/** Builds a fetched row into its document and writes it, as the worker would in one network. */
async function buildItem(deps: BuildDeps, item: BuildItem): Promise<IndexItemResult> {
  try {
    await buildIndexItemInWorkspace(item, deps);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

/**
 * With client encryption on, every document carries ciphertext only the Vespa gateway can open: without the gateway or
 * its key the orchestrator would fail every document, so it refuses to start instead.
 */
function assertEncryptionConfig(): void {
  if (!config.enc.enableDbEncryption) {
    return;
  }
  if (!config.vespa.gatewayUrl) {
    throw new Error('client encryption is on and VESPA_GATEWAY_URL is not set');
  }
  if (!indexesBehindEncryption()) {
    throw new Error('client encryption is on and VESPA_GATEWAY_TRANSIT_KEY_VERSION is not set');
  }
}

/** Starts the orchestrator on ORCHESTRATOR_PORT. */
export function startOrchestratorServer(): Server {
  const port = config.vespa.orchestratorPort;
  if (!port) {
    throw new Error('ORCHESTRATOR_PORT is not set');
  }
  assertEncryptionConfig();
  if (server) {
    return server;
  }
  const vespa = new VespaClient(logger, { feedEndpoint: config.vespa.feedUrl, queryEndpoint: config.vespa.queryUrl });
  const vespaConfig = createDefaultConfig({
    page: vespaSettings.VespaPageSize,
    isDebugMode: vespaSettings.isDebugMode,
    namespace: NAMESPACE,
    cluster: CLUSTER,
    vespaMaxRetryAttempts: vespaSettings.vespaMaxRetryAttempts,
    vespaRetryDelay: vespaSettings.vespaRetryDelay,
    feedEndpoint: vespaSettings.vespaEndpoint.feedEndpoint,
    queryEndpoint: vespaSettings.vespaEndpoint.queryEndpoint,
  });
  const crud = new CRUDService(vespa, { logger, config: vespaConfig });

  const buildDeps = documentBuildDeps(crud);

  // Each item runs in the workspace of the scope token it was sent with (one push can hold several workspaces' rows):
  // the calls it makes to other services carry that token, and this process never signs one.
  function index(items: IndexItem[]): Promise<IndexItemResult[]> {
    return Promise.all(
      items.map(async (sent) => {
        let scoped: { item: IndexItem; scope: RunScope | undefined };
        try {
          scoped = scopedItem(sent);
        } catch (error) {
          return { ok: false, error: errorText(error) };
        }
        const { item, scope } = scoped;
        const run = () => (item.op === 'build' ? buildItem(buildDeps, item) : writeItem(crud, vespa, item));
        return scope ? runInJobScope(scope, run) : run();
      }),
    );
  }

  function get(schema: string, docId: string): Promise<unknown> {
    if (!isSchema(schema)) {
      throw new Error(`unknown schema '${schema}'`);
    }
    return crud.getDocument(docId, schema);
  }

  // A search runs in the workspace of the scope token it was sent with, like an index item.
  function search(
    request: object,
    { encryptedSummaries, workspaceId, scope }: { encryptedSummaries: boolean; workspaceId?: string; scope?: string },
  ): Promise<unknown> {
    const adopted = adoptedScope('orchestrator', scope, 'A search');
    const workspace = adopted ? scopedWorkspace(adopted, workspaceId, 'A search') : workspaceId;
    const run = () => vespa.searchDirect(request, { encryptedSummaries, workspaceId: workspace });
    return adopted ? runInJobScope(adopted, run) : run();
  }

  function logError(message: string, error: unknown): void {
    logger.error(message, { error });
  }

  server = serveOrchestrator({ port, token: config.vespa.orchestratorToken, index, get, search, logError });
  logger.info(`[ORCHESTRATOR] Building and writing documents (/index), serving /get and /search on port ${port}`);
  return server;
}

export function stopOrchestratorServer(): Promise<void> {
  const running = server;
  server = null;
  if (!running) {
    return Promise.resolve();
  }
  return new Promise<void>(resolve => {
    running.close(() => resolve());
  });
}
