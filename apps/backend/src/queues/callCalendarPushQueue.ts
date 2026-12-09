/**
 * Call → Google Calendar Push Queue
 *
 * Keeps the outbound push off the request path. Scheduling, editing or
 * cancelling a call enqueues one job; the job reconciles the organizer's
 * Google Calendar with the call's current state (see callCalendarPushService).
 *
 * Because the job is a reconciler rather than a command, the jobId is
 * deterministic per call: a burst of edits collapses into one run that reads
 * the final state, and — more importantly — two workers can never both decide
 * a call has no event yet and create two. The cost of that serialisation is a
 * narrow window where an edit landing mid-run is dropped, so the processor
 * re-reads the call's revision afterwards and re-enqueues if it moved.
 *
 * Drains in the worker process only (ENABLE_CALENDAR_SYNC_WORKER, the same
 * flag as the inbound calendar sync); the API is a pure producer.
 */

import Bull from 'bull';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import type { Request } from 'express';
import { getUserIdentityData, type UserIdentity } from '@/bypassAcl/userServices';
import { repositories } from '@/database/repositories';
import { runInRequestContext } from '@/database/tenant/context';
import { syncCallToGoogleCalendar } from '@/services/callCalendarPushService';

const TAG = '[CALENDAR_PUSH][QUEUE]';

/**
 * The request a job's queries run under, as the member it acts for: the same `user` fields auth
 * puts on an HTTP request, which is all the per-table ACLs read. Not an HTTP request: the
 * url/method/headers are blanks so request readers (file encryption) see "no upload".
 */
function jobRequest(identity: UserIdentity): Request {
  return { user: identity, originalUrl: '', method: 'JOB', headers: {} } as unknown as Request;
}

/** Lets a burst of edits to one call coalesce into a single reconcile. */
const PUSH_COALESCE_DELAY_MS = 1_500;

type CallCalendarPushJobData = {
  callId: string;
  callExternalId: string;
  /** The call's workspace and creator: the job queries as that member, under their own ACL. */
  workspaceId: string;
  createdByUserId: string;
  /** Set on the follow-up job scheduled when a call was edited mid-run. */
  isFollowUp?: boolean;
};

/** What a caller enqueues: the call row's own ids, workspace and creator. */
export type CallCalendarPushTarget = { id: string; externalId: string; workspaceId: string; createdByUserId: string };

function pushJobId(callId: string, suffix?: string): string {
  return suffix ? `call-calendar-push-${callId}-${suffix}` : `call-calendar-push-${callId}`;
}

/**
 * Bull refuses to create a job whose id matches one sitting in a terminal
 * state that has not been removed. Our ids are deterministic per call, so a
 * single exhausted-retries failure would otherwise block that call from ever
 * pushing again. Clear the dead job before re-adding.
 */
