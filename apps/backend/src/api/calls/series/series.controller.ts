import { RecurringCallSeriesStatus } from '@xyne/shared';
import { api } from '@xyne/spec';
import { invalidEditRequest, scheduleCallController } from '@/controllers/scheduleCallController';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import { recurringCallService } from '@/services/recurringCallService';
import { logger } from '@/utils/logger';

// ─── Recurring series (/calls/series/...) ──────────────────────────────────────
// Creating and editing run in ScheduleCallController, beside the single-call edits they share
// their participant and email logic with.

/**
 * POST /calls/series: create a recurring series. A bad body has always been answered as the
 * route's 500 (it had no 400 of its own).
 */
export const createRecurringSeries = controller(
  api.calls.series.create,
  { rateLimit: 'callInvite', invalidRequest: () => new ContractError(500, { success: false, error: 'Failed to create recurring call series' }) },
  ({ body, derived, user }) => scheduleCallController.createSeries(user!, body, derived?.fields.description, derived?.fields.title),
);

/** POST /calls/series/:seriesId/update: edit a series; title and time changes cascade to its SCHEDULED instances. */
export const updateRecurringSeries = controller(
  api.calls.series.update,
  { rateLimit: 'callInvite', invalidRequest: invalidEditRequest },
  ({ params, body, derived, user }) => scheduleCallController.updateSeries(user!, params.seriesId, body, derived?.fields.title),
);

/**
 * DELETE /calls/series/:seriesId: cancel an entire recurring series. Marks all future SCHEDULED
 * instances as CANCELLED (preserves records), removes their Bull jobs, and marks the series as
 * CANCELLED. The emails carry the series title as an UnreadableString.
 */
export const cancelRecurringSeries = controller(api.calls.series.cancel, async ({ params, query, user }) => {
  const userId = user!.id;
  const { seriesId } = params;
  try {
    const series = await repositories.recurringCallSeries.findById(seriesId);
    if (!series) throw new ContractError(404, { success: false, error: 'Series not found' });
    if (series.organizerId !== userId) {
      throw new ContractError(403, { success: false, error: 'Only the organizer can cancel this series' });
    }
    if (series.status === RecurringCallSeriesStatus.CANCELLED) {
      throw new ContractError(400, { success: false, error: 'Series is already cancelled' });
    }

    // Snapshot before cancelling: no SCHEDULED instance is left to link to afterwards.
    const notifyByEmail = query.notifyParticipantsByEmail === 'true';
    const emailInstance = notifyByEmail
      ? await repositories.scheduledCalls.findFirstUpcomingSeriesInstance({ seriesId })
      : null;
    const emailExternals = notifyByEmail
      ? await repositories.recurringCallParticipants.findExternalInviteeEmails(seriesId)
      : [];
    const emailInternals = notifyByEmail
      ? await repositories.recurringCallParticipants.findInternalParticipantUserIds(seriesId)
      : [];

    const { cancelledCalls } = await recurringCallService.cancelSeries(seriesId);

    if (emailInstance?.startsAt && emailInstance.endsAt) {
      scheduleCallController.sendCallChangeEmailsInBackground('cancelRecurringSeries', {
        kind: 'cancelled',
        externalId: emailInstance.externalId,
        callTitle: series.title,
        startsAt: emailInstance.startsAt,
        endsAt: emailInstance.endsAt,
        timezone: series.timezone,
        organizerUserId: series.organizerId,
        externalEmails: emailExternals,
        internalUserIds: emailInternals,
        changeLines: ['This recurring series has been cancelled.'],
      });
    }

    logger.info(`Series ${seriesId} cancelled by organizer ${userId}: ${cancelledCalls} future instances cancelled`);
    return { success: true as const, cancelledCalls };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Failed to cancel recurring series:', error);
    throw new ContractError(500, { success: false, error: 'Failed to cancel recurring series' });
  }
});
