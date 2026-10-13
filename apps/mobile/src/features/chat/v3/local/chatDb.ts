import { useSyncExternalStore } from 'react';
import { clearChatDbKeyCache } from './db/key';
import {
  ChatDbOpenError,
  openChatDb,
  ownerKeyOf,
  type ChatDb,
  type ChatDriver,
  type ChatOwner,
} from './db/open';
import { recordEvent } from './perf/timeline';
import { fileBytes } from './trim';

export type ChatDbState =
  { status: 'closed' } | { status: 'ready'; db: ChatDb } | { status: 'error'; message: string };

let state: ChatDbState = { status: 'closed' };
let current: { ownerKey: string; promise: Promise<ChatDb> } | null = null;
const listeners = new Set<() => void>();

const setState = (next: ChatDbState): void => {
  state = next;
  listeners.forEach(l => l());
};

// Lazy so node tests never load the native module.
const nativeDriver = (): ChatDriver =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('./db/nativeDriver') as typeof import('./db/nativeDriver')).nativeDriver;

export function ensureChatDb(owner: ChatOwner, driver?: ChatDriver): Promise<ChatDb> {
  const ownerKey = ownerKeyOf(owner);
  if (current?.ownerKey === ownerKey) return current.promise;
  closeChatDb();
  const promise = openChatDb(owner, driver ?? nativeDriver()).then(
    db => {
      if (current?.promise !== promise) {
        db.close(); // owner changed while opening
        throw new Error('Chat database owner changed');
      }
      recordEvent('db-open', db.openMs, { kind: db.opened, ...db.phases, bytes: fileBytes(db) });
      setState({ status: 'ready', db });
      return db;
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.warn('[chat-local] open failed:', message);
      recordEvent('db-open-failed', 0, {
        reason: error instanceof ChatDbOpenError ? error.reason : 'open',
      });
      if (current?.promise === promise) setState({ status: 'error', message });
      throw error;
    },
  );
  promise.catch(() => undefined);
  current = { ownerKey, promise };
  return promise;
}

/** Opens the owner's database unless another owner's is open (a notification never switches it). */
export const chatDbFor = (owner: ChatOwner, driver?: ChatDriver): Promise<ChatDb> | null =>
  !current || current.ownerKey === ownerKeyOf(owner) ? ensureChatDb(owner, driver) : null;

export const currentChatDb = (): ChatDb | null => (state.status === 'ready' ? state.db : null);

export function closeChatDb(): void {
  if (state.status === 'ready') state.db.close();
  current = null;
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
