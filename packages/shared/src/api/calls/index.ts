import { route } from '../../enc-contracts/api-route.js';
import { callsAdmin } from './admin/index.js';
import { backgrounds } from './backgrounds/index.js';
import { call } from './call/index.js';
import { chat } from './chat/index.js';
import { claw } from './claw/index.js';
import { recordings } from './recordings/index.js';
import { schedule } from './schedule/index.js';
import { series } from './series/index.js';
import { user } from './user/index.js';

/**
 * `/calls`: calls. The literal paths (`/claw`, `/admin`, `/series`, `/schedule`, ...) come before `call`'s
 * `/:callId/...`. Key order is the mount order.
 */
export const calls = route('/calls', {
  claw,
  admin: callsAdmin,
  series,
  schedule,
  recordings,
  backgrounds,
  chat,
  user,
  call,
});
