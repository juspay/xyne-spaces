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
  return runAsServiceActor(userId, workspaceId, fn);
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
  return runInWorkspace(scope, async () => await fn());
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

export function rawQuery<T>(tables: TableName[], reason: string, fn: () => Promise<T>): Promise<T> {
  recordBypass({ kind: 'raw', tables, reason });
  return withRawTables(tables, fn);
}
