import type { Prisma } from '@prisma/client';
import {
  CallOrigin,
  CallStatus,
  CallType,
  InvitationResponse,
  MeetingStatus,
  NotificationType,
  RecurringCallSeriesStatus,
  UserStatus,
  UserType,
} from '@xyne/shared';
import { type UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { ACLFactory } from '@/database/acl';
import { repositories } from '@/database/repositories';
import type { CallMetadata } from '@/database/repositories/callRepository';
import { logger } from '@/utils/logger';
import { acquireLock, releaseLock, type LockHandle } from '@/utils/distributedLock';
import { isRecording } from '@/utils/callTypeUtils';
import { isTranscriptUnlinked } from '@/utils/transcriptUnlink';
import { acquireSummaryGenerationLock } from '@/utils/summaryGenerationLock';
import { vespaQueue } from '@/queues/vespaQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { livekitService } from '@/services/liveKitService';
import { isLiveSocketRecording } from '@/services/socketRecordingLiveness';
import { callSideEffectService } from '@/services/callSideEffectService';
import { recurringCallService } from '@/services/recurringCallService';
import { scheduledCallNotificationService } from '@/services/scheduledCallNotificationService';
import { transcriptService } from '@/services/transcriptService';
import { notificationService } from '@/services/notificationService';
import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { callDocumentService } from '@/services/callDocumentService';
import { logDetailedSummaryFailed } from '@/services/detailedSummaryFailureLog';
import { CallVespaFeedSource, queueCallVespaFeed } from '@/services/callVespaQueue';
import { queueCallCalendarPushMany } from '@/queues/callCalendarPushQueue';
import { refreshCallParticipantPreviews } from '@/utils/callParticipantCountUtils';
import {
  CallAdminError,
  callAdminAccessService,
  type CallAdminAction,
  type CallAdminRelation,
  type CallAdminScope,
} from '@/services/callAdminAccessService';
import type { Db, DbCall, DbRecurringCallSeries } from '@/database/db';

/**
 * Calls admin panel operations. Every method assumes the controller has already
 * resolved the caller's relation to the call and asserted the action against
 * callAdminAccessService; these only do the work.
 */

export interface CallAdminActor {
  userId: string;
  workspaceId: string;
  scope: CallAdminScope;
}

type SummaryStatus = 'pending' | 'ready' | 'failed';

interface UserSummary {
  id: string;
  name: string | null;
  email: string | null;
}

export interface CallAdminCallRow {
  id: string;
  externalId: string;
  title: UnreadableString | null;
  type: string;
  status: string;
  owner: UserSummary;
  startedAt: Date;
  startsAt: Date | null;
  recurringSeriesId: string | null;
  hasTranscript: boolean;
  transcriptUnlinked: boolean;
  summaryStatus: SummaryStatus | null;
  allowedActions: CallAdminAction[];
}

export interface CallAdminSeriesRow {
  id: string;
  title: UnreadableString;
  status: string;
  organizer: UserSummary;
  recurrenceRule: string;
  timezone: string;
  startTime: string;
  endTime: string;
  nextInstance: { externalId: string; startsAt: Date | null } | null;
  allowedActions: CallAdminAction[];
}

export interface ListCallsInput {
  mineOnly: boolean;
  statuses?: CallStatus[];
  callTypes?: CallType[];
  search?: string;
  summaryStatuses?: SummaryStatus[];
  hasTranscript?: boolean;
  limit: number;
  cursor?: string;
}

export interface ListSeriesInput {
  mineOnly: boolean;
  statuses?: RecurringCallSeriesStatus[];
  search?: string;
  limit: number;
  cursor?: string;
}

// Only these origins are mirrored onto the organizer's Google Calendar
// (see callCalendarPushService's PUSHABLE_ORIGINS).
const CALENDAR_PUSH_ORIGINS = new Set<string>([CallOrigin.CHANNEL, CallOrigin.CONVERSATION]);

// A transcript run holds the processing lock for the length of its LLM work, so an
// unlink or reprocess waits briefly for it rather than interleaving with a half-finished run.
const TRANSCRIPT_LOCK_WAIT_MS = 10_000;

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString('base64');
}

