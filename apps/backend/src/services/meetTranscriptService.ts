import { AuthProvider } from '@xyne/shared';
import {
  findMeetTranscriptCallInWorkspace,
  processMeetTranscriptAsOwner,
  storeMeetTranscriptAsOwner,
} from '@/bypassAcl/meetTranscriptServices';
import { findMeetTranscriptCandidatesPerWorkspace } from '@/bypassAcl/serviceLayerServices';
import { getUserIdentityData, identityRequest } from '@/bypassAcl/userServices';
import { runInRequestContext } from '@/database/tenant/context';
import {
  type MeetTranscriptCall,
  findGoogleCalendarSourceId,
  findMeetTranscriptCall,
} from '@/services/meetTranscriptQueries';
import { config } from '@/config/env';
import { getCalendarCredentialsBySourceId } from '@/services/calendarTokenRefresh';
import {
  GoogleMeetApiError,
  type MeetConferenceRecord,
  enableMeetAutoTranscription,
  getMeetConferenceRecord,
  getMeetSpace,
  listMeetConferenceRecords,
  listMeetParticipants,
  listMeetTranscriptEntries,
  listMeetTranscripts,
  meetCodeFrom,
  meetParticipantName,
} from '@/services/googleMeetApi';
import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import type { GoogleAccessToken } from '@/services/googleCalendarApi';
import { redisService } from '@/services/redisService';
import { runWithScopeParent } from '@/services/scopeContext';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { sealedTranscriptDocumentTemplate, type UnreadableString } from '@xyne/spec';
import { logger } from '@/utils/logger';

/** One line of Meet's transcript: its speaker and text sealed (read through the egress gateway). */
export interface SealedMeetTranscriptEntry {
  user: UnreadableString | null;
  text: UnreadableString;
  timestamp: number;
  participant_identity: string;
}

/**
 * Google Meet's own transcript on the organiser's calendar call. No bot joins.
 *
 * For Google Calendar meetings organised by a user who turned "Google Meet
 * transcripts" on (user_preferences.meetTranscripts), each pass (every minute,
 * queues/meetTranscriptQueue.ts, one job per meeting):
 *
 * 1. Before the meeting: turns Meet's automatic transcription on for it. Meet then
 *    transcribes once someone allowed to transcribe joins, and tells everyone.
 * 2. After it ends: reads Meet's transcript through the Meet REST API, stores it as
 *    the call's transcript and runs the usual transcript pipeline.
 *
 * Both use the organiser's own Google Calendar connection: only the organiser may
 * change a meeting's settings or list its records.
 *
 * Attendees (and co-hosts) who opted in get the transcript on their own calendar
 * copy too, through their own connection. They cannot list the meeting's records,
 * but participants may read a record they know, so:
 *
 * 3. While the meeting runs: reads the meeting space every couple of minutes and
 *    keeps the id of the sitting in progress (`activeConference`).
 * 4. After it ends: reads those sittings' transcripts, as in step 2.
 *
 * An attendee cannot turn transcription on; the organiser's setting or someone in the
 * meeting must. Progress is kept in Redis, not on the call, because calendar sync
 * rewrites the call's metadata.
 */

/** One job of the minute's pass, for one calendar Call named by its room name (Call.externalId). */
export interface MeetTranscriptJob {
  action: 'enable' | 'capture' | 'save';
  callId: string;
  workspaceId: string;
}

const TAG = '[MEET-TRANSCRIPT]';
const MINUTE = 60_000;

