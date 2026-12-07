import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Client encryption manifest (/encryption-manifest): dashboard login. ────────────────

/** `/encryption-manifest`. Key order is the mount order. */
export const encryptionManifest = route('/encryption-manifest', {
  /**
   * The client encryption manifest (the version the encryption service deployment serves),
   * encrypted for the caller's transit key: `clientManifest` is an `ENC:…|tk-…` string the client
   * decrypts with its keyring (plain JSON when transit is not configured), or null when API
   * client encryption is off. Not cached (`no-store`).
   */
  get: {
    method: 'GET',
    path: '',
    response: z.object({ clientManifest: z.union([z.string(), z.record(z.string(), z.unknown())]).nullable() }),
  },
});