// Same opaque `iso|id` token as GET /api/calls/recordings.
function decodeCursor(cursor: string): { at: Date; id: string } {
  const decoded = Buffer.from(cursor, 'base64').toString('utf-8');
  const pipeIdx = decoded.lastIndexOf('|');
  const at = new Date(decoded.slice(0, pipeIdx));
  const id = decoded.slice(pipeIdx + 1);
  if (pipeIdx < 0 || isNaN(at.getTime()) || !id) {
    throw new CallAdminError('Invalid cursor', 400);
  }
  return { at, id };
}

function metadataRecord(metadata: DbCall['metadata']): Record<string, unknown> {
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? { ...(metadata as Record<string, unknown>) }
    : {};
}

function readSummaryStatus(call: DbCall): SummaryStatus | null {
  const metadata = metadataRecord(call.metadata);
  const status = metadata.detailedSummaryStatus;
  if (status === 'pending' || status === 'ready' || status === 'failed') return status;
  // A channel call's own post-call summary records only the canvas, never a status;
  // only recordings and this panel's regenerate write one. Must match the 'ready'
  // branch of findForAdminList's summaryStatuses filter.
  return typeof metadata.detailedSummaryCanvasId === 'string' ? 'ready' : null;
}

async function findUserSummaries(userIds: string[]): Promise<Map<string, UserSummary>> {
  if (userIds.length === 0) return new Map();
  const users = await db.user.findMany({
    where: { id: { in: [...new Set(userIds)] } },
    select: { id: true, name: true, email: true },
  });
  return new Map(users.map((user) => [user.id, user]));
}

function userSummary(users: Map<string, UserSummary>, userId: string): UserSummary {
  return users.get(userId) ?? { id: userId, name: null, email: null };
}

/** Who holds the call's mirrored Google Calendar event, if it has been pushed. */
function pushedOrganizerId(metadata: DbCall['metadata']): string | null {
  return (metadata as CallMetadata | null)?.googleCalendarPush?.organizerUserId ?? null;
}

async function hasActiveGoogleCalendar(userId: string): Promise<boolean> {
  const source = await repositories.externalSources.findCalendarSourceByOwner(userId, 'GOOGLE');
  return source?.isActive === true;
}

class CallAdminService {
  async listCalls(
    actor: CallAdminActor,
    input: ListCallsInput,
  ): Promise<{ rows: CallAdminCallRow[]; nextCursor: string | null }> {
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined;
    const { calls, nextCursor } = await repositories.calls.findForAdminList(
      {
        workspaceId: actor.workspaceId,
        ...(input.mineOnly ? { participantUserId: actor.userId } : {}),
        statuses: input.statuses,
        callTypes: input.callTypes,
        search: input.search,
        summaryStatuses: input.summaryStatuses,
        hasTranscript: input.hasTranscript,
      },
      { limit: input.limit, ...(cursor ? { cursor: { startedAt: cursor.at, id: cursor.id } } : {}) },
    );

    const owners = await findUserSummaries(calls.map((call) => call.createdByUserId));

    const rows = calls.map((call): CallAdminCallRow => {
      // The SELF list is already narrowed to created-or-participating calls, so a
      // row the caller didn't create is one they participate in.
      const relation: CallAdminRelation =
        actor.scope === 'ORG' ? 'ADMIN' : call.createdByUserId === actor.userId ? 'CREATOR' : 'PARTICIPANT';
      return {
        id: call.id,
        externalId: call.externalId,
        title: call.title,
        type: call.callType,
        status: call.status,
        owner: userSummary(owners, call.createdByUserId),
        startedAt: call.startedAt,
        startsAt: call.startsAt,
        recurringSeriesId: call.recurringSeriesId,
        hasTranscript: !!call.transcript,
        transcriptUnlinked: isTranscriptUnlinked(call),
        summaryStatus: readSummaryStatus(call),
        allowedActions: callAdminAccessService.allowedActions(relation, call),
      };
    });

    return {
      rows,
      nextCursor: nextCursor ? encodeCursor(nextCursor.startedAt, nextCursor.id) : null,
    };
  }

