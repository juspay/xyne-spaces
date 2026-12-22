import type { Prisma } from '@prisma/client';
import { DatabaseClient } from '@/database/client';
import type { GoogleCalendarPushState } from '@/database/repositories/callRepository';
import { db } from '@/database/client';
import { MessageType } from '@xyne/shared';
import { pushCallToCalendar, type CalendarPushCall } from '@/services/callCalendarPushService';
import type { CallTranscriptionJobData } from '@/queues/callTranscriptionQueue';
import type { CallTranscriptionService } from '@/services/ozonetel/callTranscriptionService';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { getStorageService } from '@/services/storage';
import { asService, rawQuery } from './base';
import { resolveWorkspaceIdFromModel } from './tenantUtils';

/**
 * The call an internal caller with a cross-tenant key names by its external id, read in the call's
 * own workspace as `actor`. Only its workspaceId is read unscoped; null when there is no such call.
 */
export async function findCallInItsWorkspace(externalId: string, actor: string, reason: string) {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'call', { externalId }).catch(() => null);
  if (!workspaceId) return null;
  return asService(['Call'], reason, actor, workspaceId, async () =>
    await DatabaseClient.getInstance().call.findUnique({ where: { externalId } }),
  );
}

/**
 * Relocated from callCalendarPushService.ts's syncCallToGoogleCalendar. Background push job →
 * no request context, actor is the call's creator since the calendar event is pushed on their
 * behalf.
 */
export function syncCallToGoogleCalendarAsCreator(
  call: CalendarPushCall,
): Promise<void> {
  return asService(
    ['Call'],
    'calendar push job: background job has no request context, pushed on behalf of the call\'s creator',
    call.createdByUserId,
    call.workspaceId,
    () => pushCallToCalendar(call),
  );
}

/**
 * Relocated from controllers/meetCallbackController.ts. SAM webhook → no HTTP tenant context;
 * opens one from the resolved workspace so the call-summary system message insert gets
 * workspaceId stamped instead of leaking NULL. The message, the thread's reply count and the
 * participants' last-reply time are written in one transaction.
 */
export function insertMeetCallbackSummaryMessage(input: {
  workspaceId: string;
  conversationId: string;
  senderId: string;
  content: string;
  now: Date;
}) {
  const { workspaceId, conversationId, senderId, content, now } = input;
  return asService(
    ['Message', 'Conversation', 'ConversationParticipant'],
    'meet callback: SAM webhook has no HTTP tenant context, scope opened from the resolved workspace',
    'meet-callback',
    workspaceId,
    () => db.$transaction(async (tx) => {
      const createdMessage = await tx.message.create({
        data: {
          conversationId,
          workspaceId,
          senderId,
          content,
          msgType: MessageType.BOT,
          metadata: {
            contentFormat: 'markdown',
            messageSubtype: 'call_summary',
          },
        },
      });

      await tx.conversation.update({
        where: { conversationId },
        data: {
          replyCount: {
            increment: 1,
          },
          lastActivityAt: now,
        },
      });

      await tx.conversationParticipant.updateMany({
        where: { conversationId },
        data: { lastReplyAt: now },
      });

      return createdMessage;
    }),
  );
}

/**
 * Relocated from callRepository's setGoogleCalendarPushState. A jsonb merge rather than a
 * read-modify-write, because other flows write unrelated metadata keys and a push job that
 * round-tripped the whole object would silently drop whichever of those landed in between.
 */
export async function setCallGoogleCalendarPushState(callId: string, state: GoogleCalendarPushState): Promise<number> {
  return rawQuery(
    ['Call'],
    'call calendar push: merge one key into calls.metadata so an unrelated concurrent write is not round-tripped away',
    () => DatabaseClient.getInstance().$executeRaw`
      UPDATE "calls"
      SET "metadata" = COALESCE("metadata", '{}'::jsonb) || ${JSON.stringify({ googleCalendarPush: state })}::jsonb
      WHERE "id" = ${callId}
    `,
  );
}

