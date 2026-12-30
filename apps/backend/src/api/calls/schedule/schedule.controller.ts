import { api } from '@xyne/spec';
import { invalidScheduleRequest, scheduleCallController } from '@/controllers/scheduleCallController';
import { controller } from '@/framework/api';

// ─── Scheduling a call (/calls/schedule) ────────────────────────────────────────
// The bot route POST /apps/calls/schedule runs the same ScheduleCallController.schedule.

/** POST /calls/schedule: schedule a call for a future time. */
export const scheduleCall = controller(
  api.calls.schedule.create,
  { rateLimit: 'callInvite', invalidRequest: invalidScheduleRequest },
  ({ body, derived, user }) => scheduleCallController.schedule(user!, body, derived?.fields.title),
);
