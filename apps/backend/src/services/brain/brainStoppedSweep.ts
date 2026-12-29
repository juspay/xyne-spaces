/**
 * Finds builds that stopped without finishing (out of time, the 6 h token expired, a crash) so the
 * person's card says so (brain-ingest-review-guide.md R2). Runs every few minutes in the file
 * worker; one worker at a time does the sweep (a Redis lock).
 */
import { config } from '@/config/env';
import { acquireLock, releaseLock } from '@/utils/distributedLock';
import { logger } from '@/utils/logger';
import { sweepStoppedBuildsInEachWorkspace } from '@/bypassAcl/brainServices';

const SWEEP_EVERY_MS = 5 * 60 * 1000;
const SWEEP_LOCK_KEY = 'brain:stopped-sweep';
const SWEEP_LOCK_SECONDS = 4 * 60;

async function sweepOnce(): Promise<void> {
  const lock = await acquireLock(SWEEP_LOCK_KEY, { ttlSeconds: SWEEP_LOCK_SECONDS });
  if (!lock) return; // another worker is sweeping
  try {
    await sweepStoppedBuildsInEachWorkspace();
  } catch (error) {
    logger.warn('[brain] stopped-build sweep failed', { error: error instanceof Error ? error.message : String(error) });
  } finally {
    await releaseLock(lock);
  }
}

/** Start the sweep (a no-op without ENABLE_BRAIN_INGEST). */
export function startStoppedBuildSweep(): void {
  if (!config.vespa.brainIngestEnabled) return;
  const timer = setInterval(() => void sweepOnce(), SWEEP_EVERY_MS);
  timer.unref?.();
  logger.info('[brain] stopped-build sweep started');
}
