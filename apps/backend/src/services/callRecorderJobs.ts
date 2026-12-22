import { randomUUID } from 'crypto';
import { Queue, type JobState, type RedisOptions } from 'bullmq';
import Redis from 'ioredis';
import { AccessToken } from 'livekit-server-sdk';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

export const RECORDER_QUEUE = 'call-recorder';
export const RECORDER_STOP_CHANNEL = 'recorder:stop';
export const recorderStopKey = (recorderId: string): string => `recorder:stop:${recorderId}`;
export const RECORDER_JOB_TOKEN_TTL_SECONDS = 600;
const STOP_KEPT_SECONDS = 24 * 60 * 60;
const FAILED_KEPT_SECONDS = 7 * 24 * 60 * 60;
const RECORDER_ID_PREFIX = 'RC_';

export const isRecorderId = (egressId: string | null | undefined): egressId is string =>
  typeof egressId === 'string' && egressId.startsWith(RECORDER_ID_PREFIX);

export const newRecorderId = (): string => `${RECORDER_ID_PREFIX}${randomUUID().replace(/-/g, '')}`;

export interface RecorderJob {
  room: string;
  recorderId: string;
  filenamePrefix: string;
  playlistPath: string;
  layout?: 'speaker-dark' | 'grid-dark';
  trackFiles: 'none';
}

export function recorderRedisOptions(): RedisOptions {
  const { host, port, password, tls } = config.callRecording.redis ?? config.redis;
  return {
    host,
    port,
    ...(password && { password }),
    ...(tls && { tls: { rejectUnauthorized: false } }),
  };
}

class CallRecorderJobs {
  private queue: Queue | null = null;
  private redis: Redis | null = null;

  private ensureQueue(): Queue {
    if (this.queue) return this.queue;
    this.queue = new Queue(RECORDER_QUEUE, {
      connection: recorderRedisOptions(),
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: { age: FAILED_KEPT_SECONDS },
      },
    });
    this.queue.on('error', (error) => logger.error('[CallRecorder] queue error:', error));
    return this.queue;
  }

  private ensureRedis(): Redis {
    if (this.redis) return this.redis;
    this.redis = new Redis({ ...recorderRedisOptions(), maxRetriesPerRequest: 3 });
    this.redis.on('error', (error) => logger.error('[CallRecorder] redis error:', error));
    return this.redis;
  }

  async start(job: RecorderJob): Promise<void> {
    const at = new AccessToken(config.livekit.recorderKeyPair.apiKey, config.livekit.recorderKeyPair.apiSecret, {
      identity: job.recorderId,
      // The recorder records what is signed here, not the `job` beside it: Redis access alone can't change a job.
      metadata: JSON.stringify(job),
      ttl: RECORDER_JOB_TOKEN_TTL_SECONDS,
    });
    at.addGrant({ room: job.room, roomRecord: true });
    const token = await at.toJwt();
    await this.ensureQueue().add('record', { job, token }, { jobId: job.recorderId });
  }

  async stop(recorderId: string): Promise<void> {
    const redis = this.ensureRedis();
    await redis.set(recorderStopKey(recorderId), '1', 'EX', STOP_KEPT_SECONDS);
    await redis.publish(RECORDER_STOP_CHANNEL, recorderId);
  }

  async state(recorderId: string): Promise<JobState | 'unknown'> {
    return this.ensureQueue().getJobState(recorderId);
  }

  async removeUnstarted(recorderId: string): Promise<boolean> {
    return (await this.ensureQueue().remove(recorderId)) === 1;
  }

  async close(): Promise<void> {
    await this.queue?.close();
    this.queue = null;
    this.redis?.disconnect();
    this.redis = null;
  }
}

export const callRecorderJobs = new CallRecorderJobs();
