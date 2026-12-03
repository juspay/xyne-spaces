import { fromBase64, isTransitKeyScope, toBase64, TransitKeyUnavailableError } from '@xyne/shared';
import type { TransitKeyPair, TransitKeyStore } from '@xyne/shared';
import { LotusTransitKey } from '../../modules/transit-key/NativeTransitKeyModule';
import type {
  LotusTransitKeyModule,
  NativeTransitKeyStorage,
  ScopedTransitKeyMethods,
} from '../../modules/transit-key/NativeTransitKeyModule';
import { Event, logger } from '../../utils/logger';

/**
 * The mobile app's transit keys, one per workspace, kept by the OS through the native module: on
 * Android the Keystore (StrongBox, else the TEE) on a phone whose secure hardware does key
 * agreement, else keys stored encrypted by the Keystore; on iOS the Secure Enclave, else (the
 * Simulator) keys kept in the Keychain. Each phone has one kind of store, chosen by what it has,
 * and a failure is never answered with another. React Native has no WebCrypto, so the shared
 * WebCrypto store does not apply here: without the native module there is no transit key.
 */

/** As long as the dashboard gives a key store, so a stuck Keystore cannot stall the caller. */
const KEY_TIMEOUT_MS = 6000;

/** The native module's `<store>: <reason>` rejection. */
const NATIVE_ERROR = /^([a-z_]+): ([\s\S]*)$/;

function toUnavailable(error: unknown): TransitKeyUnavailableError {
  if (error instanceof TransitKeyUnavailableError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const [, storage, reason] = NATIVE_ERROR.exec(message) ?? [];
  return storage && reason !== undefined
    ? new TransitKeyUnavailableError(storage, reason)
    : new TransitKeyUnavailableError('native', message);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Native transit key timed out')), timeoutMs);
  });
  return Promise.race([promise, timedOut]).finally(() => clearTimeout(timer));
}

/**
 * This binary was built before the native module, so only an app update can give it a key. A
 * TransitKeyUnavailableError like any other key store failure, so it is logged as one.
 */
export class TransitKeyModuleMissingError extends TransitKeyUnavailableError {
  constructor() {
    super('native', 'The transit key module is not in this build');
    this.name = 'TransitKeyModuleMissingError';
  }
}

/** One native key: its public key, and ECDH with it. */
type NativeKey = {
  getPublicKey(): Promise<{ publicKey: string; storage: NativeTransitKeyStorage }>;
  deriveSharedSecret(serverPoint: string): Promise<string>;
};

// Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
function hasScopedKeys(
  module: LotusTransitKeyModule,
): module is LotusTransitKeyModule & ScopedTransitKeyMethods {
  return module.getScopedPublicKey !== undefined;
}

async function nativeKeyPair(key: NativeKey): Promise<TransitKeyPair> {
  const { publicKey, storage } = await withTimeout(key.getPublicKey(), KEY_TIMEOUT_MS);
  logger.info(Event.ENCRYPTION_KEY_GENERATED, { type: 'transit_key', storage });
  return {
    publicKey,
    async deriveSharedSecret(serverPoint: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
      try {
        const secret = await withTimeout(
          key.deriveSharedSecret(toBase64(serverPoint)),
          KEY_TIMEOUT_MS,
        );
        return fromBase64(secret).buffer;
      } catch (error: unknown) {
        throw toUnavailable(error);
      }
    },
  };
}

async function getOrCreate(scope: string): Promise<TransitKeyPair> {
  const module = LotusTransitKey;
  if (!module) throw new TransitKeyModuleMissingError();
  if (!isTransitKeyScope(scope)) {
    throw new TransitKeyUnavailableError('native', 'Not a transit key scope');
  }
  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  if (!hasScopedKeys(module)) return nativeKeyPair(module);
  return nativeKeyPair({
    getPublicKey: () => module.getScopedPublicKey(scope),
    deriveSharedSecret: serverPoint => module.deriveScopedSharedSecret(scope, serverPoint),
  });
}

async function clear(): Promise<void> {
  const module = LotusTransitKey;
  if (!module) return;
  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  if (!hasScopedKeys(module)) return;
  await withTimeout(module.clearScopedKeys(), KEY_TIMEOUT_MS);
}

/**
 * The store the encryption bootstrap uses, after login, with one key pair per workspace.
 * Rejects with TransitKeyUnavailableError, without prompting and within the time limit, where
 * there is no native key: binaries built before the module (OTA bundles), or a Keystore or
 * Enclave that fails. The bootstrap logs it at error level and the app shows it. clear() deletes
 * every workspace's key pair.
 */
export const transitKeyStore: TransitKeyStore = {
  async getOrCreate(scope: string): Promise<TransitKeyPair> {
    try {
      return await getOrCreate(scope);
    } catch (error: unknown) {
      throw toUnavailable(error);
    }
  },
  async clear(): Promise<void> {
    try {
      await clear();
    } catch (error: unknown) {
      throw toUnavailable(error);
    }
  },
};
