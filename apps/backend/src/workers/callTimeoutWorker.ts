import Bull from 'bull';
import { processCallTimeoutJobInWorkspace } from '@/bypassAcl/workerServices';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { redisTlsOptions } from '@/services/redisTls';

const CALL_TIMEOUT_QUEUE_NAME = 'call-timeout-queue';

export class CallTimeoutWorker {
  private queue: Bull.Queue;
  private logger = logger.child({ module: 'CallTimeoutWorker' });

  constructor() {
    const redisConfig = {
      host: config.redis.host,
      port: config.redis.port,
      ...(config.redis.password && { password: config.redis.password }),
      ...(config.redis.tls && {
        tls: {
          ...redisTlsOptions(),
        }
      })
    };

    this.queue = new Bull(CALL_TIMEOUT_QUEUE_NAME, {
      redis: redisConfig,
      defaultJobOptions: {
        removeOnComplete: true,
        removeOnFail: 1000,
      }
    });
  }

  // Producer Methods
  async addJob(participantId: string, data: { callId: string; participantId: string; invitedByUserId: string; invitedAt: number }) {
    // 32 seconds timeout
    const delay = 32 * 1000;
    const jobId = `call_timeout_${participantId}`;
    
    await this.queue.add(data, {
      delay,
      jobId, // Unique ID to allow removal
      removeOnComplete: true,
      removeOnFail: 1000
    });
    this.logger.info(`Added call timeout job for participant ${participantId} with delay ${delay}ms`);
  }

  async removeJob(participantId: string) {
    const jobId = `call_timeout_${participantId}`;
    try {
      const job = await this.queue.getJob(jobId);
      
      if (job) {
        // If job is waiting or delayed, remove it
        await job.remove();
        this.logger.info(`Removed call timeout job for participant ${participantId}`);
      }
    } catch (error) {
       this.logger.error(`Failed to remove job ${jobId}: ${error}`);
    }
  }

  // Consumer Method (to be called in worker process)
  async startWorker() {
    this.logger.info('Starting Call Timeout Worker...');
    
    this.queue.process(async (job) => {
      // Runs in the call's own workspace. A call that is gone is skipped.
      const workspaceId = await resolveWorkspaceIdFromModel(db, 'call', { id: job.data.callId }).catch(() => null);
      if (!workspaceId) {
        this.logger.warn(`Call ${job.data.callId} not found, skipping timeout processing`);
        return;
      }
      await processCallTimeoutJobInWorkspace(workspaceId, job.data, job.timestamp, job.id);
    });

    this.queue.on('completed', (job) => {
      this.logger.info(`Call timeout job ${job.id} completed`);
    });

    this.queue.on('failed', (job, err) => {
      this.logger.error(`Call timeout job ${job.id} failed: ${err.message}`);
    });
    
    this.logger.info('Call Timeout Worker started');
  }

  async shutdown() {
    await this.queue.close();
    this.logger.info('Call Timeout Worker shutdown');
  }
}

export const callTimeoutWorker = new CallTimeoutWorker();
