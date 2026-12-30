import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// `/sync` (calendarSyncRouter), moved out of calendar/: its contracts and its own copies of the schemas.

const dateish = z.union([z.date(), z.string()]);

// The caller's calendar (dashboard login): manual sync and the push watch. The OAuth and the
// provider webhook routes stay untyped.

const done = z.object({ success: z.literal(true), message: z.string() });

// Calendar-only OAuth (connects the caller's calendar; the login session is untouched). Starting
// needs a login; Google's and Microsoft's callbacks are public, bound to the server-issued state
// (checked by the controller), and always answer by sending the browser back to the app.

const oauthCallbackQuery = z.object({ state: z.string().optional(), code: z.string().optional(), error: z.string().optional() });

/** `/calendar/sync`: manual sync of the caller's calendar. */
export const calendarSync = route('/sync', {
  provider: {
    method: 'GET',
    path: '/provider',
    response: z.object({ success: z.literal(true), provider: z.string().nullable() }),
  },
  /** Queues a manual sync; 500 `calendar_reauth_required` when the calendar must be connected again. */
  google: { method: 'POST', path: '/google', response: done },
  microsoft: { method: 'POST', path: '/microsoft', response: done },
  /**
   * The caller's "Google Meet transcripts" setting. `available`: the feature is on
   * (GOOGLE_MEET_TRANSCRIPTS_ENABLED); `enabled`: they turned it on; `calendarConnected`: they
   * have a Google Calendar connection, without which it cannot be turned on.
   */
  meetTranscripts: {
    method: 'GET',
    path: '/meet-transcripts',
    response: z.object({
      success: z.literal(true),
      available: z.boolean(),
      enabled: z.boolean(),
      calendarConnected: z.boolean(),
    }),
  },
  /** Turns the setting on or off; 400 `calendar_not_connected` when turning it on without a Google Calendar. */
  setMeetTranscripts: {
    method: 'PUT',
    path: '/meet-transcripts',
    body: z.object({ enabled: z.boolean() }),
    response: z.object({ success: z.literal(true), enabled: z.boolean() }),
  },
});
