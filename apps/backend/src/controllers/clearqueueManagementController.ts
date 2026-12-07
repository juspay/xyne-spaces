import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { logger } from '@/utils/logger';
import { stageEtaDeadlineQueue } from '@/queues/stageEtaDeadlineQueue';
import { etaDeadlineQueue } from '@/queues/etaDeadlineQueue';

const QUEUE_MAP: Record<string, any> = {
  'stage-eta-deadline': stageEtaDeadlineQueue,
  'eta-deadline': etaDeadlineQueue,
};

interface RepeatableJob {
  name: string;
  key: string;
  cron: string;
  next: number;
}

/** CLEAR-QUEUE admins only (was `authorize('CLEAR-QUEUE', AccessType.ADMIN)` on each route). */
const clearQueueAdmin = { clearQueueAdmin: resourceAccess('CLEAR-QUEUE', AccessType.ADMIN) };

export class ClearqueueManagementController {
  static getQueueStats = controller(api.queues.stats, { checks: clearQueueAdmin }, async (input) => {
    try {
      const { queueName } = input.params;
      const queueInstance = QUEUE_MAP[queueName];

      if (!queueInstance) {
        throw new ContractError(404, {
          success: false,
          error: `Unknown queue: ${queueName}. Available: ${Object.keys(QUEUE_MAP).join(', ')}`
        });
      }

      if (!queueInstance.isReady) {
        await queueInstance.initialize();
      }

      const queue = queueInstance.getQueue();

      const [waiting, active, delayed, completed, failed, repeatableJobs] = await Promise.all([
        queue.getWaitingCount(),
        queue.getActiveCount(),
        queue.getDelayedCount(),
        queue.getCompletedCount(),
        queue.getFailedCount(),
        queue.getRepeatableJobs(),
      ]);

      return {
        success: true as const,
        queue: queueName,
        counts: {
          waiting,
          active,
          delayed,
          completed,
          failed,
          total: waiting + active + delayed + completed + failed,
        },
        repeatableJobs: repeatableJobs.map((j: RepeatableJob) => ({
          name: j.name,
          key: j.key,
          cron: j.cron,
          next: new Date(j.next).toISOString(),
        })),
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[QUEUE-MGMT] Error getting queue stats:', error);
      throw new ContractError(500, { success: false, error: String(error) });
    }
  });

  static clearQueue = controller(api.queues.clear, { checks: clearQueueAdmin }, async (input) => {
    try {
      const { queueName } = input.params;
      const { repeatableOnly = false } = input.body;
      const queueInstance = QUEUE_MAP[queueName];

      if (!queueInstance) {
        throw new ContractError(404, {
          success: false,
          error: `Unknown queue: ${queueName}. Available: ${Object.keys(QUEUE_MAP).join(', ')}`
        });
      }

      if (!queueInstance.isReady) {
        await queueInstance.initialize();
      }

      const queue = queueInstance.getQueue();
      const results: Record<string, number | string[]> = {};

      // Remove repeatable jobs
      const repeatableJobs = await queue.getRepeatableJobs();
      for (const job of repeatableJobs) {
        await queue.removeRepeatableByKey(job.key);
      }
      results.repeatableJobsRemoved = repeatableJobs.length;
      results.removedJobKeys = repeatableJobs.map((j: RepeatableJob) => j.key);

      if (!repeatableOnly) {
        // Clean all job states
        const [completed, waiting, active, delayed, failed] = await Promise.all([
          queue.clean(0, 'completed'),
          queue.clean(0, 'wait'),
          queue.clean(0, 'active'),
          queue.clean(0, 'delayed'),
          queue.clean(0, 'failed'),
        ]);

        results.completedRemoved = completed.length;
        results.waitingRemoved = waiting.length;
        results.activeRemoved = active.length;
        results.delayedRemoved = delayed.length;
        results.failedRemoved = failed.length;
      }

      return {
        success: true as const,
        queue: queueName,
        results,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[QUEUE-MGMT] Error clearing queue:', error);
      throw new ContractError(500, { success: false, error: String(error) });
    }
  });

  static getAllStats = controller(api.queues.allStats, { checks: clearQueueAdmin }, async () => {
    try {
      const results: Record<string, any> = {};

      for (const [name, queueInstance] of Object.entries(QUEUE_MAP)) {
        try {
          if (!queueInstance.isReady) {
            await queueInstance.initialize();
          }
          const queue = queueInstance.getQueue();

          const [waiting, active, delayed, repeatableJobs] = await Promise.all([
            queue.getWaitingCount(),
            queue.getActiveCount(),
            queue.getDelayedCount(),
            queue.getRepeatableJobs(),
          ]);

          results[name] = {
            waiting,
            active,
            delayed,
            repeatableJobsCount: repeatableJobs.length,
            repeatableJobs: repeatableJobs.map((j: RepeatableJob) => ({
              name: j.name,
              cron: j.cron,
              next: new Date(j.next).toISOString(),
            })),
          };
        } catch (err) {
          results[name] = { error: String(err) };
        }
      }

      return { success: true as const, queues: results };
    } catch (error) {
      logger.error('[QUEUE-MGMT] Error getting all stats:', error);
      throw new ContractError(500, { success: false, error: String(error) });
    }
  });
}
