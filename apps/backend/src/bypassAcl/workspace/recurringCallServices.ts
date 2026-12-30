import { CallOrigin, CallType } from '@xyne/shared';
import { repositories } from '@/database/repositories';
import type { DbTx } from '@/database/db';
import { CallVespaFeedSource, queueCallVespaFeed } from '@/services/callVespaQueue';
import { queueCallCalendarPush } from '@/queues/callCalendarPushQueue';
import type { RecurringSeriesShape } from '@/services/recurringCallService';
import { logger } from '@/utils/logger';
import { inWorkspace } from '../base';

type RecurringInstanceSeed = Awaited<ReturnType<typeof repositories.recurringCallParticipants.findInstanceSeed>>;

/**
 * Materializes one recurring-series occurrence as the series organizer, in the series'
 * workspace. Background schedulers (callValidationWorker setInterval,
 * scheduledCallNotificationService Bull handler) open no HTTP tenant scope, so the call insert
 * AND the sibling callParticipant createMany (which carries no explicit workspaceId) are
 * stamped from this scope instead of leaking NULL. Returns the new callId.
 */
export function createRecurringInstanceInWorkspace(
  tx: DbTx,
  input: {
    recurringSeries: RecurringSeriesShape;
    workspaceId: string;
    callId: string;
    externalId: string;
    roomLink: string;
    startsAt: Date;
    endsAt: Date;
    notifyParticipants: boolean;
    scheduleJobs: boolean;
    callUpdatesChannel?: string | null;
    seed: RecurringInstanceSeed;
  },
): Promise<string> {
  const {
    recurringSeries,
    workspaceId,
    callId,
    externalId,
    roomLink,
    startsAt,
    endsAt,
    notifyParticipants,
    scheduleJobs,
    callUpdatesChannel,
  } = input;
  const { targetUserIds, participantInviters, participantRingNotifications, externalInvitees } = input.seed;
  return inWorkspace(
    ['Call', 'CallParticipant'],
    'recurring instance: background scheduler has no tenant scope, the call is created as the series organizer in its workspace',
    { userId: recurringSeries.organizerId, workspaceId },
    async () => {
      // Lazy: scheduledCallNotificationService imports recurringCallService, which imports this file.
      const { scheduledCallNotificationService } = await import('@/services/scheduledCallNotificationService');
      const { participantUserIds } = await repositories.calls.createCallWithParticipants({
        callId,
        externalId,
        title: recurringSeries.title,
        createdByUserId: recurringSeries.organizerId,
        workspaceId: workspaceId ?? undefined,
        channelId: recurringSeries.channelId,
        callType: CallType.AUDIO,
        callOrigin: CallOrigin.CHANNEL,
        roomLink,
        timezone: recurringSeries.timezone,
        isRecurring: true,
        recurringSeriesId: recurringSeries.id,
        startsAt,
        endsAt,
        targetUserIds,
        participantInviters,
        participantRingNotifications,
        ...(externalInvitees.length > 0 && { externalInvitees }),
        callUpdatesChannel: callUpdatesChannel ?? null,
        ...(recurringSeries.summaryTemplateId && { summaryTemplateId: recurringSeries.summaryTemplateId }),
      }, tx);

      queueCallVespaFeed(callId, { source: CallVespaFeedSource.RecurringCallServiceCreateInstance });
      // Every materialized instance — first creation, buffer replenishment,
      // regeneration, the auto-end chain — passes through here, so this one
      // hook puts the whole series on the organizer's calendar.
      queueCallCalendarPush(
        { id: callId, externalId, workspaceId, createdByUserId: recurringSeries.organizerId },
        'recurringCallService.createInstance',
      );

      // Send immediate CALL_SCHEDULED notifications + activities for the first instance only
      if (notifyParticipants) {
        try {
          await scheduledCallNotificationService.sendScheduledCallNotifications({
            callId,
            callExternalId: externalId,
            // The title is sealed: notifications use a generic name.
            title: 'Scheduled Call',
            startsAt,
            endsAt,
            channelId: recurringSeries.channelId,
            organizerUserId: recurringSeries.organizerId,
            participantUserIds,
          });
        } catch (err) {
          logger.error(`Failed to send scheduled notifications for recurring instance ${externalId}:`, err);
        }
      }

      // Schedule 10-min reminder and auto-end Bull jobs (only if requested)
      if (scheduleJobs) {
        try {
          await scheduledCallNotificationService.scheduleCallReminder(
            callId,
            externalId,
            // The title is sealed: the reminder job and its notification carry a generic name.
            'Scheduled Call',
            startsAt,
            participantUserIds,
          );
          await scheduledCallNotificationService.scheduleCallAutoEnd(callId, externalId, endsAt);
        } catch (err) {
          logger.error(`Failed to schedule jobs for recurring instance ${externalId}:`, err);
        }
      }

      logger.info(
        `Created recurring instance ${externalId} for series ${recurringSeries.id} at ${startsAt.toISOString()}`,
      );
      return callId;
    },
  );
}
