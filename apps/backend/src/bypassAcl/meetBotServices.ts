import type { Prisma } from '@prisma/client';
import { CallOrigin, CallStatus } from '@xyne/shared';
import { db } from '@/database/client';
import type { DbCall } from '@/database/db';
import { unifiedBotUserService } from '@/bots/unified/services/unified-bot-user-service';
import { asSystem } from './base';

/**
 * Database access for the Xyne Automatic Meet bot (services/meetBotService.ts). Its worker
 * and the bot's callbacks run with no user session; user-facing reads go through the
 * caller's own ACL in the controller instead.
 *
 * Each meeting the bot attends has one carrier Call (callOrigin MEET_BOT, callType
 * HEADLESS) owned by the workspace's Xyne Automatic bot user: its LiveKit room carries the
 * meeting's audio to the transcription agent. People never see it; the transcript is
 * delivered to their own calendar Calls.
 */

/** A synced Google Calendar copy of a Meet, as the bot needs it. */
export type MeetBotCalendarCall = Pick<
  DbCall,
  'id' | 'externalId' | 'workspaceId' | 'createdByUserId' | 'title' | 'roomLink' | 'startsAt' | 'endsAt' | 'status' | 'metadata'
>;

const CALENDAR_CALL_FIELDS = {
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

/** Synced Google Calendar events with a Meet link that start between `from` and `to`. */
export function findCalendarMeetsStarting(from: Date, to: Date): Promise<MeetBotCalendarCall[]> {
  return asSystem(
    ['Call'],
    'meet bot worker has no user context; reads synced Google Calendar meetings about to start',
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
}

/** Every synced Google Calendar copy (one per attendee who synced) of a meeting occurrence. */
export function findCalendarCopiesOfMeeting(occurrence: MeetOccurrence): Promise<MeetBotCalendarCall[]> {
  return asSystem(
    ['Call'],
    "meet bot has no user context; finds every attendee's calendar copy of the meeting it attends",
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

/** The latest carrier Call for a meeting occurrence, if the bot was ever sent to it. */
export function findMeetBotCarrier(occurrence: MeetOccurrence): Promise<DbCall | null> {
  return asSystem(
    ['Call'],
    'meet bot has no user context; finds the carrier call of a meeting occurrence',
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

/** A carrier Call by its external id (the LiveKit room and the bot's session id). */
export async function findMeetBotCarrierByExternalId(externalId: string): Promise<DbCall | null> {
  const call = await asSystem(
    ['Call'],
    "meet bot callbacks have no user context; load the session's carrier call",
    async () => await db.call.findUnique({ where: { externalId } }),
  );
  return call?.callOrigin === CallOrigin.MEET_BOT ? call : null;
}

/** Carrier Calls the bot may still be working on, started before `before`. */
export function findOpenMeetBotCarriers(before: Date): Promise<DbCall[]> {
  return asSystem(
    ['Call'],
    'meet bot worker has no user context; checks carrier calls whose bot may have been lost',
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
  return asSystem(
    ['Call'],
    'meet bot has no user context; creates the carrier call (owned by the Xyne Automatic bot user) for a meeting',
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
  id: string,
  data: Prisma.CallUpdateManyMutationInput,
  fromStatuses?: CallStatus[],
): Promise<DbCall | null> {
  return asSystem(
    ['Call'],
    "meet bot has no user context; records the bot's progress on its carrier call",
    async () => {
      const { count } = await db.call.updateMany({
        where: { id, callOrigin: CallOrigin.MEET_BOT, ...(fromStatuses && { status: { in: fromStatuses } }) },
        data,
      });
      return count === 0 ? null : await db.call.findUnique({ where: { id } });
    },
  );
}

/** The workspace's Xyne Automatic bot user: the owner of its carrier Calls. */
export async function findXyneAutomaticUserId(workspaceId: string): Promise<string | null> {
  const bot = await asSystem(
    ['User'],
    'meet bot has no user context; carrier calls belong to the workspace Xyne Automatic bot user',
    async () => await unifiedBotUserService.getBotByBotId('xyne-automatic', workspaceId),
  );
  return bot?.id ?? null;
}
