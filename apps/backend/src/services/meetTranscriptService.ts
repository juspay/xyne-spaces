import { AuthProvider } from '@xyne/shared';
import { processMeetTranscriptAsOwner, storeMeetTranscriptAsOwner } from '@/bypassAcl/meetTranscriptServices';
import { forEachWorkspace } from '@/bypassAcl/tenantUtils';
import { getUserIdentityData, identityRequest } from '@/bypassAcl/userServices';
import { runInRequestContext } from '@/database/tenant/context';
import {
  type MeetTranscriptCall,
  findCalendarMeetCallsEnded,
  findCalendarMeetCallsLive,
  findCalendarMeetCallsStarting,
  findGoogleCalendarSourceId,
  findMeetTranscriptCall,
  findMeetTranscriptUserIds,
} from '@/services/meetTranscriptQueries';
import { config } from '@/config/env';
import { getCalendarCredentialsBySourceId } from '@/services/calendarTokenRefresh';
import {
  GoogleMeetApiError,
  type MeetConferenceRecord,
  enableMeetAutoTranscription,
  fetchMeetTranscriptEntriesSealed,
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
import { redisService } from '@/services/redisService';
import { isEgressGatewayOn } from '@/services/encryption/egress';
import { transcriptService, type TranscriptEntry } from '@/services/transcriptService';
import { logger } from '@/utils/logger';

/**
 * Google Meet's own transcript on the organiser's calendar call. No bot joins.
 *
 * For Google Calendar meetings organised by a user who turned "Google Meet
 * transcripts" on (user_preferences.meetTranscripts), each pass (every minute,
 * queues/meetTranscriptQueue.ts):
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
  | { state: 'ready'; entries: TranscriptEntry[] }
  /**
   * Sealed mode: each transcript's entries as the egress proxy's encrypted answer (never read
   * here), and the speakers' names, for the encryption service to seal.
   */
  | { state: 'sealed'; pages: string[]; names: Record<string, string> }
  /** Nothing to save yet: the meeting hasn't run, is still running, or made no transcript. */
  | { state: 'waiting'; reason: 'no_meeting' | 'still_running' | 'no_transcript' };

/** Reads Meet's transcript of this event, as transcript entries in time order. */
export async function fetchMeetTranscript(
  accessToken: string,
  meetingCode: string,
  call: Pick<MeetTranscriptCall, 'startsAt' | 'endsAt'>,
  sealed = false,
): Promise<MeetTranscriptFetch> {
  return readMeetTranscript(accessToken, recordsOfEvent(await listMeetConferenceRecords(accessToken, meetingCode), call), sealed);
}

/**
 * Same, for an attendee: starts from the sittings captured while the meeting ran
 * (an attendee cannot list them). A sitting that can no longer be read is skipped.
 */
export async function fetchMeetTranscriptByRecords(
  accessToken: string,
  recordNames: string[],
  call: Pick<MeetTranscriptCall, 'startsAt' | 'endsAt'>,
  sealed = false,
): Promise<MeetTranscriptFetch> {
  const records: MeetConferenceRecord[] = [];
  for (const name of recordNames) {
    try {
      records.push(await getMeetConferenceRecord(accessToken, name));
    } catch (error) {
      if (!(error instanceof GoogleMeetApiError && error.status === 404)) throw error;
    }
  }
  return readMeetTranscript(accessToken, recordsOfEvent(records, call), sealed);
}

/**
 * `sealed`: the entries (what was said) are fetched by the egress proxy and come back encrypted;
 * only the sittings, the transcripts' state and the speakers' names are read here.
 */
async function readMeetTranscript(accessToken: string, records: MeetConferenceRecord[], sealed: boolean): Promise<MeetTranscriptFetch> {
  if (records.length === 0) return { state: 'waiting', reason: 'no_meeting' };
  if (records.some((record) => !record.endTime)) return { state: 'waiting', reason: 'still_running' };

  const entries: TranscriptEntry[] = [];
  const pages: string[] = [];
  const allNames: Record<string, string> = {};
  for (const record of records) {
    const transcripts = await listMeetTranscripts(accessToken, record.name);
    if (transcripts.some((transcript) => transcript.state === 'STARTED')) return { state: 'waiting', reason: 'still_running' };
    if (transcripts.length === 0) continue;
    const participants = await listMeetParticipants(accessToken, record.name);
    const names = new Map(participants.map((participant) => [participant.name, meetParticipantName(participant)]));
    if (sealed) {
      for (const [participant, name] of names) allNames[participant] = name;
      for (const transcript of transcripts) pages.push(await fetchMeetTranscriptEntriesSealed(accessToken, transcript.name));
      continue;
    }
    for (const transcript of transcripts) {
      for (const entry of await listMeetTranscriptEntries(accessToken, transcript.name)) {
        const text = entry.text?.trim();
        const startedAt = entry.startTime ? Date.parse(entry.startTime) : NaN;
        if (!text || Number.isNaN(startedAt)) continue;
        entries.push({
          user: names.get(entry.participant ?? '') ?? 'Unknown speaker',
          text,
          timestamp: startedAt / 1000,
          participant_identity: entry.participant ?? '',
        });
      }
    }
  }
  // Whether a sealed transcript has entries is known only once it is sealed (storeSealed answers null).
  if (sealed) return pages.length === 0 ? { state: 'waiting', reason: 'no_transcript' } : { state: 'sealed', pages, names: allNames };
  if (entries.length === 0) return { state: 'waiting', reason: 'no_transcript' };
  entries.sort((a, b) => a.timestamp - b.timestamp);
  return { state: 'ready', entries };
}

class MeetTranscriptService {
  get enabled(): boolean {
    return config.meetTranscripts.enabled;
  }

  async runOnce(now = new Date()): Promise<{ enabled: number; saved: number }> {
    if (!this.enabled) return { enabled: 0, saved: 0 };
    const time = now.getTime();
    // One workspace at a time, each read inside that workspace's scope.
    const perWorkspace = await forEachWorkspace(
      ['Call', 'UserPreference'],
      'meet transcript worker: synced Google Meet events and opted-in organisers, one workspace at a time',
      'meet-transcript-worker',
      async () => {
        const [starting, live, ended] = await Promise.all([
          findCalendarMeetCallsStarting(new Date(time - ENABLE_AFTER_MS), new Date(time + ENABLE_BEFORE_MS)),
          // From a sitting's earliest start before the event to its latest overrun after it.
          findCalendarMeetCallsLive(new Date(time - FETCH_UNTIL_MS), new Date(time + EARLY_START_MS)),
          findCalendarMeetCallsEnded(new Date(time - FETCH_UNTIL_MS), new Date(time - FETCH_FROM_MS)),
        ]);
        const optedIn = await findMeetTranscriptUserIds([
          ...new Set([...starting, ...live, ...ended].map((call) => call.createdByUserId)),
        ]);
        return { starting, live, ended, optedIn };
      },
    );
    const starting = perWorkspace.flatMap((w) => w.starting);
    const live = perWorkspace.flatMap((w) => w.live);
    const ended = perWorkspace.flatMap((w) => w.ended);
    const optedIn = new Set(perWorkspace.flatMap((w) => [...w.optedIn]));
    const pick = (calls: MeetTranscriptCall[], organiser: boolean | null) =>
      calls
        .filter((call) => optedIn.has(call.createdByUserId) && (organiser === null || organisesMeeting(call) === organiser))
        .slice(0, MAX_PER_PASS);

    let enabled = 0;
    for (const call of pick(starting, true)) {
      if (await this.enableTranscription(call)) enabled++;
    }
    for (const call of pick(live, false)) {
      await this.captureLiveConference(call);
    }
    let saved = 0;
    for (const call of pick(ended, null)) {
      if (await this.saveTranscript(call)) saved++;
    }
    return { enabled, saved };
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

  private async accessTokenFor(call: Pick<MeetTranscriptCall, 'createdByUserId' | 'workspaceId'>): Promise<string | null> {
    const sourceId = await this.asOrganiser(call, () => findGoogleCalendarSourceId(call.createdByUserId));
    if (!sourceId) return null;
    const credentials = await getCalendarCredentialsBySourceId(sourceId, AuthProvider.GOOGLE);
    return credentials?.accessToken ?? null;
  }

  /** Turns Meet's automatic transcription on for one upcoming meeting. True when it did. */
  private async enableTranscription(call: MeetTranscriptCall): Promise<boolean> {
    const code = meetCodeFrom(call.roomLink ?? '');
    if (!code) return false;
    // One try per meeting at a time; the key's lifetime decides when the next one is.
    if (!(await redisService.set(enableKey(call.id), 'trying', 5 * 60, true))) return false;
    const log = { callId: call.id, userId: call.createdByUserId, meetingCode: code };
    try {
      const accessToken = await this.accessTokenFor(call);
      if (!accessToken) {
        logger.warn(`${TAG} enable_skipped`, { ...log, reason: 'no_google_connection' });
        return false;
      }
      await enableMeetAutoTranscription(accessToken, code);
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
      const accessToken = await this.accessTokenFor(call);
      if (!accessToken) {
        logger.warn(`${TAG} capture_skipped`, { ...log, reason: 'no_google_connection' });
        return false;
      }
      const record = (await getMeetSpace(accessToken, code)).activeConference?.conferenceRecord;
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
    const sealed = config.internal.transcriptSealingEnabled;
    if (sealed && !isEgressGatewayOn()) {
      // Never stored as plaintext while sealing is on.
      logger.error(`${TAG} fetch_skipped`, { callId: call.id, reason: 'sealing_needs_egress_gateway' });
      return false;
    }
    // A sealed transcript leaves `transcript` empty (the object is found by its path), so a later
    // pass would fetch it again.
    if (sealed && (await transcriptService.transcriptIsSealed(call.externalId))) return false;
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
      const accessToken = await this.accessTokenFor(call);
      if (!accessToken) {
        logger.warn(`${TAG} fetch_skipped`, { ...log, reason: 'no_google_connection' });
        return false;
      }
      const result = organiser
        ? await fetchMeetTranscript(accessToken, code, call, sealed)
        : await fetchMeetTranscriptByRecords(accessToken, recordNames, call, sealed);
      if (result.state === 'waiting') {
        logger.info(`${TAG} not_ready`, { ...log, reason: result.reason });
        return false;
      }
      const full = await this.asOrganiser(call, () => findMeetTranscriptCall(call.id));
      if (!full || full.transcript) return false;
      let lines: number;
      if (result.state === 'sealed') {
        const stats = await this.asOrganiser(full, () =>
          transcriptService.storeSealedMeetTranscript(full.externalId, full.workspaceId, result.pages, result.names),
        );
        if (!stats) {
          logger.info(`${TAG} not_ready`, { ...log, reason: 'no_transcript', transcript: 'sealed' });
          return false;
        }
        lines = stats.entryCount;
      } else {
        await storeMeetTranscriptAsOwner(full, result.entries);
        lines = result.entries.length;
      }
      // Not awaited: the pipeline's AI outputs run on Claw and can take many
      // minutes, which would hold up the next passes. It attaches a plaintext transcript
      // first, so a later pass sees `full.transcript` and skips this meeting; a sealed one
      // is skipped by its stored object.
      void this.runPipeline(full, log);
      logger.info(`${TAG} transcript_saved`, { ...log, lines, transcript: result.state === 'sealed' ? 'sealed' : 'plaintext' });
      return true;
    } catch (error) {
      logger.warn(`${TAG} fetch_failed`, { ...log, error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }
}

export const meetTranscriptService = new MeetTranscriptService();
