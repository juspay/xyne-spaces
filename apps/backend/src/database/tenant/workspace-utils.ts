import { logger } from '@/utils/logger';
import type { Db, DbTx } from '@/database/db';
import { currentWorkspaceId, withWorkspaceScope } from './context';

/**
 * The workspaceId actually being enforced, or undefined when nothing is. Delegates to
 * `currentWorkspaceId()` so this agrees with the stamper and the ACL extension.
 */
export function getCurrentWorkspaceId(): string | undefined {
  return currentWorkspaceId() ?? undefined;
}

/**
 * The workspaceId of a parent row, for stamping a child row when only a foreign key is at hand
 * (e.g. channelId -> channel.workspaceId). Read at workspace scope: the parent must be in the
 * caller's workspace, and no per-user rule (a private channel, a guest) hides it. A parent in
 * another workspace reads as null, so this throws rather than stamping a foreign workspace.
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

  // Awaited inside the scope: a query runs when awaited, not when built.
  const row = await withWorkspaceScope(async () => await delegate.findUnique({ where, select: { workspaceId: true } }));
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
 * Returns the workspaceId from the primary entity if available, otherwise from a fallback.
 * The fallback can be another entity or a function that returns a workspaceId.
 */
export function resolveWorkspaceIdWithFallback(
  primary: { workspaceId?: string | null } | null | undefined,
  fallback: (() => string | null | undefined) | { workspaceId?: string | null } | null | undefined,
): string | undefined {
  if (primary?.workspaceId) {
    return primary.workspaceId;
  }
  if (typeof fallback === 'function') {
    return fallback() ?? undefined;
  }
  return fallback?.workspaceId ?? undefined;
}