/**
 * Records the entry count of the sealed transcript a call's outputs were made from, as a jsonb
 * update of that one key (an unrelated metadata write landing meanwhile is kept), and never
 * lowers it: a slower run for a shorter version cannot undo a later one.
 */
export async function recordCallSealedTranscriptEntryCount(callId: string, entryCount: number): Promise<number> {
  return rawQuery(
    ['Call'],
    'call sealed transcript: raise calls.metadata.sealedTranscriptEntryCount in place, without round-tripping the object',
    () => DatabaseClient.getInstance().$executeRaw`
      UPDATE "calls"
      SET "metadata" = jsonb_set(
        COALESCE("metadata", '{}'::jsonb),
        '{sealedTranscriptEntryCount}',
        to_jsonb(GREATEST(COALESCE(("metadata"->>'sealedTranscriptEntryCount')::int, -1), ${entryCount}::int))
      )
      WHERE "id" = ${callId}
    `,
  );
}

/**
 * Pins the master key version of an encrypted call that has not been activated yet, the first
 * time a key is handed out for it. Writes only when no version is stored, then reads the stored
 * one back, so two pods racing (for example mid-rotation, with different current versions) both
 * return the version that won and every joiner derives the same key.
 */
export async function pinCallEncryptionKeyVersion(callId: string, keyVersion: number): Promise<number | null> {
  return rawQuery(
    ['Call'],
    'call e2ee: pin the master key version once, atomically, so every joiner derives the same key',
    async () => {
      const client = DatabaseClient.getInstance();
      await client.$executeRaw`
        UPDATE "calls"
        SET "metadata" = jsonb_set("metadata", '{e2ee,keyVersion}', to_jsonb(${keyVersion}::int))
        WHERE "id" = ${callId}
          AND "metadata"->'e2ee'->>'enabled' = 'true'
          AND "metadata"->'e2ee'->'keyVersion' IS NULL
      `;
      const rows = await client.$queryRaw<Array<{ keyVersion: number | null }>>`
        SELECT ("metadata"->'e2ee'->>'keyVersion')::int AS "keyVersion" FROM "calls" WHERE "id" = ${callId}
      `;
      return rows[0]?.keyVersion ?? null;
    },
  );
}

/** Relocated from callRepository's setGoogleCalendarPushState (the clearing branch). */
export async function clearCallGoogleCalendarPushState(callId: string): Promise<number> {
  return rawQuery(
    ['Call'],
    'call calendar push: drop one key from calls.metadata without round-tripping the whole object',
    () => DatabaseClient.getInstance().$executeRaw`
        UPDATE "calls"
        SET "metadata" = COALESCE("metadata", '{}'::jsonb) - 'googleCalendarPush'
        WHERE "id" = ${callId}
      `,
  );
}

/**
 * Relocated from callRepository's appendMarkedItem: appends to calls.markedItems with `||` so
 * two concurrent appends cannot overwrite each other. Statement unchanged.
 */
export async function appendCallMarkedItem(externalId: string, item: Prisma.InputJsonValue): Promise<number> {
  return rawQuery(
    ['Call'],
    'call marked items: jsonb append so concurrent appends do not overwrite each other',
    () => DatabaseClient.getInstance().$executeRaw`
      UPDATE "calls"
      SET "markedItems" = "markedItems" || ${JSON.stringify(item)}::jsonb
      WHERE "externalId" = ${externalId}
    `,
  );
}

/**
 * Whether `userId` could have asked for the transcript of call email `emailId`: the rule the transcribe endpoint
 * applies to a request (a private desk needs membership), plus the call's agent and the ticket's reporter and
 * assignee, whom the automatic transcription after a call acts as. Runs inside the email's workspace.
 */
