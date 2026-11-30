import { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import {
  fetchEncryptionConfig,
  fetchTransitServerKeys,
  registerTransitKey,
} from '../crypto/transit.js';
import type { EncryptionConfig } from '../crypto/transit.js';
import { TransitKeyring, TransitKeyUnavailableError } from '../crypto/keyring.js';
import type { TransitKeyStore, TransitServerKeys } from '../crypto/keyring.js';
import { decryptionCache } from '../crypto/decryption-cache.js';
import {
  refreshClientManifest,
  clearClientManifest,
  setClientManifestKeyring,
  getClientManifestRaw,
  restoreClientManifest,
} from '../crypto/client-manifest.js';
import { consoleLogger, Event } from '../logger/index.js';
import type { Logger } from '../logger/index.js';

export type { EncryptionConfig };

export interface EncryptionBootstrapState {
  config: EncryptionConfig | null;
  keyring: TransitKeyring | null;
  isReady: boolean;
  error: Error | null;
  /** Ready from the last saved setup and not yet confirmed with the server; see revalidate. */
  fromSavedSetup: boolean;
}

export interface EncryptionBootstrapContextValue extends EncryptionBootstrapState {
  reset: () => void;
  /** While ready from the saved setup, sets up against the server without leaving the ready state. */
  revalidate: () => void;
}

export const EncryptionBootstrapContext = createContext<EncryptionBootstrapContextValue>({
  config: null,
  keyring: null,
  isReady: false,
  error: null,
  fromSavedSetup: false,
  reset: () => {},
  revalidate: () => {},
});

export const EncryptionBootstrapProvider = EncryptionBootstrapContext.Provider;
export const useEncryptionBootstrap = (): EncryptionBootstrapContextValue =>
  useContext(EncryptionBootstrapContext);

export interface EncryptionBootstrapScope {
  workspaceId: string | null;
  userId: string | null;
}

/**
 * What a successful setup got from the server, kept so later starts can set up the same way
 * without waiting on it. Nothing in it is secret: the server keys are public and the manifest is still
 * encrypted for the transit key.
 */
export interface EncryptionBootstrapSnapshot {
  /** The client's public key at the time; null when encryption was off. */
  publicKey: string | null;
  config: EncryptionConfig;
  serverKeys: TransitServerKeys | null;
  /** The client manifest as received (see getClientManifestRaw). */
  manifestRaw: string | null;
}

/** Where a host keeps the last snapshot, per scope key. Neither call may throw. */
export interface EncryptionBootstrapCache {
  load(scopeKey: string): EncryptionBootstrapSnapshot | null;
  save(scopeKey: string, snapshot: EncryptionBootstrapSnapshot): void;
}

export interface EncryptionBootstrapOptions {
  /** The device's one transit key store (see TransitKeyStore). */
  keyStore: TransitKeyStore;
  /** Where a failed setup is reported, at error level; the console by default. */
  logger?: Logger;
  /** The last setup, which a start uses before the server answers; without it, it waits. */
  cache?: EncryptionBootstrapCache;
}

interface ScopedBootstrapState {
  scopeKey: string;
  state: EncryptionBootstrapState;
}

let globalFetch: {
  scopeKey: string;
  promise: Promise<EncryptionBootstrapState>;
} | null = null;

const initialState = (): EncryptionBootstrapState => ({
  config: null,
  keyring: null,
  isReady: false,
  error: null,
  fromSavedSetup: false,
});

const readyState = (
  config: EncryptionConfig,
  keyring: TransitKeyring | null,
  fromSavedSetup: boolean,
): EncryptionBootstrapState => ({ config, keyring, isReady: true, error: null, fromSavedSetup });

async function bootstrapOnline(
  keyStore: TransitKeyStore,
): Promise<{ state: EncryptionBootstrapState; snapshot: EncryptionBootstrapSnapshot }> {
  const config = await fetchEncryptionConfig();

  consoleLogger.info(Event.ENCRYPTION_KEY_REGISTRATION_START, {
    message: '[encryptionlog] Encryption config fetched',
    clientEncryptionEnabled: config.clientEncryptionEnabled,
    apiClientEncryptionEnabled: config.apiClientEncryptionEnabled,
  });

  if (!config.clientEncryptionEnabled && !config.apiClientEncryptionEnabled) {
    return {
      state: readyState(config, null, false),
      snapshot: { publicKey: null, config, serverKeys: null, manifestRaw: null },
    };
  }

  // The client's key pair is registered with the session; the server's public keys come
  // back and the keyring derives the transit keys from both. With API client encryption
  // on, the manifest then arrives encrypted for that key, so bootstrap is not ready until
  // both are in place.
  const pair = await keyStore.getOrCreate();
  const serverKeys = await registerTransitKey(pair.publicKey);
  const keyring = new TransitKeyring(pair, serverKeys, fetchTransitServerKeys);
  if (config.apiClientEncryptionEnabled) {
    setClientManifestKeyring(keyring);
    await refreshClientManifest();
  }

  consoleLogger.info(Event.ENCRYPTION_KEY_REGISTRATION_SUCCESS, {
    message: '[encryptionlog] Transit key established',
  });

  return {
    state: readyState(config, keyring, false),
    snapshot: {
      publicKey: pair.publicKey,
      config,
      serverKeys,
      manifestRaw: config.apiClientEncryptionEnabled ? getClientManifestRaw() : null,
    },
  };
}

/**
 * The setup a snapshot describes, made without the server: the device's own key, the saved
 * server keys and the saved manifest. Null when the snapshot cannot serve this device (its key
 * changed, so the server never saw this one, or the manifest was kept for another key).
 */
async function bootstrapFromSnapshot(
  keyStore: TransitKeyStore,
  snapshot: EncryptionBootstrapSnapshot,
): Promise<EncryptionBootstrapState | null> {
  const { config } = snapshot;
  if (!config.clientEncryptionEnabled && !config.apiClientEncryptionEnabled) {
    return readyState(config, null, true);
  }
  if (!snapshot.serverKeys) return null;
  const pair = await keyStore.getOrCreate();
  if (pair.publicKey !== snapshot.publicKey) return null;
  const keyring = new TransitKeyring(pair, snapshot.serverKeys, fetchTransitServerKeys);
  if (config.apiClientEncryptionEnabled) {
    setClientManifestKeyring(keyring);
    if (snapshot.manifestRaw) {
      try {
        await restoreClientManifest(snapshot.manifestRaw);
      } catch {
        return null;
      }
    }
  }
  return readyState(config, keyring, true);
}

/**
 * Sets up from the saved result when there is one this device can use, so the app opens on its
 * cache whatever the network or the server is doing (revalidate then checks with the server).
 * Otherwise sets up against the server and saves the result. A key store failure fails as it is.
 * Exported for tests.
 */
export async function performEncryptionBootstrap(
  keyStore: TransitKeyStore,
  scopeKey: string,
  options: Pick<EncryptionBootstrapOptions, 'cache'> = {},
): Promise<EncryptionBootstrapState> {
  const saved = options.cache?.load(scopeKey);
  const fromSaved = saved ? await bootstrapFromSnapshot(keyStore, saved) : null;
  if (fromSaved) {
    consoleLogger.info(Event.ENCRYPTION_KEY_REGISTRATION_SUCCESS, {
      message: '[encryptionlog] Set up from the last saved setup; checking with the server',
    });
    return fromSaved;
  }
  const { state, snapshot } = await bootstrapOnline(keyStore);
  options.cache?.save(scopeKey, snapshot);
  return state;
}

/** A failed setup leaves Zero closed until it is retried, so it is never only a warning. */
function logBootstrapFailure(logger: Logger, err: unknown): void {
  logger.error(Event.ENCRYPTION_KEY_REGISTRATION_FAILED, {
    message: '[encryptionlog] Encryption setup failed',
    stage: err instanceof TransitKeyUnavailableError ? 'key_store' : 'registration',
    storage: err instanceof TransitKeyUnavailableError ? err.storage : undefined,
    error: err instanceof Error ? err.message : String(err),
  });
}

function sameServerKeys(a: TransitServerKeys | null, b: TransitServerKeys | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function useEncryptionBootstrapInit(
  scope: EncryptionBootstrapScope,
  options: EncryptionBootstrapOptions,
): EncryptionBootstrapContextValue {
  const scopeKey = JSON.stringify([scope.workspaceId, scope.userId]);
  const keyStore = useRef(options.keyStore);
  keyStore.current = options.keyStore;
  const logger = useRef(options.logger ?? consoleLogger);
  logger.current = options.logger ?? consoleLogger;
  const cache = useRef(options.cache);
  cache.current = options.cache;
  const [bootstrapVersion, setBootstrapVersion] = useState(0);
  const [scopedState, setScopedState] = useState<ScopedBootstrapState>(() => ({
    scopeKey,
    state: initialState(),
  }));
  const currentScopeKey = useRef(scopeKey);
  const requestVersion = useRef(0);
  const revalidating = useRef(false);

  if (currentScopeKey.current !== scopeKey) {
    currentScopeKey.current = scopeKey;
    requestVersion.current += 1;
    decryptionCache.clear();
    clearClientManifest();
  }

  const reset = useCallback(() => {
    globalFetch = null;
    requestVersion.current += 1;
    decryptionCache.clear();
    clearClientManifest();
    setScopedState({ scopeKey, state: initialState() });
    setBootstrapVersion(version => version + 1);
  }, [scopeKey]);

  useEffect(() => {
    const activeRequestVersion = ++requestVersion.current;
    setScopedState(current =>
      current.scopeKey === scopeKey ? current : { scopeKey, state: initialState() },
    );

    if (!globalFetch || globalFetch.scopeKey !== scopeKey) {
      const promise = performEncryptionBootstrap(keyStore.current, scopeKey, {
        cache: cache.current,
      });
      // Once per attempt, however many components wait on it.
      promise.catch((err: unknown) => logBootstrapFailure(logger.current, err));
      globalFetch = { scopeKey, promise };
    }

    globalFetch.promise
      .then(state => {
        if (
          currentScopeKey.current === scopeKey &&
          requestVersion.current === activeRequestVersion
        ) {
          setScopedState({ scopeKey, state });
        }
      })
      .catch(err => {
        if (
          currentScopeKey.current === scopeKey &&
          requestVersion.current === activeRequestVersion
        ) {
          setScopedState({
            scopeKey,
            state: {
              ...initialState(),
              error: err instanceof Error ? err : new Error(String(err)),
            },
          });
        }
      });
  }, [bootstrapVersion, scopeKey]);

  const state = scopedState.scopeKey === scopeKey ? scopedState.state : initialState();

  // Unlike reset, the state stays ready throughout, so whatever opened on it (Zero) stays open.
  // A keyring for the same key and server keys is kept as is, so nothing downstream re-runs.
  const latestState = useRef(state);
  latestState.current = state;
  const revalidate = useCallback(() => {
    if (!latestState.current.fromSavedSetup || revalidating.current) return;
    revalidating.current = true;
    const startedVersion = requestVersion.current;
    const previous = latestState.current;
    bootstrapOnline(keyStore.current)
      .then(({ state: fresh, snapshot }) => {
        if (currentScopeKey.current !== scopeKey || requestVersion.current !== startedVersion) return;
        // The snapshot the saved-setup keyring was built from, read before it is replaced.
        const savedServerKeys = cache.current?.load(scopeKey)?.serverKeys ?? null;
        cache.current?.save(scopeKey, snapshot);
        const keepKeyring =
          previous.keyring !== null &&
          fresh.keyring !== null &&
          previous.keyring.clientPublicKey === fresh.keyring.clientPublicKey &&
          sameServerKeys(savedServerKeys, snapshot.serverKeys);
        const next = keepKeyring ? { ...fresh, keyring: previous.keyring } : fresh;
        globalFetch = { scopeKey, promise: Promise.resolve(next) };
        setScopedState({ scopeKey, state: next });
      })
      .catch((err: unknown) => {
        logger.current.warn(Event.ENCRYPTION_KEY_REGISTRATION_FAILED, {
          message: '[encryptionlog] Could not confirm the saved setup with the server; keeping it',
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        revalidating.current = false;
      });
  }, [scopeKey]);

  return { ...state, reset, revalidate };
}

export function resetGlobalEncryptionBootstrap(): void {
  globalFetch = null;
}
