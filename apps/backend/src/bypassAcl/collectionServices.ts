import type { DriveImportJobData } from '@/services/driveImport/driveImportWorker';
import { runInRequestContext } from '@/database/tenant/context';
import { logger } from '@/utils/logger';
import { getUserIdentityData, identityRequest } from './userServices';

/**
 * Relocated from services/driveImport/driveImportWorker.ts's processor. Runs as the importing user
 * under the table ACLs, exactly as the in-process import from their request does
 * (collectionController's no-worker fallback). Skipped when the user can no longer act in the
 * workspace (deactivated, left).
 */
export async function runDriveImportJob(job: DriveImportJobData): Promise<void> {
  const identity = await getUserIdentityData(job.userId, job.workspaceId);
  if (!identity) {
    logger.warn('[DRIVE_IMPORT] Importing user can no longer act in the workspace; skipping', { sessionId: job.sessionId });
    return;
  }
  await runInRequestContext(identityRequest(identity), async () => {
    // Lazy import: the worker module imports this file.
    const { processDriveImportJob } = await import('@/services/driveImport/driveImportWorker');
    await processDriveImportJob(job);
  });
}
