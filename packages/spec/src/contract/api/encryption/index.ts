import { route } from '../../../core/api-route.js';
import { workspaces } from './workspaces/index.js';

// ─── Encryption administration (/encryption/...): dashboard login. ──────────────────────────

/** `/encryption`: key provisioning. */
export const encryption = route('/encryption', {
  workspaces,
});
