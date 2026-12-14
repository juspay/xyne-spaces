import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import { CallOrigin, CallStatus, CallType, InvitationResponse } from '@xyne/shared';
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

/**
 * The user's own synced calendar Calls with a Meet link in a time window: for a link send,
 * the event that says who the meeting's invitees are (the caller matches the exact code).
 */
export function findOwnCalendarMeetsBetween(
  userId: string,
  workspaceId: string,
  meetCode: string,
  from: Date,
  to: Date,
): Promise<MeetBotCalendarCall[]> {
  return asSystem(
    ['Call'],
    "meet bot has no user context; finds the sender's own calendar event of a meeting sent by link",
    async () =>
      await db.call.findMany({
        where: {
          workspaceId,
          createdByUserId: userId,
          callOrigin: CallOrigin.GOOGLE_CALENDAR,
          roomLink: { contains: `meet.google.com/${meetCode}` },
          startsAt: { gte: from, lte: to },
          status: { not: CallStatus.CANCELLED },
        },
        select: CALENDAR_CALL_FIELDS,
      }),
  );
}

/** How many meetings a user has the bot in by link right now (their live MEET_LINK Calls). */
export function countLiveMeetLinkCalls(workspaceId: string, userId: string): Promise<number> {
  return asSystem(
    ['Call'],
    "meet bot has no user context; counts the sender's live link sends to cap them",
    async () =>
      await db.call.count({
        where: {
          workspaceId,
          createdByUserId: userId,
          callOrigin: CallOrigin.MEET_LINK,
          status: { in: [CallStatus.PENDING, CallStatus.ACTIVE] },
        },
      }),
  );
}

/** Sign-in emails of users in a workspace, by id (lowercase). */
export async function findUserEmails(workspaceId: string, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const users = await asSystem(
    ['User'],
    'meet bot has no user context; matches people to the invitees of the meeting it attends',
    async () => await db.user.findMany({ where: { workspaceId, id: { in: userIds } }, select: { id: true, email: true } }),
  );
  return new Map(users.map((user) => [user.id, user.email.trim().toLowerCase()]));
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

/** The live carrier Call for a meeting (any occurrence), when the bot is on its way or in it. */
export function findLiveMeetBotCarrierForMeeting(workspaceId: string, meetCode: string): Promise<DbCall | null> {
  return asSystem(
    ['Call'],
    'meet bot has no user context; finds whether the bot is already in a meeting someone sent it to by link',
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
  return asSystem(
    ['Call'],
    'meet bot has no user context; finds the calls of people who sent it to this meeting by link',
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
 * The user's own Call for a Google Meet they sent the bot to by link, with them as its
 * participant (the Calls lists show calls the viewer is in). ACTIVE from the start, so it
 * is at the top of Calls straight away with the bot's progress; it ends with the bot's
 * session. It has no LiveKit room of its own: the bot's carrier Call carries the audio.
 */
export async function createMeetLinkCall(data: {
  userId: string;
  workspaceId: string;
  meetCode: string;
  startsAt: Date;
  meetBot: Record<string, unknown>;
}): Promise<MeetBotCalendarCall> {
  const id = randomUUID();
  const now = new Date();
  return asSystem(
    ['Call', 'CallParticipant'],
    'the user sent the bot to a Meet by link; creates their own call for it, with them as its participant',
    async () =>
      await db.call.create({
        data: {
          id,
          externalId: randomUUID(),
          workspaceId: data.workspaceId,
          createdByUserId: data.userId,
          channelId: null,
          callType: CallType.VIDEO,
          callOrigin: CallOrigin.MEET_LINK,
          status: CallStatus.ACTIVE,
          // No title: the summary step gives it one from the transcript (it only titles
          // untitled calls); until then the dashboard shows "Google Meet (<code>)".
          title: null,
          roomLink: `https://meet.google.com/${data.meetCode}`,
          startsAt: data.startsAt,
          startedAt: now,
          timezone: 'UTC',
          isRecurring: false,
          recordingEnabled: false,
          lastActivityAt: now,
          metadata: { meetBot: data.meetBot } as Prisma.InputJsonValue,
          participants: {
            create: {
              id: randomUUID(),
              workspaceId: data.workspaceId,
              userId: data.userId,
              invitedBy: data.userId,
              invitedAt: now,
              response: InvitationResponse.ACCEPTED,
              respondedAt: now,
            },
          },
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
  await asSystem(
    ['Call'],
    "meet bot has no user context; shows its progress on the calls of people who sent it by link",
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

/**
 * Carrier Calls that are closed (the note-taker pipeline ends them when the bot leaves the
 * room) while the bot's own state never reached ended or failed: the bot stopped without
 * saying so (crashed, restarted). Only recent ones, since `since`.
 */
export function findClosedCarriersWithLiveBot(since: Date): Promise<DbCall[]> {
  return asSystem(
    ['Call'],
    'meet bot worker has no user context; finishes the bot state of carriers closed without it',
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
