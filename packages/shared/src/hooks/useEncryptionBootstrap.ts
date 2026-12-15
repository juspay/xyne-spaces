import { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  fetchEncryptionConfig,
  fetchTransitProofInputs,
  fetchTransitServerKeys,
  registerTransitKey,
  resendTransitKeyCode,
  verifyTransitKey,
  TransitHttpError,
  TransitKeyVerificationError,
  TransitRegistrationBlockedError,
} from '../crypto/transit.js';
import type {
  EncryptionConfig,
  TransitKeyChallenge,
  TransitKeyRegistration,
  TransitKeyResend,
  TransitKeyVerification,
} from '../crypto/transit.js';
import { TransitKeyring, TransitKeyUnavailableError } from '../crypto/keyring.js';
import type { TransitKeyPair, TransitKeyStore, TransitServerKeys } from '../crypto/keyring.js';
import { buildTransitKeyPop, sealTransitKeyCode, transitKeyFingerprint } from '../crypto/transit-proof.js';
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
  /**
   * Set while this device's key waits for the emailed code; Zero stays closed meanwhile.
   * `fingerprint` is this device's own key's, computed here; a mismatch with the challenge's is logged.
   */
  verification: { challenge: TransitKeyChallenge; fingerprint: string | null } | null;
}

export interface EncryptionBootstrapContextValue extends EncryptionBootstrapState {
  /** Sets up again; `newSession` (a new sign-in) goes to the server, never the saved setup. */
  reset: (options?: { newSession?: boolean }) => void;
  /** While ready from the saved setup, sets up against the server without leaving the ready state. */
  revalidate: () => void;
  /** The emailed code for the pending challenge; on `verified` the bootstrap finishes. */
  submitVerificationCode: (code: string) => Promise<TransitKeyVerification>;
  /** A new code; on `sent` the pending challenge is replaced. */
  resendVerificationCode: () => Promise<TransitKeyResend>;
}

const noBootstrap = (): Promise<never> => Promise.reject(new Error('No encryption bootstrap'));

export const EncryptionBootstrapContext = createContext<EncryptionBootstrapContextValue>({
  config: null,
  keyring: null,
  isReady: false,
  error: null,
  fromSavedSetup: false,
  verification: null,
  reset: () => {},
  revalidate: () => {},
  submitVerificationCode: noBootstrap,
  resendVerificationCode: noBootstrap,
});

export const EncryptionBootstrapProvider = EncryptionBootstrapContext.Provider;
export const useEncryptionBootstrap = (): EncryptionBootstrapContextValue =>
  useContext(EncryptionBootstrapContext);

/** Who to set up for. Without a workspace there is no key pair to use, so nothing is set up. */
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

/** Where a host keeps the last snapshot, per scope key. No call may throw. */
export interface EncryptionBootstrapCache {
  load(scopeKey: string): EncryptionBootstrapSnapshot | null;
  save(scopeKey: string, snapshot: EncryptionBootstrapSnapshot): void;
  /** Drops the snapshot kept for `scopeKey`, if that is the one kept. */
  clear(scopeKey: string): void;
}

