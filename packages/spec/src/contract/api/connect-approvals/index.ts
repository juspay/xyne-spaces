import { route } from '../../../core/api-route.js';
import { z } from 'zod';

/** `/connect-approvals`: the signed-in user finishing an account connection they started. */
export const connectApprovals = route('/connect-approvals', {
  /** Approves a held OAuth callback; answers the callback's path under /api, to open next. */
  approve: {
    method: 'POST',
    path: '/:id',
    params: z.object({ id: z.string() }),
    response: z.object({ path: z.string() }),
  },
});
