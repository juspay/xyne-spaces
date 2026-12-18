/**
 * Gmail poller (GOOGLE_PUBSUB_DELIVERY_MODE=poll). Reads each mailbox's history from its
 * lastSyncCursor on a fixed interval, so a stack needs neither Pub/Sub nor an inbound endpoint.
 *
 * A repeating tick adds one job per active mailbox. The job id is the source id, so a mailbox
 * still being polled is not queued again; runExclusiveMailboxSync also keeps it apart from a
 * reconnect catch-up. Several replicas can run this.
 */

import Bull from 'bull';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import '@/integrations';
import { adapterRegistry } from '@/integrations/core/adapterRegistry';
import {
  isFailedPoll,
  isPollableSource,
  pollBackoffMs,
  POLL_CATCH_UP_OPTIONS,
  type PollDeps,
} from '@/integrations/adapters/google/mailboxPoll';
import {
  catchUpEmailSource,
  findActiveGmailSourcesInEveryWorkspace,
  pollGmailMailboxInWorkspace,
} from '@/bypassAcl/emailFetchServices';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { GmailWatchProvider } from '@/pubsub/providers/GmailWatchProvider';
import { MAILBOX_RUN_TIMEOUT_MS, runExclusiveMailboxSync } from '@/services/gmailMailboxLock';
import { GoogleService, getHttpStatus } from '@/services/googleService';
import { redisService } from '@/services/redisService';
import { seedSyncCursor } from '@/services/syncCursorRecovery';

const TAG = '[GmailPollWorker]';
const QUEUE_NAME = 'gmail-poll';
const TICK_JOB = 'tick';
const MAILBOX_JOB = 'mailbox';
const FAILURE_TTL_SECONDS = 60 * 60;

type MailboxJobData = { sourceId: string; workspaceId?: string };
type FailureState = { failures: number; nextAt: number };

const repo = new ExternalSourceRepository();
const gmailProvider = new GmailWatchProvider();

const failureKey = (sourceId: string): string => `gmail-poll:failures:${sourceId}`;

class GmailPollWorker {
  private queue: Bull.Queue | null = null;
  private stopping = false;

  async start(): Promise<void> {
    if (this.queue) return;
    const { pollIntervalMs, pollConcurrency } = config.google;

    const queue = new Bull(QUEUE_NAME, {
      redis: { ...redisService.getRedisConfig(), lazyConnect: false },
      // Never retried or kept: the next tick queues the mailbox again, which needs its id free.
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
    });
    this.queue = queue;
    this.stopping = false;

    queue.on('error', error => logger.error(`${TAG} queue error`, { error: error.message }));
    queue.on('failed', (job, error) =>
      logger.error(`${TAG} job failed`, { jobName: job.name, jobId: job.id, error: error.message }),
    );
    void queue.process(TICK_JOB, 1, () => this.enqueueMailboxes(queue));
    void queue.process(MAILBOX_JOB, pollConcurrency, job => this.poll(job.data as MailboxJobData));

    // Re-registered so a changed interval takes effect.
    for (const job of await queue.getRepeatableJobs()) {
      if (job.name === TICK_JOB) await queue.removeRepeatableByKey(job.key);
    }
    await queue.add(TICK_JOB, {}, { repeat: { every: pollIntervalMs }, jobId: 'gmail-poll-tick' });

    logger.info(`${TAG} started`, { intervalMs: pollIntervalMs, concurrency: pollConcurrency });
  }

  private async enqueueMailboxes(queue: Bull.Queue): Promise<void> {
    if (this.stopping) return;
    const sources = await findActiveGmailSourcesInEveryWorkspace();
    for (const source of sources) {
      if (!isPollableSource(source)) continue;
      await queue.add(
        MAILBOX_JOB,
        { sourceId: source.id, workspaceId: source.workspaceId } satisfies MailboxJobData,
        { jobId: `mailbox-${source.id}`, timeout: MAILBOX_RUN_TIMEOUT_MS },
      );
    }
  }