/** Turn transcription on for meetings starting from 5 min ago to 20 min ahead. */
const ENABLE_BEFORE_MS = 20 * MINUTE;
const ENABLE_AFTER_MS = 5 * MINUTE;
/** Look for a transcript from 2 min to 3 h after the scheduled end (meetings overrun). */
const FETCH_FROM_MS = 2 * MINUTE;
const FETCH_UNTIL_MS = 180 * MINUTE;
/** A sitting belongs to an event when it started from 30 min before its start to its end. */
const EARLY_START_MS = 30 * MINUTE;
/** Wait between tries for one meeting: 2, 4, 8, then every 15 minutes. */
const MAX_WAIT_MINUTES = 15;
/** Meetings handled per pass, so one pass stays well inside its minute. */
const MAX_PER_PASS = 25;
/** How often an attendee's live meeting is checked for the sitting in progress. */
const CAPTURE_EVERY_SECONDS = 2 * 60;
/** How long captured sitting ids are kept: past the last fetch try for the meeting. */
const RECORDS_TTL_SECONDS = 12 * 3600;

const enableKey = (callId: string) => `meet-transcript:enable:${callId}`;
const waitKey = (callId: string) => `meet-transcript:wait:${callId}`;
const triesKey = (callId: string) => `meet-transcript:tries:${callId}`;
const captureKey = (callId: string) => `meet-transcript:capture:${callId}`;
const recordsKey = (callId: string) => `meet-transcript:records:${callId}`;

interface CalendarCallMetadata {
  calendarOwnerEmail?: string;
  organizer?: { email?: string; self?: boolean } | null;
}

/** Whether this calendar copy belongs to the meeting's organiser. */
export function organisesMeeting(call: Pick<MeetTranscriptCall, 'metadata'>): boolean {
  const meta = (call.metadata && typeof call.metadata === 'object' ? call.metadata : {}) as CalendarCallMetadata;
  const owner = meta.calendarOwnerEmail?.trim().toLowerCase();
  const organizer = meta.organizer?.email?.trim().toLowerCase();
  return meta.organizer?.self === true || (!!owner && owner === organizer);
}

/** The sittings of the Meet link that belong to this calendar event (a link is reused by every occurrence). */
export function recordsOfEvent(
  records: MeetConferenceRecord[],
  call: Pick<MeetTranscriptCall, 'startsAt' | 'endsAt'>,
): MeetConferenceRecord[] {
  if (!call.startsAt || !call.endsAt) return [];
  const from = call.startsAt.getTime() - EARLY_START_MS;
  const to = call.endsAt.getTime();
  return records.filter((record) => {
    const started = record.startTime ? Date.parse(record.startTime) : NaN;
    return started >= from && started <= to;
  });
}

export type MeetTranscriptFetch =
  | { state: 'ready'; entries: SealedMeetTranscriptEntry[] }
  /** Nothing to save yet: the meeting hasn't run, is still running, or made no transcript. */
  | { state: 'waiting'; reason: 'no_meeting' | 'still_running' | 'no_transcript' };

/** Reads Meet's transcript of this event, as transcript entries in time order. */
export async function fetchMeetTranscript(
  accessToken: GoogleAccessToken,
  workspaceId: string,
  meetingCode: string,
  call: Pick<MeetTranscriptCall, 'startsAt' | 'endsAt'>,
): Promise<MeetTranscriptFetch> {
  return readMeetTranscript(accessToken, workspaceId, recordsOfEvent(await listMeetConferenceRecords(accessToken, workspaceId, meetingCode), call));
}

/**
 * Same, for an attendee: starts from the sittings captured while the meeting ran
 * (an attendee cannot list them). A sitting that can no longer be read is skipped.
 */
export async function fetchMeetTranscriptByRecords(
  accessToken: GoogleAccessToken,
  workspaceId: string,
  recordNames: string[],
  call: Pick<MeetTranscriptCall, 'startsAt' | 'endsAt'>,
): Promise<MeetTranscriptFetch> {
  const records: MeetConferenceRecord[] = [];
  for (const name of recordNames) {
    try {
      records.push(await getMeetConferenceRecord(accessToken, workspaceId, name));
    } catch (error) {
      if (!(error instanceof GoogleMeetApiError && error.status === 404)) throw error;
    }
  }
  return readMeetTranscript(accessToken, workspaceId, recordsOfEvent(records, call));
}

