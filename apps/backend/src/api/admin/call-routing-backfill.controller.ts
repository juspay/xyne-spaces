import { z } from 'zod';
import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { WORKSPACE_LEVEL } from '@/integrations/core/sourceScope';
import { BACKFILL_ADMIN_RESOURCE } from '@/middleware/backfillAdminAuth';
import { callConnectionService } from '@/services/telephony/callConnectionService';
import { CALL_PROVIDER_IDS } from '@/services/telephony/callProviderIds';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

// ─── Call routing backfill (/admin/call-routing-backfill) ──────────────────────
// Moved from routes/callRoutingBackfill.ts. Runs on the caller's workspace only, at workspace
// scope (not the admin's own channels), so private desks are moved too.
// TODO: one-off. Delete after it has run in prod, with the legacy-routing move code in callConnectionService.

const TAG = '[call-routing-backfill]';

/** The backfill admins (TICKET-MIGRATION admin), as backfillMountGuard and the router's own check required. */
const backfillAdmin = { backfillAdmin: resourceAccess(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN) };

type ConnectionStatus = { connectionId: string; status: 'pending' | 'moved' | 'failed' };

/** Moves the caller's workspace's legacy connection routing onto its desks. Safe to repeat. */
async function backfill(workspaceId: string, dryRun: boolean): Promise<{
  dryRun: boolean;
  pending: number;
  moved: number;
  failed: number;
  connections: ConnectionStatus[];
}> {
  const sources = await db.externalSource.findMany({
    where: { ...WORKSPACE_LEVEL, workspaceId, isActive: true, sourceType: { in: [...CALL_PROVIDER_IDS] } },
    orderBy: { createdAt: 'asc' },
  });
  const legacy = sources.filter(source => callConnectionService.hasLegacyRouting(source));

  const connections: ConnectionStatus[] = [];
  for (const source of legacy) {
    if (dryRun) {
      connections.push({ connectionId: source.id, status: 'pending' });
      continue;
    }
    try {
      // Re-read so an edit made since the listing isn't overwritten.
      const fresh = await db.externalSource.findUnique({ where: { id: source.id } });
      if (fresh) await callConnectionService.migrateLegacyRouting(fresh);
      connections.push({ connectionId: source.id, status: 'moved' });
    } catch (error) {
      connections.push({ connectionId: source.id, status: 'failed' });
      logger.error(`${TAG} failed`, {
        connectionId: source.id,
        workspaceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const moved = connections.filter(connection => connection.status === 'moved').length;
  const failed = connections.filter(connection => connection.status === 'failed').length;
  return { dryRun, pending: legacy.length - moved, moved, failed, connections };
}

/** The caller's workspace, or the refusal the Express route answered. */
function callerWorkspaceId(user: AuthenticatedUser | undefined): string {
  const workspaceId = user?.workspaceId;
  if (!workspaceId) throw new ContractError(401, { success: false, error: 'Workspace not found for user' });
  return workspaceId;
}

/** GET /admin/call-routing-backfill/status: `pending` is the caller's workspace's connections left to move. */
export const callRoutingBackfillStatus = controller(
  api.admin.callRoutingBackfill.status,
  { workspaceScoped: true, checks: backfillAdmin },
  async ({ user }) => {
    const workspaceId = callerWorkspaceId(user);
    const { pending, connections } = await backfill(workspaceId, true);
    return { success: true as const, workspaceId, pending, connections };
  },
);

/** POST /admin/call-routing-backfill/run: body `{ dryRun?: true }`. A bad body throws (the error handler answers), as before. */
export const callRoutingBackfillRun = controller(
  api.admin.callRoutingBackfill.run,
  { workspaceScoped: true, checks: backfillAdmin },
  async ({ body, user }) => {
    const workspaceId = callerWorkspaceId(user);
    const { dryRun } = z.object({ dryRun: z.boolean().default(true) }).parse(body ?? {});
    const result = await backfill(workspaceId, dryRun);
    logger.info(`${TAG} finished`, {
      workspaceId,
      dryRun,
      pending: result.pending,
      moved: result.moved,
      failed: result.failed,
    });
    return { success: true as const, workspaceId, ...result };
  },
);