  async listSeries(
    actor: CallAdminActor,
    input: ListSeriesInput,
  ): Promise<{ rows: CallAdminSeriesRow[]; nextCursor: string | null }> {
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined;
    const { series, nextCursor } = await repositories.recurringCallSeries.findForAdminList(
      {
        workspaceId: actor.workspaceId,
        ...(input.mineOnly ? { participantUserId: actor.userId } : {}),
        statuses: input.statuses,
        search: input.search,
      },
      { limit: input.limit, ...(cursor ? { cursor: { createdAt: cursor.at, id: cursor.id } } : {}) },
    );

    const [organizers, nextInstances] = await Promise.all([
      findUserSummaries(series.map((row) => row.organizerId)),
      repositories.scheduledCalls.findNextScheduledInstancesBySeriesIds(
        series.map((row) => row.id),
        new Date(),
      ),
    ]);
    const nextBySeries = new Map(
      nextInstances.map((instance) => [instance.recurringSeriesId, instance]),
    );

    const rows = series.map((row): CallAdminSeriesRow => {
      const relation: CallAdminRelation =
        actor.scope === 'ORG' ? 'ADMIN' : row.organizerId === actor.userId ? 'CREATOR' : 'PARTICIPANT';
      const next = nextBySeries.get(row.id);
      return {
        id: row.id,
        title: row.title,
        status: row.status,
        organizer: userSummary(organizers, row.organizerId),
        recurrenceRule: row.recurrenceRule,
        timezone: row.timezone,
        startTime: row.startTime,
        endTime: row.endTime,
        nextInstance: next ? { externalId: next.externalId, startsAt: next.startsAt } : null,
        allowedActions: callAdminAccessService.allowedSeriesActions(relation, row),
      };
    });

    return {
      rows,
      nextCursor: nextCursor ? encodeCursor(nextCursor.createdAt, nextCursor.id) : null,
    };
  }

  /** Load a call in the caller's workspace with their relation to it; 404 when absent. */
  async resolveCall(
    actor: CallAdminActor,
    externalId: string,
  ): Promise<{ call: DbCall; relation: CallAdminRelation }> {
    const call = await repositories.calls.findByExternalId(externalId);
    if (!call || call.workspaceId !== actor.workspaceId) {
      throw new CallAdminError('Call not found', 404);
    }
    const relation = await callAdminAccessService.getCallRelation(call, actor.userId, actor.scope);
    return { call, relation };
  }

  async resolveSeries(
    actor: CallAdminActor,
    seriesId: string,
  ): Promise<{ series: DbRecurringCallSeries; relation: CallAdminRelation }> {
    const series = await repositories.recurringCallSeries.findById(seriesId);
    if (!series || series.workspaceId !== actor.workspaceId) {
      throw new CallAdminError('Series not found', 404);
    }
    const relation = await callAdminAccessService.getSeriesRelation(series, actor.userId, actor.scope);
    return { series, relation };
  }

  async cancelSeries(series: DbRecurringCallSeries): Promise<{ cancelledCalls: number }> {
    return recurringCallService.cancelSeries(series.id);
  }

  async cancelCall(call: DbCall): Promise<void> {
    await recurringCallService.cancelScheduledCall(call, 'callAdmin.cancelCall');
  }

  /**
   * End a call stuck in ACTIVE/IN_PROGRESS after its LiveKit room went away. A room
   * that still exists means people may be in it, so that is refused rather than
   * ended out from under them.
   */
  async forceEnd(call: DbCall): Promise<void> {
    // It has no room to look up.
    if (isLiveSocketRecording(call)) {
      throw new CallAdminError('The recording is still running. Stop it from the app that records it.', 409);
    }
    const rooms = await livekitService.listRooms([call.externalId]);
    const room = rooms.find((candidate) => candidate.name === call.externalId);
    if (room) {
      throw new CallAdminError('The call room is still live', 409, {
        roomExists: true,
        numParticipants: room.numParticipants ?? 0,
      });
    }
    await callSideEffectService.endOrphanedCall(call, 'admin_force_end');
  }

