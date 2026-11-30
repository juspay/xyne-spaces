import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Internal routes for the Claw services only (/internal/claw, XYNE_CLAW_S2S_KEY) ──

/** `/internal/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /** The Spaces profile xyne-claw-auth creates its own user row from (it has no Spaces DB access). */
  userProfile: {
    method: 'POST',
    path: '/user-profile',
    // Required by the controller, which answers its own "userId is required".
    body: z.object({ userId: z.string().optional() }),
    response: z.object({
      id: z.string(),
      email: z.string(),
      name: z.string(),
      spacesOrgMemberId: z.string().nullable(),
      workspaceId: z.string().nullable(),
      spacesOrgId: z.string().nullable(),
    }),
  },
});
