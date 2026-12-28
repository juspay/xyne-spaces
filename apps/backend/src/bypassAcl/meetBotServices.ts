import type { Prisma } from '@prisma/client';
import { CallOrigin, CallStatus } from '@xyne/shared';
import { db } from '@/database/client';
import type { DbCall } from '@/database/db';
import { currentWorkspaceScope, type WorkspaceScope } from '@/database/tenant/context';
import { unifiedBotUserService } from '@/bots/unified/services/unified-bot-user-service';
import { inWorkspace } from './base';
import { pinCallEncryptionKeyVersion } from './callServices';
import { callEncryptionService } from '@/services/callEncryptionService';
import { forEachWorkspace } from './tenantUtils';

/**
 * Database access for the Xyne Automatic Meet bot (services/meetBotService.ts) that the table
 * ACLs can't serve: its worker and the bot's callbacks run with no user session, and a send
 * touches the bot user's carrier Call and other people's Calls. The sender's own rows in a
 * send go through their ACL instead (services/meetBotSenderQueries.ts).
 *
 * Every query runs in one workspace's scope (inWorkspace): the per-user ACLs are skipped, the
 * workspace boundary is not, so a query can't reach another tenant even if its own filter
 * were wrong. The worker's sweeps go one workspace at a time (forEachWorkspace). Nothing here
 * runs as system: a bot callback's workspace comes from its callback token.
 *
 * Each meeting the bot attends has one carrier Call (callOrigin MEET_BOT, callType
 * HEADLESS) owned by the workspace's Xyne Automatic bot user: its LiveKit room carries the
 * meeting's audio to the transcription agent. People never see it; the transcript is
 * delivered to their own calendar Calls.
 */

/** The bot's own work, as a synthetic actor (no table's per-user ACL applies to it). */
const MEET_BOT_ACTOR = 'meet-bot';

/**
 * `workspaceId`'s scope for the bot's work. The audit keeps whoever is asking when a person's
 * request led here (a send), and no one for the worker and the bot's callbacks.
 */
function botScope(workspaceId: string): WorkspaceScope {
  return { userId: MEET_BOT_ACTOR, workspaceId, auditUserId: currentWorkspaceScope()?.auditUserId ?? null };
}

/** A synced Google Calendar copy of a Meet, as the bot needs it. */
export type MeetBotCalendarCall = Pick<
  DbCall,
  'id' | 'externalId' | 'workspaceId' | 'createdByUserId' | 'title' | 'roomLink' | 'startsAt' | 'endsAt' | 'status' | 'metadata'
>;

export const CALENDAR_CALL_FIELDS = {
  id: true,
  externalId: true,
  workspaceId: true,
  createdByUserId: true,
  title: true,
  roomLink: true,
  startsAt: true,
  endsAt: true,
  status: true,
  metadata: true,
} as const;

/** One occurrence of a meeting in a workspace: what one carrier Call stands for. */
export interface MeetOccurrence {
  workspaceId: string;
  meetCode: string;
  startsAt: Date;
}

/** A Call row's workspace; every Call the bot touches has one. */
function workspaceOf(call: { id: string; workspaceId: string | null }): string {
  if (!call.workspaceId) throw new Error(`Call ${call.id} has no workspace`);
  return call.workspaceId;
}

/** Synced Google Calendar events with a Meet link that start between `from` and `to`, in every workspace. */
export async function findCalendarMeetsStarting(from: Date, to: Date): Promise<MeetBotCalendarCall[]> {
  const perWorkspace = await forEachWorkspace(
    ['Call'],
    'meet bot worker: synced Google Calendar meetings about to start, one workspace at a time',
    MEET_BOT_ACTOR,
    async () =>
      await db.call.findMany({
        where: {
          callOrigin: CallOrigin.GOOGLE_CALENDAR,
          status: CallStatus.SCHEDULED,
          roomLink: { contains: 'meet.google.com/' },
          startsAt: { gte: from, lte: to },
        },
        select: CALENDAR_CALL_FIELDS,
      }),
  );
  return perWorkspace.flat();
}

/** A synced Google Calendar meet by its external id, in its workspace: the pass's auto-join job re-reads it. */
export function findCalendarMeetByExternalId(externalId: string, workspaceId: string): Promise<MeetBotCalendarCall | null> {
  return inWorkspace(
    ['Call'],
    'meet bot: loads the calendar meet an auto-join job is for',
    botScope(workspaceId),
    async () =>
      await db.call.findFirst({
        where: { externalId, workspaceId, callOrigin: CallOrigin.GOOGLE_CALENDAR },
        select: CALENDAR_CALL_FIELDS,
      }),
  );
}

