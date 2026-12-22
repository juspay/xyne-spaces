/**
 * Google Meet REST API (v2): Meet's own transcript of a meeting, and the setting that
 * makes Meet transcribe a meeting automatically.
 *
 * Calls are made as one user, with their Google Calendar connection's access token
 * (scopes: GOOGLE_MEET_TRANSCRIPT_SCOPES in api/calendar/oauth/oauth.controller.ts). Google only
 * shows a user the records of meetings they organise, and only the organiser can
 * change a meeting's settings.
 *
 * Every call goes through sendExternal (the egress gateway when it is on). Its answer is read under
 * the call's workspace keys (GATEWAY_ANSWERS.meet*): resource names, states and times as facts;
 * speaker names and entry texts sealed, composed into the call's sealed transcript
 * (meetTranscriptService), never read here.
 *
 * A transcript exists only when transcription ran in the meeting, and Google deletes
 * the entries served here 30 days after the meeting ends.
 */
import type { FieldFacts, GatewayAnswerName, UnreadableString } from '@xyne/spec';
import { sendExternal, unreadableText } from '@/services/encryption/egress';
import type { GoogleAccessToken } from '@/services/googleCalendarApi';
import { gatewayAnswerUnreadable } from '@/services/callAi/gatewayLlm';

const MEET_API = 'https://meet.googleapis.com/v2';

export class GoogleMeetApiError extends Error {
  constructor(readonly status: number) {
    // The status only: the answer may echo the meeting.
    super(`Google Meet API ${status}`);
    this.name = 'GoogleMeetApiError';
  }
}

export type MeetAutoGeneration = 'AUTO_GENERATION_TYPE_UNSPECIFIED' | 'ON' | 'OFF';

export interface MeetSpace {
  /** Resource name, `spaces/{id}`: what `patch` needs (the meeting code is only an alias). */
  name: string;
  /** The sitting in progress right now, if any: how a non-organiser learns its record id. */
  activeConference?: { conferenceRecord?: string };
  autoTranscriptionGeneration?: string;
}

/** One sitting of a meeting: a meeting code used twice has two records. */
export interface MeetConferenceRecord {
  name: string;
  startTime?: string;
  endTime?: string;
}

export interface MeetTranscript {
  name: string;
  /** FILE_GENERATED once the Google Doc exists; entries are readable from ENDED. */
  state?: string;
}

export interface MeetTranscriptEntry {
  /** `conferenceRecords/{record}/participants/{participant}`. */
  participant?: string;
  /** Sealed; absent when the entry has no text. */
  text?: UnreadableString;
  startTime?: string;
}

export interface MeetParticipant {
  name: string;
  /** The first display name Meet gives (signed-in, anonymous, phone user), sealed; null when none. */
  displayName: UnreadableString | null;
}

