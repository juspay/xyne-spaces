import { mustGetQuery, mustGetMutator, type AnyCustomQuery } from '@rocicorp/zero';
import { handleMutateRequest, handleQueryRequest } from '@rocicorp/zero/server';
import { zeroNodePg } from '@rocicorp/zero/server/adapters/pg';
// Zero internal APIs for fallback system (mapped via #imports in package.json)
import { asQueryInternals } from '#zero-internal/query-internals';
import { executePostgresQuery } from '#zero-internal/pg-query-executor';
import { getServerSchema } from '#zero-internal/schema';
import { compile, extractZqlResult } from '#zero-internal/compiler';
import { formatPgInternalConvert } from '#zero-internal/sql';
import { Pool } from 'pg';
import { Context, schema, setConnectQueryEnabledCanvas, getConnectQueryEnabledCanvas } from '@xyne/shared';
import { AuthData, createMutators } from './mutators';
import { queries } from './queries';
import { scopeQueryToTenant } from './tenant-scope';
import jwt from 'jsonwebtoken';
import { logger } from '@/utils/logger';
import { getConnectAclMode, getConnectQueryMode, getZeroMutationLatency, getZeroMutationOperations, getZeroQueryLatency, getZeroQueryOperations } from '@/services/otel';
import {
  createVespaJobsAccumulator,
  VespaJobsAccumulator,
} from './vespa-injection';
import {
  createSideEffectJobsAccumulator,
  processSideEffectJobs,
  SideEffectJobsAccumulator,
} from './side-effects';
import { vespaQueue } from '@/queues/vespaQueue';
import { db } from '@/database/client';
import { DatabaseClient } from '@/database/client';
import { runWithContext } from '@/database/tenant/context';
import { NAMESPACE } from '@/vespa/vespaConfig';
import { VespaOperationType } from './vespa-injection/core/mapper';
import { wrapTransactionWithACL } from './acl';
import { createZeroAuditJobs, flushAuditTrail } from './audit';
import type { AuditJobsAccumulator } from './audit';
import { decryptQueryResult } from './encryption-interceptor';
import { executeFlatCatalogQuery, NOT_FLAT } from './flat-catalog-query';
import { prepareEncryptedMutations, runEncryptedMutation, type MutationEncryptionContext } from './encryptedMutation';
import { runWithMutatorName } from './zeroMetrics';
import type { DerivedFacts } from '@xyne/shared';
import { config } from '@/config/env';
import { checkRateLimit } from '@/services/zeroRateLimiter';
import { superpositionClient } from '@/services/superpositionClient';
import { runCompiledZqlSql } from '@/bypassAcl/zeroServices';

const mustGetBackendQuery = (name: string): AnyCustomQuery =>
  mustGetQuery(queries as never, name) as AnyCustomQuery;

const ZERO_DISABLED_QUERIES_KEY = 'zero_disabled_queries';

const parseDisabledQueries = (raw: string): Set<string> =>
  new Set(
    raw
      .split(',')
      .map(s => s.trim())
      .filter(Boolean),
  );

const isQueryDisabled = async (name: string): Promise<boolean> => {
  try {
    const raw = await superpositionClient.getStringValue(ZERO_DISABLED_QUERIES_KEY, '', {});
    return parseDisabledQueries(raw).has(name);
  } catch (error) {
    logger.error('Failed to read disabled queries from superposition', { error });
    return false;
  }
};

// Slack Connect — canvas query-mode switch, backed by the CONNECT_QUERY_ENABLED_CANVAS env var
// (see config/env.ts), not CAC. The shared Zero query builder can't read backend env itself, so we
// push the static value into its cell. Flipping requires a redeploy — acceptable for a once-off
// post-backfill switch, and more predictable than a per-request CAC read that didn't reflect live.
const syncConnectQueryFlag = (): void => {
  setConnectQueryEnabledCanvas(config.connectQueryEnabledCanvas);
};

// Create database connection pool
const isDev = config.env === 'development';
const pool = new Pool({
  connectionString: config.zero.upstreamDb,
  ...((!isDev && !config.isTestEnv) && { ssl: { rejectUnauthorized: false } }),
});

export const dbProvider = zeroNodePg(schema, pool);

const replicaPool = config.database.readReplicaPoolUrl
  ? new Pool({
      connectionString: config.database.readReplicaPoolUrl,
      ...((!isDev && !config.isTestEnv) && { ssl: { rejectUnauthorized: false } }),
    })
  : null;

