import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Client encryption manifest (/encryption-manifest): dashboard login. ────────────────

/** `/encryption-manifest`. Key order is the mount order. */
export const encryptionManifest = route('/encryption-manifest', {
  /**
   * The client encryption manifest (the version the encryption service deployment serves),
   * encrypted for the caller's transit key: `clientManifest` is an `ENC:…|tk-…` string the client
   * decrypts with its keyring (plain JSON when transit is not configured), or null when API
   * client encryption is off. `signature`: the encryption service's, over `clientManifest`, which the
   * client checks with the server keys' `signingKey`. Not cached (`no-store`).
   */
  get: {
    method: 'GET',
    path: '',
    response: z.object({
      clientManifest: z.union([z.string(), z.record(z.string(), z.unknown())]).nullable(),
      signature: z.string().optional(),
    }),
  },
});
