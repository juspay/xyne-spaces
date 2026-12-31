import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// `/sync` (calendarSyncRouter), moved out of calendar/: its contracts and its own copies of the schemas.

const dateish = z.union([z.date(), z.string()]);

// The caller's calendar (dashboard login): manual sync and the push watch. The OAuth and the
// provider webhook routes stay untyped.

const done = z.object({ success: z.literal(true), message: z.string() });

/** The Xyne Automatic bot in one meeting (services/meetBotService.ts). */
const meetBotState = z.object({
  status: z.enum(['requested', 'joining', 'waiting_room', 'in_call', 'ended', 'failed']),
  /** Why it ended or failed, e.g. `denied`, `alone`, `bot_busy`. */
  reason: z.string().nullable(),
  updatedAt: z.string(),
});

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
   * (GOOGLE_MEET_TRANSCRIPTS_ENABLED or MEET_BOT_URL); `enabled`: they turned it on;
   * `calendarConnected`: they have a Google Calendar connection, without which it cannot be turned
   * on; `source`: where transcripts come from: Meet's own (`meet_api`) or the Xyne Automatic bot
   * joining the meeting (`bot`).
   */
  meetTranscripts: {
    method: 'GET',
    path: '/meet-transcripts',
    response: z.object({
      success: z.literal(true),
      available: z.boolean(),
      enabled: z.boolean(),
      calendarConnected: z.boolean(),
      source: z.enum(['meet_api', 'bot']),
    }),
  },
  /** Turns the setting on or off; 400 `calendar_not_connected` when turning it on without a Google Calendar. */
  setMeetTranscripts: {
    method: 'PUT',
    path: '/meet-transcripts',
    body: z.object({ enabled: z.boolean() }),
    response: z.object({ success: z.literal(true), enabled: z.boolean() }),
  },
  /**
   * The Xyne Automatic bot for one of the caller's synced Google Meet events (`callId`: their
   * calendar Call's id): whether it is on its way, in, or done. `bot` is null when it was never
   * sent. 404 unless the event is on the caller's own calendar.
   */
  meetBot: {
    method: 'GET',
    path: '/calls/:callId/meet-bot',
    params: z.object({ callId: z.string().uuid() }),
    response: z.object({ success: z.literal(true), available: z.boolean(), bot: meetBotState.nullable() }),
  },
  /** Sends the bot into that meeting now; joins the caller to it when it is already there. */
  sendMeetBot: {
    method: 'POST',
    path: '/calls/:callId/meet-bot',
    params: z.object({ callId: z.string().uuid() }),
    response: z.object({ success: z.literal(true), bot: meetBotState }),
  },
  /** Asks the bot to leave that meeting. */
  stopMeetBot: {
    method: 'DELETE',
    path: '/calls/:callId/meet-bot',
    params: z.object({ callId: z.string().uuid() }),
    response: z.object({ success: z.literal(true), bot: meetBotState }),
  },
  /**
   * Sends the bot into a Google Meet by its link, for a meeting that isn't on the caller's
   * calendar. The caller gets a calendar Call for it (`callId`, usable with the routes above),
   * where the transcript lands; when the bot is already in that meeting it is reused.
   */
  sendMeetBotToLink: {
    method: 'POST',
    path: '/meet-bot/link',
    body: z.object({ meetingUrl: z.string().trim().min(1).max(512) }),
    response: z.object({
      success: z.literal(true),
      callId: z.string().uuid(),
      /** For the call's detail page: /calls/<externalId>/detail. */
      externalId: z.string(),
      /** True when the bot was already in this meeting and the user joined that session. */
      joined: z.boolean(),
      bot: meetBotState,
    }),
  },
});