export const replicaDbProvider = replicaPool
  ? zeroNodePg(schema, replicaPool) as typeof dbProvider
  : null;

if (replicaDbProvider) {
  logger.info('Initialized read replica pool for fallback queries');
}

let serverSchemaCache: any | null = null;

export async function fetchServerSchema(): Promise<any> {
  if (!serverSchemaCache) {
    serverSchemaCache = await dbProvider.transaction(async (tx) => {
      return await getServerSchema(tx.dbTransaction, schema);
    });
  }
  return serverSchemaCache;
}

export async function extractAuthDataFromJWT(encodedJWT?: string): Promise<AuthData | undefined> {
  if (!encodedJWT) {
    return undefined;
  }

  try {
    const secret = config.jwt.secret;
    if (!secret) {
      throw new Error('JWT_SECRET environment variable is required');
    }

    const decoded = jwt.verify(encodedJWT, secret, {
      algorithms: ['HS256'],
      issuer: 'xyne',
      audience: 'xyne-user',
    }) as AuthData & { iat?: number };

    const forceLogoutBefore = config.jwt.forceLogoutBefore;
    if (forceLogoutBefore && decoded.iat && decoded.iat < forceLogoutBefore) {
      logger.warn('JWT rejected: issued before force logout timestamp', {
        iat: decoded.iat,
        forceLogoutBefore,
      });
      return undefined;
    }

    const [user, orgMember] = await Promise.all([
      db.user.findUnique({
        where: { id: decoded.sub },
        select: { role: true, displayName: true },
      }),
      db.orgMember.findUnique({
        where: { memberId: decoded.memberId },
        select: { role: true },
      }),
    ]);
  
    // If JWT is valid but DB records missing, that's a data inconsistency - fail fast
    if (!user || !orgMember) {
      logger.error('Auth data inconsistency: JWT valid but DB records missing', {
        userId: decoded.sub,
        memberId: decoded.memberId,
        userExists: !!user,
        orgMemberExists: !!orgMember,
      });
      throw new Error('User authentication data inconsistent');
    }

    return {
      sub: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      displayName: user.displayName,
      workspaceId: decoded.workspaceId,
      memberId: decoded.memberId,
      role: user.role,
      orgRole: orgMember.role,
    } as AuthData;
    
  } catch (error) {
    logger.error('JWT verification failed:', error);
    return undefined;
  }
}

export async function extractAuthDataFromRequest(request: Request): Promise<AuthData | undefined> {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return undefined;
  }

  const token = authHeader.substring(7);
  return await extractAuthDataFromJWT(token);
}

function getMutationErrors(result: unknown): Record<string, unknown>[] {
  if (!result || typeof result !== 'object' || !('mutations' in result)) {
    return [];
  }

  const mutations = (result as { mutations?: unknown }).mutations;
  if (!Array.isArray(mutations)) {
    return [];
  }

  return mutations.flatMap((mutation) => {
    if (!mutation || typeof mutation !== 'object' || !('result' in mutation)) {
      return [];
    }

    const mutationResult = (mutation as { result?: unknown }).result;
    if (
      mutationResult &&
      typeof mutationResult === 'object' &&
      'error' in mutationResult
    ) {
      return [mutationResult as Record<string, unknown>];
    }

    return [];
  });
}

/**
 * The message a mutator inserted for the user (`args.messageId`) gets the derived facts, so its
 * side effects (notifications, link previews) use them instead of parsing the ciphertext.
 */
function attachDerivedToMessageJobs(
  jobs: SideEffectJobsAccumulator,
  args: unknown,
  derived: DerivedFacts | undefined,
): void {
  const messageId = (args as { messageId?: unknown } | undefined)?.messageId;
  if (!derived || typeof messageId !== 'string') return;
  for (const job of jobs) {
    if (job.entityType === 'messages' && job.operation === 'insert' && job.entityId === messageId) {
      job.derived = derived;
    }
  }
}

function getMutationErrorMessage(errorObj: Record<string, unknown>): unknown {
  return errorObj['message'] || errorObj['details'] || errorObj['error'];
}

