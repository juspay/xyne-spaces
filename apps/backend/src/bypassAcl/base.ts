import { logger } from '@/utils/logger';
import type { RequestHandler } from 'express';
import { markRequestInWorkspace, runAsSystem, runAsServiceActor, runInWorkspace, type WorkspaceScope } from '@/database/tenant/context';
import { nameTransaction, withRawTables } from '@/database/tenant/query-labels';
import type { Prisma } from '@prisma/client';
import type { DbTx } from '@/database/db';

/** A Prisma model name, e.g. 'Ticket', 'Channel'. Declared per bypass call so the log/audit
 *  trail states which tables a bypass touches, not just that one happened. */
export type TableName = Prisma.ModelName;

export type BypassKind = 'system' | 'service' | 'workspace' | 'transaction' | 'raw';

export interface BypassMeta {
  kind: BypassKind;
  tables: TableName[];
  reason: string;
}

function recordBypass(meta: BypassMeta): void {
  logger.warn('[bypassAcl]', meta);
}

/** `open()`, with a scope refused when it is opened (a job opening another workspace's) as a rejection, not a throw. */
function opened<T>(open: () => Promise<T>): Promise<T> {
  try {
    return open();
  } catch (error) {
    return Promise.reject(error);
  }
}

export function asSystem<T>(tables: TableName[], reason: string, fn: () => Promise<T>): Promise<T> {
  recordBypass({ kind: 'system', tables, reason });
  return runAsSystem(fn);
}

export function asService<T>(
  tables: TableName[],
  reason: string,
  userId: string,
  workspaceId: string,
  fn: () => Promise<T>,
): Promise<T> {
  recordBypass({ kind: 'service', tables, reason });
  return opened(() => runAsServiceActor(userId, workspaceId, fn));
}

/**
 * Workspace scope only, for work done FOR the workspace rather than as one member: every query is
 * filtered and stamped with `scope.workspaceId`, and no table's per-user ACL applies. The tenant
 * boundary is unchanged. The one way to scope a block to a workspace (the route form is inWorkspaceRoute).
 *
 * `scope` null (no context, or `system`) leaves the current context as it is. `fn` is awaited inside the scope: a Prisma query runs when awaited, not when built.
 */
export function inWorkspace<T>(
  tables: TableName[],
  reason: string,
  scope: WorkspaceScope | null,
  fn: () => Promise<T>,
): Promise<T> {
  if (!scope) return fn();
  recordBypass({ kind: 'workspace', tables, reason });
  return opened(() => runInWorkspace(scope, async () => await fn()));
}

/**
 * A route whose whole handler acts FOR the workspace (admin migrations, backfills, sweeps). The
 * caller is still authenticated and authorized as themselves; once their user resolves, every
 * query downstream (including work the handler leaves running after it responds) gets workspace
 * scope only, as inWorkspace gives a block. A marker, so it may be mounted before a sub-router's
 * own auth: the user is read when a query runs, and without one nothing widens.
 */
export function inWorkspaceRoute(reason: string): RequestHandler {
  return (req, _res, next) => {
    recordBypass({ kind: 'workspace', tables: [], reason });
    markRequestInWorkspace(req);
    next();
  };
}

export type TxOptions = { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel };
export type TxFn<T> = (tx: DbTx) => Promise<T>;
/** Any client that can open an interactive transaction: the shared `db`, or an injected one. */
export interface TxCapableClient {
  $transaction<R>(fn: TxFn<R>, options?: TxOptions): Promise<R>;
}

export function transaction<T>(
  tables: TableName[],
  reason: string,
  client: TxCapableClient,
  fn: TxFn<T>,
  options?: TxOptions,
): Promise<T> {
  recordBypass({ kind: 'transaction', tables, reason });
  nameTransaction(fn, reason);
  return options ? client.$transaction(fn, options) : client.$transaction(fn);
}

/** One value raw SQL may hand back: a number (bigint for COUNT/int8), or null. */
export type RawNumber = number | bigint | null;

/**
 * Everything a raw statement may return: an affected-row count ($executeRaw), nothing, numbers, or
 * rows whose every column is a number. Text, dates, JSON and booleans are read with plain queries,
 * where the per-table ACL applies; raw SQL only ever answers "how many" or "which position".
 */
export type RawNumberOutput =
  | RawNumber
  | void
  | readonly RawNumber[]
  | ReadonlyArray<{ readonly [column: string]: RawNumber }>;

const isRawNumber = (value: unknown): boolean =>
  value === null || value === undefined || typeof value === 'number' || typeof value === 'bigint';

/**
 * The runtime half of RawNumberOutput: `$queryRaw<T>`'s type parameter is only an assertion, so a
 * statement typed as numbers can still hand back text. Throws on anything that is not a number, a
 * list of numbers, or rows whose every column is a number.
 */
function assertRawNumberOutput(result: unknown, reason: string): void {
  const fail = (where: string): never => {
    throw new Error(`rawQuery returned a non-number ${where} (${reason})`);
  };
  if (isRawNumber(result)) return;
  if (!Array.isArray(result)) fail('value');
  for (const item of result as unknown[]) {
    if (isRawNumber(item)) continue;
    if (typeof item !== 'object' || Array.isArray(item)) fail('list element');
    for (const [column, value] of Object.entries(item as Record<string, unknown>)) {
      if (!isRawNumber(value)) fail(`in column "${column}"`);
    }
  }
}

export async function rawQuery<T extends RawNumberOutput>(tables: TableName[], reason: string, fn: () => Promise<T>): Promise<T> {
  recordBypass({ kind: 'raw', tables, reason });
  const result = await withRawTables(tables, fn);
  assertRawNumberOutput(result, reason);
  return result;
}
