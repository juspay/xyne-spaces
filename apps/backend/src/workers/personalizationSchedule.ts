import Bull from 'bull';
import { personalizationSyncWorker } from './personalizationSyncWorker';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import { addJobInWorkspace, findWorkspacesOfUsers } from '@/bypassAcl/jobFanOutServices';
import { syncPersonalizationOfUserInWorkspace } from '@/bypassAcl/queueServices';

export const schedulerRedisConfig = (): Bull.QueueOptions['redis'] => ({
    ...redisService.getRedisConfig(),
    lazyConnect: false,
});

/** The hourly sweep (repeatable, every workspace): it only queues one sync per user with pending signals. */
const PERSONALIZATION_SYNC_QUEUE_NAME = 'personalization-sync';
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

/** Queues one sync per user with pending signals, each from the user's workspace. Reads Redis and user rows only. */
async function queueUserSyncs(userQueue: Bull.Queue<PersonalizationSyncUserJobData>): Promise<number> {
    const userIds = await personalizationSyncWorker.pendingUserIds();
    if (userIds.length === 0) return 0;
    const workspaces = await findWorkspacesOfUsers(userIds);
    const hour = Math.floor(Date.now() / 3_600_000);
    let queued = 0;
    for (const userId of userIds) {
        const workspaceId = workspaces.get(userId);
        if (!workspaceId) {
            await personalizationSyncWorker.dropPendingSignals(userId);
            continue;
        }
        try {
            // One sync per user per hour, however many sweeps fire in it.
            await addJobInWorkspace(userQueue, 'personalization-sync', workspaceId, 'personalization sync', {
                name: SYNC_USER_JOB,
                data: { userId, workspaceId },
                opts: { jobId: `personalization-sync-${userId}-${hour}` },
            });
            queued++;
        } catch (error) {
            logger.error(`[WORKER_SCHEDULER] Failed to queue personalization sync for user ${userId}:`, error);
        }
    }
    return queued;
}

/** The hourly sweep: run by the API. */
export const startPersonalizationSyncQueue = async (redis: Bull.QueueOptions['redis']): Promise<Bull.Queue> => {
    const queue = new Bull(PERSONALIZATION_SYNC_QUEUE_NAME, { redis });
    const userQueue = userQueueOf(redis);

    queue.process(async (job) => {
        const queued = await queueUserSyncs(userQueue);
        logger.info(`[WORKER_SCHEDULER] Personalization sweep ${job.id} queued ${queued} user syncs`);
    });

    await queue.add(
        {},
        {
            repeat: { cron: '0 * * * *' },
            jobId: 'personalization-sync-repeatable',
            attempts: 3,
            backoff: {
                type: 'exponential',
                delay: 5000,
            },
            removeOnComplete: true,
        }
    );

    logger.info('[WORKER_SCHEDULER] Personalization sync scheduled via Bull (hourly)');
    return queue;
};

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

/**
 * Queues whose worker was removed. Bull keeps a repeatable job's repeat key
 * and next delayed job in Redis until something deletes them, so drop the
 * whole queue once on startup. Safe to repeat: obliterating an empty queue
 * is a no-op. Remove an entry once every environment has run it.
 */
export const removeRetiredQueues = async (redis: Bull.QueueOptions['redis']): Promise<void> => {
    const retiredQueueNames = ['product-insights-recluster'];
    for (const name of retiredQueueNames) {
        const queue = new Bull(name, { redis });
        try {
            await queue.obliterate({ force: true });
            logger.info(`[WORKER_SCHEDULER] Removed retired queue ${name}`);
        } catch (error) {
            logger.error(`[WORKER_SCHEDULER] Failed to remove retired queue ${name}:`, error);
        } finally {
            await queue.close();
        }
    }
};
