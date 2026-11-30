import { route } from '../../enc-contracts/api-route.js';
import { callsAdmin } from './admin/index.js';
import { claw } from './claw/index.js';

/**
 * `/calls`: Claw's routes (`/calls/claw`, before anything that could capture them) and the admin
 * panel; the rest of /calls stays on Express (routes/calls.ts). Key order is the mount order.
 */
export const calls = route('/calls', {
  claw,
  admin: callsAdmin,
});