  /**
   * Detach the transcript from the call without deleting it from storage: clear
   * Call.transcript, remember the old pointer in metadata.unlinkedTranscript (which
   * every processing path honours), drop the thread attachments and the search doc.
   * Takes the transcript-processing lock so it can't interleave with a run that
   * would re-attach the transcript as it finishes.
   */
  async unlinkTranscript(call: DbCall, actorUserId: string): Promise<void> {
    const lockHandle = await this.acquireTranscriptProcessingLock(call);

    try {
      const current = await repositories.calls.findById(call.id);
      if (!current?.transcript) {
        throw new CallAdminError('This call has no linked transcript', 409);
      }

      const metadata = metadataRecord(current.metadata);
      metadata.unlinkedTranscript = {
        url: current.transcript,
        by: actorUserId,
        at: new Date().toISOString(),
      };
      // The note-taker path dedups on this count; left in place, a later reprocess
      // would see the same entries and skip.
      if (isRecording(current)) delete metadata.transcriptEntryCount;

      await repositories.calls.update(current.id, { transcript: null, metadata });

      // Recordings keep their transcript on the Call only; channel calls also post it
      // to the thread as attachments.
      if (!isRecording(current)) {
        const messageIds = await repositories.messageAttachments.deleteTranscriptsByCallId(current.externalId);
        for (const messageId of messageIds) {
          if ((await repositories.messageAttachments.countByMessageId(messageId)) === 0) {
            await repositories.messages.update(messageId, { hasAttachment: false });
          }
        }
      }
    } finally {
      await releaseLock(lockHandle);
    }

    try {
      await vespaQueue.addJob({
        schema: fileSchema,
        jobType: 'delete',
        docId: call.id,
        app: SubApp.TRANSCRIPT,
        workspaceId: call.workspaceId,
      });
    } catch (vespaError) {
      logger.error(`[${call.externalId}] transcript_vespa_delete_queue_failed`, { error: vespaError });
    }
  }

  /**
   * The lock every transcript-processing path takes for this call. Held only around the
   * admin's own read-modify-write of the call, never across a processing run.
   */
  private async acquireTranscriptProcessingLock(call: DbCall): Promise<LockHandle> {
    const lockKey = isRecording(call)
      ? `lock:note-taker-transcript-processing:${call.externalId}`
      : `lock:transcript-processing:${call.externalId}`;
    const lockHandle = await acquireLock(lockKey, {
      ttlSeconds: 60,
      waitTimeoutMs: TRANSCRIPT_LOCK_WAIT_MS,
    });
    if (!lockHandle) {
      throw new CallAdminError('This transcript is being processed right now. Try again in a minute.', 409);
    }
    return lockHandle;
  }

  /**
   * Clear the unlink marker and rebuild the transcript from storage in the
   * background, through the same reconcile the room_finished webhook uses.
   */
  async reprocessTranscript(call: DbCall): Promise<void> {
    // Under the processing lock, so the metadata written back is read after any run that
    // is still writing to it, and a second click while a run is going gets a 409. Released
    // before the reconcile, which takes this same lock itself.
    const lockHandle = await this.acquireTranscriptProcessingLock(call);
    let current: DbCall;
    try {
      current = (await repositories.calls.findById(call.id)) ?? call;
      const metadata = metadataRecord(current.metadata);
      const hadMarker = 'unlinkedTranscript' in metadata;
      delete metadata.unlinkedTranscript;
      // With no transcript linked, a stored note-taker entry count only blocks the rerun.
      const hadEntryCount = isRecording(current) && 'transcriptEntryCount' in metadata;
      if (hadEntryCount) delete metadata.transcriptEntryCount;
      if (hadMarker || hadEntryCount) {
        await repositories.calls.update(current.id, { metadata });
      }
    } finally {
      await releaseLock(lockHandle);
    }

    const reconcile = isRecording(current)
      ? noteTakerTranscriptService.reconcileTranscript(current.externalId)
      : transcriptService.reconcileTranscriptFromGcs(current.externalId);
    void reconcile.catch((error) => {
      logger.error(`[${current.externalId}] admin_reprocess_transcript_failed`, { error });
    });
  }

