import type { TransitKeyring } from '@xyne/shared';

/**
 * The active workspace's keyring for the API client (code outside React): set only under API
 * client encryption, so with it off no request body is encrypted and no response is decrypted.
 * Cleared while a workspace switch sets up the next one, whose key pair is its own.
 */
let activeKeyring: TransitKeyring | null = null;
/** Plaintext bytes per chunk of an uploaded file (EncryptionConfig); 0 when files are not encrypted. */
let activeFileChunkSize = 0;
/** Callers of `waitForActiveKeyring` still waiting. */
const waiting = new Set<(keyring: TransitKeyring) => void>();

export function setActiveKeyring(keyring: TransitKeyring | null, fileChunkSize = 0): void {
  activeKeyring = keyring;
  activeFileChunkSize = fileChunkSize;
  if (keyring) waiting.forEach(resolve => resolve(keyring));
}

export function getActiveKeyring(): TransitKeyring | null {
  return activeKeyring;
}

export function getActiveFileChunkSize(): number {
  return activeFileChunkSize;
}

/**
 * The keyring once it is set, for work that can start before setup finishes (answering a call from
 * a closed app). Null if it is still not set after `timeoutMs`.
 */
export function waitForActiveKeyring(timeoutMs: number): Promise<TransitKeyring | null> {
  if (activeKeyring) return Promise.resolve(activeKeyring);
  return new Promise(resolve => {
    const done = (keyring: TransitKeyring | null): void => {
      clearTimeout(timer);
      waiting.delete(done);
      resolve(keyring);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    waiting.add(done);
  });
}
