import { runEmailReadFlagBackfillAsSystem, type EmailReadFlagBackfillOptions } from '@/bypassAcl/emailReadFlagServices';
import { logger } from '@/utils/logger';

/**
 * The run's options from the request body: a value missing or of the wrong kind takes its
 * default (50 rows per batch, 1000 ms between batches, not a dry run).
 */
export function emailReadFlagBackfillOptions(body: unknown): EmailReadFlagBackfillOptions {
  const payload = (body ?? {}) as Partial<{ batchSize: number; delayMs: number; dryRun: boolean }>;
  const batchSize = payload.batchSize && payload.batchSize > 0 ? payload.batchSize : 50;
  const delayMs = payload.delayMs && payload.delayMs >= 0 ? payload.delayMs : 1000;
  const dryRun = payload.dryRun === true;
  return { batchSize, delayMs, dryRun };
}

/**
 * Starts the one-time backfill of email_reads.hasNewEmail for rows still NULL (true where
 * lastReadEmailAt < tickets.lastEmailAt, else false) in the background; a failure is logged.
 * Served by POST /admin/email-read-flag-backfill (api/admin/admin.controller.ts).
 */
export function startEmailReadFlagBackfill(options: EmailReadFlagBackfillOptions): void {
  void runEmailReadFlagBackfillAsSystem(options).catch((error) => {
    logger.error('[EmailReadFlagBackfill] Background run failed', error);
  });
}