  /**
   * Start a detailed-summary run and return once it is marked pending; the stale
   * 'pending' sweep in CallValidationWorker covers a run lost to a restart. This is
   * also the retry for a stuck or failed summary.
   */
  async regenerateSummary(call: DbCall): Promise<void> {
    // The run is awaited nowhere, so the 202 comes back long before it ends and a second
    // click would start a second LLM run over the same call. Deliberately a lock and not a
    // `detailedSummaryStatus === 'pending'` check: a summary stuck in 'pending' is one of
    // the things this panel exists to repair, and the stale sweep only frees it an hour
    // later, so refusing on status would disable the retry exactly when it is needed.
    // The lock is shared with the user-facing summary endpoints, so an admin run and a
    // user run can't overlap either.
    const lockHandle = await acquireSummaryGenerationLock(call.externalId);
    if (!lockHandle) {
      throw new CallAdminError('A summary is already being generated for this call', 409);
    }

    // Once a run owns the lock it releases it when it settles; until then this method
    // still holds it and must hand it back on every path that starts nothing.
    let handedOff = false;
    try {
      if (isRecording(call)) {
        await noteTakerTranscriptService.markDetailedSummaryStatus(call, 'pending');
        handedOff = true;
        void noteTakerTranscriptService
          .regenerateSummary(call, call.summaryTemplateId ?? undefined)
          .catch((error) => {
            logger.error(`[${call.externalId}] admin_regenerate_summary_failed`, { error });
          })
          .finally(() => {
            void releaseLock(lockHandle);
          });
        return;
      }

      const callMessage = await repositories.messages.findHeadMessageByCallId(call.externalId);
      if (!callMessage) {
        throw new CallAdminError('This call has no thread to post the summary to', 409);
      }
      await noteTakerTranscriptService.markDetailedSummaryStatus(call, 'pending');
      handedOff = true;
      void this.generateThreadSummary(call, callMessage.conversationId).finally(() => {
        void releaseLock(lockHandle);
      });
    } finally {
      if (!handedOff) await releaseLock(lockHandle);
    }
  }

  /**
   * Channel calls post their detailed summary into the call thread; that path has no
   * status bookkeeping of its own, so it is tracked here to match recordings.
   */
  private async generateThreadSummary(call: DbCall, conversationId: string): Promise<void> {
    try {
      const transcript = await transcriptService.getTranscriptContent(call.externalId);
      if (!transcript) {
        logDetailedSummaryFailed(call.externalId, 'no_transcript');
        await noteTakerTranscriptService.markDetailedSummaryStatus(call, 'failed');
        return;
      }
      // Logs its own failure exits, so only the status is recorded here.
      const result = await callDocumentService.generateAndPostDetailedSummary(
        call.externalId,
        transcript,
        conversationId,
      );
      await noteTakerTranscriptService.markDetailedSummaryStatus(call, result.success ? 'ready' : 'failed');
    } catch (error) {
      logDetailedSummaryFailed(call.externalId, 'unexpected_error', error);
      await noteTakerTranscriptService.markDetailedSummaryStatus(call, 'failed');
    }
  }

  /**
   * Re-index a call's transcript document (same job shape as the indexing that follows
   * transcript processing). Best-effort: a search doc that missed an update must not
   * fail the operation that caused it.
   */
  private async refeedTranscriptDoc(
    callId: string,
    userId: string,
    workspaceId: string,
  ): Promise<void> {
    try {
      await vespaQueue.addJob({
        schema: fileSchema,
        jobType: 'feed',
        docId: callId,
        userId,
        app: SubApp.TRANSCRIPT,
        workspaceId,
      });
    } catch (vespaError) {
      logger.error(`[${callId}] transcript_vespa_feed_queue_failed`, { error: vespaError });
    }
  }

