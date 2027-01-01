/**
 * Gmail poller (GOOGLE_PUBSUB_DELIVERY_MODE=poll). Reads each mailbox's history from its
 * lastSyncCursor on a fixed interval, so a stack needs neither Pub/Sub nor an inbound endpoint.
 *
 * A repeating tick, run by the API, adds one job per active mailbox to the mailbox queue, from
 * the mailbox's workspace; the worker polls each mailbox in its job. The job id is the source id,
 * so a mailbox still being polled is not queued again; runExclusiveMailboxSync also keeps it apart
 * from a reconnect catch-up. Several replicas can run either side.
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
import { addJobInWorkspace } from '@/bypassAcl/jobFanOutServices';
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
/** The tick (repeatable, every workspace): it only queues one job per mailbox. */
const QUEUE_NAME = 'gmail-poll';
/** One mailbox's poll, for that mailbox. */
const MAILBOX_QUEUE_NAME = 'gmail-poll-mailbox';
const TICK_JOB = 'tick';
const MAILBOX_JOB = 'mailbox';
const FAILURE_TTL_SECONDS = 60 * 60;

type MailboxJobData = { sourceId: string; workspaceId: string };
type FailureState = { failures: number; nextAt: number };

const repo = new ExternalSourceRepository();
const gmailProvider = new GmailWatchProvider();

const failureKey = (sourceId: string): string => `gmail-poll:failures:${sourceId}`;

const mailboxQueueOf = (): Bull.Queue<MailboxJobData> =>
  new Bull<MailboxJobData>(MAILBOX_QUEUE_NAME, {
    redis: { ...redisService.getRedisConfig(), lazyConnect: false },
    // Never retried or kept: the next tick queues the mailbox again, which needs its id free.
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
  });

class GmailPollWorker {
  /** The tick's queue (the API). */
  private tickQueue: Bull.Queue | null = null;
  /** The mailbox queue: the API adds to it, the worker processes it. */
  private queue: Bull.Queue<MailboxJobData> | null = null;
  private processing = false;
  private stopping = false;

  /** The tick: run by the API. */
  async startTick(): Promise<void> {
    if (this.tickQueue) return;
    const { pollIntervalMs } = config.google;

    const tickQueue = new Bull(QUEUE_NAME, {
      redis: { ...redisService.getRedisConfig(), lazyConnect: false },
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
    });
    this.tickQueue = tickQueue;
    const mailboxQueue = this.queue ?? mailboxQueueOf();
    this.queue = mailboxQueue;
    this.stopping = false;

    tickQueue.on('error', error => logger.error(`${TAG} tick queue error`, { error: error.message }));
    tickQueue.on('failed', (job, error) =>
      logger.error(`${TAG} tick failed`, { jobName: job.name, jobId: job.id, error: error.message }),
    );
    void tickQueue.process(TICK_JOB, 1, () => this.enqueueMailboxes(mailboxQueue));

    // Re-registered so a changed interval takes effect.
    for (const job of await tickQueue.getRepeatableJobs()) {
      if (job.name === TICK_JOB) await tickQueue.removeRepeatableByKey(job.key);
    }
    await tickQueue.add(TICK_JOB, {}, { repeat: { every: pollIntervalMs }, jobId: 'gmail-poll-tick' });

    logger.info(`${TAG} tick started`, { intervalMs: pollIntervalMs });
  }

  /** The mailbox polls: run by the worker. */
  async start(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    const { pollConcurrency } = config.google;

    const queue = this.queue ?? mailboxQueueOf();
    this.queue = queue;
    this.stopping = false;

    queue.on('error', error => logger.error(`${TAG} queue error`, { error: error.message }));
    queue.on('failed', (job, error) =>
      logger.error(`${TAG} job failed`, { jobName: job.name, jobId: job.id, error: error.message }),
    );
    void queue.process(MAILBOX_JOB, pollConcurrency, job => this.poll(job.data));

    logger.info(`${TAG} started`, { concurrency: pollConcurrency });
  }

  private async enqueueMailboxes(queue: Bull.Queue<MailboxJobData>): Promise<void> {
    if (this.stopping) return;
    const sources = await findActiveGmailSourcesInEveryWorkspace();
    for (const source of sources) {
      if (!isPollableSource(source)) continue;
      await addJobInWorkspace(queue, 'gmail-poll-worker', source.workspaceId, 'gmail poll tick', {
        name: MAILBOX_JOB,
        data: { sourceId: source.id, workspaceId: source.workspaceId } satisfies MailboxJobData,
        opts: { jobId: `mailbox-${source.id}`, timeout: MAILBOX_RUN_TIMEOUT_MS },
      }).catch(error => logger.error(`${TAG} queueing a mailbox failed`, { sourceId: source.id, error }));
    }
  }

  private async poll({ sourceId, workspaceId }: MailboxJobData): Promise<void> {
    if (this.stopping) return;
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
        GoogleService.forSource(source).fetchCurrentHistoryId(),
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
    if (!this.queue && !this.tickQueue) return;
    this.stopping = true;
    await this.tickQueue?.close();
    this.tickQueue = null;
    await this.queue?.close();
    this.queue = null;
    this.processing = false;
    logger.info(`${TAG} stopped`);
  }
}

export const gmailPollWorker = new GmailPollWorker();
