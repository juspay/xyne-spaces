import type Bull from 'bull';
import { logger } from '@/utils/logger';
import { proactiveEpisodeQueue, type ProactiveEpisodeJob } from '@/queues/proactiveEpisodeQueue';
import {
  onDeadline,
  onDraft,
  onDraftTimeout,
  onMessage,
  onRecheck,
} from '@/services/proactivity/pipeline';
import { asService } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { db } from '@/database/client';

const CONCURRENCY = 5;

/**
 * Runs agent proactivity's jobs: new messages, returned drafts, and the delayed "look
 * again now" ones, where the pipeline reloads state, so a job that fires late or twice
 * changes nothing.
 * Idle unless a channel has proactivity on: nothing enqueues otherwise.
 */
class ProactiveEpisodeWorker {
  private started = false;

  async start(): Promise<void> {
    if (this.started) return;
    await proactiveEpisodeQueue.initialize();
    proactiveEpisodeQueue
      .getQueue()
      .process(CONCURRENCY, (job: Bull.Job<ProactiveEpisodeJob>) =>
        this.process(job.data, job.attemptsMade + 1 >= (job.opts.attempts ?? 1))
      );
    proactiveEpisodeQueue.getQueue().on('failed', (job, error) =>
      logger.error(`[PROACTIVE-EPISODE-WORKER] ${job.data.type} job failed`, {
        job: job.data,
        error,
      })
    );
    this.started = true;
    logger.info(`[PROACTIVE-EPISODE-WORKER] Started (concurrency=${CONCURRENCY})`);
  }

  /** Runs the job in its own workspace: from the message, the channel or the episode. */
  private async process(job: ProactiveEpisodeJob, lastTry: boolean): Promise<void> {
    const workspaceId = await (job.type === 'message'
      ? resolveWorkspaceIdFromModel(db, 'message', { messageId: job.messageId })
      : job.type === 'deadline'
        ? resolveWorkspaceIdFromModel(db, 'channel', { id: job.channelId })
        : resolveWorkspaceIdFromModel(db, 'agentProactivityDecision', { id: job.episodeId })
    ).catch(() => null);
    if (!workspaceId) {
      logger.warn(`[PROACTIVE-EPISODE-WORKER] ${job.type} job's message, channel or episode is gone, skipping`);
      return;
    }
    await asService(
      ['Message', 'Channel', 'AgentProactivityDecision'],
      'proactive episode worker: run one episode step, in its workspace',
      'proactive-episode-worker',
      workspaceId,
      async () => await this.processInScope(job, lastTry),
    );
  }

  private processInScope(job: ProactiveEpisodeJob, lastTry: boolean): Promise<void> {
    switch (job.type) {
      case 'message':
        return onMessage(job.messageId);
      case 'draft':
        return onDraft(job.episodeId, job.agentSlug, job.result, job.context);
      case 'deadline':
        return onDeadline(job, lastTry);
      case 'recheck':
        return onRecheck(job.episodeId, job.agentSlug, job.content, job.context);
      case 'draftTimeout':
        return onDraftTimeout(job.episodeId, job.agentSlug, job.attempt);
    }
  }

  async shutdown(): Promise<void> {
    await proactiveEpisodeQueue.close();
    this.started = false;
  }
}

export const proactiveEpisodeWorker = new ProactiveEpisodeWorker();
