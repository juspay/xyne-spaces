/**
 * Redis lock that waits its turn: run `fn` while holding `key`, so two jobs writing the same thing run one
 * after the other. Moved unchanged from the Slack migration (SlackMigrationEngine.withChannelLock) so the
 * Notion migration locks the same way.
 *
 * - Acquire: SET key token PX 60s NX, retried every 200ms for up to 15 minutes, then throws.
 * - While held: the expiry is renewed every 30s, so long work keeps the lock; a crashed holder's lock
 *   expires within 60s, so nothing deadlocks.
 * - Release: deleted only if it is still ours (compare-and-delete), so we never drop someone else's lock.
 */
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';

const TTL_MS = 60_000;
const RETRY_MS = 200;
const MAX_WAIT_MS = 15 * 60_000;
const KEEP = "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) else return 0 end";
const DROP = "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function withWaitingLock<T>(redis: Redis, key: string, fn: () => Promise<T>): Promise<T> {
  const token = randomUUID();
  const deadline = Date.now() + MAX_WAIT_MS;
  while ((await redis.set(key, token, 'PX', TTL_MS, 'NX')) === null) {
    if (Date.now() > deadline) throw new Error(`ingest lock timeout: ${key}`);
    await sleep(RETRY_MS);
  }
  const refresh = setInterval(() => void redis.eval(KEEP, 1, key, token, String(TTL_MS)).catch(() => undefined), TTL_MS / 2);
  refresh.unref?.();
  try {
    return await fn();
  } finally {
    clearInterval(refresh);
    await redis.eval(DROP, 1, key, token).catch(() => undefined);
  }
}
