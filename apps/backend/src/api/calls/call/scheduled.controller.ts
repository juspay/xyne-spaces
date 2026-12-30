import { api } from '@xyne/spec';
import { invalidEditRequest, scheduleCallController } from '@/controllers/scheduleCallController';
import { controller } from '@/framework/api';

// ─── A scheduled call's edit and cancel (/calls/:callId) ───────────────────────
// Both run in ScheduleCallController: the bot routes (PATCH and DELETE /apps/calls/:callId) reuse them.

/** POST /calls/:callId/update: edit a SCHEDULED call (title, time, participants). */
export const updateScheduledCall = controller(
  api.calls.call.update,
  { rateLimit: 'callInvite', invalidRequest: invalidEditRequest },
  ({ params, body, derived, user }) => scheduleCallController.updateCall(user!, params.callId, body, derived?.fields.title),
);

/** DELETE /calls/:callId: cancel a SCHEDULED call (organizer only); the record is kept as CANCELLED. */
export const cancelScheduledCall = controller(api.calls.call.cancel, ({ params, query, user }) =>
  scheduleCallController.cancelCall(user!, params.callId, query),
);
