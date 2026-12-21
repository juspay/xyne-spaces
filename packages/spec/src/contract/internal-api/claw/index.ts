import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Claw as a user (/internal/claw/user): what Claw reaches besides its user routes ───────────

/** `/claw/user`. Key order is the mount order. */
export const claw = route('/claw/user', {
  /**
   * Claw's client manifest (the `claw` tag), encrypted to the Claw key `x-xyne-transit-proxy:
   * claw;<version>` names: its data plane encrypts a user call's fields by these rules. The
   * controller checks the header.
   */
  clientManifest: {
    method: 'GET',
    path: '/client-manifest',
    response: z.object({ clientManifest: z.string() }),
  },
});
