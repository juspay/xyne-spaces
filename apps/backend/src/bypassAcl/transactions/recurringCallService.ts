import { transaction } from '../base';
import { RecurringCallService } from '@/services/recurringCallService';
import { repositories } from '@/database/repositories';
import { scheduledCallNotificationService } from '@/services/scheduledCallNotificationService';
import { addHHMMDuration } from '@/utils/dateUtils';
import { logger } from '@/utils/logger';
import { RecurringCallSeriesStatus } from '@xyne/shared';
import { countFutureScheduledInstances, findLastScheduledInstance, findExistingInstanceAt, findNextScheduledInstance, findCallParticipantUserIds } from '@/bypassAcl/transactions/scheduledCallRepository';
import type { Db } from '@/database/db';

export function replenishInstanceBufferTx(db: Db, seriesId: string, self: RecurringCallService) {
  return transaction(['Call', 'CallParticipant', 'Channel', 'RecurringCallParticipant', 'RecurringCallSeries'], 'replenishInstanceBuffer: series read, future-instance counts and new buffered instances must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const series = await repositories.recurringCallSeries.findById(seriesId, tx);

    if (!series) {
      logger.warn(`Cannot replenish buffer: Series ${seriesId} not found`);
      return;
    }

    if (series.status !== RecurringCallSeriesStatus.ACTIVE) {
      logger.info(`Series ${seriesId} is ${series.status}, skipping buffer replenishment`);
      return;
    }

    // Count current SCHEDULED instances that are in the future (startsAt >= now).
    // Only future instances count toward the buffer — past scheduled instances
    // shouldn't affect replenishment. This must match the targetCount calculation
    // which also counts from now onwards.
    const scheduledCount = await countFutureScheduledInstances({
      seriesId,
      fromDate: new Date(),
      tx,
    });

    // Calculate target count (60 days worth from now)
    const targetCount = self.calculateTargetInstanceCount(series);

    if (scheduledCount >= targetCount) {
      logger.info(`Buffer is full for series ${seriesId}: ${scheduledCount}/${targetCount} instances`);
      return;
    }

    // Find the last scheduled instance to determine where to start creating new ones
    const lastScheduledInstance = await findLastScheduledInstance({
      seriesId,
      tx,
    });

    // Walk forward from the last scheduled instance using getNextOccurrence.
    // getOccurrencesInRange is capped at now+60 days internally, so it cannot
    // find occurrences that lie just beyond the current buffer edge. Using
    // getNextOccurrence (which has no such cap) avoids this problem.
    const neededCount = targetCount - scheduledCount;
    let lastDate = lastScheduledInstance?.startsAt ?? new Date();
    let createdCount = 0;

    while (createdCount < neededCount) {
      const nextOccurrence = self.getNextOccurrence(series, lastDate);
      if (!nextOccurrence) break; // No more occurrences in the series

      // Idempotency: skip only if a SCHEDULED instance already exists at this exact time.
      // CANCELLED instances should NOT block replenishment — a cancelled instance at the
      // same date/slot means we still need to create a replacement.
      const existing = await findExistingInstanceAt({
        seriesId,
        startsAt: nextOccurrence,
        tx,
      });

      if (!existing) {
        const endsAt = addHHMMDuration(nextOccurrence, series.startTime, series.endTime);
        // Don't schedule jobs during replenishment - jobs are created on instance end
        await self.createInstance(series, nextOccurrence, endsAt, false, tx, false, series.callUpdatesChannel);
        createdCount++;
      }

      lastDate = nextOccurrence;
    }

    logger.info(`Replenished buffer for series ${seriesId}: created ${createdCount} instances (${scheduledCount} → ${scheduledCount + createdCount})`);
  });
}
export function scheduleJobsForNextInstanceTx(db: Db, seriesId: string, currentInstanceEndsAt: Date) {
  return transaction(['Call', 'CallParticipant', 'RecurringCallSeries'], 'scheduleJobsForNextInstance: series, next-instance and participant reads for job scheduling must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const series = await repositories.recurringCallSeries.findById(seriesId, tx);

    if (!series) {
      logger.warn(`Cannot schedule next jobs: Series ${seriesId} not found`);
      return;
    }

    if (series.status !== RecurringCallSeriesStatus.ACTIVE) {
      logger.info(`Series ${seriesId} is ${series.status}, skipping job scheduling`);
      return;
    }

    // Find the next SCHEDULED instance after the current one
    const nextInstance = await findNextScheduledInstance({
      seriesId,
      afterDate: currentInstanceEndsAt,
      tx,
    });

    if (!nextInstance) {
      logger.info(`No next instance found after ${currentInstanceEndsAt.toISOString()} for series ${seriesId}`);
      return;
    }

    // Get participant IDs for this instance
    const participantUserIds = await findCallParticipantUserIds({
      callId: nextInstance.id,
      tx,
    });

    // Schedule the reminder and auto-end jobs
    try {
      await scheduledCallNotificationService.scheduleCallReminder(
        nextInstance.id,
        nextInstance.externalId,
        // Bull job data carries no sealed text (Call.title is sealed): the job re-reads the call
        // by id, and its title field is only logged ('Scheduled Call' stands in).
        '',
        nextInstance.startsAt!,
        participantUserIds,
      );
      await scheduledCallNotificationService.scheduleCallAutoEnd(
        nextInstance.id,
        nextInstance.externalId,
        nextInstance.endsAt!,
      );

      logger.info(
        `Scheduled Bull jobs for next recurring instance ${nextInstance.externalId} at ${nextInstance.startsAt!.toISOString()}`,
      );
    } catch (err) {
      logger.error(`Failed to schedule jobs for next instance ${nextInstance.externalId}:`, err);
    }
  });
}
export function deleteSeriesTx(db: Db, seriesId: string) {
  return transaction(['Call', 'RecurringCallSeries'], 'deleteSeries: scheduled-instance cancellation and series status update must commit atomically; tx is not ACL-wrapped', db, async (tx) =>
    repositories.scheduledCalls.deleteSeries({ seriesId, tx }),
  );
}
