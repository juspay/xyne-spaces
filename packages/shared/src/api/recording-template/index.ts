import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── The recording template's keys (/recording-template/...), asked by the Xyne egress fork. No
// login: egress proves itself with a LiveKit recorder token it signs, checked by the controller.
// Every answer is `Cache-Control: no-store`; refusals are `{ success: false, error }`.

/** `/recording-template`. */
export const recordingTemplate = route('/recording-template', {
  /** The key of a call keyed by the encryption service, re-encrypted to the egress's pinned key. */
  egressCallKey: {
    method: 'POST',
    path: '/egress-call-key',
    // Checked by the handler (its own 400).
    body: z.unknown(),
    response: z.object({ encrypted: z.boolean(), encryptedKey: z.string().nullable().optional() }),
  },
  /** Whether to encrypt an egress's uploads, and the service's grant of the recording's storage key. */
  egressStorageKey: {
    method: 'POST',
    path: '/egress-storage-key',
    // Checked by the handler (its own 400).
    body: z.unknown(),
    response: z.object({
      encrypt: z.boolean(),
      recordingId: z.string().optional(),
      grant: z.string().optional(),
      keyVersion: z.number().optional(),
    }),
  },
  recorderEnded: {
    method: 'POST',
    path: '/recorder-ended',
    body: z.unknown(),
    response: z.object({ success: z.boolean() }),
  },
});
