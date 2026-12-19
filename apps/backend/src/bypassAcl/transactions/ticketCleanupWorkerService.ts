import type { VespaInsertionLogs } from '@prisma/client';
import { asService, asSystem, transaction } from '../base';
import { resolveWorkspaceIdFromModel } from '../tenantUtils';
import { db } from '@/database/client';
import { MAX_RETRIES, BATCH_SIZE, ticketCleanupWorkerService } from '@/services/tickets/descriptionCleaner/ticketCleanupWorkerService';
import { logger } from '@/utils/logger';
import { VespaOperationType, VespaInsertionStatus } from '@xyne/shared';


export function claimFailedCleanupLogsTx() {
  return transaction(['VespaInsertionLogs'], 'claimFailedCleanupLogs: failed cleanup-log claim from FAILED to PENDING must commit atomically; tx is not ACL-wrapped', db, async tx => {
    const logs = await tx.vespaInsertionLogs.findMany({
      where: {
        type: VespaOperationType.POST_INGEST_CLEAN,
        status: VespaInsertionStatus.FAILED,
        retryCount: { lt: MAX_RETRIES },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
    });

    if (logs.length === 0) {
      return [];
    }

    const ids = logs.map(log => log.id);
    const claimResult = await tx.vespaInsertionLogs.updateMany({
      where: {
        id: { in: ids },
        status: VespaInsertionStatus.FAILED,
      },
      data: {
        status: VespaInsertionStatus.PENDING,
      },
    });

    if (claimResult.count !== ids.length) {
      logger.warn('[TicketCleanupWorker] Unexpected claim count while marking logs as PENDING', {
        requested: ids.length,
        updated: claimResult.count,
      });
    }

    return logs.map(log => ({
      ...log,
      status: VespaInsertionStatus.PENDING,
    }));
  });
}

/** On start: the cleanup logs a previous run left PENDING, in every workspace, back to FAILED (retried). */
export function resetPendingCleanupLogs() {
  return asSystem(['VespaInsertionLogs'], 'ticket cleanup worker start: PENDING cleanup logs of every workspace back to FAILED', async () =>
    await db.vespaInsertionLogs.updateMany({
      where: { type: VespaOperationType.POST_INGEST_CLEAN, status: VespaInsertionStatus.PENDING },
      data: { status: VespaInsertionStatus.FAILED },
    }),
  );
}

/** Each poll: the cleanup logs of every workspace out of retries become FAILED_MAX_RETRIES. */
export function markCleanupLogsAtMaxRetries() {
  return asSystem(['VespaInsertionLogs'], 'ticket cleanup worker: cleanup logs of every workspace out of retries', async () =>
    await db.vespaInsertionLogs.updateMany({
      where: { type: VespaOperationType.POST_INGEST_CLEAN, status: VespaInsertionStatus.FAILED, retryCount: { gte: MAX_RETRIES } },
      data: { status: VespaInsertionStatus.FAILED_MAX_RETRIES, resolvedAt: new Date() },
    }),
  );
}

/**
 * One cleanup log, end to end (read its ticket, clean the description with the project's LLM credential, write
 * description_clean, delete or fail the log), as the cleanup worker's service actor in the log's workspace: the
 * worker sweeps every workspace with no tenant scope. A legacy log without one takes its ticket's.
 */
export async function processCleanupLogInWorkspace(log: VespaInsertionLogs): Promise<void> {
  const workspaceId =
    log.workspaceId || (await resolveWorkspaceIdFromModel(db, 'ticket', { id: log.entityId }).catch(() => ''));
  const run = async () => await ticketCleanupWorkerService.processLog(log);
  if (!workspaceId) {
    return run();
  }
  return asService(
    ['Ticket', 'VespaInsertionLogs'],
    "ticket cleanup worker: clean one ticket's description, in its workspace",
    'ticket-cleanup-worker',
    workspaceId,
    run,
  );
}
