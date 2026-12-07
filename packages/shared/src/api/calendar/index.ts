import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { calendarSync } from './sync/index.js';
import { calendarWatch } from './watch/index.js';
import { calendarOAuth } from './oauth/index.js';
import { calendarWebhooks } from './webhooks/index.js';

const dateish = z.union([z.date(), z.string()]);

// The caller's calendar (dashboard login): manual sync and the push watch. The OAuth and the
// provider webhook routes stay untyped.

const done = z.object({ success: z.literal(true), message: z.string() });

// Calendar-only OAuth (connects the caller's calendar; the login session is untouched). Starting
// needs a login; Google's and Microsoft's callbacks are public, bound to the server-issued state
// (checked by the controller), and always answer by sending the browser back to the app.

const oauthCallbackQuery = z.object({ state: z.string().optional(), code: z.string().optional(), error: z.string().optional() });

/** `/calendar`. Key order is the mount order. */
export const calendar = route('/calendar', {
  sync: calendarSync,
  watch: calendarWatch,
  oauth: calendarOAuth,
  webhooks: calendarWebhooks,
});
