import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { LOGIN_COOKIES } from '../auth/cookies.js';

// Test-only login and fixtures (mounted only in tests, or with dev auth in development). Each
// handler also refuses (403) outside those environments.

/** The test login's options, from the query or the body (the query wins). */
const testLoginOptions = {
  setAsNewUser: z.unknown().optional(),
  email: z.unknown().optional(),
  isAdmin: z.unknown().optional(),
  workspace: z.unknown().optional(),
  fixed: z.unknown().optional(),
};

/** `/test`: test-only login and fixtures. */
export const test = route('/test', {
  /** Logs a test user in (auto, fixed, or by `email`) exactly like a real login: the same cookies. */
  login: {
    method: 'POST',
    path: '/auth/login',
    query: z.object(testLoginOptions),
    body: z.object(testLoginOptions),
    cookies: [...LOGIN_COOKIES, 'xyne_session'],
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      user: z.object({
        id: z.string(),
        email: z.string(),
        name: z.string().nullable(),
        isNewUser: z.boolean(),
        workspaceId: z.string(),
        role: z.string(),
        orgRole: z.string(),
        memberId: z.string(),
      }),
      sessionId: z.string(),
    }),
  },
  /** Logs the test user out: revokes the session and clears the login cookies. */
  logout: {
    method: 'POST',
    path: '/auth/logout',
    cookies: [...LOGIN_COOKIES, 'xyne_session'],
    response: z.object({ success: z.literal(true), message: z.string() }),
  },
  /** Adds users (by email) to a channel as members. */
  channelParticipants: {
    method: 'POST',
    path: '/fixtures/channel-participants',
    body: z.object({ channelId: z.unknown().optional(), emails: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      channelId: z.string(),
      added: z.array(z.object({ userId: z.string(), email: z.string() })),
    }),
  },
  /** Makes a PENDING call live with the creator's participant_joined, as LiveKit would send it. */
  activateCall: {
    method: 'POST',
    path: '/fixtures/calls/activate',
    body: z.object({ callId: z.unknown().optional(), userId: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), callId: z.string() }),
  },
  /** Ends a live call with room_finished, as LiveKit would send it: ENDED, the final message and history. */
  endCall: {
    method: 'POST',
    path: '/fixtures/calls/end',
    body: z.object({ callId: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), callId: z.string() }),
  },
});
