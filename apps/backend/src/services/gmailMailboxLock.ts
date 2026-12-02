import { acquireLeadership, releaseLock, renewLock, type LockHandle } from '@/utils/distributedLock';
import { logger } from '@/utils/logger';

const TAG = '[GmailMailboxLock]';
const LOCK_TTL_SECONDS = 120;
const RENEW_INTERVAL_MS = 30_000;
const WAIT_STEP_MS = 1_000;
/** A run stops itself after this long; the next one continues from the same cursor. */
const RUN_BUDGET_MS = 30 * 60_000;
/** A run still going now is stuck, so its lock is left to expire. */
export const MAILBOX_RUN_TIMEOUT_MS = 40 * 60_000;

export type MailboxRun<T> = { acquired: true; value: T } | { acquired: false };

/**
 * Runs one sync of a Gmail source at a time, across all pods. Fails closed: without Redis
 * nothing runs, because two syncs of one mailbox would race on its cursor.
 */
export async function runExclusiveMailboxSync<T>(
  sourceId: string,
  run: (shouldContinue: () => boolean) => Promise<T>,
  { waitMs = 0 }: { waitMs?: number } = {},
): Promise<MailboxRun<T>> {
  const lock = await acquire(`lock:gmail-mailbox-sync:${sourceId}`, waitMs);
  if (!lock) return { acquired: false };

  const startedAt = Date.now();
  let held = true;
  const timer = setInterval(() => {
    if (Date.now() - startedAt > MAILBOX_RUN_TIMEOUT_MS) {
      held = false;
      clearInterval(timer);
      logger.error(`${TAG} run is stuck, letting its lock expire`, { sourceId });
      return;
    }
    void renewLock(lock, LOCK_TTL_SECONDS).then(owned => {
      if (owned || !held) return;
      held = false;
      clearInterval(timer);
      logger.warn(`${TAG} lost the lock, stopping after the current message`, { sourceId });
    });
  }, RENEW_INTERVAL_MS);
  timer.unref();

  try {
    const value = await run(() => held && Date.now() - startedAt < RUN_BUDGET_MS);
    return { acquired: true, value };
  } finally {
    clearInterval(timer);
    held = false;
    await releaseLock(lock);
  }
}

async function acquire(key: string, waitMs: number): Promise<LockHandle | null> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const lock = await acquireLeadership(key, LOCK_TTL_SECONDS);
    if (lock || Date.now() >= deadline) return lock;
    await new Promise(resolve => setTimeout(resolve, WAIT_STEP_MS));
  }
}