export async function handleMutate(request: Request, enc?: MutationEncryptionContext): Promise<unknown> {
  const startTime = Date.now();
  // Accumulators for post-processing
  const asyncTasks: (() => Promise<void>)[] = [];
  const awaitedPostCommitTasks: (() => Promise<void>)[] = [];
  let vespaJobs: VespaJobsAccumulator = [];
  let sideEffectJobs: SideEffectJobsAccumulator = [];
  let capturedMutatorName: string | null = null;

  const authData = await extractAuthDataFromRequest(request);

  if (!authData) {
    throw new Error("Unauthorized")
  }

  // Clone the request so the body can be read again by handleMutateRequest
  const clonedRequest = request.clone();
  let batchSize = 1;
  let pushBody: { mutations?: unknown[] } | undefined;
  try {
    pushBody = await clonedRequest.json() as { mutations?: unknown[] };
    if (pushBody.mutations && Array.isArray(pushBody.mutations)) {
      batchSize = Math.max(1, pushBody.mutations.length);
    }
  } catch {
    // If body parsing fails, fall back to counting as 1
  }

  const isAllowed = await checkRateLimit("mutate", authData.sub, batchSize);
  if (!isAllowed) {
    logger.warn('zero_mutation_rate_limited', {
      latency: Date.now() - startTime,
      userId: authData.sub,
      workspaceId: authData.workspaceId,
      batchSize,
    });
    throw new Error("Rate limit exceeded");
  }

  vespaJobs = createVespaJobsAccumulator();
  sideEffectJobs = createSideEffectJobsAccumulator();

  // Rule-encrypted mutations go to the encryption service here, before any transaction holds
  // a database connection; inside it the mutator only reads the outcome.
  const prepared = await prepareEncryptedMutations(pushBody, enc, authData.workspaceId);
  let pushRequest = request;
  if (prepared.size > 0) {
    const headers = new Headers(request.headers);
    headers.delete('content-length');
    pushRequest = new Request(request.url, { method: request.method, headers, body: JSON.stringify(pushBody) });
  }

  try {
    const context = {
      userID: authData.sub,
      workspaceId: authData.workspaceId,
      role: authData.role,
      orgRole: authData.orgRole,
      memberId: authData.memberId,
    };
    const result = await handleMutateRequest({
      dbProvider,
      userID: authData.sub,
      request: pushRequest,
      handler: transact => {
        const mutationAsyncTasks: (() => Promise<void>)[] = [];
        const mutationAwaitedPostCommitTasks: (() => Promise<void>)[] = [];
        const mutationVespaJobs = createVespaJobsAccumulator();
        const mutationSideEffectJobs = createSideEffectJobsAccumulator();
        let mutationAuditJobs: AuditJobsAccumulator | undefined = undefined;

        return transact(async (tx, mutatorName, args) => {
          capturedMutatorName = mutatorName;
          const mutators = createMutators(
            authData,
            mutationAsyncTasks,
            mutationAwaitedPostCommitTasks,
          );
          mutationAuditJobs = await createZeroAuditJobs(tx, context.userID);
          const wrappedTx = wrapTransactionWithACL(
            tx,
            context,
            mutationVespaJobs,
            mutationSideEffectJobs,
            mutatorName,
            mutationAuditJobs,
          );
          const mutator = mustGetMutator(mutators, mutatorName);
          return runEncryptedMutation(args, prepared, async (mutationArgs, derived) => {
            const result = await runWithMutatorName(mutatorName, () =>
              mutator.fn({ tx: wrappedTx, args: mutationArgs as typeof args, ctx: context }),
            );
            attachDerivedToMessageJobs(mutationSideEffectJobs, mutationArgs, derived);
            return result;
          });
        }).then(async mutatorResult => {
          // Zero resolves application failures as mutation results after rolling
          // back the transaction. Do not dispatch work staged by that rollback.
          if (!('error' in mutatorResult.result)) {
            if (mutationAuditJobs) {
              // Audit tables live outside the Zero graph (non_zero schema), so
              // the flush is its own commit — it runs here, after the mutation
              // result is known successful, rather than on the Zero transaction.
              try {
                await flushAuditTrail(
                  db,
                  { userId: context.userID, workspaceId: context.workspaceId },
                  mutationAuditJobs,
                );
              } catch (error) {
                logger.error('[AuditTrail] failed to flush audit for mutation', {
                  mutator: capturedMutatorName,
                  error: error instanceof Error ? error.message : error,
                });
              }
            }
            asyncTasks.push(...mutationAsyncTasks);
            awaitedPostCommitTasks.push(...mutationAwaitedPostCommitTasks);
            vespaJobs.push(...mutationVespaJobs);
            sideEffectJobs.push(...mutationSideEffectJobs);
          }

          return mutatorResult;
        });
      },
    });

    const latency = Date.now() - startTime;
    const mutationErrors = getMutationErrors(result);
    getZeroMutationLatency().record(latency, { mutation: capturedMutatorName || 'unknown' });

    if (mutationErrors.length > 0) {
      getZeroMutationOperations().add(1, { mutation: capturedMutatorName || 'unknown', stage: 'error' });

      for (const errorObj of mutationErrors) {
        logger.error('zero_mutation_error', {
          latency,
          mutation: capturedMutatorName,
          error: getMutationErrorMessage(errorObj),
        });
      }
    } else {
      getZeroMutationOperations().add(1, { mutation: capturedMutatorName || 'unknown', stage: 'success' });

      logger.info('zero_mutation_success', {
        latency,
        mutation: capturedMutatorName,
      });
    }

    await Promise.allSettled(awaitedPostCommitTasks.map(task => task()));
    Promise.allSettled(asyncTasks.map((task) => task()));

    Promise.allSettled(
      vespaJobs.map(async (job) => {
        try {
          await vespaQueue.addJob({
            schema: job.schema,
            jobType: job.jobType,
            docId: job.docId,
            userId: authData!.sub,
            workspaceId: authData!.workspaceId,
            ...(job.app ? { app: job.app } : {}),
            ...(job.jobType === "update" ? { data: job.data } : {})
          });
        } catch (err) {
          try {
            await db.vespaInsertionLogs.create({
              data: {
                status: "FAILED",
                type: VespaOperationType[job.jobType],
                entityId: job.docId,
                entityType: job.schema,
                namespace: NAMESPACE,
                errorMessage: `Failed to enqueue a job ${JSON.stringify(err)}`,
                errorDetails: JSON.stringify(err),
                userId: authData!.sub,
                workspaceId: authData!.workspaceId,
                createdAt: new Date(),
              },
            });
          } catch (dbError) {
            logger.error(`Failed to log insertion error to database:
              ${dbError instanceof Error ? dbError.message : String(dbError)}`);
          }
        }
      })
    )
    // Side-effect handlers run on the Zero server, which has NO tenantScopeMiddleware and writes via
    // Prisma db.* (not tx.mutate, so the Zero stamp misses them too). Open a Prisma tenant context
    // from authData.workspaceId so the stamp fills workspaceId on every side-effect create (message,
    // conversation, ticketActivity, …). Fire-and-forget is fine — AsyncLocalStorage propagates to the
    // async chain scheduled inside the callback.
    // Runs as the requesting user so handler ACLs stay in force; the workspace-wide fan-outs
    // inside elevate themselves via withWorkspaceScope.
    void runWithContext(
      {
        userId: authData.sub,
        workspaceId: authData.workspaceId,
        role: authData.role,
        orgRole: authData.orgRole,
        memberId: authData.memberId,
      },
      () => processSideEffectJobs(sideEffectJobs, context),
    );

    return result;
  } catch (error) {
    const latency = Date.now() - startTime;
    getZeroMutationLatency().record(latency, { mutation: capturedMutatorName || 'unknown' });
    getZeroMutationOperations().add(1, { mutation: capturedMutatorName || 'unknown', stage: 'error' });

    logger.error('zero_mutation_error', {
      latency,
      mutation: capturedMutatorName,
      error: error,
    });

    throw error;
  }
}

