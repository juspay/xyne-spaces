import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Y-Sweet (/ysweet/...). ──────────────────────────────────────────────────────────────────
// `auth`: dashboard login, a canvas's y-sweet client token. `validate`: the y-sweet server itself
// (`Authorization: Bearer <Y_SWEET_SERVER_TOKEN>`, the `ysweet-token` login), the legacy address
// of /internal/ysweet/validate (internal-api/ysweet) for y-sweet images older than
// juspay/y-sweet#11; remove once none are deployed.
// The bodies are checked by the handlers (their own 400 `{ error: 'Invalid request', message }`).

/** Whether a user still has access to a doc at the connection's level (200 `true`, 403 `false`). */
export const ysweetValidateResponse = z.object({ allowed: z.boolean() });

/** `/ysweet`. Key order is the mount order. */
export const ysweet = route('/ysweet', {
  /**
   * A y-sweet client token for a canvas (`docId`, `tokenType`: 'ticket' or 'none'; a canvas the
   * caller may create is created): y-sweet's ClientToken as it answers it, the URLs rewritten to
   * the caller's host, plus `nonce` / `keyVersion` for an encrypted socket.
   */
  auth: {
    method: 'POST',
    path: '/auth',
    body: z.unknown(),
    response: z.record(z.string(), z.unknown()),
  },
  /** The y-sweet server re-validates `userId`'s access to `docId` at `authorization` ('full' / 'read-only'). */
  validate: {
    method: 'POST',
    path: '/validate',
    body: z.unknown(),
    response: ysweetValidateResponse,
  },
});