  /**
   * Ownership is itself a read grant (CallsACL matches `createdByUserId`), so a transfer
   * must never hand someone a call, or its transcript, they couldn't already see. The call
   * is checked against the new owner's own CallsACL filter, built explicitly: the ACL
   * extension only applies per-user ACLs to the HTTP request's own principal, so running
   * the read "as" the new owner would get plain workspace scope and match every call.
   * A series has no per-user ACL, so its rule is spelled out: a series participant or a
   * member of the series channel.
   */
  private async assertNewOwnerHasAccess(
    call: DbCall,
    newOwner: { id: string; role: string | null },
    seriesId: string | null,
  ): Promise<void> {
    const newOwnerUserId = newOwner.id;
    const newOwnerCallFilter = (await ACLFactory.getACL(
      'call',
      { userId: newOwnerUserId, workspaceId: call.workspaceId, role: newOwner.role ?? undefined },
      db as unknown as Db,
    ).getWhereClause()) as Prisma.CallWhereInput | null;
    const visibleCall = await db.call.findFirst({
      where: { AND: [{ id: call.id }, newOwnerCallFilter ?? { workspaceId: call.workspaceId }] },
      select: { id: true },
    });
    let hasAccess = !!visibleCall;

    if (hasAccess && seriesId) {
      const series = await db.recurringCallSeries.findUnique({
        where: { id: seriesId },
        select: { channelId: true },
      });
      const [seriesParticipant, channelMember] = await Promise.all([
        db.recurringCallParticipant.findUnique({
          where: { recurringSeriesId_userId: { recurringSeriesId: seriesId, userId: newOwnerUserId } },
          select: { id: true },
        }),
        series
          ? db.channelParticipant.findUnique({
            where: { channelId_userId: { channelId: series.channelId, userId: newOwnerUserId } },
            select: { id: true },
          })
          : null,
      ]);
      hasAccess = !!seriesParticipant || !!channelMember;
    }

    if (!hasAccess) {
      throw new CallAdminError(
        `The new owner must already have access to this ${seriesId ? 'series' : isRecording(call) ? 'recording' : 'call'}`,
        400,
      );
    }
  }

  /** The series side of an owner change: its organizer, and the new owner on its invite list. */
  private seriesOwnershipOps(call: DbCall, seriesId: string, newOwnerUserId: string): Prisma.PrismaPromise<unknown>[] {
    const now = new Date();
    return [
      db.recurringCallSeries.update({ where: { id: seriesId }, data: { organizerId: newOwnerUserId } }),
      db.recurringCallParticipant.upsert({
        where: { recurringSeriesId_userId: { recurringSeriesId: seriesId, userId: newOwnerUserId } },
        create: {
          recurringSeriesId: seriesId,
          workspaceId: call.workspaceId,
          userId: newOwnerUserId,
          invitedBy: call.createdByUserId,
          invitedAt: now,
          response: InvitationResponse.INVITED,
          meetingStatus: MeetingStatus.ACCEPTED,
          respondedAt: now,
          isExternal: false,
        },
        update: { meetingStatus: MeetingStatus.ACCEPTED, respondedAt: now },
      }),
    ];
  }