// Slack Connect — canvas child queries whose lookup mode (connectId vs canvasId) we count.
// `canvasThreadComments` is keyed by threadId (always legacy) but tracked for a complete split.
const CONNECT_CANVAS_QUERY_TABLES: Record<string, string> = {
  canvasParticipants: 'canvas_participants',
  canvasCommentThreads: 'canvas_comment_threads',
  canvasVersions: 'canvas_versions',
  canvasThreadComments: 'canvas_comments_by_thread',
};

/** Record the connect vs legacy lookup mode for a canvas child query (no-op for others). */
function recordConnectQueryMode(queryName: string, args: unknown): void {
  const table = CONNECT_CANVAS_QUERY_TABLES[queryName];
  if (!table) return;
  // The two independent inputs to the decision — exposed as labels so Grafana shows exactly
  // which one is off when mode stays "legacy":
  //   flag           = is CONNECT_QUERY_ENABLED_CANVAS (env) true?
  //   has_connect_id = did the client send a connectId in the query args?
  // canvasThreadComments is keyed by threadId (never connectId), so it's always legacy.
  const threadScoped = queryName === 'canvasThreadComments';
  // Same value the query builder saw — syncConnectQueryFlag() set it from env earlier this request.
  const flagOn = getConnectQueryEnabledCanvas();
  const hasConnectId = !!(args as { connectId?: string } | undefined)?.connectId;
  const usedConnectId = !threadScoped && flagOn && hasConnectId;
  // `reason` is the single field to group by in Grafana to see WHY a query stayed legacy:
  //   used_connect_id   → filtered by connectId (the goal)
  //   flag_off          → CONNECT_QUERY_ENABLED_CANVAS (env) is false
  //   connect_id_missing→ flag on but the row/args had no connectId (a data/plumbing gap)
  //   threadid_scoped   → canvasThreadComments, keyed by threadId by design (never connectId)
  const reason = threadScoped
    ? 'threadid_scoped'
    : usedConnectId
      ? 'used_connect_id'
      : !flagOn
        ? 'flag_off'
        : 'connect_id_missing';
  getConnectQueryMode().add(1, {
    entity: 'canvas',
    table,
    mode: usedConnectId ? 'connect_id' : 'legacy',
    flag: flagOn ? 'on' : 'off',
    has_connect_id: hasConnectId ? 'yes' : 'no',
    reason,
  });
  // ACL workspace-truth source on the Zero read path (reach is always applied to connect-scoped
  // tables — no env flag). connect_group when the caller scoped by connectId, else workspace.
  // The Prisma layer emits the same counter with layer=prisma + an outcome (ok|error_fallback).
  const usesConnectGroup = !threadScoped && hasConnectId;
  getConnectAclMode().add(1, {
    entity: 'canvas',
    table,
    layer: 'zero',
    op: 'read',
    mode: usesConnectGroup ? 'connect_group' : 'workspace',
    outcome: 'ok',
  });
}

