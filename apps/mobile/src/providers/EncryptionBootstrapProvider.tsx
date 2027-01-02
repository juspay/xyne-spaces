import { ReactElement, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import {
  EncryptionBootstrapProvider as SharedProvider,
  useEncryptionBootstrapInit,
} from '@xyne/shared/hooks';
import type { EncryptionBootstrapContextValue } from '@xyne/shared/hooks';
import { EncryptionOffScreen } from '../components/startup/EncryptionOffScreen';
import { useAuth } from '../contexts/AuthContext';
import { getAuthSessionGeneration } from '../services/authSessionLifecycle';
import {
  markEncryptionSetupMounted,
  setActiveKeyring,
  setApiEncryptionPending,
} from '../services/encryption/activeKeyring';
import {
  acceptEncryptionOff,
  isEncryptionTurnedOff,
  rememberEncryptionOn,
  transitBootstrapCache,
} from '../services/encryption/bootstrapCache';
import { setSyncProxyTransitKey } from '../services/encryption/syncProxyKeyCookie';
import {
  TransitKeyModuleMissingError,
  transitKeyStore,
} from '../services/encryption/transitKeyStores';
import { installMobileTransitPlatform } from '../services/encryption/transitPlatform';
import { Event, logger } from '../utils/logger';

/** Auth session the key was last registered for; process-wide, like the shared bootstrap cache. */
let registeredGeneration: number | null = null;

/** Timed retry of a failed setup: 1 s, doubling, at most every 30 s. */
const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 30_000;

/**
 * Transit encryption for the app, as the dashboard has it: the workspace's native key is
 * registered with the session, the keyring and manifest go to the shared Zero hooks, and the key
 * is handed to the API client and the sync proxy.
 */
export function EncryptionBootstrapProvider({ children }: { children: ReactNode }): ReactElement {
  const { user, token } = useAuth();

  const installed = useRef(false);
  if (!installed.current) {
    installMobileTransitPlatform();
    installed.current = true;
  }

  const userId = user?.user_id ?? null;
  const workspaceId = user?.workspaceId ?? null;
  const scope = useMemo(() => ({ userId, workspaceId }), [userId, workspaceId]);
  // Setup comes from the last one saved when there is one, so the app opens on its cache at
  // once, as it did before encryption, whatever the network or the server is doing.
  const state = useEncryptionBootstrapInit(scope, {
    keyStore: transitKeyStore,
    logger,
    cache: transitBootstrapCache,
  });

  // Each sign-in is a new server session (the shell can stay mounted through it), so register again.
  const { reset } = state;
  useEffect(() => {
    const generation = getAuthSessionGeneration();
    if (registeredGeneration !== null && registeredGeneration !== generation) {
      reset({ newSession: true });
    }
    registeredGeneration = generation;
  }, [token, reset]);

  // The public key the `xk` cookie was set to, or why it could not be. By key, not keyring: a
  // keyring rebuilt for the same key (server keys refreshed) needs no new cookie, and waiting
  // for one would close Zero.
  const [cookie, setCookie] = useState<{ publicKey: string; error: Error | null } | null>(null);

  // The API client encrypts bodies and decrypts responses only under API client encryption, as
  // the dashboard does; the cookie is for Zero, which encrypts whenever there is a keyring.
  const { keyring, config } = state;
  const apiEncryption = config?.apiClientEncryptionEnabled === true;
  const configKnown = config !== null;
  const fileChunkSize = config?.fileChunkSize;

  // Turned off after this phone had used it: nothing is sent or synced until the member agrees,
  // since anyone who controls the server's answer could ask for plaintext this way.
  const [agreedConfig, setAgreedConfig] = useState<typeof config>(null);
  const turnedOff = useMemo(
    () =>
      workspaceId !== null &&
      config !== null &&
      config !== agreedConfig &&
      isEncryptionTurnedOff(workspaceId, config),
    [workspaceId, config, agreedConfig],
  );
  useEffect(() => {
    if (workspaceId && config) rememberEncryptionOn(workspaceId, config);
  }, [workspaceId, config]);
  const continueWithoutEncryption = (): void => {
    if (workspaceId) acceptEncryptionOff(workspaceId);
    setAgreedConfig(config);
  };

  // While mounted, a request body that may need encrypting waits for the keyring instead of
  // going out in plaintext (apiClient); signed out, nothing is set up and bodies go as written.
  useEffect(() => markEncryptionSetupMounted(), []);
  useEffect(() => {
    setActiveKeyring(apiEncryption ? keyring : null, fileChunkSize);
    // Not known yet, or on: wait for the keyring. Only the server saying off, with the member's
    // agreement if it was on before, lets bodies go plain.
    setApiEncryptionPending(!configKnown || apiEncryption || turnedOff);
    if (keyring) {
      let cancelled = false;
      setSyncProxyTransitKey(keyring.clientPublicKey)
        .then(() => {
          if (!cancelled) setCookie({ publicKey: keyring.clientPublicKey, error: null });
        })
        .catch((error: unknown) => {
          logger.error(Event.ENCRYPTION_KEY_REGISTRATION_FAILED, {
            type: 'transit_key',
            message: '[TransitKey] Could not set the sync proxy key cookie',
            error: error instanceof Error ? error.message : String(error),
          });
          if (!cancelled) {
            setCookie({
              publicKey: keyring.clientPublicKey,
              error: error instanceof Error ? error : new Error(String(error)),
            });
          }
        });
      return (): void => {
        cancelled = true;
        setActiveKeyring(null);
      };
    }
    return (): void => setActiveKeyring(null);
  }, [keyring, apiEncryption, configKnown, turnedOff, fileChunkSize]);

  // Ready only once the cookie is set: the sync proxy reads the key from it once, when the Zero
  // websocket connects, so a Zero opened before it would get every encrypted field withheld.
  const cookieState = keyring && cookie?.publicKey === keyring.clientPublicKey ? cookie : null;
  const value: EncryptionBootstrapContextValue = useMemo(
    () => ({
      ...state,
      isReady: state.isReady && !turnedOff && (!keyring || cookieState?.error === null),
      error: state.error ?? cookieState?.error ?? null,
    }),
    [state, turnedOff, keyring, cookieState],
  );

  // A failed setup is kept until reset and Zero stays closed on it, so try again when the app
  // comes back to the foreground or the network comes back (not on any online report: NetInfo
  // fires one on subscribe, and a server error would then retry in a loop).
  const failed = value.error !== null;
  const needsAppUpdate = value.error instanceof TransitKeyModuleMissingError;
  const retryAttempt = useRef(0);
  useEffect(() => {
    if (value.isReady) retryAttempt.current = 0;
  }, [value.isReady]);
  useEffect(() => {
    if (!failed) return;
    // Also retry on a timer, for errors while online and in the foreground; a binary without
    // the native key module never succeeds, so it waits for the update screen instead.
    const delay = Math.min(RETRY_BASE_MS * 2 ** retryAttempt.current, RETRY_MAX_MS);
    retryAttempt.current += 1;
    const timer = needsAppUpdate ? undefined : setTimeout(reset, delay);
    const appState = AppState.addEventListener('change', next => {
      if (next === 'active') reset();
    });
    let wasOffline = false;
    const unsubscribeNetInfo = NetInfo.addEventListener(net => {
      const online = net.isConnected === true && net.isInternetReachable !== false;
      if (!online) {
        wasOffline = true;
      } else if (wasOffline) {
        wasOffline = false;
        reset();
      }
    });
    return (): void => {
      clearTimeout(timer);
      appState.remove();
      unsubscribeNetInfo();
    };
  }, [failed, needsAppUpdate, reset]);

  // Ready from the last saved setup: set up against the server, without leaving the ready state,
  // straight away, then when the network or the app comes back, and on a timer for a network or
  // server that is not answering yet. revalidate ignores calls while one is running.
  const { fromSavedSetup, revalidate } = state;
  useEffect(() => {
    if (!fromSavedSetup) return;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (): void => {
      const delay = Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS);
      attempt += 1;
      timer = setTimeout(() => {
        revalidate();
        schedule();
      }, delay);
    };
    revalidate();
    schedule();
    const appState = AppState.addEventListener('change', next => {
      if (next === 'active') revalidate();
    });
    const unsubscribeNetInfo = NetInfo.addEventListener(net => {
      if (net.isConnected === true && net.isInternetReachable !== false) revalidate();
    });
    return (): void => {
      clearTimeout(timer);
      appState.remove();
      unsubscribeNetInfo();
    };
  }, [fromSavedSetup, revalidate]);

  return (
    <SharedProvider value={value}>
      {turnedOff ? <EncryptionOffScreen onContinue={continueWithoutEncryption} /> : children}
    </SharedProvider>
  );
}
