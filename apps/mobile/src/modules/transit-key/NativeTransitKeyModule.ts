import { NativeModules } from 'react-native';

/**
 * Where the native module keeps transit keys; every key on a device is of one kind, chosen by
 * what the device has.
 * Android: the Keystore (`strongbox`, `tee`, or `unknown_secure` for secure hardware of a kind
 * it does not name) on a phone whose secure hardware does key agreement, else `wrapped`, a key
 * stored encrypted by the Keystore. A Keystore key that StrongBox cannot make is made in the TEE.
 * iOS: `secure_enclave`, else (the Simulator) `keychain`, a key kept in the Keychain.
 */
export type NativeTransitKeyStorage =
  'strongbox' | 'tee' | 'unknown_secure' | 'wrapped' | 'secure_enclave' | 'keychain';

/**
 * The scoped keys: one ECDH P-256 key per scope (a workspace id matching isTransitKeyScope),
 * created on first use, all deleted by clearScopedKeys.
 */
export interface ScopedTransitKeyMethods {
  getScopedPublicKey(
    scope: string,
  ): Promise<{ publicKey: string; storage: NativeTransitKeyStorage }>;
  deriveScopedSharedSecret(scope: string, serverPoint: string): Promise<string>;
  /** Deletes every scoped key; the device key is kept. */
  clearScopedKeys(): Promise<void>;
}

/**
 * The transit key module (plugins/android-modules/transitkey on Android, plugins/ios-modules/
 * TransitKeyModule on iOS): ECDH P-256 keys kept by the OS; only ECDH results come out.
 * Values are base64. Rejections read `<store>: <reason>`, the store being `keystore`, `wrapped`,
 * `secure_enclave` or `keychain`. The scoped methods are missing on binaries built before them
 * (OTA bundles).
 */
export interface LotusTransitKeyModule extends Partial<ScopedTransitKeyMethods> {
  /** The device key. */
  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  getPublicKey(): Promise<{ publicKey: string; storage: NativeTransitKeyStorage }>;
  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  deriveSharedSecret(serverPoint: string): Promise<string>;
}

export interface FileCryptoMethods {
  /** Decrypts a file container; paths, not file:// URIs. Missing on binaries built before it. */
  decryptFile?(
    containerPath: string,
    destinationPath: string,
    key: string,
    headerLength: number,
    chunkSize: number,
  ): Promise<void>;
  /** Encrypts a file into a container starting with `header` (base64). Missing on older binaries. */
  encryptFile?(
    sourcePath: string,
    destinationPath: string,
    key: string,
    header: string,
    chunkSize: number,
  ): Promise<void>;
}

/** Missing on platforms without the module and on binaries built before it (OTA bundles). */
export const LotusTransitKey = NativeModules['LotusTransitKey'] as
  (LotusTransitKeyModule & FileCryptoMethods) | undefined;
