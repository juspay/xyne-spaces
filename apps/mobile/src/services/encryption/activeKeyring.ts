import type { TransitKeyring } from '@xyne/shared';

/**
 * The active workspace's keyring for the API client (code outside React): set only under API
 * client encryption, so with it off no request body is encrypted and no response is decrypted.
 * Cleared while a workspace switch sets up the next one, whose key pair is its own.
 */
let activeKeyring: TransitKeyring | null = null;
/** Plaintext bytes per chunk of an uploaded file (EncryptionConfig); 0 when files are not encrypted. */
let activeFileChunkSize = 0;

/**
 * Whether API client encryption applies, as the encryption setup last said:
 * - `off`: the server said it is off, so bodies go as written;
 * - `pending`: on, or not known yet, and the keyring is not set yet: a body that may need
 *   encrypting waits for it and is never sent in plaintext;
 * - `on`: the keyring is set.
 * Read through getApiEncryptionState, which answers `unset` while no setup is mounted (signed out,
 * or a push handled while the app is closed).
 */
export type ApiEncryptionState = 'unset' | 'off' | 'pending' | 'on';

let apiEncryption: Exclude<ApiEncryptionState, 'unset'> = 'pending';
/** Encryption setups mounted in this JS runtime; none while signed out or in a headless task. */
let setupsMounted = 0;

/** Callers of `waitForActiveKeyring` and `waitForApiEncryption` still waiting. */
const waiting = new Set<() => void>();
const wakeWaiting = (): void => waiting.forEach(wake => wake());

export function setActiveKeyring(keyring: TransitKeyring | null, fileChunkSize = 0): void {
  activeKeyring = keyring;
  activeFileChunkSize = fileChunkSize;
  if (keyring) apiEncryption = 'on';
  else if (apiEncryption === 'on') apiEncryption = 'pending';
  wakeWaiting();
}

/** What the encryption setup knows: `off` when the server said so, else `pending` until a keyring. */
export function setApiEncryptionPending(pending: boolean): void {
  if (activeKeyring) return;
  apiEncryption = pending ? 'pending' : 'off';
  wakeWaiting();
}

/** Called by the encryption setup when it mounts; the returned function when it unmounts. */
export function markEncryptionSetupMounted(): () => void {
  setupsMounted += 1;
  return () => {
    setupsMounted -= 1;
    if (setupsMounted === 0) {
      activeKeyring = null;
      activeFileChunkSize = 0;
      apiEncryption = 'pending';
    }
    wakeWaiting();
  };
}

export function getApiEncryptionState(): ApiEncryptionState {
  return setupsMounted === 0 ? 'unset' : apiEncryption;
}

export function getActiveKeyring(): TransitKeyring | null {
  return activeKeyring;
}

export function getActiveFileChunkSize(): number {
  return activeFileChunkSize;
}

function waitUntil<T>(
  check: () => T | undefined,
  timeoutMs: number,
  onTimeout: () => T,
): Promise<T> {
  const now = check();
  if (now !== undefined) return Promise.resolve(now);
  return new Promise(resolve => {
    const finish = (value: T): void => {
      clearTimeout(timer);
      waiting.delete(wake);
      resolve(value);
    };
    const wake = (): void => {
      const value = check();
      if (value !== undefined) finish(value);
    };
    const timer = setTimeout(() => finish(onTimeout()), timeoutMs);
    waiting.add(wake);
  });
}

/**
 * The keyring once it is set, for work that can start before setup finishes (answering a call from
 * a closed app). Null if it is still not set after `timeoutMs`.
 */
export function waitForActiveKeyring(timeoutMs: number): Promise<TransitKeyring | null> {
  return waitUntil<TransitKeyring | null>(
    () => activeKeyring ?? undefined,
    timeoutMs,
    () => null,
  );
}

/**
 * For a request body that may need encrypting: the keyring once it is set, or null as soon as the
 * setup says encryption is off. `timeout` if neither happens within `timeoutMs`, or at once if the
 * setup goes away meanwhile (a sign-out): the body is then never sent in plaintext.
 */
export function waitForApiEncryption(
  timeoutMs: number,
): Promise<TransitKeyring | null | 'timeout'> {
  return waitUntil<TransitKeyring | null | 'timeout'>(
    () => {
      if (activeKeyring) return activeKeyring;
      const state = getApiEncryptionState();
      if (state === 'off') return null;
      return state === 'unset' ? 'timeout' : undefined;
    },
    timeoutMs,
    () => 'timeout',
  );
}
