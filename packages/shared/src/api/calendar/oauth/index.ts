import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// `/oauth` (calendarOAuthRouter), moved out of calendar/: its contracts and its own copies of the schemas.

const dateish = z.union([z.date(), z.string()]);

// The caller's calendar (dashboard login): manual sync and the push watch. The OAuth and the
// provider webhook routes stay untyped.

const done = z.object({ success: z.literal(true), message: z.string() });

// Calendar-only OAuth (connects the caller's calendar; the login session is untouched). Starting
// needs a login; Google's and Microsoft's callbacks are public, bound to the server-issued state
// (checked by the controller), and always answer by sending the browser back to the app.

const oauthCallbackQuery = z.object({ state: z.string().optional(), code: z.string().optional(), error: z.string().optional() });

/** `/calendar/oauth`: the calendar-only OAuth. */
export const calendarOAuth = route('/oauth', {
  /** Starts the calendar authorization with the caller's login provider: its consent URL. */
  init: {
    method: 'POST',
    path: '/init',
    /** `platform: 'electron'` or web. */
    body: z.object({ platform: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), provider: z.enum(['GOOGLE', 'MICROSOFT']), authUrl: z.string() }),
  },
  /** Google's redirect back: stores the calendar credentials, then back to the app. */
  googleCallback: {
    method: 'GET',
    path: '/google/callback',
    query: oauthCallbackQuery,
    redirect: true,
    response: z.never(),
  },
  /** Microsoft's redirect back: stores the calendar credentials, then back to the app. */
  microsoftCallback: {
    method: 'GET',
    path: '/microsoft/callback',
    query: oauthCallbackQuery,
    redirect: true,
    response: z.never(),
  },
});
