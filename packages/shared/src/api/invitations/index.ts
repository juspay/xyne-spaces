import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Invitations (/invitations/...): accept only. The caller's identity is the pending-login ───
// ─── cookie (xyne_pending_auth), not a session, so the route is public. Verify, create, ───────
// ─── approve, reject and provision-org are not here. ─────────────────────────────────────────

/** `/invitations`: accepting an invitation. */
export const invitations = route('/invitations', {
  accept: {
    method: 'POST',
    path: '/:id/accept',
    params: z.object({ id: z.string() }),
    response: z.object({
      success: z.literal(true),
      workspaceId: z.string(),
      email: z.string(),
      name: z.string(),
      picture: z.string(),
      redirectPath: z.string().nullable(),
    }),
  },
});