export interface EncryptionBootstrapOptions {
  /** The device's one transit key store, which keeps a pair per workspace (see TransitKeyStore). */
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

/** What a bootstrap waiting on the emailed code already has, so verifying finishes it in place. */
export interface PendingVerification {
  config: EncryptionConfig;
  pair: TransitKeyPair;
  /** The server keys the proof was made with; the code is sealed with them too. */
  serverKeys: TransitServerKeys;
  challenge: TransitKeyChallenge;
}

export interface BootstrapOutcome {
  state: EncryptionBootstrapState;
  pending: PendingVerification | null;
}

interface BootstrapRun {
  scopeKey: string;
  promise: Promise<BootstrapOutcome>;
}

let globalFetch: BootstrapRun | null = null;

const initialState = (): EncryptionBootstrapState => ({
  config: null,
  keyring: null,
  isReady: false,
  error: null,
  fromSavedSetup: false,
  verification: null,
});

const readyState = (
  config: EncryptionConfig,
  keyring: TransitKeyring | null,
  fromSavedSetup: boolean,
): EncryptionBootstrapState => ({
  config,
  keyring,
  isReady: true,
  error: null,
  fromSavedSetup,
  verification: null,
});

/** What a setup against the server ended with. */
interface OnlineOutcome {
  state: EncryptionBootstrapState;
  /** What to save for later starts; null while the key waits for the emailed code. */
  snapshot: EncryptionBootstrapSnapshot | null;
  pending: PendingVerification | null;
}

/** The keyring for a registered key and, if on, the manifest; and the snapshot to save. */
async function establishKeyring(
  config: EncryptionConfig,
  pair: TransitKeyPair,
  serverKeys: TransitServerKeys,
): Promise<{ state: EncryptionBootstrapState; snapshot: EncryptionBootstrapSnapshot }> {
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

/** A key the server will bind only after the emailed code: wait for it, Zero closed. */
async function waitForCode(
  config: EncryptionConfig,
  pair: TransitKeyPair,
  serverKeys: TransitServerKeys,
  challenge: TransitKeyChallenge,
): Promise<OnlineOutcome> {
  const fingerprint = await transitKeyFingerprint(pair.publicKey);
  consoleLogger.info(Event.ENCRYPTION_KEY_REGISTRATION_START, {
    message: '[encryptionlog] Transit key waiting for email verification',
    // A challenge for a key other than this one: the code could never verify.
    fingerprintMismatch: fingerprint !== null && fingerprint !== challenge.fingerprint,
  });
  return {
    state: { ...initialState(), config, verification: { challenge, fingerprint } },
    snapshot: null,
    pending: { config, pair, serverKeys, challenge },
  };
}

/** Registers `pair` with a proof over freshly fetched server keys and nonce (a saved nonce may have expired). */
async function registerWithProof(
  pair: TransitKeyPair,
): Promise<{ registration: TransitKeyRegistration; serverKeys: TransitServerKeys }> {
  const { serverKeys, popNonce } = await fetchTransitProofInputs();
  const pop = await buildTransitKeyPop(pair, serverKeys, popNonce);
  return { registration: await registerTransitKey(pair.publicKey, pop), serverKeys };
}

async function bootstrapOnline(keyStore: TransitKeyStore, workspaceId: string): Promise<OnlineOutcome> {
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
      pending: null,
    };
  }

  // The workspace's key pair is registered with its workspace login, with a proof of possession
  // derived from the server's public keys; the keyring then derives the transit keys from both.
  // With API client encryption on, the manifest arrives encrypted for that key, so bootstrap is
  // not ready until both are in place. A key that is not yet the workspace login's waits for the
  // emailed code: each workspace is verified on its own.
  const pair = await keyStore.getOrCreate(workspaceId);
  const { registration, serverKeys } = await registerWithProof(pair);
  if (registration.status === 'verification_required') {
    return waitForCode(config, pair, serverKeys, registration.challenge);
  }
  return { ...(await establishKeyring(config, pair, registration.serverKeys)), pending: null };
}

/**
 * The setup a snapshot describes, made without the server: the workspace's key pair, the saved
 * server keys and the saved manifest. Null when the snapshot cannot serve this device (the pair
 * is not the one it was saved with, so the server never saw this one, or the manifest was kept
 * for another key).
 */