async function readMeetTranscript(accessToken: GoogleAccessToken, workspaceId: string, records: MeetConferenceRecord[]): Promise<MeetTranscriptFetch> {
  if (records.length === 0) return { state: 'waiting', reason: 'no_meeting' };
  if (records.some((record) => !record.endTime)) return { state: 'waiting', reason: 'still_running' };

  const entries: SealedMeetTranscriptEntry[] = [];
  for (const record of records) {
    const transcripts = await listMeetTranscripts(accessToken, workspaceId, record.name);
    if (transcripts.some((transcript) => transcript.state === 'STARTED')) return { state: 'waiting', reason: 'still_running' };
    if (transcripts.length === 0) continue;
    const participants = await listMeetParticipants(accessToken, workspaceId, record.name);
    const names = new Map(participants.map((participant) => [participant.name, meetParticipantName(participant)]));
    for (const transcript of transcripts) {
      for (const entry of await listMeetTranscriptEntries(accessToken, workspaceId, transcript.name)) {
        // Sealed text, trimmed when the transcript is composed; an entry with none is left out.
        const startedAt = entry.startTime ? Date.parse(entry.startTime) : NaN;
        if (!entry.text || Number.isNaN(startedAt)) continue;
        entries.push({
          // No name: the transcript says "Unknown speaker" (sealedTranscriptDocument).
          user: names.get(entry.participant ?? '') ?? null,
          text: entry.text,
          timestamp: startedAt / 1000,
          participant_identity: entry.participant ?? '',
        });
      }
    }
  }
  if (entries.length === 0) return { state: 'waiting', reason: 'no_transcript' };
  entries.sort((a, b) => a.timestamp - b.timestamp);
  return { state: 'ready', entries };
}

class MeetTranscriptService {
  get enabled(): boolean {
    return config.meetTranscripts.enabled;
  }

  /**
   * One pass's work, one job per calendar Call (by its room name, Call.externalId): turn
   * transcription on (`enable`), keep an attendee's sitting in progress (`capture`), or save the
   * transcript of an ended meeting (`save`). Only reads: the pass (in the API) queues each job
   * from its Call's workspace, and the job does the work.
   */
  async planPass(now = new Date()): Promise<MeetTranscriptJob[]> {
    if (!this.enabled) return [];
    const time = now.getTime();
    // One workspace at a time, each read inside that workspace's scope.
    const perWorkspace = await findMeetTranscriptCandidatesPerWorkspace(
      new Date(time - ENABLE_AFTER_MS),
      new Date(time + ENABLE_BEFORE_MS),
      new Date(time - FETCH_UNTIL_MS),
      new Date(time + EARLY_START_MS),
      new Date(time - FETCH_UNTIL_MS),
      new Date(time - FETCH_FROM_MS),
    );
    const starting = perWorkspace.flatMap((w) => w.starting);
    const live = perWorkspace.flatMap((w) => w.live);
    const ended = perWorkspace.flatMap((w) => w.ended);
    const optedIn = new Set(perWorkspace.flatMap((w) => [...w.optedIn]));
    const pick = (calls: MeetTranscriptCall[], organiser: boolean | null, action: MeetTranscriptJob['action']) =>
      calls
        .filter((call) => optedIn.has(call.createdByUserId) && (organiser === null || organisesMeeting(call) === organiser))
        .slice(0, MAX_PER_PASS)
        .map((call) => ({ action, callId: call.externalId, workspaceId: call.workspaceId }));
    return [...pick(starting, true, 'enable'), ...pick(live, false, 'capture'), ...pick(ended, null, 'save')];
  }

  /** One job of the pass, for the Call it names, re-read in the Call's workspace. True when it did something. */
  async runJob({ action, callId, workspaceId }: MeetTranscriptJob): Promise<boolean> {
    if (!this.enabled) return false;
    const call = await findMeetTranscriptCallInWorkspace(callId, workspaceId);
    if (!call) return false;
    if (action === 'enable') return await this.enableTranscription(call);
    if (action === 'capture') return await this.captureLiveConference(call);
    return await this.saveTranscript(call);
  }