  private async poll({ sourceId, workspaceId }: MailboxJobData): Promise<void> {
    if (this.stopping) return;
    // Jobs queued before workspaceId was added carry none; the next tick re-queues them with it.
    if (!workspaceId) return;
    const previous = await this.readFailures(sourceId);
    if (previous && Date.now() < previous.nextAt) return;

    const run = await runExclusiveMailboxSync(sourceId, shouldContinue =>
      pollGmailMailboxInWorkspace(workspaceId, sourceId, this.deps(() => !this.stopping && shouldContinue())),
    );
    if (!run.acquired) {
      logger.debug(`${TAG} mailbox is already being synced`, { sourceId });
      return;
    }

    const outcome = run.value;
    if (isFailedPoll(outcome)) {
      const failures = (previous?.failures ?? 0) + 1;
      const waitMs = pollBackoffMs(failures, config.google.pollIntervalMs);
      logger.warn(`${TAG} poll failed`, {
        sourceId,
        failures,
        nextPollInMs: waitMs,
        error: outcome.status === 'failed' ? outcome.error : 'some messages were not ingested',
        ...(outcome.status === 'synced' && { failedMessages: outcome.result.errors.length }),
      });
      await this.writeFailures(sourceId, { failures, nextAt: Date.now() + waitMs });
      return;
    }

    if (previous) await this.clearFailures(sourceId);
    if (outcome.status === 'disconnected') {
      logger.error(`${TAG} Gmail rejected the credentials, source disconnected`, { sourceId, error: outcome.error });
    } else if (outcome.status === 'synced' && (outcome.result.processed > 0 || outcome.result.deferred > 0)) {
      const { processed, newTickets, skipped, deferred } = outcome.result;
      logger.info(`${TAG} polled`, { sourceId, processed, newTickets, skipped, deferred });
    }
  }

  private deps(shouldContinue: () => boolean): PollDeps {
    return {
      loadSource: id => repo.findById(id),
      currentHistoryId: source =>
        GoogleService.fromEncryptedCredentials(source.credentials, source.id).fetchCurrentHistoryId(),
      catchUp: (source, cursor) =>
        catchUpEmailSource(source.workspaceId, source, adapterRegistry.getAdapter(source.sourceType), cursor, {
          ...POLL_CATCH_UP_OPTIONS,
          shouldContinue,
        }),
      seedCursor: (source, seedHistoryId, reason) =>
        seedSyncCursor({
          source,
          seedHistoryId,
          reason,
          ...(source.ownerUserId && { requesterUserId: source.ownerUserId }),
        }),
      isCursorExpired: error => getHttpStatus(error) === 404,
      isPermanentAuthError: error => gmailProvider.isPermanentAuthError(error),
      disconnect: (id, error) => gmailProvider.markError(id, error),
    };
  }

  // Backoff is best-effort: a Redis error must not stop or crash polling.
  private async readFailures(sourceId: string): Promise<FailureState | null> {
    try {
      const raw = await redisService.get(failureKey(sourceId));
      return raw ? (JSON.parse(raw) as FailureState) : null;
    } catch (error) {
      logger.warn(`${TAG} failed to read backoff`, { sourceId, error });
      return null;
    }
  }

  private async writeFailures(sourceId: string, state: FailureState): Promise<void> {
    try {
      await redisService.set(failureKey(sourceId), JSON.stringify(state), FAILURE_TTL_SECONDS);
    } catch (error) {
      logger.warn(`${TAG} failed to save backoff`, { sourceId, error });
    }
  }

  private async clearFailures(sourceId: string): Promise<void> {
    try {
      await redisService.del(failureKey(sourceId));
    } catch (error) {
      logger.warn(`${TAG} failed to clear backoff`, { sourceId, error });
    }
  }

  /** Running polls stop after their current message; their cursor is held. */
  async shutdown(): Promise<void> {
    if (!this.queue) return;
    this.stopping = true;
    await this.queue.close();
    this.queue = null;
    logger.info(`${TAG} stopped`);
  }
}

export const gmailPollWorker = new GmailPollWorker();
