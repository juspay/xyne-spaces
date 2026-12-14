import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import { CallOrigin, CallStatus, CallType, InvitationResponse } from '@xyne/shared';
import { db } from '@/database/client';
import { CALENDAR_CALL_FIELDS, type MeetBotCalendarCall } from '@/bypassAcl/meetBotServices';

/**
 * The sender's own rows when they send Xyne Automatic to a meeting (meetBotService's sendFor
 * and sendToLink). These run in the sender's request, so they are plain queries under the
 * table ACLs, as the sender: their own calendar Calls, their own link Calls and their own
 * email. What a send needs beyond that (the bot user's carrier Call, other attendees' Calls)
 * is in bypassAcl/meetBotServices.ts.
 */

/** The sender's sign-in email (lowercase), if they have one. */
export async function findOwnEmail(userId: string): Promise<string | undefined> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  return user?.email ? user.email.trim().toLowerCase() : undefined;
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
  return db.call.findMany({
    where: {
      workspaceId,
      createdByUserId: userId,
      callOrigin: CallOrigin.GOOGLE_CALENDAR,
      roomLink: { contains: `meet.google.com/${meetCode}` },
      startsAt: { gte: from, lte: to },
      status: { not: CallStatus.CANCELLED },
    },
    select: CALENDAR_CALL_FIELDS,
  });
}

/** How many meetings a user has the bot in by link right now (their live MEET_LINK Calls). */
export function countLiveMeetLinkCalls(workspaceId: string, userId: string): Promise<number> {
  return db.call.count({
    where: {
      workspaceId,
      createdByUserId: userId,
      callOrigin: CallOrigin.MEET_LINK,
      status: { in: [CallStatus.PENDING, CallStatus.ACTIVE] },
    },
  });
}

/**
 * The user's own Call for a Google Meet they sent the bot to by link, with them as its
 * participant (the Calls lists show calls the viewer is in). ACTIVE from the start, so it
 * is at the top of Calls straight away with the bot's progress; it ends with the bot's
 * session. It has no LiveKit room of its own: the bot's carrier Call carries the audio.
 * The Calls ACL lets a user create a Call of their own with no channel.
 */
export async function createMeetLinkCall(data: {
  userId: string;
  workspaceId: string;
  meetCode: string;
  startsAt: Date;
  meetBot: Record<string, unknown>;
}): Promise<MeetBotCalendarCall> {
  const now = new Date();
  return db.call.create({
    data: {
      id: randomUUID(),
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
  });
}
