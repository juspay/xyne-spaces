import Bull from 'bull';
import { asService } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { InvitationResponse, NotificationType } from '@xyne/shared';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { notificationService } from '@/services/notificationService';
import { config } from '@/config/env';

const CALL_TIMEOUT_QUEUE_NAME = 'call-timeout-queue';
const MAX_TIMEOUT_JOB_AGE_MS = 10 * 60 * 1000;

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
          rejectUnauthorized: false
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
      await asService(
        ['CallParticipant', 'Call', 'User', 'Notification'],
        'call timeout worker: mark one unanswered invite missed and notify, in the call\'s workspace',
        'call-timeout-worker',
        workspaceId,
        async () => await this.processJob(job),
      );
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

  private async processJob(job: Bull.Job) {
    const { callId, participantId } = job.data;
    this.logger.info(`Processing timeout for participant ${participantId} in call ${callId}`);

    if (typeof job.timestamp !== 'number' || Date.now() - job.timestamp > MAX_TIMEOUT_JOB_AGE_MS) {
        this.logger.warn(`Call timeout job for participant ${participantId} is stale or malformed, skipping`);
        return;
    }

    try {
        // 1. Fetch Participant
        const participant = await db.callParticipant.findFirst({
            where: { id: participantId, callId },
        });

        if (!participant) {
            this.logger.warn(`Participant ${participantId} not found in call ${callId}, skipping timeout processing`);
            return;
        }
        const invitedByUserId = participant.invitedBy;

        if (participant.isExternal) {
            this.logger.info(`Participant ${participantId} is external, skipping timeout notification`);
            return;
        }

        // 2. Check status - only timeout if still INVITED
        if (participant.response === InvitationResponse.INVITED) {
            this.logger.info(`Participant ${participantId} timed out (still INVITED). Updating to MISSED.`);
            
            // 3. Update to MISSED
            await db.callParticipant.update({
                where: { id: participantId },
                data: {
                    response: InvitationResponse.MISSED,
                    respondedAt: new Date(),
                }
            });

            // Fetch Call and User for notifications
            const call = await db.call.findUnique({ where: { id: participant.callId } });
            const user = await db.user.findUnique({ where: { id: participant.userId } });
            
            if (!call) return; // Should not happen

            // 4. Send "User Unavailable" to Caller
            const recipientName = user?.name || 'User';
            await notificationService.createNotification(invitedByUserId, {
                title: 'Call Missed',
                message: `${recipientName} is unavailable.`,
                type: NotificationType.MISSED_CALL,
                relatedEntityType: 'call',
                relatedEntityId: call.externalId,
                metadata: {
                    callId: call.externalId,
                    channelId: call.channelId,
                    callerId: invitedByUserId,
                    callerName: recipientName,
                    callType: call.callType,
                    reason: 'unavailable'
                }
            });

            // 5. Send "Missed Call" to Recipient
            const caller = await db.user.findUnique({ where: { id: invitedByUserId } });
            const callerName = caller?.name || 'Someone';
            
            await notificationService.createNotification(participant.userId, {
                title: 'Missed Call',
                message: `You missed a call from ${callerName}`,
                type: NotificationType.MISSED_CALL,
                relatedEntityType: 'call',
                relatedEntityId: call.externalId,
                metadata: {
                   callId: call.externalId,
                   channelId: call.channelId,
                   callerId: invitedByUserId,
                   callerName: callerName,
                   callType: call.callType,
                   reason: 'timeout'
                }
            });


            
            this.logger.info(`Timeout processed for ${participantId}: Updated to MISSED, notified caller.`);
        } else {
            this.logger.info(`Participant ${participantId} status is ${participant.response}, skipping timeout.`);
        }

    } catch (error) {
        this.logger.error(`Error processing call timeout job ${job.id}:`, error);
        throw error;
    }
  }
}

export const callTimeoutWorker = new CallTimeoutWorker();