async function clearDeadJobForReenqueue(queue: Bull.Queue, jobId: string): Promise<void> {
  try {
    const existing = await queue.getJob(jobId);
    if (!existing) return;
    if ((await existing.isFailed()) || (await existing.isCompleted())) {
      await existing.remove();
      logger.warn(`${TAG} Cleared stale job before re-enqueue`, { jobId });
    }
  } catch (err) {
    logger.warn(`${TAG} Failed to check/clear stale job before re-enqueue`, {
      jobId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

class CallCalendarPushQueue {
  private queue: Bull.Queue | null = null;
  private processorRegistered = false;

  private async ensureQueue(): Promise<Bull.Queue> {
    if (this.queue) return this.queue;

    this.queue = new Bull('call-calendar-push', {
      redis: {
        ...redisService.getRedisConfig(),
        lazyConnect: false,
      },
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    });

    return this.queue;
  }

  /** Producer-side setup, called in both the API and the worker. */
  async initialize(): Promise<void> {
    await this.ensureQueue();
    logger.info(`${TAG} Push queue initialized (producer)`);
  }

  /** Register the processor. Worker process only; call after initialize(). */
  async startProcessing(): Promise<void> {
    const queue = await this.ensureQueue();
    if (this.processorRegistered) return;

    // Concurrency 1: deterministic job ids already serialise per call, and a
    // single Google account is the bottleneck for every call it organizes.
    queue.process('sync-call', async (job) => {
      const { callId, callExternalId, workspaceId, createdByUserId, isFollowUp } = job.data as Partial<CallCalendarPushJobData>;
      if (!callId || !callExternalId || !workspaceId || !createdByUserId) {
        // Enqueued before the payload carried the workspace and creator; the next edit re-enqueues.
        logger.warn(`${TAG} Job without workspaceId/createdByUserId; skipping`, { jobId: job.id, callId: callExternalId });
        return;
      }
      const identity = await getUserIdentityData(createdByUserId, workspaceId);
      if (!identity) {
        logger.warn(`${TAG} Call creator can no longer act in the workspace; skipping`, { callId: callExternalId, createdByUserId });
        return;
      }
      // Reads run as the creator under the table's own ACL, exactly as their own request would.
      const asCreator = <R>(fn: () => Promise<R>): Promise<R> => runInRequestContext(jobRequest(identity), fn);

      const reconciledAt = await syncCallToGoogleCalendar(callId, callExternalId, asCreator);
      if (!reconciledAt) return;

      // A follow-up already covers one missed edit; chaining further would
      // let a steadily-edited call re-enqueue itself indefinitely.
      if (isFollowUp) return;

      const current = await asCreator(() => repositories.calls.findCalendarPushRevision(callId));
      if (!current || current.getTime() === reconciledAt.getTime()) return;

      logger.info(`${TAG} Call changed while pushing; scheduling follow-up`, { callId: callExternalId });
      const followUpId = pushJobId(callId, 'followup');
      await clearDeadJobForReenqueue(queue, followUpId);
      await queue.add(
        'sync-call',
        { callId, callExternalId, workspaceId, createdByUserId, isFollowUp: true } satisfies CallCalendarPushJobData,
        { jobId: followUpId, delay: PUSH_COALESCE_DELAY_MS },
      );
    });

    queue.on('failed', (job, err) => {
      logger.error(`${TAG} Push job failed`, {
        jobId: job.id,
        callId: job.data?.callExternalId,
        error: err.message,
      });
    });

    this.processorRegistered = true;
    logger.info(`${TAG} Push queue processor registered`);
  }

  async enqueueSync(call: CallCalendarPushTarget): Promise<void> {
    const queue = await this.ensureQueue();
    const jobId = pushJobId(call.id);
    await clearDeadJobForReenqueue(queue, jobId);
    const data: CallCalendarPushJobData = {
      callId: call.id,
      callExternalId: call.externalId,
      workspaceId: call.workspaceId,
      createdByUserId: call.createdByUserId,
    };
    await queue.add('sync-call', data, { jobId, delay: PUSH_COALESCE_DELAY_MS });
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
      this.processorRegistered = false;
    }
  }
}

export const callCalendarPushQueue = new CallCalendarPushQueue();

/**
 * Mirror a call onto the organizer's Google Calendar, in the background.
 *
 * Fire-and-forget by design: the calendar copy is a projection of the call,
 * so a Redis hiccup must never fail the scheduling request that produced it.
 */
export function queueCallCalendarPush(call: CallCalendarPushTarget, context: string): void {
  void callCalendarPushQueue.enqueueSync(call).catch((err) => {
    logger.error(`${TAG} Failed to enqueue push`, {
      callId: call.externalId,
      context,
      error: err instanceof Error ? err.message : String(err),
    });
  });
}

/** Enqueue a push for several calls — a recurring series' materialized instances. */
export function queueCallCalendarPushMany(calls: CallCalendarPushTarget[], context: string): void {
  for (const call of calls) queueCallCalendarPush(call, context);
}