  /**
   * Move a call (and optionally its whole series: the series organizer plus every
   * future SCHEDULED instance) to another active member of the workspace. Returns a
   * warning when the calendar push cannot follow, because the push runs on the new
   * organizer's own Google connection.
   */
  async transferOwnership(
    call: DbCall,
    newOwnerUserId: string,
    applyToSeries: boolean,
    actorUserId: string,
  ): Promise<{ transferredCallIds: string[]; warning: string | null }> {
    // The controller has already refused applyToSeries on a call with no series.
    const seriesId = applyToSeries ? call.recurringSeriesId : null;
    if (newOwnerUserId === call.createdByUserId && !seriesId) {
      throw new CallAdminError('That user already owns this call', 409);
    }

    const newOwner = await db.user.findFirst({
      where: {
        id: newOwnerUserId,
        workspaceId: call.workspaceId,
        leftAt: null,
        status: UserStatus.ACTIVE,
        userType: UserType.USER,
      },
      select: { id: true, role: true },
    });
    if (!newOwner) {
      throw new CallAdminError('The new owner must be an active member of this workspace', 400);
    }
    await this.assertNewOwnerHasAccess(call, newOwner, seriesId);

    // Read before the transaction moves it: the series organizer is told too.
    const previousSeriesOrganizerId = seriesId
      ? (await db.recurringCallSeries.findUnique({ where: { id: seriesId }, select: { organizerId: true } }))
        ?.organizerId ?? null
      : null;

    const transferred = [
      call,
      ...(seriesId ? await repositories.scheduledCalls.findOtherScheduledInstances(seriesId, call.id) : []),
    ];
    const transferredCallIds = transferred.map((transferredCall) => transferredCall.id);
    // One batch transaction, under the workspace scope this route runs at: no ACL bypass.
    await db.$transaction([
      ...(seriesId ? this.seriesOwnershipOps(call, seriesId, newOwnerUserId) : []),
      ...(await repositories.calls.transferOwnershipOps(transferredCallIds, newOwnerUserId)),
    ]);
    // Replenish may have created an instance from the old organizer between the read above
    // and the commit; the series now names the new owner, so one sweep catches it.
    if (seriesId && previousSeriesOrganizerId && previousSeriesOrganizerId !== newOwnerUserId) {
      const missed = await repositories.scheduledCalls.findOtherScheduledInstances(
        seriesId,
        call.id,
        previousSeriesOrganizerId,
      );
      if (missed.length > 0) {
        const missedCallIds = missed.map((missedCall) => missedCall.id);
        await db.$transaction([...(await repositories.calls.transferOwnershipOps(missedCallIds, newOwnerUserId))]);
        transferred.push(...missed);
        transferredCallIds.push(...missedCallIds);
      }
    }
    // Display-only counts and avatars, rebuilt by the next participant change if this fails.
    try {
      await refreshCallParticipantPreviews(db, transferredCallIds);
    } catch (error) {
      logger.warn('[callAdmin] participant preview refresh failed after owner change', { callId: call.externalId, error });
    }

    // Each call's follow-up is independent of the others', so a series runs them together.
    await Promise.all(
      transferred.map(async (transferredCall) => {
        queueCallVespaFeed(transferredCall.id, { source: CallVespaFeedSource.CallAdminPanel });
        // The transcript has a search doc of its own, separate from the call's, and the
        // call feed above does not touch it. It takes both `ownerId`/`createdBy` and its
        // `permissions` list from the call, so left alone it would keep the previous owner
        // and leave the new one unable to find the transcript they now own.
        if (transferredCall.transcript) {
          await this.refeedTranscriptDoc(transferredCall.id, newOwnerUserId, call.workspaceId);
        }
        if (transferredCall.status === CallStatus.SCHEDULED) {
          await scheduledCallNotificationService.addReminderRecipient(transferredCall.id, newOwnerUserId);
        }
      }),
    );

    const pushed = transferred.filter(
      (transferredCall) =>
        transferredCall.status === CallStatus.SCHEDULED &&
        CALENDAR_PUSH_ORIGINS.has(transferredCall.callOrigin),
    );

    let warning: string | null = null;
    if (pushed.length > 0) {
      // The push job moves each invite from the previous owner's calendar to the
      // new owner's (callCalendarPushService). Warn when either side can't take part.
      queueCallCalendarPushMany(
        // Rows were read before the transfer: the push now runs as the new owner.
        pushed.map((transferredCall) => ({
          id: transferredCall.id,
          externalId: transferredCall.externalId,
          workspaceId: call.workspaceId,
          createdByUserId: newOwnerUserId,
        })),
        'callAdmin.transferOwnership',
      );

      const previousOrganizers = new Set(
        pushed
          .map((transferredCall) => pushedOrganizerId(transferredCall.metadata))
          .filter((organizerId): organizerId is string => !!organizerId && organizerId !== newOwnerUserId),
      );

      if (!(await hasActiveGoogleCalendar(newOwnerUserId))) {
        warning =
          previousOrganizers.size > 0
            ? "The new owner has not connected Google Calendar, so the invite stays on the previous owner's calendar and won't pick up later changes."
            : 'The new owner has not connected Google Calendar, so the call was not added to their calendar.';
      } else {
        for (const organizerId of previousOrganizers) {
          if (!(await hasActiveGoogleCalendar(organizerId))) {
            warning =
              "The previous owner's Google Calendar is disconnected, so their copy of the invite couldn't be removed. Attendees may see the meeting twice until it is deleted in Google Calendar.";
            break;
          }
        }
      }
    }

    await this.notifyOwnershipChange(call, {
      actorUserId,
      newOwnerUserId,
      previousOwnerIds: [call.createdByUserId, previousSeriesOrganizerId],
      transferredCount: transferred.length,
    });

    return { transferredCallIds: transferred.map((transferredCall) => transferredCall.id), warning };
  }

