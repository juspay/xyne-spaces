import { CallOrigin } from '@xyne/shared';
import { db } from '@/database/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { inWorkspace } from './base';

/**
 * Where a call's sealed transcript is stored, for the meetings the Xyne Automatic Meet bot took
 * notes in. The bot is gone (branch feature/meet-bot-archive); its transcripts stay readable.
 *
 * The bot's carrier Call holds the meeting's one sealed transcript, under that call's own
 * transcript key (key id `transcript:<carrier>`), which only the encryption service opens. The
 * backend cannot re-seal it for each attendee, so each attendee's own Call points at it
 * (metadata.meetBotTranscriptFrom) and every sealed-transcript read of that Call reads the
 * carrier's object. Who may read is still decided on the attendee's own Call.
 *
 * A pointer counts only when the carrier lists that Call as delivered to (its
 * metadata.meetBot.deliveredTo): the carrier belongs to the bot user and no person can edit it,
 * so a pointer written onto someone's own Call by anything else is ignored.
 */
const MEET_BOT_TRANSCRIPT_FROM = 'meetBotTranscriptFrom';

function objectOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The bot's own work, as a synthetic actor (no table's per-user ACL applies to it). */
const MEET_BOT_ACTOR = 'meet-bot';

/**
 * The call whose sealed transcript `callId` reads: the bot's carrier for a delivered Meet, else
 * itself. The call is read as its caller reads it (their own access, as their other reads of
 * it); only the carrier, which belongs to the bot user, is read in the call's workspace.
 */
export async function sealedTranscriptSourceId(callId: string): Promise<string> {
  const call = await db.call.findUnique({ where: { externalId: callId }, select: { workspaceId: true, metadata: true } });
  const from = objectOf(call?.metadata)[MEET_BOT_TRANSCRIPT_FROM];
  const workspaceId = call?.workspaceId;
  if (!workspaceId || typeof from !== 'string' || from === callId) return callId;
  const carrier = await inWorkspace(
    ['Call'],
    "a Meet bot attendee's call reads the meeting's sealed transcript from the bot's carrier call",
    { userId: MEET_BOT_ACTOR, workspaceId, auditUserId: currentWorkspaceScope()?.auditUserId ?? null },
    async () =>
      await db.call.findFirst({
        where: { externalId: from, workspaceId, callOrigin: CallOrigin.MEET_BOT },
        select: { metadata: true },
      }),
  );
  const deliveredTo = objectOf(objectOf(carrier?.metadata).meetBot).deliveredTo;
  return Array.isArray(deliveredTo) && deliveredTo.includes(callId) ? from : callId;
}