/** `abc-defg-hij` from a Meet link or a bare code; null when it is neither. */
export function meetCodeFrom(linkOrCode: string): string | null {
  const match = /(?:meet\.google\.com\/)?([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#]|$)/i.exec(linkOrCode.trim());
  return match ? match[1].toLowerCase() : null;
}

/** A participant's sealed display name; null for none (the transcript says "Unknown speaker"). */
export function meetParticipantName(participant: MeetParticipant | undefined): UnreadableString | null {
  return participant?.displayName ?? null;
}

type Answer = { body: Record<string, unknown>; facts: Record<string, FieldFacts>; sealed: Record<string, UnreadableString> };

function fact(facts: Record<string, FieldFacts>, path: string, name: 'resourceName' | 'externalId' | 'isoDateTime' | 'pageToken'): string | undefined {
  const value = (facts[path] as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value : undefined;
}

function hasText(facts: Record<string, FieldFacts>, path: string): boolean {
  return (facts[path] as { textIsEmpty?: boolean } | undefined)?.textIsEmpty === false;
}

/** One Meet API call, read as `answer`'s facts and sealed values under `workspaceId`'s keys. */
async function meetCall(
  accessToken: GoogleAccessToken,
  workspaceId: string,
  path: string,
  answer: GatewayAnswerName,
  init: { method?: 'GET' | 'PATCH'; body?: Record<string, unknown> } = {},
): Promise<Answer> {
  const response = await sendExternal({
    direct: { url: `${MEET_API}/${path}`, method: init.method ?? 'GET', headers: { Authorization: unreadableText`Bearer ${accessToken}` } },
    // A GET sends none; the seal takes JSON.
    body: init.body ?? {},
    workspaceId,
    timeoutMs: 30_000,
    operation: `google-meet.${answer}`,
  });
  if (response.status < 200 || response.status >= 300) throw new GoogleMeetApiError(response.status);
  const { facts, sealed } = await gatewayAnswerUnreadable(answer, response, workspaceId);
  const body = response.body && typeof response.body === 'object' ? (response.body as Record<string, unknown>) : {};
  return { body, facts, sealed };
}

/** Follows nextPageToken until the list ends (or `maxPages`, as a guard): each page's answer, in order. */
async function listAll(
  accessToken: GoogleAccessToken,
  workspaceId: string,
  path: string,
  answer: GatewayAnswerName,
  pageSize: number,
  maxPages = 50,
): Promise<Answer[]> {
  const pages: Answer[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const query = new URLSearchParams({ pageSize: String(pageSize), ...(pageToken && { pageToken }) });
    const read = await meetCall(accessToken, workspaceId, `${path}${path.includes('?') ? '&' : '?'}${query}`, answer);
    pages.push(read);
    pageToken = fact(read.facts, 'nextPageToken', 'pageToken');
    if (!pageToken) break;
  }
  return pages;
}

/** The items of `field` across `pages`, each read by `item` (its answer and its index there). */
function itemsOf<T>(pages: Answer[], field: string, item: (page: Answer, at: string, raw: unknown) => T | null): T[] {
  return pages.flatMap((page) => {
    const list = page.body[field];
    return (Array.isArray(list) ? list : []).flatMap((raw, index) => {
      const read = item(page, `${field}[${index}]`, raw);
      return read === null ? [] : [read];
    });
  });
}

function spaceOf({ facts }: Answer): MeetSpace {
  const record = fact(facts, 'activeConference.conferenceRecord', 'resourceName');
  return {
    name: fact(facts, 'name', 'resourceName') ?? '',
    ...(record && { activeConference: { conferenceRecord: record } }),
    autoTranscriptionGeneration: fact(facts, 'config.artifactConfig.transcriptionConfig.autoTranscriptionGeneration', 'externalId'),
  };
}

function recordAt(facts: Record<string, FieldFacts>, at: string): MeetConferenceRecord | null {
  const name = fact(facts, `${at}name`, 'resourceName');
  if (!name) return null;
  return { name, startTime: fact(facts, `${at}startTime`, 'isoDateTime'), endTime: fact(facts, `${at}endTime`, 'isoDateTime') };
}

export async function getMeetSpace(accessToken: GoogleAccessToken, workspaceId: string, meetingCode: string): Promise<MeetSpace> {
  return spaceOf(await meetCall(accessToken, workspaceId, `spaces/${encodeURIComponent(meetingCode)}`, 'meetSpace'));
}

/**
 * Makes Meet transcribe this meeting automatically. Only the meeting's organiser may;
 * transcription then starts when someone allowed to transcribe joins.
 */
export async function enableMeetAutoTranscription(accessToken: GoogleAccessToken, workspaceId: string, meetingCode: string): Promise<MeetSpace> {
  const space = await getMeetSpace(accessToken, workspaceId, meetingCode);
  if (space.autoTranscriptionGeneration === 'ON') return space;
  const mask = 'config.artifactConfig.transcriptionConfig.autoTranscriptionGeneration';
  return spaceOf(
    await meetCall(accessToken, workspaceId, `${space.name}?updateMask=${mask}`, 'meetSpace', {
      method: 'PATCH',
      body: { config: { artifactConfig: { transcriptionConfig: { autoTranscriptionGeneration: 'ON' } } } },
    }),
  );
}

/** Past sittings of this meeting that the user organised, newest first. */
export async function listMeetConferenceRecords(accessToken: GoogleAccessToken, workspaceId: string, meetingCode: string): Promise<MeetConferenceRecord[]> {
  const filter = encodeURIComponent(`space.meeting_code = "${meetingCode}"`);
  const pages = await listAll(accessToken, workspaceId, `conferenceRecords?filter=${filter}`, 'meetConferenceRecords', 25, 4);
  return itemsOf(pages, 'conferenceRecords', ({ facts }, at) => recordAt(facts, `${at}.`));
}

/** One sitting by its resource name. Participants may read it, unlike the organiser-only list. */
export async function getMeetConferenceRecord(accessToken: GoogleAccessToken, workspaceId: string, conferenceRecord: string): Promise<MeetConferenceRecord> {
  const read = await meetCall(accessToken, workspaceId, conferenceRecord, 'meetConferenceRecord');
  return recordAt(read.facts, '') ?? { name: conferenceRecord };
}

export async function listMeetTranscripts(accessToken: GoogleAccessToken, workspaceId: string, conferenceRecord: string): Promise<MeetTranscript[]> {
  const pages = await listAll(accessToken, workspaceId, `${conferenceRecord}/transcripts`, 'meetTranscripts', 100, 4);
  return itemsOf(pages, 'transcripts', ({ facts }, at) => {
    const name = fact(facts, `${at}.name`, 'resourceName');
    return name ? { name, state: fact(facts, `${at}.state`, 'externalId') } : null;
  });
}

export async function listMeetTranscriptEntries(accessToken: GoogleAccessToken, workspaceId: string, transcript: string): Promise<MeetTranscriptEntry[]> {
  const pages = await listAll(accessToken, workspaceId, `${transcript}/entries`, 'meetTranscriptEntries', 100, 200);
  return itemsOf(pages, 'transcriptEntries', ({ facts, sealed }, at) => ({
    participant: fact(facts, `${at}.participant`, 'resourceName'),
    ...(hasText(facts, `${at}.text`) && sealed[`${at}.text`] ? { text: sealed[`${at}.text`] } : {}),
    startTime: fact(facts, `${at}.startTime`, 'isoDateTime'),
  }));
}

export async function listMeetParticipants(accessToken: GoogleAccessToken, workspaceId: string, conferenceRecord: string): Promise<MeetParticipant[]> {
  const pages = await listAll(accessToken, workspaceId, `${conferenceRecord}/participants`, 'meetParticipants', 250, 8);
  return itemsOf(pages, 'participants', ({ facts, sealed }, at) => {
    const name = fact(facts, `${at}.name`, 'resourceName');
    if (!name) return null;
    const kind = ['signedinUser', 'anonymousUser', 'phoneUser'].find((user) => hasText(facts, `${at}.${user}.displayName`));
    return { name, displayName: kind ? (sealed[`${at}.${kind}.displayName`] ?? null) : null };
  });
}
