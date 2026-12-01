import { api, type RouteBody } from '@xyne/shared';
import { RecordingEmailError, recordingEmailController } from '@/controllers/recordingEmailController';
import { ContractError, controller } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

// ─── A recording's follow-up email (/calls/recordings/:callId/..., /calls/:callId/...) ──
// The same two routes under both prefixes; the work is in RecordingEmailController.

/** A bad body: zod's first message, answered as `{ error }` like every refusal here. */
const invalidRequest = (issues: { message: string }[]) =>
  new ContractError(400, { error: issues[0]?.message ?? 'Invalid email request' });

/** A refusal keeps its status and message; anything else is logged and answered as `fallback`. */
function emailFailure(error: unknown, fallback: string): never {
  if (error instanceof RecordingEmailError) throw new ContractError(error.status, { error: error.message });
  logger.error(`[RecordingEmail] ${fallback}`, { error: error instanceof Error ? error.message : String(error) });
  throw new ContractError(500, { error: fallback });
}

const composeContext = (user: AuthenticatedUser, callId: string) =>
  recordingEmailController.composeContext(user, callId).catch((error: unknown) =>
    emailFailure(error, 'Failed to prepare recording email'));

const sendEmail = (user: AuthenticatedUser, callId: string, body: RouteBody<typeof api.calls.call.sendEmail>) =>
  recordingEmailController.send(user, callId, body).catch((error: unknown) =>
    emailFailure(error, 'Failed to send recording email'));

/** GET /calls/recordings/:callId/email-compose-context */
export const recordingEmailContext = controller(api.calls.recordings.emailContext, ({ params, user }) =>
  composeContext(user!, params.callId));

/** POST /calls/recordings/:callId/send-email */
export const sendRecordingEmail = controller(api.calls.recordings.sendEmail, { invalidRequest }, ({ params, body, user }) =>
  sendEmail(user!, params.callId, body));

/** GET /calls/:callId/email-compose-context */
export const callEmailContext = controller(api.calls.call.emailContext, ({ params, user }) =>
  composeContext(user!, params.callId));

/** POST /calls/:callId/send-email */
export const sendCallEmail = controller(api.calls.call.sendEmail, { invalidRequest }, ({ params, body, user }) =>
  sendEmail(user!, params.callId, body));