export async function handleQueries(request: Request): Promise<any> {
  const startTime = Date.now();
  let capturedQueryName: string | null = null;

  const authData = await extractAuthDataFromRequest(request);
  if (!authData) {
    throw new Error("Unauthorized")
  }

  const isAllowed = await checkRateLimit("query", authData.sub);
  if (!isAllowed) {
    throw new Error("Rate limit exceeded");
  }

  // Refresh the canvas query-mode switch from CAC before any query builds this request.
  syncConnectQueryFlag();

  try {
    const result = await handleQueryRequest({
      // zero's QueryRequestHandler type is sync-only but the runtime awaits the
      // handler result, so returning a promise (typed as any) is safe.
      handler: (queryName, args): any =>
        (async () => {
          capturedQueryName = queryName;
          recordConnectQueryMode(queryName, args);
          if (await isQueryDisabled(queryName)) {
            getZeroQueryOperations().add(1, { query: queryName, stage: 'disabled' });
            logger.warn('zero_query_disabled', { query: queryName });
            throw new Error(`Query '${queryName}' is disabled`);
          }
          const query = mustGetBackendQuery(queryName);
          const context: Context = { userID: authData.sub, workspaceId: authData.workspaceId, role: authData.role, orgRole: authData.orgRole, memberId: authData.memberId };
          return scopeQueryToTenant(query.fn({ args, ctx: context }), context, queryName);
        })(),
      schema,
      request,
      // Returned as the response's `userID`: the sync server admits a connection, and
      // pins its client group, only by the user this endpoint authenticated.
      userID: authData.sub,
    });

    const latency = Date.now() - startTime;
    getZeroQueryLatency().record(latency, { query: capturedQueryName || 'unknown' });
    getZeroQueryOperations().add(1, { query: capturedQueryName || 'unknown', stage: 'success' });

    logger.info('zero_query_success', {
      latency,
      query: capturedQueryName,
    });

    return result;
  } catch (error) {
    const latency = Date.now() - startTime;
    getZeroQueryLatency().record(latency, { query: capturedQueryName || 'unknown' });
    getZeroQueryOperations().add(1, { query: capturedQueryName || 'unknown', stage: 'error' });
    logger.error('zero_query_error', {
      latency,
      query: capturedQueryName,
      error: error,
    });

    throw error;
  }
}

export type ZeroResultFormat = {
  singular?: boolean;
  relationships?: Record<string, ZeroResultFormat>;
};

