import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Transit keys (/transit/...): dashboard login. The encryption service's client config and ───
// ─── public keys, answered as the service gives them (nothing encrypted: they are what the ─────
// ─── client needs to decrypt), and the client's key registration (rate limited). ───────────

/** A proof of possession or a sealed code: `ENC:v1|tk-<n>|<base64>` of a small JSON object. */
const MAX_PROOF_LENGTH = 4096;
const MAX_CHALLENGE_ID_LENGTH = 64;

/** The encryption service's key pairs' public halves; new ciphertext goes under `current`. */
const serverKeys = z
  .object({
    current: z.number(),
    keys: z.array(z.object({ version: z.number(), publicKey: z.string() }).loose()),
    /** Sealed into the proof of possession, so the proof's age is read off the server's clock. */
    popNonce: z.string().optional(),
    /** Public half of the encryption service's signing key: the client manifest's `signature` is checked with it. */
    signingKey: z.string().optional(),
  })
  .loose();

/** `/transit`: the encryption service's client config and public keys, and key registration (with its emailed code). Key order is the mount order. */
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
  /**
   * The client's P-256 public key (base64 uncompressed point) with its proof of possession. Bound
   * to the login's session when the proof holds and it is already the session's key: answers the
   * server keys. Otherwise 403 with a challenge: a code is emailed and the
   * client continues with /register/verify. Rate limited per session (30 a minute).
   */
  register: {
    method: 'POST',
    path: '/register',
    body: z.object({ publicKey: z.string(), pop: z.string().min(1).max(MAX_PROOF_LENGTH).optional() }),
    response: serverKeys,
  },
  /** The emailed code, sealed by the client with the key being verified; binds it and answers the server keys. */
  registerVerify: {
    method: 'POST',
    path: '/register/verify',
    body: z.object({ challengeId: z.string().min(1).max(MAX_CHALLENGE_ID_LENGTH), sealedCode: z.string().min(1).max(MAX_PROOF_LENGTH) }),
    response: serverKeys,
  },
  /** A new code for a pending challenge, which it replaces: the client continues with the returned id. */
  registerResend: {
    method: 'POST',
    path: '/register/resend',
    body: z.object({ challengeId: z.string().min(1).max(MAX_CHALLENGE_ID_LENGTH) }),
    response: z.object({ challengeId: z.string(), expiresAt: z.number() }),
  },
});
