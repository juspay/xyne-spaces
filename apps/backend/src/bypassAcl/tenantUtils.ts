import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { asService, asSystem, type TableName } from './base';
import type { Db, DbTx } from '@/database/db';

/**
 * Relocated from database/tenant/workspace-utils.ts. Generic, model-agnostic — called from 16+
 * repositories/workers/services whenever only a foreign key is available (e.g. conversationId ->
 * conversation.workspaceId). Runs under system context so the tenant read-filter does NOT scope
 * this internal lookup to the ambient workspace: resolving a row that legitimately belongs to a
 * different workspace than the caller's current context (a multi-workspace user row, a
 * cross-workspace parent FK) would otherwise be filtered to null and this would spuriously throw.
 */
export async function resolveWorkspaceIdFromModel(
  prisma: Db | DbTx,
  model: string,
  where: Record<string, unknown>,
): Promise<string> {
  const delegate = (prisma as unknown as Record<string, { findUnique: (args: { where: Record<string, unknown>; select: { workspaceId: true } }) => Promise<{ workspaceId: string } | null> }>)[
    model
  ];
  if (!delegate) {
    throw new Error(`Unknown Prisma model: ${String(model)}`);
  }

  const row = await asSystem(
    [model as TableName],
    'foreign-key-only resolution: row may legitimately belong to a workspace other than the ambient one',
    // Awaited inside: a Prisma query starts when awaited, so returning it unawaited runs it outside
    // the system scope.
    async () => await delegate.findUnique({ where, select: { workspaceId: true } }),
  );
  if (!row?.workspaceId) {
    // Signal an un-backfilled/missing parent before throwing, so it's visible even if a
    // caller swallows the error.
    logger.warn('resolveWorkspaceIdFromModel: could not resolve workspaceId', {
      model: String(model),
      where,
      rowFound: !!row,
    });
    throw new Error(`Could not resolve workspaceId from ${String(model)}`);
  }
  logger.debug('resolveWorkspaceIdFromModel: resolved workspaceId', {
    model: String(model),
    where,
    workspaceId: row.workspaceId,
  });
  return row.workspaceId;
}

/**
 * Ids of every workspace, for a sweep that then works one workspace at a time
 * (forEachWorkspace). Workspace rows carry no workspaceId of their own, so this list is the one
 * read that runs as system; everything the sweep does per workspace is scoped to it.
 */
export async function listWorkspaceIds(): Promise<string[]> {
  const rows = await asSystem(
    ['Workspace'],
    'list workspaces for a per-workspace sweep; Workspace has no workspaceId to scope by',
    async () => await db.workspace.findMany({ select: { id: true } }),
  );
  return rows.map((row) => row.id);
}

/**
 * Run `fn` once per workspace, each inside that workspace's scope (`actorId` as the service
 * actor: workspace filter only), and collect the results. The queries inside are plain ones. A
 * workspace whose run throws is logged and skipped, so one bad tenant cannot stall the sweep for
 * every other.
 */
export async function forEachWorkspace<T>(
  tables: TableName[],
  reason: string,
  actorId: string,
  fn: (workspaceId: string) => Promise<T>,
  onError: 'skip' | 'throw' = 'skip',
): Promise<T[]> {
  const results: T[] = [];
  for (const workspaceId of await listWorkspaceIds()) {
    try {
      results.push(await asService(tables, reason, actorId, workspaceId, () => fn(workspaceId)));
    } catch (error) {
      if (onError === 'throw') throw error;
      logger.error(`[forEachWorkspace] ${reason}: workspace ${workspaceId} failed`, error);
    }
  }
  return results;
}

/**
 * Workspaces where `lookup` finds something, checked one workspace at a time as the service.
 * For webhooks that find their owner by a key that isn't unique or isn't tied to a tenant:
 * no cross-tenant query, just the same scoped lookup in each workspace (a few dozen at most).
 */
export async function findWorkspacesWhere(
  tables: TableName[],
  reason: string,
  actorId: string,
  lookup: () => Promise<unknown>,
): Promise<string[]> {
  const found: string[] = [];
  await forEachWorkspace(tables, reason, actorId, async (workspaceId) => {
    const hit = await lookup();
    if (hit && (!Array.isArray(hit) || hit.length > 0)) found.push(workspaceId);
  });
  return found;
}
