import type { DriveImportJobData } from '@/services/driveImport/driveImportWorker';
import { asService } from './base';

/**
 * Relocated from services/driveImport/driveImportWorker.ts's processor. Background job → no
 * request context; acts as the importing user in their workspace, as the in-process import from
 * the request does.
 */
export function runDriveImportJob(job: DriveImportJobData): Promise<void> {
  return asService(
    ['Collection', 'CollectionItem'],
    'drive import job: background job has no request context, scope opened from the job\'s workspace',
    job.userId,
    job.workspaceId,
    async () => {
      // Lazy import: the worker module imports this file.
      const { processDriveImportJob } = await import('@/services/driveImport/driveImportWorker');
      await processDriveImportJob(job);
    },
  );
}
