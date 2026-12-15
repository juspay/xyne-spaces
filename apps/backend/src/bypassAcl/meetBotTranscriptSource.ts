import type { Prisma } from '@prisma/client';
import { CallOrigin } from '@xyne/shared';
import { db } from '@/database/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { inWorkspace } from './base';

/**
 * Where a call's sealed transcript is stored, for the Xyne Automatic Meet bot's meetings.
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
export const MEET_BOT_TRANSCRIPT_FROM = 'meetBotTranscriptFrom';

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

/** Points an attendee's own Call at the carrier's sealed transcript (see above). */
export async function setMeetBotTranscriptSource(
  recipient: { id: string; externalId: string; workspaceId: string | null },
  carrierExternalId: string,
): Promise<void> {
  const workspaceId = recipient.workspaceId;
  if (!workspaceId) throw new Error(`Call ${recipient.id} has no workspace`);
  await inWorkspace(
    ['Call'],
    "meet bot delivers a sealed transcript to an attendee's own call",
    { userId: MEET_BOT_ACTOR, workspaceId, auditUserId: currentWorkspaceScope()?.auditUserId ?? null },
    async () => {
      const current = await db.call.findFirst({ where: { id: recipient.id, workspaceId }, select: { metadata: true } });
      if (!current) throw new Error(`Call ${recipient.id} not found in its workspace`);
      await db.call.updateMany({
        where: { id: recipient.id, workspaceId },
        data: {
          metadata: { ...objectOf(current.metadata), [MEET_BOT_TRANSCRIPT_FROM]: carrierExternalId } as Prisma.InputJsonValue,
        },
      });
    },
  );
}

/** An attendee's own Call names the carrier whose Meet chat it reads, and how many messages it has. */
export const MEET_CHAT_FROM = 'meetChatFrom';
export const MEET_CHAT_COUNT = 'meetChatCount';

/**
 * The call whose Meet chat `callId` reads: the bot's carrier, when the call points at it and the
 * carrier lists the call as delivered to (as for a sealed transcript); null when it has none. The
 * call is read as its caller reads it; only the carrier is read in the call's workspace.
 */
export async function meetChatSourceId(callId: string): Promise<string | null> {
  const call = await db.call.findUnique({ where: { externalId: callId }, select: { workspaceId: true, metadata: true } });
  const from = objectOf(call?.metadata)[MEET_CHAT_FROM];
  const workspaceId = call?.workspaceId;
  if (!workspaceId || typeof from !== 'string' || !from) return null;
  const carrier = await inWorkspace(
    ['Call'],
    "a Meet bot attendee's call reads the meeting's chat from the bot's carrier call",
    { userId: MEET_BOT_ACTOR, workspaceId, auditUserId: currentWorkspaceScope()?.auditUserId ?? null },
    async () =>
      await db.call.findFirst({
        where: { externalId: from, workspaceId, callOrigin: CallOrigin.MEET_BOT },
        select: { metadata: true },
      }),
  );
  const deliveredTo = objectOf(objectOf(carrier?.metadata).meetBot).deliveredTo;
  return Array.isArray(deliveredTo) && deliveredTo.includes(callId) ? from : null;
}

/** Points an attendee's own Call at the carrier's Meet chat, with its message count (see above). */
export async function setMeetChatSource(
  recipient: { id: string; externalId: string; workspaceId: string | null },
  carrierExternalId: string,
  messageCount: number,
): Promise<void> {
  const workspaceId = recipient.workspaceId;
  if (!workspaceId) throw new Error(`Call ${recipient.id} has no workspace`);
  await inWorkspace(
    ['Call'],
    "meet bot delivers the meeting's chat to an attendee's own call",
    { userId: MEET_BOT_ACTOR, workspaceId, auditUserId: currentWorkspaceScope()?.auditUserId ?? null },
    async () => {
      const current = await db.call.findFirst({ where: { id: recipient.id, workspaceId }, select: { metadata: true } });
      if (!current) throw new Error(`Call ${recipient.id} not found in its workspace`);
      await db.call.updateMany({
        where: { id: recipient.id, workspaceId },
        data: {
          metadata: {
            ...objectOf(current.metadata),
            [MEET_CHAT_FROM]: carrierExternalId,
            [MEET_CHAT_COUNT]: messageCount,
          } as Prisma.InputJsonValue,
        },
      });
    },
  );
}