  /**
   * Tell the new owner and the previous owner(s) that ownership moved, so a transfer is
   * never silent. The actor is skipped (they did it). Best-effort: a missed notification
   * must not fail a transfer that has already committed.
   */
  private async notifyOwnershipChange(
    call: DbCall,
    change: {
      actorUserId: string;
      newOwnerUserId: string;
      previousOwnerIds: (string | null)[];
      transferredCount: number;
    },
  ): Promise<void> {
    const subject = isRecording(call) ? 'recording' : 'call';
    const actionUrl = isRecording(call) ? `/recordings/${call.externalId}` : `/calls/${call.externalId}/detail`;
    const seriesNote =
      change.transferredCount > 1 ? ` and ${change.transferredCount - 1} upcoming calls in its series` : '';

    try {
      const [actor, newOwner] = await Promise.all([
        repositories.users.findById(change.actorUserId),
        repositories.users.findById(change.newOwnerUserId),
      ]);
      const actorName = actor?.name || 'Someone';
      const newOwnerName = newOwner?.name || 'another member';
      const base = {
        type: NotificationType.CALL_UPDATED,
        relatedEntityType: 'call',
        relatedEntityId: call.externalId,
        actionUrl,
        workspaceId: call.workspaceId,
        metadata: { callExternalId: call.externalId, actorId: change.actorUserId, actorAction: 'owner_changed' },
      };

      const notifications: Promise<unknown>[] = [];
      if (change.newOwnerUserId !== change.actorUserId) {
        notifications.push(
          notificationService.createNotification(change.newOwnerUserId, {
            ...base,
            title: `You're now the owner of a ${subject}`,
            // The call title is sealed: notification text names the call generically.
            message: `${actorName} made you the owner of a ${subject}${seriesNote}`,
          }),
        );
      }
      const previousOwners = new Set(
        change.previousOwnerIds.filter(
          (userId): userId is string =>
            !!userId && userId !== change.actorUserId && userId !== change.newOwnerUserId,
        ),
      );
      for (const userId of previousOwners) {
        notifications.push(
          notificationService.createNotification(userId, {
            ...base,
            title: `Ownership of your ${subject} changed`,
            message: `${actorName} transferred your ${subject}${seriesNote} to ${newOwnerName}`,
          }),
        );
      }

      const results = await Promise.allSettled(notifications);
      const failed = results.filter((result) => result.status === 'rejected');
      if (failed.length > 0) {
        logger.error(`[${call.externalId}] owner_change_notification_failed`, {
          failed: failed.length,
          error: (failed[0] as PromiseRejectedResult).reason,
        });
      }
    } catch (error) {
      logger.error(`[${call.externalId}] owner_change_notification_failed`, { error });
    }
  }
}

export const callAdminService = new CallAdminService();
