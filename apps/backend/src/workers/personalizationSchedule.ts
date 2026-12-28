import Bull from 'bull';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import { syncPersonalizationOfUserInWorkspace } from '@/bypassAcl/queueServices';

export const schedulerRedisConfig = (): Bull.QueueOptions['redis'] => ({
    ...redisService.getRedisConfig(),
    lazyConnect: false,
});

/** One user's sync, for that user. */
const PERSONALIZATION_SYNC_USER_QUEUE_NAME = 'personalization-sync-user';
const SYNC_USER_JOB = 'sync-user';

export type PersonalizationSyncUserJobData = { userId: string; workspaceId: string };

const userQueueOf = (redis: Bull.QueueOptions['redis']): Bull.Queue<PersonalizationSyncUserJobData> =>
    new Bull<PersonalizationSyncUserJobData>(PERSONALIZATION_SYNC_USER_QUEUE_NAME, {
        redis,
        defaultJobOptions: {
            attempts: 3,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: true,
            removeOnFail: 100,
        },
    });

/** The per-user syncs: run by the worker, each in the user's workspace. */
export const startPersonalizationSyncUserWorker = (redis: Bull.QueueOptions['redis']): Bull.Queue => {
    const userQueue = userQueueOf(redis);
    void userQueue.process(SYNC_USER_JOB, async (job) => {
        const { userId, workspaceId } = job.data;
        await syncPersonalizationOfUserInWorkspace(userId, workspaceId);
    });
    userQueue.on('failed', (job, error) => logger.error(`[BULL_WORKER] Personalization sync ${job.id} failed:`, error));
    logger.info('[WORKER_SCHEDULER] Personalization per-user sync worker started');
    return userQueue;
};