export function conformToZeroShape(node: unknown, format: ZeroResultFormat | undefined): void {
  if (!node || !format?.relationships) return;
  if (Array.isArray(node)) {
    for (const item of node) conformToZeroShape(item, format);
    return;
  }
  if (typeof node !== 'object') return;
  const row = node as Record<string, unknown>;
  for (const [alias, childFormat] of Object.entries(format.relationships)) {
    const value = row[alias];
    if (value === null || value === undefined) {
      if (childFormat.singular) delete row[alias];
      continue;
    }
    conformToZeroShape(value, childFormat);
  }
}

/** Which step of `runCatalogQuery` failed. Callers map this to a status code. */
export type CatalogQueryPhase = 'unknown' | 'build' | 'execute';

/**
 * A catalog query that could not be run, tagged with the step that failed.
 *
 * The three cases mean different things to a caller — the operation does not
 * exist, its arguments were rejected, or the database was unreachable — and an
 * HTTP surface needs to tell them apart. Carrying the phase here keeps that
 * distinction without this module knowing anything about status codes.
 */
export class CatalogQueryError extends Error {
  constructor(
    readonly phase: CatalogQueryPhase,
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'CatalogQueryError';
  }
}

/**
 * Build a query's AST and result format, or report why the arguments failed.
 *
 * Separate from `runCatalogQuery` so the compiled types survive: destructuring
 * into pre-declared `unknown` variables to widen a try/catch loses the `AST` and
 * `Format` that `executePostgresQuery` requires.
 */
function buildQueryInternals(
  queryDef: AnyCustomQuery,
  name: string,
  args: unknown,
  ctx: Context,
) {
  try {
    // Scope the read to the caller's tenant before it is compiled to SQL, the same
    // as the primary and zql-to-sql query paths.
    const query = scopeQueryToTenant(queryDef.fn({ args: args ?? {}, ctx }), ctx, name);
    // @ts-ignore - asQueryInternals works with any Query type at runtime
    return asQueryInternals(query);
  } catch (error) {
    // Raised by the query body or its zod validator: the arguments were bad.
    throw new CatalogQueryError(
      'build',
      error instanceof Error ? error.message : `Invalid arguments for "${name}".`,
      error,
    );
  }
}

/**
 * Run one catalog query against `provider` and return its rows.
 *
 * `queryDef.fn` is the same `defineQuery` wrapper the app uses, so the per-table
 * read ACL is folded into the AST before any SQL is generated — there is no
 * second authorization path. `provider` is the caller's to choose: the replica
 * for ordinary reads, the primary when a read must not be stale.
 *
 * Rows come straight from pg, so server-encrypted fields are decrypted here; the
 * Prisma extension and Zero's `run` proxy never see this path.
 */
export async function runCatalogQuery(
  name: string,
  args: unknown,
  ctx: Context,
  provider: typeof dbProvider,
): Promise<unknown> {
  let queryDef: AnyCustomQuery;
  try {
    queryDef = mustGetBackendQuery(name);
  } catch (error) {
    throw new CatalogQueryError('unknown', `Unknown catalog query "${name}".`, error);
  }

  const { ast, format } = buildQueryInternals(queryDef, name, args, ctx);

  try {
    const serverSchema = await fetchServerSchema();
    const data = await provider.transaction(async (tx) => {
      // Flat queries: build JSON in the app instead of json_agg in Postgres.
      const flat = await executeFlatCatalogQuery(
        // @ts-ignore - DBTransaction exposes query(sql, params) at runtime
        tx.dbTransaction,
        ast,
        format,
        serverSchema,
        name,
      );
      if (flat !== NOT_FLAT) return flat;
      return executePostgresQuery(tx.dbTransaction, ast, format, schema, serverSchema);
    });
    conformToZeroShape(data, format as ZeroResultFormat);
    return await decryptQueryResult(data, { queryName: name });
  } catch (error) {
    throw new CatalogQueryError('execute', `Catalog query "${name}" failed.`, error);
  }
}

export async function handleQueriesFallback(request: Request): Promise<any> {
  const authData = await extractAuthDataFromRequest(request);
  if (!authData) {
    throw new Error("Unauthorized");
  }

  const context: Context = { userID: authData.sub, workspaceId: authData.workspaceId, role: authData.role, memberId: authData.memberId, orgRole: authData.orgRole };

  try {
    const body = await request.json();
    const { queries: queryRequests } = body as {
      queries: Array<{ name: string; args?: any }>;
    };

    logger.info(`Fallback executing ${queryRequests.length} queries from read replica pool`);

    const provider = replicaDbProvider;
    if (!provider) {
      throw new Error('Read replica pool not configured. Set DATABASE_READ_REPLICA_POOL_URL environment variable.');
    }

    const results = await Promise.all(
      queryRequests.map(async (req) => {
        try {
          logger.debug(`Executing fallback query: ${req.name}`);
          return { name: req.name, data: await runCatalogQuery(req.name, req.args, context, provider) };
        } catch (error) {
          logger.error(`Fallback query ${req.name} failed:`, error);
          throw error;
        }
      })
    );

    return { results };
  } catch (error) {
    logger.error('Fallback query request failed:', error);
    throw error;
  }
}

