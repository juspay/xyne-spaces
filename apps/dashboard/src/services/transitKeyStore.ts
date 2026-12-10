import { indexedDbTransitKeyStore, TransitKeyUnavailableError } from '@xyne/shared';
import type { TransitKeyStore } from '@xyne/shared';
import { logger, Event as LogEvent } from '../utils/logger';
import { electronTransitKeyStore } from './electronTransitKeyStore';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One wait for the main process's key; its helpers are capped at 3 s each. */
const DESKTOP_STORE_TIMEOUT_MS = 12_000;

/**
 * Waits before each retry of the main process's key, for a slow start (a helper spinning up, a
 * busy TPM); after the last one the failure goes to the user, who can retry from there.
 */
const DESKTOP_RETRY_DELAYS_MS = [1_000, 2_000, 4_000];

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Desktop transit key timed out')), timeoutMs);
  });
  return Promise.race([promise, timedOut]).finally(() => clearTimeout(timer));
}

/**
 * The main process's keys, which every window shares, retried a few times. Never this window's
 * own key on a slow or failing main process: windows share one session, so a window with a
 * different key for a workspace would overwrite the key the others registered for it.
 */
const desktopTransitKeyStore: TransitKeyStore = {
  async getOrCreate(scope) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await withTimeout(
          electronTransitKeyStore.getOrCreate(scope),
          DESKTOP_STORE_TIMEOUT_MS,
        );
      } catch (error: unknown) {
        if (attempt >= DESKTOP_RETRY_DELAYS_MS.length) {
          // A timeout here is the key store's failure too, so the user sees it as one.
          throw error instanceof TransitKeyUnavailableError
            ? error
            : new TransitKeyUnavailableError('desktop', errorMessage(error));
        }
        const delayMs = DESKTOP_RETRY_DELAYS_MS[attempt];
        logger.warn(LogEvent.FRONTEND_ERROR, {
          type: 'transit_key',
          message: '[TransitKey] Desktop transit key unavailable; retrying',
          error: errorMessage(error),
          attempt,
          delayMs,
        });
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }
  },

  async clear() {
    try {
      await withTimeout(electronTransitKeyStore.clear(), DESKTOP_STORE_TIMEOUT_MS);
    } catch (error: unknown) {
      throw error instanceof TransitKeyUnavailableError
        ? error
        : new TransitKeyUnavailableError('desktop', errorMessage(error));
    }
  },
};

/**
 * Each host has one store, keeping a key pair per workspace. Desktop builds with the key API:
 * the main process's keys (Secure Enclave, TPM, or the platform's software store where the
 * machine has neither). Browsers, and desktop builds from before the key API: the persisted
 * IndexedDB pairs, which all tabs share.
 */
const deviceStore: TransitKeyStore = window.electronAPI?.transitKey
  ? desktopTransitKeyStore
  : indexedDbTransitKeyStore;

/** The last clear(), finished or not; this page's getOrCreate waits for it. */
let clearing: Promise<void> = Promise.resolve();

/** The device's store, whose pairs this page never uses while a clear() it started is running. */
export const transitKeyStore: TransitKeyStore = {
  async getOrCreate(scope) {
    await clearing;
    return deviceStore.getOrCreate(scope);
  },

  clear() {
    const cleared = deviceStore.clear();
    clearing = cleared.catch(() => undefined);
    return cleared;
  },
};

const KEYS_CHANNEL = 'xyne-transit-keys';
const KEYS_DELETED = 'deleted';

let keysChannel: BroadcastChannel | null | undefined;

/** One channel per page, for posting and listening alike, so a page never hears itself. */
function channel(): BroadcastChannel | null {
  if (keysChannel === undefined) {
    try {
      keysChannel =
        typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(KEYS_CHANNEL);
    } catch {
      keysChannel = null;
    }
  }
  return keysChannel;
}

/** Calls `listener` when another tab or window of this app has deleted the transit keys. */
export function onTransitKeysDestroyedElsewhere(listener: () => void): () => void {
  const keys = channel();
  if (!keys) return () => undefined;
  const onMessage = (event: MessageEvent): void => {
    if (event.data === KEYS_DELETED) listener();
  };
  keys.addEventListener('message', onMessage);
  return () => keys.removeEventListener('message', onMessage);
}

/**
 * Deletes every transit key pair on this device, for every workspace, and tells the other tabs
 * and windows. Runs once per logout and once per sign-in, from the auth flow, never from a
 * setup: windows and tabs share the store, so a setup that cleared it would delete the pair
 * another one has just registered. Never rejects; a failure is logged.
 */
export async function destroyTransitKeys(): Promise<void> {
  try {
    await transitKeyStore.clear();
    channel()?.postMessage(KEYS_DELETED);
  } catch (error: unknown) {
    logger.error(LogEvent.FRONTEND_ERROR, {
      type: 'transit_key',
      message: '[TransitKey] Could not delete the transit keys',
      error: errorMessage(error),
    });
  }
}