/** Every synced Google Calendar copy (one per attendee who synced) of a meeting occurrence. */
export function findCalendarCopiesOfMeeting(occurrence: MeetOccurrence): Promise<MeetBotCalendarCall[]> {
  return inWorkspace(
    ['Call'],
    "meet bot: finds every attendee's calendar copy of the meeting it attends",
    botScope(occurrence.workspaceId),
    async () =>
      await db.call.findMany({
        where: {
          workspaceId: occurrence.workspaceId,
          callOrigin: CallOrigin.GOOGLE_CALENDAR,
          roomLink: { contains: `meet.google.com/${occurrence.meetCode}` },
          startsAt: occurrence.startsAt,
          status: { not: CallStatus.CANCELLED },
        },
        select: CALENDAR_CALL_FIELDS,
      }),
  );
}

/** Sign-in emails of users in a workspace, by id (lowercase). */
export async function findUserEmails(workspaceId: string, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const users = await inWorkspace(
    ['User'],
    'meet bot: matches people to the invitees of the meeting it attends',
    botScope(workspaceId),
    async () => await db.user.findMany({ where: { workspaceId, id: { in: userIds } }, select: { id: true, email: true } }),
  );
  return new Map(users.map((user) => [user.id, user.email.trim().toLowerCase()]));
}

/** The latest carrier Call for a meeting occurrence, if the bot was ever sent to it. */
export function findMeetBotCarrier(occurrence: MeetOccurrence): Promise<DbCall | null> {
  return inWorkspace(
    ['Call'],
    'meet bot: finds the carrier call of a meeting occurrence',
    botScope(occurrence.workspaceId),
    async () =>
      await db.call.findFirst({
        where: {
          workspaceId: occurrence.workspaceId,
          callOrigin: CallOrigin.MEET_BOT,
          roomLink: `https://meet.google.com/${occurrence.meetCode}`,
          startsAt: occurrence.startsAt,
        },
        orderBy: { createdAt: 'desc' },
      }),
  );
}

/** The live carrier Call for a meeting (any occurrence), when the bot is on its way or in it. */
export function findLiveMeetBotCarrierForMeeting(workspaceId: string, meetCode: string): Promise<DbCall | null> {
  return inWorkspace(
    ['Call'],
    'meet bot: finds whether the bot is already in a meeting someone sent it to by link',
    botScope(workspaceId),
    async () =>
      await db.call.findFirst({
        where: {
          workspaceId,
          callOrigin: CallOrigin.MEET_BOT,
          roomLink: `https://meet.google.com/${meetCode}`,
          status: { in: [CallStatus.PENDING, CallStatus.ACTIVE] },
        },
        orderBy: { createdAt: 'desc' },
      }),
  );
}

/** A user's own Calls for a Google Meet they sent the bot to by link, for one occurrence. */
export function findMeetLinkCalls(occurrence: MeetOccurrence): Promise<MeetBotCalendarCall[]> {
  return inWorkspace(
    ['Call'],
    'meet bot: finds the calls of people who sent it to this meeting by link',
    botScope(occurrence.workspaceId),
    async () =>
      await db.call.findMany({
        where: {
          workspaceId: occurrence.workspaceId,
          callOrigin: CallOrigin.MEET_LINK,
          roomLink: `https://meet.google.com/${occurrence.meetCode}`,
          startsAt: occurrence.startsAt,
        },
        select: CALENDAR_CALL_FIELDS,
      }),
  );
}

/**
 * Shows the bot's progress on the link Calls of its meeting: `meetBot` on each one's
 * metadata, and the Call ENDED once the bot is done.
 */
export async function mirrorMeetBotOnLinkCalls(
  occurrence: MeetOccurrence,
  meetBot: { status: string; reason: string | null },
): Promise<void> {
  const done = meetBot.status === 'ended' || meetBot.status === 'failed';
  const now = new Date();
  await inWorkspace(
    ['Call'],
    'meet bot: shows its progress on the calls of people who sent it by link',
    botScope(occurrence.workspaceId),
    async () => {
      const calls = await db.call.findMany({
        where: {
          workspaceId: occurrence.workspaceId,
          callOrigin: CallOrigin.MEET_LINK,
          roomLink: `https://meet.google.com/${occurrence.meetCode}`,
          startsAt: occurrence.startsAt,
          status: CallStatus.ACTIVE,
        },
        select: { id: true, metadata: true },
      });
      for (const call of calls) {
        const metadata = call.metadata && typeof call.metadata === 'object' && !Array.isArray(call.metadata) ? call.metadata : {};
        const previous = (metadata as Record<string, unknown>).meetBot;
        await db.call.updateMany({
          where: { id: call.id, status: CallStatus.ACTIVE },
          data: {
            metadata: {
              ...metadata,
              meetBot: { ...(previous && typeof previous === 'object' ? previous : {}), ...meetBot, updatedAt: now.toISOString() },
            } as Prisma.InputJsonValue,
            lastActivityAt: now,
            ...(done && { status: CallStatus.ENDED, endedAt: now }),
          },
        });
      }
    },
  );
}