async function bootstrapFromSnapshot(
  keyStore: TransitKeyStore,
  workspaceId: string,
  snapshot: EncryptionBootstrapSnapshot,
): Promise<EncryptionBootstrapState | null> {
  const { config } = snapshot;
  if (!config.clientEncryptionEnabled && !config.apiClientEncryptionEnabled) {
    return readyState(config, null, true);
  }
  if (!snapshot.serverKeys) return null;
  const pair = await keyStore.getOrCreate(workspaceId);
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
 * A new session always goes to the server: the server looks the key up by session and workspace,
 * and this one has registered none yet. Exported for tests.
 */
export async function performEncryptionBootstrap(
  keyStore: TransitKeyStore,
  workspaceId: string,
  scopeKey: string,
  options: Pick<EncryptionBootstrapOptions, 'cache'> & { newSession?: boolean } = {},
): Promise<EncryptionBootstrapState> {
  return (await runEncryptionBootstrap(keyStore, workspaceId, scopeKey, options)).state;
}

/**
 * performEncryptionBootstrap with what a key waiting for the emailed code needs to finish. A
 * setup waiting for a code saves nothing: only a registered key is a setup to start from.
 */
async function runEncryptionBootstrap(
  keyStore: TransitKeyStore,
  workspaceId: string,
  scopeKey: string,
  options: Pick<EncryptionBootstrapOptions, 'cache'> & { newSession?: boolean },
): Promise<BootstrapOutcome> {
  const saved = options.newSession ? null : options.cache?.load(scopeKey);
  const fromSaved = saved ? await bootstrapFromSnapshot(keyStore, workspaceId, saved) : null;
  if (fromSaved) {
    consoleLogger.info(Event.ENCRYPTION_KEY_REGISTRATION_SUCCESS, {
      message: '[encryptionlog] Set up from the last saved setup; checking with the server',
    });
    return { state: fromSaved, pending: null };
  }
  const { state, snapshot, pending } = await bootstrapOnline(keyStore, workspaceId);
  if (snapshot) options.cache?.save(scopeKey, snapshot);
  return { state, pending };
}

/** Where a setup failed, for the log. Exported for tests. */
export function bootstrapFailureStage(err: unknown): 'key_store' | 'blocked' | 'verification' | 'registration' {
  if (err instanceof TransitKeyUnavailableError) return 'key_store';
  if (err instanceof TransitRegistrationBlockedError) return 'blocked';
  if (err instanceof TransitKeyVerificationError) return 'verification';
  return 'registration';
}

/** A failed setup leaves Zero closed until it is retried, so it is never only a warning. */
function logBootstrapFailure(logger: Logger, err: unknown): void {
  logger.error(Event.ENCRYPTION_KEY_REGISTRATION_FAILED, {
    message: '[encryptionlog] Encryption setup failed',
    stage: bootstrapFailureStage(err),
    storage: err instanceof TransitKeyUnavailableError ? err.storage : undefined,
    error: err instanceof Error ? err.message : String(err),
  });
}

/** fetch's own failures and timeouts: the request got no answer. */
const NO_ANSWER = /network request failed|timed? ?out/i;

/**
 * Whether a failed revalidate may succeed later, so the saved setup is kept meanwhile: no answer
 * (offline, a timeout, status 0), a 5xx, or the key store (the saved setup has just used the key,
 * so a failure there is passing: a locked phone, say). Anything else, such as a 401, a refused
 * registration or a malformed answer, will not succeed on a retry. Exported for tests.
 */
export function isPassingBootstrapFailure(err: unknown): boolean {
  if (err instanceof TransitKeyUnavailableError) return true;
  if (err instanceof TransitHttpError) return err.status === 0 || err.status >= 500;
  if (!(err instanceof Error)) return false;
  return (
    err instanceof TypeError ||
    err.name === 'AbortError' ||
    err.name === 'TimeoutError' ||
    NO_ANSWER.test(err.message)
  );
}

function sameServerKeys(a: TransitServerKeys | null, b: TransitServerKeys | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Tabs and windows of one browser share the session and the key, so the server gives them the
 * same challenge. A tab that verifies the key or replaces its code says so here; the message
 * carries nothing, and each waiting tab asks the server where it stands.
 */
const TRANSIT_KEY_CHANNEL = 'xyne-transit-key';
const TRANSIT_KEY_CHANGED = 'transit-key-changed';

/** The pending verification of this provider's current bootstrap run. */
interface ActivePending extends PendingVerification {
  requestVersion: number;
}

export function useEncryptionBootstrapInit(
  scope: EncryptionBootstrapScope,
  options: EncryptionBootstrapOptions,
): EncryptionBootstrapContextValue {
  const scopeKey = JSON.stringify([scope.workspaceId, scope.userId]);
  const workspaceId = scope.workspaceId || null;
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
  // Set by reset({ newSession: true }) for the bootstrap it starts.
  const newSession = useRef(false);
  const pending = useRef<ActivePending | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  if (currentScopeKey.current !== scopeKey) {
    currentScopeKey.current = scopeKey;
    requestVersion.current += 1;
    pending.current = null;
    decryptionCache.clear();
    clearClientManifest();
  }

  const isCurrent = useCallback(
    (version: number) => currentScopeKey.current === scopeKey && requestVersion.current === version,
    [scopeKey],
  );

  /** Applies a run's outcome if this provider still waits on it. */
  const settle = useCallback(
    (run: BootstrapRun, version: number): Promise<void> =>
      run.promise
        .then(outcome => {
          // A challenge is not kept for later mounts: the server answers a new register with
          // the current one (a resend replaces it) and mails nothing.
          if (outcome.pending && globalFetch === run) globalFetch = null;
          if (!isCurrent(version)) return;
          pending.current = outcome.pending ? { ...outcome.pending, requestVersion: version } : null;
          setScopedState({ scopeKey, state: outcome.state });
        })
        .catch(err => {
          if (!isCurrent(version)) return;
          pending.current = null;
          setScopedState({
            scopeKey,
            state: { ...initialState(), error: err instanceof Error ? err : new Error(String(err)) },
          });
        }),
    [isCurrent, scopeKey],
  );

  /**
   * Finishes a waiting bootstrap with what it already has (nothing before registration reruns),
   * and saves the result as the setup later starts begin from.
   */
  const continuePending = useCallback(
    (
      active: ActivePending,
      next: () => Promise<{ state: EncryptionBootstrapState; snapshot: EncryptionBootstrapSnapshot }>,
    ): Promise<void> => {
      // Same run, even if its challenge was replaced since; null once another path finished it.
      if (pending.current?.requestVersion !== active.requestVersion || !isCurrent(active.requestVersion)) {
        return Promise.resolve();
      }
      pending.current = null;
      const promise = next().then(({ state, snapshot }) => {
        cache.current?.save(scopeKey, snapshot);
        return { state, pending: null };
      });
      promise.catch((err: unknown) => logBootstrapFailure(logger.current, err));
      const run = { scopeKey, promise };
      globalFetch = run;
      return settle(run, active.requestVersion);
    },
    [isCurrent, scopeKey, settle],
  );

  const replaceChallenge = useCallback(
    (active: ActivePending, challenge: TransitKeyChallenge): void => {
      const current = pending.current;
      if (current?.requestVersion !== active.requestVersion || !isCurrent(active.requestVersion)) return;
      pending.current = { ...current, challenge };
      setScopedState(current =>
        current.scopeKey === scopeKey && current.state.verification
          ? { scopeKey, state: { ...current.state, verification: { ...current.state.verification, challenge } } }
          : current,
      );
    },
    [isCurrent, scopeKey],
  );

  // Keys are per workspace: only tabs of the same workspace act on it.
  const announceChange = useCallback(() => {
    try {
      channel.current?.postMessage({ type: TRANSIT_KEY_CHANGED, workspaceId });
    } catch {
      // Other tabs then find out on their next submit (expired) or reload.
    }
  }, [workspaceId]);

  const submitVerificationCode = useCallback(
    async (code: string): Promise<TransitKeyVerification> => {
      const active = pending.current;
      if (!active) throw new Error('No transit key verification pending');
      const sealed = await sealTransitKeyCode(active.pair, active.serverKeys, active.challenge.challengeId, code);
      const result = await verifyTransitKey(active.challenge.challengeId, sealed);
      if (result.status === 'verified') {
        announceChange();
        // The verify call registered the key and returned the server keys.
        await continuePending(active, () => establishKeyring(active.config, active.pair, result.serverKeys));
      }
      return result;
    },
    [continuePending, announceChange],
  );

  const resendVerificationCode = useCallback(async (): Promise<TransitKeyResend> => {
    const active = pending.current;
    if (!active) throw new Error('No transit key verification pending');
    const result = await resendTransitKeyCode(active.challenge.challengeId);
    if (result.status === 'sent') {
      const challenge = { ...active.challenge, challengeId: result.challengeId, expiresAt: result.expiresAt };
      replaceChallenge(active, challenge);
      announceChange();
    }
    return result;
  }, [announceChange, replaceChallenge]);

  /**
   * Another tab verified the key or replaced its code: register again for this tab's session.
   * A registered key finishes the bootstrap; otherwise the answer is the current challenge (a
   * resend moved it), mailed nowhere. The pending verification stays usable meanwhile, so a code
   * submitted here at the same time still works.
   */
  const refreshFromServer = useCallback(
    async (active: ActivePending): Promise<void> => {
      let registration: TransitKeyRegistration;
      try {
        ({ registration } = await registerWithProof(active.pair));
      } catch (err) {
        // Only a hint from another tab: this one keeps its challenge.
        logger.current.warn(Event.ENCRYPTION_KEY_REGISTRATION_FAILED, {
          message: '[encryptionlog] Transit key refresh after another tab failed',
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      if (registration.status === 'registered') {
        const { serverKeys } = registration;
        await continuePending(active, () => establishKeyring(active.config, active.pair, serverKeys));
      } else {
        replaceChallenge(active, registration.challenge);
      }
    },
    [continuePending, replaceChallenge],
  );

  // Read by the channel listener, which lives as long as the provider.
  const onKeyChanged = useRef<(workspaceId: unknown) => void>(() => {});
  onKeyChanged.current = (changedWorkspaceId: unknown): void => {
    const active = pending.current;
    if (active && changedWorkspaceId === workspaceId) void refreshFromServer(active);
  };

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const opened = new BroadcastChannel(TRANSIT_KEY_CHANNEL);
    opened.onmessage = (event: MessageEvent): void => {
      const message = event.data as { type?: unknown; workspaceId?: unknown } | null;
      if (message?.type === TRANSIT_KEY_CHANGED) onKeyChanged.current(message.workspaceId);
    };
    channel.current = opened;
    return (): void => {
      opened.close();
      channel.current = null;
    };
  }, []);

  const reset = useCallback((options?: { newSession?: boolean }) => {
    newSession.current = options?.newSession === true;
    globalFetch = null;
    requestVersion.current += 1;
    pending.current = null;
    decryptionCache.clear();
    clearClientManifest();
    setScopedState({ scopeKey, state: initialState() });
    setBootstrapVersion(version => version + 1);
  }, [scopeKey]);

  useEffect(() => {
    const activeRequestVersion = ++requestVersion.current;
    pending.current = null;
    setScopedState(current =>
      current.scopeKey === scopeKey ? current : { scopeKey, state: initialState() },
    );
    if (!workspaceId) return;

    if (!globalFetch || globalFetch.scopeKey !== scopeKey) {
      const promise = runEncryptionBootstrap(keyStore.current, workspaceId, scopeKey, {
        cache: cache.current,
        newSession: newSession.current,
      });
      newSession.current = false;
      // Once per attempt, however many components wait on it.
      promise.catch((err: unknown) => logBootstrapFailure(logger.current, err));
      globalFetch = { scopeKey, promise };
    }

    void settle(globalFetch, activeRequestVersion);
  }, [bootstrapVersion, scopeKey, workspaceId, settle]);

  const state = useMemo(
    () => (scopedState.scopeKey === scopeKey ? scopedState.state : initialState()),
    [scopedState, scopeKey],
  );

  // Unlike reset, the state stays ready throughout, so whatever opened on it (Zero) stays open.
  // A keyring for the same key and server keys is kept as is, so nothing downstream re-runs.
  const latestState = useRef(state);
  latestState.current = state;
  const revalidate = useCallback(() => {
    if (!workspaceId || !latestState.current.fromSavedSetup || revalidating.current) return;
    revalidating.current = true;
    const startedVersion = requestVersion.current;
    const previous = latestState.current;
    bootstrapOnline(keyStore.current, workspaceId)
      .then(({ state: fresh, snapshot, pending: waiting }) => {
        if (currentScopeKey.current !== scopeKey || requestVersion.current !== startedVersion) return;
        if (!snapshot) {
          // The server no longer binds this key to the session without the emailed code (it
          // was revoked, say): drop the saved setup and wait for the code, as a new setup would.
          cache.current?.clear(scopeKey);
          globalFetch = null;
          pending.current = waiting ? { ...waiting, requestVersion: startedVersion } : null;
          setScopedState({ scopeKey, state: fresh });
          return;
        }
        // The snapshot the saved-setup keyring was built from, read before it is replaced.
        const savedServerKeys = cache.current?.load(scopeKey)?.serverKeys ?? null;
        cache.current?.save(scopeKey, snapshot);
        const keepKeyring =
          previous.keyring !== null &&
          fresh.keyring !== null &&
          previous.keyring.clientPublicKey === fresh.keyring.clientPublicKey &&
          sameServerKeys(savedServerKeys, snapshot.serverKeys);
        const next = keepKeyring ? { ...fresh, keyring: previous.keyring } : fresh;
        globalFetch = { scopeKey, promise: Promise.resolve({ state: next, pending: null }) };
        setScopedState({ scopeKey, state: next });
      })
      .catch((err: unknown) => {
        if (isPassingBootstrapFailure(err)) {
          logger.current.warn(Event.ENCRYPTION_KEY_REGISTRATION_FAILED, {
            message: '[encryptionlog] Could not confirm the saved setup with the server; keeping it',
            error: err instanceof Error ? err.message : String(err),
          });
          return;
        }
        if (currentScopeKey.current !== scopeKey || requestVersion.current !== startedVersion) return;
        // The server answered and will keep refusing: drop the saved setup, so a retry goes to
        // the server, and fail as a setup against the server would have.
        logBootstrapFailure(logger.current, err);
        cache.current?.clear(scopeKey);
        globalFetch = null;
        setScopedState({
          scopeKey,
          state: { ...initialState(), error: err instanceof Error ? err : new Error(String(err)) },
        });
      })
      .finally(() => {
        revalidating.current = false;
      });
  }, [scopeKey, workspaceId]);

  return useMemo(
    () => ({ ...state, reset, revalidate, submitVerificationCode, resendVerificationCode }),
    [state, reset, revalidate, submitVerificationCode, resendVerificationCode],
  );
}

export function resetGlobalEncryptionBootstrap(): void {
  globalFetch = null;
}
