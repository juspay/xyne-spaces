import { useSyncExternalStore } from 'react';
import { clearChatDbKeyCache } from './db/key';
import {
  ChatDbOpenError,
  chatDbFileName,
  openChatDb,
  ownerKeyOf,
  type ChatDb,
  type ChatDriver,
  type ChatOwner,
} from './db/open';
import { reportDbFailed, reportDbReset } from '../observability/localDbSink';
import { recordEvent } from './perf/timeline';
import { forgetParsed } from './read';
import { resetAnswered } from './scope';
import { forgetWrites } from './sync/persistWindow';
import { fileBytes } from './trim';

export type ChatDbState =
  { status: 'closed' } | { status: 'ready'; db: ChatDb } | { status: 'error'; message: string };

let state: ChatDbState = { status: 'closed' };
// `retryAt` is when a failed open may be tried again (never, while it is still opening).
let current: {
  ownerKey: string;
  promise: Promise<ChatDb>;
  failures: number;
  retryAt: number;
} | null = null;
const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 30_000;
const listeners = new Set<() => void>();

const setState = (next: ChatDbState): void => {
  state = next;
  listeners.forEach(l => l());
};

// Lazy so node tests never load the native module.
const nativeDriver = (): ChatDriver =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('./db/nativeDriver') as typeof import('./db/nativeDriver')).nativeDriver;

/**
 * The database for the owner; one open is shared. A failed open (the keychain not ready after a
 * reboot, a full disk) is kept for a backoff, so screens do not hammer it, then opened again
 * by the next call.
 */
export function ensureChatDb(owner: ChatOwner, driver?: ChatDriver): Promise<ChatDb> {
  const ownerKey = ownerKeyOf(owner);
  if (current?.ownerKey === ownerKey && Date.now() < current.retryAt) return current.promise;
  const failures = current?.ownerKey === ownerKey ? current.failures : 0;
  closeChatDb();
  const promise = openChatDb(owner, driver ?? nativeDriver()).then(
    db => {
      if (current?.promise !== promise) {
        db.close(); // owner changed while opening
        throw new Error('Chat database owner changed');
      }
      const bytes = fileBytes(db);
      recordEvent('db-open', db.openMs, {
        kind: db.opened,
        ...db.phases,
        bytes,
        cleared: db.rowsCleared ? 1 : 0,
      });
      if (db.opened === 'reset') reportDbReset({ cleared: 'file', bytes });
      else if (db.rowsCleared) reportDbReset({ cleared: 'rows', bytes });
      setState({ status: 'ready', db });
      return db;
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      const reason = error instanceof ChatDbOpenError ? error.reason : 'open';
      console.warn('[chat-local] open failed:', message);
      recordEvent('db-open-failed', 0, { reason });
      const owned = current?.promise === promise ? current : null;
      if (owned) {
        owned.failures += 1;
        owned.retryAt = Date.now() + retryDelay(owned.failures);
        setState({ status: 'error', message });
      }
      reportDbFailed({ stage: 'open', reason, ...(owned && { failures: owned.failures }) }, error);
      throw error;
    },
  );
  promise.catch(() => undefined);
  current = { ownerKey, promise, failures, retryAt: Infinity };
  return promise;
}

const retryDelay = (failures: number): number =>
  Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS);

/** Milliseconds until a failed open may be retried, or null when none failed. */
export const chatDbRetryIn = (): number | null =>
  current && Number.isFinite(current.retryAt) ? Math.max(0, current.retryAt - Date.now()) : null;

/** Opens the owner's database unless another owner's is open (a notification never switches it). */
export const chatDbFor = (owner: ChatOwner, driver?: ChatDriver): Promise<ChatDb> | null =>
  !current || current.ownerKey === ownerKeyOf(owner) ? ensureChatDb(owner, driver) : null;

/** Whether the owner's database is on this device (it may hold unsent work); opens nothing. */
export const chatDbExists = (owner: ChatOwner, driver: ChatDriver = nativeDriver()): boolean =>
  driver.exists(chatDbFileName(ownerKeyOf(owner)));

export const currentChatDb = (): ChatDb | null => (state.status === 'ready' ? state.db : null);

/** The open database when it is the owner's; opens nothing. */
export const openChatDbOf = (owner: ChatOwner): ChatDb | null =>
  current?.ownerKey === ownerKeyOf(owner) ? currentChatDb() : null;

/** An open has started and not finished yet. */
export const isChatDbOpening = (): boolean =>
  current !== null && state.status !== 'ready' && current.retryAt === Infinity;

export function closeChatDb(): void {
  if (state.status === 'ready') state.db.close();
  current = null;
  resetAnswered();
  forgetParsed();
  forgetWrites();
  setState({ status: 'closed' });
}

export function subscribeChatDb(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useChatDb = (): ChatDbState => useSyncExternalStore(subscribeChatDb, () => state);

/** Sign-out: closes the open database and deletes every chat database file and key. */
export async function dropAllChatDbs(driver: ChatDriver = nativeDriver()): Promise<void> {
  closeChatDb();
  clearChatDbKeyCache();
  for (const fileName of driver.list()) {
    driver.remove(fileName);
    await driver.removeKey(fileName.slice('chat-local-'.length, -'.db'.length));
  }
}
