import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Transit keys (/transit/...): dashboard login. The encryption service's client config and ───
// ─── public keys, answered as the service gives them (nothing encrypted: they are what the ─────
// ─── client needs to decrypt). Key registration (POST /register, rate limited) is not here. ───

/** The encryption service's key pairs' public halves; new ciphertext goes under `current`. */
const serverKeys = z
  .object({
    current: z.number(),
    keys: z.array(z.object({ version: z.number(), publicKey: z.string() }).loose()),
    /** Sealed into the proof of possession, so the proof's age is read off the server's clock. */
    popNonce: z.string().optional(),
  })
  .loose();

/** `/transit`: the encryption service's client config and public keys. Key order is the mount order. */
export const transit = route('/transit', {
  /** The client encryption config, and the storage file chunk size (0 when storage encryption is off). */
  config: {
    method: 'GET',
    path: '/config',
    response: z
      .object({
        encryptedFields: z.record(z.string(), z.unknown()),
        clientEncryptionEnabled: z.boolean(),
        apiClientEncryptionEnabled: z.boolean(),
        fileChunkSize: z.number(),
      })
      .loose(),
  },
  /** Before registering (with the proof's nonce), and for a key id the client has not derived yet. */
  serverKeys: {
    method: 'GET',
    path: '/server-keys',
    response: serverKeys,
  },
});