  /**
   * `fn` as the call's organiser, under the table ACLs, the same as their own request would be.
   * Null when the organiser can no longer act in the call's workspace (missing, deactivated, left).
   */
  private async asOrganiser<T>(call: Pick<MeetTranscriptCall, 'createdByUserId' | 'workspaceId'>, fn: () => Promise<T>): Promise<T | null> {
    const identity = await getUserIdentityData(call.createdByUserId, call.workspaceId);
    if (!identity) return null;
    return runInRequestContext(identityRequest(identity), fn);
  }

  /** The organiser's Google Calendar access token and the source that holds it. */
  private async accessTokenFor(
    call: Pick<MeetTranscriptCall, 'createdByUserId' | 'workspaceId'>,
  ): Promise<{ accessToken: GoogleAccessToken; sourceId: string } | null> {
    const sourceId = await this.asOrganiser(call, () => findGoogleCalendarSourceId(call.createdByUserId));
    if (!sourceId) return null;
    const credentials = await getCalendarCredentialsBySourceId(sourceId, AuthProvider.GOOGLE);
    return credentials ? { accessToken: credentials.accessToken, sourceId } : null;
  }

  /** Turns Meet's automatic transcription on for one upcoming meeting. True when it did. */
  private async enableTranscription(call: MeetTranscriptCall): Promise<boolean> {
    const code = meetCodeFrom(call.roomLink ?? '');
    if (!code) return false;
    // One try per meeting at a time; the key's lifetime decides when the next one is.
    if (!(await redisService.set(enableKey(call.id), 'trying', 5 * 60, true))) return false;
    const log = { callId: call.id, userId: call.createdByUserId, meetingCode: code };
    try {
      const google = await this.accessTokenFor(call);
      if (!google) {
        logger.warn(`${TAG} enable_skipped`, { ...log, reason: 'no_google_connection' });
        return false;
      }
      await runWithScopeParent({ kind: 'source', id: google.sourceId }, () =>
        enableMeetAutoTranscription(google.accessToken, call.workspaceId, code),
      );
      await redisService.set(enableKey(call.id), 'on', 6 * 3600);
      logger.info(`${TAG} transcription_enabled`, log);
      return true;
    } catch (error) {
      // 403/404: the connection lacks the Meet permission (reconnect Google Calendar),
      // the plan has no transcripts, or the user doesn't own the meeting. Retrying
      // every few minutes can't fix those, so leave this meeting alone.
      const permanent = error instanceof GoogleMeetApiError && (error.status === 403 || error.status === 404);
      if (permanent) await redisService.set(enableKey(call.id), 'failed', 6 * 3600);
      logger.warn(`${TAG} enable_failed`, { ...log, permanent, error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  /** The existing transcript pipeline for a saved transcript. Never rejects. */
  private async runPipeline(
    call: Parameters<typeof noteTakerTranscriptService.processTranscript>[0],
    log: Record<string, unknown>,
  ): Promise<void> {
    try {
      await processMeetTranscriptAsOwner(call);
    } catch (error) {
      logger.error(`${TAG} process_failed`, { ...log, error: error instanceof Error ? error.message : String(error) });
    }
  }

  /**
   * For an attendee's meeting in progress: keeps the id of the sitting running now, so
   * its transcript can be read after it ends. True when it found a new one.
   */
  private async captureLiveConference(call: MeetTranscriptCall): Promise<boolean> {
    const code = meetCodeFrom(call.roomLink ?? '');
    if (!code) return false;
    if (!(await redisService.set(captureKey(call.id), 'checking', CAPTURE_EVERY_SECONDS, true))) return false;
    const log = { callId: call.id, userId: call.createdByUserId, meetingCode: code, role: 'attendee' };
    try {
      const google = await this.accessTokenFor(call);
      if (!google) {
        logger.warn(`${TAG} capture_skipped`, { ...log, reason: 'no_google_connection' });
        return false;
      }
      const space = await runWithScopeParent({ kind: 'source', id: google.sourceId }, () =>
        getMeetSpace(google.accessToken, call.workspaceId, code),
      );
      const record = space.activeConference?.conferenceRecord;
      if (!record) return false;
      const added = await redisService.sadd(recordsKey(call.id), record);
      await redisService.expire(recordsKey(call.id), RECORDS_TTL_SECONDS);
      if (added > 0) logger.info(`${TAG} sitting_captured`, { ...log, record });
      return added > 0;
    } catch (error) {
      // 403/404: Google won't show this user the meeting space (e.g. outside the
      // organiser's Workspace). Retrying every couple of minutes won't change that.
      const permanent = error instanceof GoogleMeetApiError && (error.status === 403 || error.status === 404);
      if (permanent) await redisService.set(captureKey(call.id), 'failed', 6 * 3600);
      logger.warn(`${TAG} capture_failed`, { ...log, permanent, error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  /** Fetches and saves Meet's transcript of one ended meeting. True when it was saved. */
  private async saveTranscript(call: MeetTranscriptCall): Promise<boolean> {
    const code = meetCodeFrom(call.roomLink ?? '');
    if (!code) return false;
    const organiser = organisesMeeting(call);
    // An attendee can only read sittings captured while the meeting ran.
    const recordNames = organiser ? [] : await redisService.smembers(recordsKey(call.id));
    if (!organiser && recordNames.length === 0) return false;
    const tries = Number(await redisService.get(triesKey(call.id))) || 0;
    const waitMinutes = Math.min(2 ** (tries + 1), MAX_WAIT_MINUTES);
    // Claims this try and spaces out the next one.
    if (!(await redisService.set(waitKey(call.id), '1', waitMinutes * 60, true))) return false;
    await redisService.set(triesKey(call.id), String(tries + 1), 4 * 3600);

    const log = { callId: call.id, userId: call.createdByUserId, meetingCode: code, tries: tries + 1, role: organiser ? 'organiser' : 'attendee' };
    try {
      const google = await this.accessTokenFor(call);
      if (!google) {
        logger.warn(`${TAG} fetch_skipped`, { ...log, reason: 'no_google_connection' });
        return false;
      }
      const result = await runWithScopeParent({ kind: 'source', id: google.sourceId }, () =>
        organiser
          ? fetchMeetTranscript(google.accessToken, call.workspaceId, code, call)
          : fetchMeetTranscriptByRecords(google.accessToken, call.workspaceId, recordNames, call),
      );
      if (result.state === 'waiting') {
        logger.info(`${TAG} not_ready`, { ...log, reason: result.reason });
        return false;
      }
      const full = await this.asOrganiser(call, () => findMeetTranscriptCall(call.id));
      if (!full || full.transcript) return false;
      // The transcript as the transcription agent stores one: composed from the sealed entries
      // into the call's sealed transcript object (plain JSONL with client encryption off).
      const composed = await composeSafe(
        { template: sealedTranscriptDocumentTemplate, inputs: { entries: result.entries }, container: { callId: full.externalId } },
        { workspaceId: call.workspaceId },
      );
      if (!('transcript' in composed)) throw new Error('compose returned no transcript');
      await storeMeetTranscriptAsOwner(full, composed.transcript);
      // Not awaited: the pipeline's AI outputs run on Claw and can take many
      // minutes, which would hold up the next passes. It attaches the transcript
      // first, so a later pass sees `full.transcript` and skips this meeting.
      void this.runPipeline(full, log);
      logger.info(`${TAG} transcript_saved`, { ...log, lines: result.entries.length });
      return true;
    } catch (error) {
      logger.warn(`${TAG} fetch_failed`, { ...log, error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }
}

export const meetTranscriptService = new MeetTranscriptService();