export async function handleQueriesZqlToSql(request: Request): Promise<any> {
  const authData = await extractAuthDataFromRequest(request);
  if (!authData) {
    throw new Error("Unauthorized");
  }

  const context: Context = { userID: authData.sub, workspaceId: authData.workspaceId, role: authData.role, memberId: authData.memberId, orgRole: authData.orgRole };

  try {
    const body = await request.json();
    const { queries: queryRequests } = body as {
      queries: Array<{ name: string; args?: any }>;  
    };

    logger.info(`ZQL-to-SQL executing ${queryRequests.length} queries`);

    const serverSchema = await fetchServerSchema();
    const prisma = DatabaseClient.getInstance();

    const results = await Promise.all(
      queryRequests.map(async (req) => {
        try {
          const queryDef = mustGetBackendQuery(req.name);
          const query = scopeQueryToTenant(
            queryDef.fn({
              args: req.args || {},
              ctx: context,
            }),
            context,
            req.name,
          );

          // Extract AST and Format from ZQL query
          // @ts-ignore - asQueryInternals works with any Query type at runtime
          const { ast, format } = asQueryInternals(query);

          logger.info(`Converting ZQL to SQL: ${req.name}`);

          // Use z2s to compile ZQL → SQL
          const compiledOutput = compile(serverSchema, schema, ast, format);
          const sqlQuery = formatPgInternalConvert(
            compiledOutput
          );

          logger.info(`Executing SQL via Prisma:`, sqlQuery.text);

          // Execute via Prisma
          const pgResult = await runCompiledZqlSql(prisma, sqlQuery.text, sqlQuery.values);

          // Handle empty results for singular queries
          const pgArrayResult = Array.isArray(pgResult) ? pgResult : [pgResult];
          if (pgArrayResult.length === 0 && format.singular) {
            return {
              name: req.name,
              data: undefined,
            };
          }

          // Extract ZQL result from JSON-wrapped response. Raw SQL bypasses the
          // Prisma encryption extension, so decrypt server-encrypted fields explicitly.
          const data = await decryptQueryResult(extractZqlResult(pgArrayResult), { queryName: req.name });

          logger.info(`Converting ZQL to SQL: ${req.name}`);
          logger.info('Full SQL query:', sqlQuery.text);
          logger.info('SQL length:', sqlQuery.text.length);
          logger.info('Values:', sqlQuery.values);

          return {
            name: req.name,
            data,
          };
        } catch (error) {
          logger.error(`ZQL-to-SQL query ${req.name} failed`, error);
          throw error;
        }
      })
    );

    return { results };
  } catch (error) {
    logger.error('ZQL-to-SQL request failed', error);
    throw error;
  }
}

function mustGetCatalogMutator(mutators: ReturnType<typeof createMutators>, name: string) {
  try {
    return mustGetMutator(mutators, name);
  } catch (error) {
    throw new CatalogQueryError('unknown', `Unknown catalog mutator "${name}".`, error);
  }
}

/**
 * Run one catalog mutator in a transaction, then drain its post-commit work.
 *
 * `createMutators` + `wrapTransactionWithACL` + `mustGetMutator` is the sequence
 * the app itself uses, so write ACL, Vespa indexing, and side-effect jobs behave
 * identically for every caller. Throws on failure; callers decide what that looks
 * like on the wire.
 *
 * Everything after the commit is deliberately fire-and-forget except the awaited
 * post-commit tasks: a failed notification must not fail a write that already
 * landed.
 */
