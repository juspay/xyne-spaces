import { unavailable } from './unavailable.js';

export type TransitAesKey = CryptoKey | Uint8Array;

/** The symmetric primitives transit encryption runs on. Hosts may provide their own (setTransitPlatform). */
export interface TransitCrypto {
  deriveKey(secret: ArrayBuffer, salt: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>): Promise<TransitAesKey>;
  encrypt(key: TransitAesKey, iv: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>, aad?: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
  decrypt(key: TransitAesKey, iv: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>, aad?: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
  sha256?(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
  verifyP256?(publicKey: Uint8Array<ArrayBuffer>, signature: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<boolean>;
}

export const webCryptoTransitCrypto: TransitCrypto = {
  deriveKey: async () => unavailable('deriveKey'),
  encrypt: async () => unavailable('encrypt'),
  decrypt: async () => unavailable('decrypt'),
};
