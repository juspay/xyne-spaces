import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { ysweetValidateResponse } from '../../api/ysweet/index.js';

// ─── Y-Sweet (/internal/ysweet): the y-sweet server's `ysweet-token` login ───────────────────
// (y-sweet's signed service assertion, or the old Y_SWEET_SERVER_TOKEN; 401 `{ error: 'Unauthorized' }` without it).
// The bodies are checked by the handlers (their own 400 `{ error: 'Invalid request', message }`).

/** `/ysweet`. Key order is the mount order. */
export const ysweet = route('/ysweet', {
  /** Re-validates `userId`'s access to `docId` at `authorization` ('full' / 'read-only'): 200 `true`, 403 `false`. */
  validate: {
    method: 'POST',
    path: '/validate',
    body: z.unknown(),
    response: ysweetValidateResponse,
  },
});
