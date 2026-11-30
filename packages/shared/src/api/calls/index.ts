import { route } from '../../enc-contracts/api-route.js';
import { callsAdmin } from './admin/index.js';

/** `/calls`: only the admin panel is typed; the rest of /calls stays on Express (routes/calls.ts). */
export const calls = route('/calls', {
  admin: callsAdmin,
});
