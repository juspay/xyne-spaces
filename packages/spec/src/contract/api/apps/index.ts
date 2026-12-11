import { route } from '../../../core/api-route.js';
import { chat } from './chat/index.js';
import { files } from './files/index.js';
import { channel } from './channel/index.js';
import { user } from './user/index.js';
import { usergroups } from './usergroups/index.js';
import { guests } from './guests/index.js';
import { calls } from './calls/index.js';
import { ticket } from './ticket/index.js';
import { email } from './email/index.js';
import { slack } from './slack/index.js';
import { webhooks } from './webhooks/index.js';
import { workflows } from './workflows/index.js';

/** `/apps`: the Xyne Apps bot API (bot token, through the ingress transit proxy). The dashboard side is
 * `/app-management`. Key order is the mount order. */
export const apps = route('/apps', {
  chat,
  files,
  channel,
  user,
  usergroups,
  guests,
  calls,
  ticket,
  email,
  slack,
  webhooks,
  workflows,
});
