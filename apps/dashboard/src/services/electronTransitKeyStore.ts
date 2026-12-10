import { isTransitKeyScope, TransitKeyUnavailableError } from '@xyne/shared';
import type { TransitKeyPair, TransitKeyStore } from '@xyne/shared';
import type { ElectronAPI } from '../types/electron';

/**
 * The desktop app's transit keys, one per workspace. The private keys stay in the main process
 * (Secure Enclave, TPM, or the platform's software store); this page only receives public keys
 * and ECDH results. Nothing is stored in IndexedDB. Rejects with TransitKeyUnavailableError when
 * the main process cannot reach a key; see EncryptionBootstrapProvider.
 */

/** The main process gives up on the Secure Enclave well before this; it is a backstop. */
const DERIVE_TIMEOUT_MS = 6000;

type TransitKeyApi = NonNullable<ElectronAPI['transitKey']>;

function transitKeyApi(): TransitKeyApi {
  const api = (window as Window & { electronAPI?: ElectronAPI }).electronAPI?.transitKey;
  if (!api)
    throw new TransitKeyUnavailableError('desktop', 'This desktop app holds no transit key');
  return api;
}

/** The main process's `Transit key unavailable (<store>): <reason>`, behind IPC's own prefix. */
const MAIN_PROCESS_ERROR = /Transit key unavailable \(([\w-]+)\): ([\s\S]*)$/;

function toUnavailable(error: unknown): TransitKeyUnavailableError {
  if (error instanceof TransitKeyUnavailableError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const [, storage, reason] = MAIN_PROCESS_ERROR.exec(message) ?? [];
  return storage && reason !== undefined
    ? new TransitKeyUnavailableError(storage, reason)
    : new TransitKeyUnavailableError('desktop', message);
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Desktop transit key timed out')), timeoutMs);
  });
  return Promise.race([promise, timedOut]).finally(() => clearTimeout(timer));
}

function keyPair(
  publicKey: Uint8Array,
  derive: (serverPoint: Uint8Array) => Promise<Uint8Array>,
): TransitKeyPair {
  return {
    publicKey: toBase64(publicKey),
    async deriveSharedSecret(serverPoint): Promise<ArrayBuffer> {
      try {
        const secret = await withTimeout(derive(serverPoint), DERIVE_TIMEOUT_MS);
        return secret.slice().buffer;
      } catch (error: unknown) {
        throw toUnavailable(error);
      }
    },
  };
}

export const electronTransitKeyStore: TransitKeyStore = {
  async getOrCreate(scope: string): Promise<TransitKeyPair> {
    try {
      if (!isTransitKeyScope(scope)) throw new Error('Transit key scope must be a workspace id');
      const api = transitKeyApi();
      const { getScopedPublicKey, deriveScopedSharedSecret } = api;
      if (getScopedPublicKey && deriveScopedSharedSecret) {
        return keyPair(await getScopedPublicKey(scope), serverPoint =>
          deriveScopedSharedSecret(scope, serverPoint),
        );
      }
      // Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
      return keyPair(await api.getPublicKey(), api.deriveSharedSecret);
    } catch (error: unknown) {
      throw toUnavailable(error);
    }
  },

  async clear(): Promise<void> {
    try {
      const { clearScopedKeys } = transitKeyApi();
      // Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
      if (!clearScopedKeys) return;
      await clearScopedKeys();
    } catch (error: unknown) {
      throw toUnavailable(error);
    }
  },
};
