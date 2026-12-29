import { CallOrigin, CallStatus } from '@xyne/shared';
import { db } from '@/database/client';
import type { DbCall } from '@/database/db';
import { getCalendarSourceType } from '@/database/repositories/externalSourceRepository';

/**
 * Reads for the Google Meet transcript worker (services/meetTranscriptService.ts). Plain queries:
 * the pass reads run once per workspace inside that workspace's scope (bypassAcl
 * forEachWorkspace); the per-call reads run as the call's organiser, under the table ACLs.
 */

export type MeetTranscriptCall = Pick<
  DbCall,
  'id' | 'externalId' | 'workspaceId' | 'createdByUserId' | 'title' | 'roomLink' | 'startsAt' | 'endsAt' | 'metadata' | 'transcript'
>;

const CALL_FIELDS = {
  id: true,
  externalId: true,
  workspaceId: true,
  createdByUserId: true,
  title: true,
  roomLink: true,
  startsAt: true,
  endsAt: true,
  metadata: true,
  transcript: true,
} as const;

const GOOGLE_MEET_CALENDAR_EVENT = {
  callOrigin: CallOrigin.GOOGLE_CALENDAR,
  status: CallStatus.SCHEDULED,
  roomLink: { contains: 'meet.google.com/' },
} as const;

/** Synced Google Calendar events with a Meet link that start between `from` and `to`. */
export function findCalendarMeetCallsStarting(from: Date, to: Date): Promise<MeetTranscriptCall[]> {
  return db.call.findMany({
    where: { ...GOOGLE_MEET_CALENDAR_EVENT, startsAt: { gte: from, lte: to } },
    select: CALL_FIELDS,
  });
}

/** Synced Google Calendar events with a Meet link that ended between `from` and `to` and have no transcript yet. */
export function findCalendarMeetCallsEnded(from: Date, to: Date): Promise<MeetTranscriptCall[]> {
  return db.call.findMany({
    where: { ...GOOGLE_MEET_CALENDAR_EVENT, endsAt: { gte: from, lte: to }, transcript: null },
    select: CALL_FIELDS,
  });
}

/** Synced Google Calendar events with a Meet link that may be running between `from` and `to`. */
export function findCalendarMeetCallsLive(from: Date, to: Date): Promise<MeetTranscriptCall[]> {
  return db.call.findMany({
    where: { ...GOOGLE_MEET_CALENDAR_EVENT, startsAt: { lte: to }, endsAt: { gte: from }, transcript: null },
    select: CALL_FIELDS,
  });
}

/** A synced Google Calendar event with a Meet link, by its external id (the pass's job re-reads it). */
export function findCalendarMeetCallByExternalId(externalId: string): Promise<MeetTranscriptCall | null> {
  return db.call.findFirst({
    where: { externalId, callOrigin: CallOrigin.GOOGLE_CALENDAR, roomLink: { contains: 'meet.google.com/' } },
    select: CALL_FIELDS,
  });
}

/** Which of these users turned "Google Meet transcripts" on. */
export async function findMeetTranscriptUserIds(userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db.userPreference.findMany({
    where: { userId: { in: userIds }, meetTranscripts: true },
    select: { userId: true },
  });
  return new Set(rows.map((row) => row.userId));
}

/** The full call row, for the transcript pipeline. Run as the call's organiser. */
export async function findMeetTranscriptCall(id: string): Promise<DbCall | null> {
  return await db.call.findUnique({ where: { id } });
}

/** The user's Google Calendar connection (its id), or null when they have none active. Run as that user. */
export async function findGoogleCalendarSourceId(userId: string): Promise<string | null> {
  const source = await db.externalSource.findFirst({
    where: { sourceType: getCalendarSourceType('GOOGLE'), ownerUserId: userId },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, isActive: true },
  });
  return source?.isActive ? source.id : null;
}
