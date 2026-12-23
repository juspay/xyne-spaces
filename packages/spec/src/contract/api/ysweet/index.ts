import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Y-Sweet (/ysweet/...). ──────────────────────────────────────────────────────────────────
// `validate`: the y-sweet server itself
// (y-sweet's signed service assertion or the old Y_SWEET_SERVER_TOKEN, the `ysweet-token` login), the legacy address
// of /internal/ysweet/validate (internal-api/ysweet) for y-sweet images older than
// juspay/y-sweet#11; remove once none are deployed.
// The bodies are checked by the handlers (their own 400 `{ error: 'Invalid request', message }`).

/** Whether a user still has access to a doc at the connection's level (200 `true`, 403 `false`). */
export const ysweetValidateResponse = z.object({ allowed: z.boolean() });

/** `/ysweet`. Key order is the mount order. */
export const ysweet = route('/ysweet', {
  /** The y-sweet server re-validates `userId`'s access to `docId` at `authorization` ('full' / 'read-only'). */
  validate: {
    method: 'POST',
    path: '/validate',
    body: z.unknown(),
    response: ysweetValidateResponse,
  },
});
