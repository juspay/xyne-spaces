import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// `/watch` (calendarWatchRouter), moved out of calendar/: its contracts and its own copies of the schemas.

const dateish = z.union([z.date(), z.string()]);

// The caller's calendar (dashboard login): manual sync and the push watch. The OAuth and the
// provider webhook routes stay untyped.

const done = z.object({ success: z.literal(true), message: z.string() });

// Calendar-only OAuth (connects the caller's calendar; the login session is untouched). Starting
// needs a login; Google's and Microsoft's callbacks are public, bound to the server-issued state
// (checked by the controller), and always answer by sending the browser back to the app.

const oauthCallbackQuery = z.object({ state: z.string().optional(), code: z.string().optional(), error: z.string().optional() });

/** `/calendar/watch`: the push watch (`/:provider` last). */
export const calendarWatch = route('/watch', {
  status: {
    method: 'GET',
    path: '/status',
    response: z.object({
      success: z.literal(true),
      isActive: z.boolean(),
      /** Without a calendar-capable provider: why it is not active. */
      message: z.string().optional(),
      provider: z.string().optional(),
      expiresAt: dateish.nullable().optional(),
    }),
  },
  /** Sets up the push watch and queues an initial sync; 401 `calendar_reauth_required` without a connected calendar. */
  google: { method: 'POST', path: '/google', response: done.extend({ expiresAt: dateish }) },
  microsoft: { method: 'POST', path: '/microsoft', response: done.extend({ expiresAt: dateish }) },
  /** Stops the watch and clears the stored credentials. provider: google | microsoft (else 400). */
  disconnect: {
    method: 'DELETE',
    path: '/:provider',
    params: z.object({ provider: z.string().min(1) }),
    response: done,
  },
});