export async function runCatalogMutation(
  name: string,
  args: unknown,
  authData: AuthData,
  enc?: MutationEncryptionContext,
): Promise<void> {
  const ctx: Context = {
    userID: authData.sub,
    workspaceId: authData.workspaceId,
    role: authData.role,
    orgRole: authData.orgRole,
    memberId: authData.memberId,
  };

  const asyncTasks: (() => Promise<void>)[] = [];
  const awaitedPostCommitTasks: (() => Promise<void>)[] = [];
  const vespaJobs: VespaJobsAccumulator = createVespaJobsAccumulator();
  const sideEffectJobs: SideEffectJobsAccumulator = createSideEffectJobsAccumulator();
  const mutators = createMutators(authData, asyncTasks, awaitedPostCommitTasks);
  const mutator = mustGetCatalogMutator(mutators, name);

  // As in handleMutate: the encryption service is called before the transaction opens.
  const push = { mutations: [{ name, args }] };
  const prepared = await prepareEncryptedMutations(push, enc, ctx.workspaceId);
  const preparedArgs = push.mutations[0].args;

  await dbProvider.transaction(async (tx) => {
    const auditJobs = await createZeroAuditJobs(tx, ctx.userID);
    const wrappedTx = wrapTransactionWithACL(tx, ctx, vespaJobs, sideEffectJobs, name, auditJobs);
    // Args are validated by the mutator's own zod schema; the cast only satisfies
    // Zero's ReadonlyJSONValue parameter type.
    await runEncryptedMutation(preparedArgs, prepared, async (mutationArgs, derived) => {
      await runWithMutatorName(name, () => mutator.fn({ tx: wrappedTx, args: mutationArgs as never, ctx }));
      attachDerivedToMessageJobs(sideEffectJobs, mutationArgs, derived);
    });
    // Audit tables live outside the Zero graph (non_zero schema); the flush is
    // its own commit via the shared Prisma client. Catalog mutations can run
    // under service principals whose id is not a users row; audit failures here
    // are logged rather than failing background work.
    try {
      await flushAuditTrail(db, { userId: ctx.userID, workspaceId: ctx.workspaceId }, auditJobs);
    } catch (error) {
      logger.error('[AuditTrail] failed to flush audit for catalog mutation', {
        mutator: name,
        error: error instanceof Error ? error.message : error,
      });
    }
  });

  await Promise.allSettled(awaitedPostCommitTasks.map(task => task()));
  void Promise.allSettled(asyncTasks.map(task => task()));

  void Promise.allSettled(
    vespaJobs.map(async (job) => {
      try {
        await vespaQueue.addJob({
          schema: job.schema,
          jobType: job.jobType,
          docId: job.docId,
          userId: authData.sub,
          workspaceId: authData.workspaceId,
          ...(job.jobType === "update" ? { data: job.data } : {})
        });
      } catch (err) {
        try {
          await db.vespaInsertionLogs.create({
            data: {
              status: "FAILED",
              type: VespaOperationType[job.jobType],
              entityId: job.docId,
              entityType: job.schema,
              namespace: NAMESPACE,
              errorMessage: `Failed to enqueue a job ${JSON.stringify(err)}`,
              errorDetails: JSON.stringify(err),
              userId: authData.sub,
              workspaceId: authData.workspaceId,
              createdAt: new Date(),
            },
          });
        } catch (dbError) {
          logger.error('Failed to log insertion error to database', dbError);
        }
      }
    })
  );

  // Side-effect handlers run on the Zero server, which has NO tenantScopeMiddleware and writes via
  // Prisma db.* (not tx.mutate, so the Zero stamp misses them too). Open a Prisma tenant context
  // from authData.workspaceId so the stamp fills workspaceId on every side-effect create (message,
  // conversation, ticketActivity, …). Fire-and-forget is fine — AsyncLocalStorage propagates to the
  // async chain scheduled inside the callback.
  void runWithContext(
    {
      userId: authData.sub,
      workspaceId: authData.workspaceId,
      role: authData.role,
      orgRole: authData.orgRole,
      memberId: authData.memberId,
    },
    () => processSideEffectJobs(sideEffectJobs, ctx),
  );
}

export async function handleMutateFallback(request: Request, enc?: MutationEncryptionContext): Promise<unknown> {
  const authData = await extractAuthDataFromRequest(request);
  if (!authData) {
    throw new Error("Unauthorized");
  }

  try {
    const mutation = await request.json() as {
      name: string;
      args: any;
    };

    logger.info(`Fallback executing mutation: ${mutation.name}`);

    await runCatalogMutation(mutation.name, mutation.args, authData, enc);
    return { success: true };
  } catch (error) {
    logger.error('Fallback mutate request failed', error);
    return {
      success: false,
      error: "app",
      message: error instanceof Error ? error.message : "Unknown error"
    };
  }
}