async function mayRequestCallTranscript(emailId: string, userId: string): Promise<boolean> {
  const email = await db.email.findUnique({
    where: { id: emailId },
    select: { conversationId: true, channelId: true, sentByUserId: true },
  });
  if (!email) return false;
  // The call's own agent, as recorded on the call email.
  if (email.sentByUserId === userId) return true;
  const ticket = email.conversationId
    ? await db.ticket.findFirst({
        where: { conversationId: email.conversationId },
        select: { channelId: true, createdBy: true, assignedTo: true },
      })
    : null;
  if (ticket && (ticket.createdBy === userId || ticket.assignedTo === userId)) return true;
  const channelId = ticket?.channelId ?? email.channelId;
  if (!channelId) return false;
  const channel = await db.channel.findUnique({ where: { id: channelId }, select: { visibility: true } });
  if (!channel) return false;
  if (channel.visibility !== 'PRIVATE') return true;
  const participant = await db.channelParticipant.findFirst({ where: { channelId, userId }, select: { id: true } });
  return participant !== null;
}

/**
 * Relocated from queues/callTranscriptionQueue.ts's processor. Background job → no request
 * context; acts as the user who asked for the transcript, in the call's workspace, so the
 * transcript attachment is stamped and written under the workspace storage key.
 *
 * The workspace is the call email row's. The job's user is accepted only when their own row is in
 * that workspace and they could have asked for this transcript; a job whose email or user does not
 * match is left alone.
 */
export async function runCallTranscriptionJob(
  job: CallTranscriptionJobData,
  attempt: number,
  maxAttempts: number,
): ReturnType<CallTranscriptionService['process']> {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'email', { id: job.emailId }).catch(() => null);
  if (!workspaceId) {
    logger.warn(`[CALL-TRANSCRIPTION] email ${job.emailId} not found — skipping`);
    return { status: 'failed', reason: 'Call not found.' };
  }
  const userWorkspaceId = await resolveWorkspaceIdFromModel(db, 'user', { id: job.userId }).catch(() => null);
  if (userWorkspaceId !== workspaceId) {
    logger.warn(
      `[CALL-TRANSCRIPTION] user ${job.userId} is not in the workspace of email ${job.emailId} — skipping`,
    );
    return { status: 'failed', reason: 'Requesting user not found in this workspace.' };
  }
  if (job.workspaceId !== workspaceId) {
    logger.warn(
      `[CALL-TRANSCRIPTION] email ${job.emailId} is in workspace ${workspaceId}; the job carried ${job.workspaceId}`,
    );
  }
  return asService(
    ['Email', 'MessageAttachment', 'Ticket', 'Channel', 'ChannelParticipant'],
    'call transcription job: background job has no request context, scope opened from the call email\'s workspace',
    job.userId,
    workspaceId,
    async () => {
      if (!(await mayRequestCallTranscript(job.emailId, job.userId))) {
        logger.warn(
          `[CALL-TRANSCRIPTION] user ${job.userId} has no access to the ticket of email ${job.emailId} — skipping`,
        );
        return { status: 'failed', reason: 'Requesting user has no access to this call.' };
      }
      // Lazy import keeps the producer (API) free of the service's dependencies.
      const { callTranscriptionService } = await import('@/services/ozonetel/callTranscriptionService');
      return callTranscriptionService.process({ ...job, workspaceId }, attempt, maxAttempts);
    },
  );
}

/**
 * Relocated from services/callRecordingService.ts's stitch. Background job → no request context;
 * acts as the user who started the recording, in the call's workspace, so the stitched MP4 is
 * stored under the workspace storage key (with storage encryption on, a write with no workspace
 * is refused).
 */
export async function uploadStitchedRecording(params: {
  startedBy: string;
  workspaceId: string;
  path: string;
  buffer: Buffer;
  contentType: string;
}): Promise<void> {
  await asService(
    [],
    'recording stitch job: background job has no request context, the MP4 is written under the call workspace storage key',
    params.startedBy,
    params.workspaceId,
    () =>
      getStorageService(config.gcs.transcriptionBucketName).uploadFileV2(params.buffer, {
        path: params.path,
        contentType: params.contentType,
      }),
  );
}