/** The session's call key for the bot, fetched in the carrier's workspace (its encryption call is made in that scope). */
export function meetBotCallCredentials(carrier: DbCall, transitKeyVersion: number | undefined) {
  return inWorkspace(['Call'], "meet bot: the session's call key, in the carrier's workspace", botScope(carrier.workspaceId), async () =>
    await callEncryptionService.credentialsForMeetBot(carrier, pinCallEncryptionKeyVersion, transitKeyVersion));
}

/** A carrier Call by its external id (the LiveKit room and the bot's session id), in its workspace. */
export function findMeetBotCarrierByExternalId(externalId: string, workspaceId: string): Promise<DbCall | null> {
  return inWorkspace(
    ['Call'],
    "meet bot: loads the session's carrier call",
    botScope(workspaceId),
    async () => await db.call.findFirst({ where: { externalId, workspaceId, callOrigin: CallOrigin.MEET_BOT } }),
  );
}

/** Carrier Calls the bot may still be working on, started before `before`, in every workspace. */
export async function findOpenMeetBotCarriers(before: Date): Promise<DbCall[]> {
  const perWorkspace = await forEachWorkspace(
    ['Call'],
    'meet bot worker: carrier calls whose bot may have been lost, one workspace at a time',
    MEET_BOT_ACTOR,
    async () =>
      await db.call.findMany({
        where: {
          callOrigin: CallOrigin.MEET_BOT,
          status: { in: [CallStatus.PENDING, CallStatus.ACTIVE] },
          createdAt: { lt: before },
        },
        take: 100,
      }),
  );
  return perWorkspace.flat();
}

/**
 * Carrier Calls that are closed (the note-taker pipeline ends them when the bot leaves the
 * room) while the bot's own state never reached ended or failed: the bot stopped without
 * saying so (crashed, restarted). Only recent ones, since `since`, in every workspace.
 */
export async function findClosedCarriersWithLiveBot(since: Date): Promise<DbCall[]> {
  const perWorkspace = await forEachWorkspace(
    ['Call'],
    'meet bot worker: finishes the bot state of carriers closed without it, one workspace at a time',
    MEET_BOT_ACTOR,
    async () =>
      await db.call.findMany({
        where: {
          callOrigin: CallOrigin.MEET_BOT,
          status: { in: [CallStatus.ENDED, CallStatus.CANCELLED] },
          createdAt: { gte: since },
          AND: [
            { NOT: { metadata: { path: ['meetBot', 'status'], equals: 'ended' } } },
            { NOT: { metadata: { path: ['meetBot', 'status'], equals: 'failed' } } },
          ],
        },
        take: 100,
      }),
  );
  return perWorkspace.flat();
}

export function createMeetBotCarrier(data: {
  id: string;
  externalId: string;
  workspaceId: string;
  createdByUserId: string;
  callType: string;
  title: null;
  roomLink: string;
  startsAt: Date;
  endsAt: Date | null;
  metadata: Prisma.InputJsonValue;
}): Promise<DbCall> {
  const now = new Date();
  return inWorkspace(
    ['Call'],
    'meet bot: creates the carrier call (owned by the Xyne Automatic bot user) for a meeting',
    botScope(data.workspaceId),
    async () =>
      await db.call.create({
        data: {
          ...data,
          callOrigin: CallOrigin.MEET_BOT,
          status: CallStatus.PENDING,
          channelId: null,
          timezone: 'UTC',
          isRecurring: false,
          recordingEnabled: false,
          lastActivityAt: now,
        },
      }),
  );
}

/**
 * Updates a carrier Call, only while its status is one of `fromStatuses` (when given):
 * returns null when it was not (another update got there first).
 */
export function updateMeetBotCarrier(
  carrier: Pick<DbCall, 'id' | 'workspaceId'>,
  data: Prisma.CallUpdateManyMutationInput,
  fromStatuses?: CallStatus[],
): Promise<DbCall | null> {
  const workspaceId = workspaceOf(carrier);
  return inWorkspace(['Call'], "meet bot: records the bot's progress on its carrier call", botScope(workspaceId), async () => {
    const { count } = await db.call.updateMany({
      where: { id: carrier.id, workspaceId, callOrigin: CallOrigin.MEET_BOT, ...(fromStatuses && { status: { in: fromStatuses } }) },
      data,
    });
    return count === 0 ? null : await db.call.findFirst({ where: { id: carrier.id, workspaceId } });
  });
}

/** The workspace's Xyne Automatic bot user: the owner of its carrier Calls. */
export async function findXyneAutomaticUserId(workspaceId: string): Promise<string | null> {
  const bot = await inWorkspace(
    ['User'],
    'meet bot: carrier calls belong to the workspace Xyne Automatic bot user',
    botScope(workspaceId),
    async () => await unifiedBotUserService.getBotByBotId('xyne-automatic', workspaceId),
  );
  return bot?.id ?? null;
}
