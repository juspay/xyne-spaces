let mockCalls: Array<{ externalId: string }> = [];

jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));
jest.mock('@xyne/shared', () => ({ AuthProvider: { GOOGLE: 'GOOGLE' } }));
jest.mock('@/config/env', () => ({ config: { meetTranscripts: { enabled: true } } }));
jest.mock('@/services/meetTranscriptQueries', () => ({
  findMeetTranscriptUserIds: jest.fn(),
  findGoogleCalendarSourceId: jest.fn(),
  findMeetTranscriptCall: jest.fn(),
}));
// The organiser can act; their reads run straight through (the context itself is not under test).
jest.mock('@/bypassAcl/userServices', () => ({
  getUserIdentityData: jest.fn(async (id: string, workspaceId: string) => ({ id, workspaceId, role: 'MEMBER', orgRole: 'MEMBER', memberId: 'm1' })),
  identityRequest: jest.fn(() => ({})),
}));
jest.mock('@/database/tenant/context', () => ({ runInRequestContext: jest.fn((_req: unknown, fn: () => unknown) => fn()) }));
jest.mock('@/bypassAcl/meetTranscriptServices', () => ({
  // A job re-reads its call: here, from the calls the test set up.
  findMeetTranscriptCallInWorkspace: jest.fn(async (externalId: string) =>
    mockCalls.find((c: { externalId: string }) => c.externalId === externalId) ?? null,
  ),
  // As the real one: the opt-in set the test gives findMeetTranscriptUserIds.
  meetTranscriptOptedInInWorkspace: jest.fn(async (userId: string) =>
    (await jest.requireMock('@/services/meetTranscriptQueries').findMeetTranscriptUserIds([userId])).has(userId),
  ),
  // As the real ones: run the operation (here the mocked services) as the call's owner.
  storeMeetTranscriptAsOwner: jest.fn((call: { externalId: string }, entries: unknown) =>
    jest.requireMock('@/services/transcriptService').transcriptService.storeRawTranscript(call.externalId, entries),
  ),
  processMeetTranscriptAsOwner: jest.fn((call: unknown) =>
    jest.requireMock('@/services/noteTakerTranscriptService').noteTakerTranscriptService.processTranscript(call, true),
  ),
}));
jest.mock('@/services/calendarTokenRefresh', () => ({ getCalendarCredentialsBySourceId: jest.fn() }));
jest.mock('@/services/googleMeetApi', () => ({
  ...jest.requireActual('@/services/googleMeetApi'),
  enableMeetAutoTranscription: jest.fn(),
  getMeetSpace: jest.fn(),
  getMeetConferenceRecord: jest.fn(),
  listMeetConferenceRecords: jest.fn(),
  listMeetTranscripts: jest.fn(),
  listMeetTranscriptEntries: jest.fn(),
  listMeetParticipants: jest.fn(),
}));
jest.mock('@/services/noteTakerTranscriptService', () => ({
  noteTakerTranscriptService: { processTranscript: jest.fn() },
}));
jest.mock('@/services/transcriptService', () => ({ transcriptService: { storeRawTranscript: jest.fn() } }));
jest.mock('@/services/redisService', () => ({
  redisService: { set: jest.fn(), get: jest.fn(), sadd: jest.fn(), smembers: jest.fn(), expire: jest.fn() },
}));

import {
  type MeetTranscriptCall,
  findGoogleCalendarSourceId,
  findMeetTranscriptCall,
  findMeetTranscriptUserIds,
} from '@/services/meetTranscriptQueries';
import { getCalendarCredentialsBySourceId } from '@/services/calendarTokenRefresh';
import {
  GoogleMeetApiError,
  enableMeetAutoTranscription,
  getMeetConferenceRecord,
  getMeetSpace,
  listMeetConferenceRecords,
  listMeetParticipants,
  listMeetTranscriptEntries,
  listMeetTranscripts,
} from '@/services/googleMeetApi';
import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { redisService } from '@/services/redisService';
import { transcriptService } from '@/services/transcriptService';
import { type MeetTranscriptJob, fetchMeetTranscript, meetTranscriptService, organisesMeeting, recordsOfEvent } from './meetTranscriptService';

const NOW = new Date('2026-11-24T10:00:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

function call(overrides: Partial<MeetTranscriptCall> = {}): MeetTranscriptCall {
  return {
    id: 'call-1',
    externalId: overrides.id ? `gcal__${overrides.id}` : 'gcal__u1__evt',
    workspaceId: 'ws-1',
    createdByUserId: 'u1',
    title: 'Sync',
    roomLink: 'https://meet.google.com/abc-defg-hij',
    startsAt: at(-60),
    endsAt: at(-30),
    metadata: { calendarOwnerEmail: 'me@juspay.in', organizer: { email: 'me@juspay.in', self: true } },
    transcript: null,
    ...overrides,
  } as MeetTranscriptCall;
}

const record = (startMinutes: number, ended = true) => ({
  name: `conferenceRecords/r${startMinutes}`,
  startTime: at(startMinutes).toISOString(),
  ...(ended && { endTime: at(startMinutes + 30).toISOString() }),
});

beforeEach(() => {
  jest.clearAllMocks();
  mockCalls = [];
  (redisService.smembers as jest.Mock).mockResolvedValue([]);
  (redisService.sadd as jest.Mock).mockResolvedValue(1);
  (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set(['u1']));
  (findGoogleCalendarSourceId as jest.Mock).mockResolvedValue('src');
  (getCalendarCredentialsBySourceId as jest.Mock).mockResolvedValue({ accessToken: 'tok' });
  (redisService.set as jest.Mock).mockResolvedValue(true);
  (redisService.get as jest.Mock).mockResolvedValue(null);
  (listMeetParticipants as jest.Mock).mockResolvedValue([
    { name: 'conferenceRecords/r-60/participants/p1', signedinUser: { displayName: 'Asha' } },
  ]);
});

describe('organisesMeeting', () => {
  it("is true only for the organiser's own calendar copy", () => {
    expect(organisesMeeting(call())).toBe(true);
    expect(organisesMeeting(call({ metadata: { calendarOwnerEmail: 'Me@juspay.in', organizer: { email: 'me@juspay.in' } } }))).toBe(true);
    expect(organisesMeeting(call({ metadata: { calendarOwnerEmail: 'me@juspay.in', organizer: { email: 'boss@other.com' } } }))).toBe(false);
    expect(organisesMeeting(call({ metadata: null }))).toBe(false);
  });
});

describe('recordsOfEvent', () => {
  it("keeps this occurrence's sittings and drops other days' (a recurring meeting reuses its link)", () => {
    const records = [record(-60), record(-75), record(-60 - 24 * 60), record(-20)];
    expect(recordsOfEvent(records, call()).map((r) => r.name)).toEqual(['conferenceRecords/r-60', 'conferenceRecords/r-75']);
  });
});

describe('fetchMeetTranscript', () => {
  it('waits while the meeting has not run or is still running', async () => {
    (listMeetConferenceRecords as jest.Mock).mockResolvedValueOnce([]);
    await expect(fetchMeetTranscript('tok', 'abc-defg-hij', call())).resolves.toEqual({ state: 'waiting', reason: 'no_meeting' });
    (listMeetConferenceRecords as jest.Mock).mockResolvedValueOnce([record(-60, false)]);
    await expect(fetchMeetTranscript('tok', 'abc-defg-hij', call())).resolves.toEqual({ state: 'waiting', reason: 'still_running' });
  });

  it('waits when transcription was not on', async () => {
    (listMeetConferenceRecords as jest.Mock).mockResolvedValue([record(-60)]);
    (listMeetTranscripts as jest.Mock).mockResolvedValue([]);
    await expect(fetchMeetTranscript('tok', 'abc-defg-hij', call())).resolves.toEqual({ state: 'waiting', reason: 'no_transcript' });
  });

  it('returns the lines in time order with speaker names', async () => {
    (listMeetConferenceRecords as jest.Mock).mockResolvedValue([record(-60)]);
    (listMeetTranscripts as jest.Mock).mockResolvedValue([{ name: 't1', state: 'FILE_GENERATED' }]);
    (listMeetTranscriptEntries as jest.Mock).mockResolvedValue([
      { participant: 'someone-else', text: 'second', startTime: at(-50).toISOString() },
      { participant: 'conferenceRecords/r-60/participants/p1', text: ' first ', startTime: at(-55).toISOString() },
      { participant: 'x', text: '  ', startTime: at(-54).toISOString() },
    ]);
    const result = await fetchMeetTranscript('tok', 'abc-defg-hij', call());
    expect(result).toEqual({
      state: 'ready',
      entries: [
        { user: 'Asha', text: 'first', timestamp: at(-55).getTime() / 1000, participant_identity: 'conferenceRecords/r-60/participants/p1' },
        { user: 'Unknown speaker', text: 'second', timestamp: at(-50).getTime() / 1000, participant_identity: 'someone-else' },
      ],
    });
  });
});

/** Runs one job for `target` as the queue does, with `target` as the call it re-reads; counts what was done. */
async function runJob(action: MeetTranscriptJob['action'], target: MeetTranscriptCall): Promise<{ enabled: number; saved: number }> {
  mockCalls = [target];
  const done = await meetTranscriptService.runJob({ action, callId: target.externalId, workspaceId: target.workspaceId });
  return { enabled: done && action === 'enable' ? 1 : 0, saved: done && action === 'save' ? 1 : 0 };
}

describe('the per-call jobs', () => {
  it("turns transcription on for an opted-in organiser's upcoming meeting, once", async () => {
    const upcoming = call({ startsAt: at(10), endsAt: at(40) });
    await expect(runJob('enable', upcoming)).resolves.toEqual({ enabled: 1, saved: 0 });
    expect(enableMeetAutoTranscription).toHaveBeenCalledWith('tok', 'abc-defg-hij');

    (redisService.set as jest.Mock).mockResolvedValue(false); // already tried
    await expect(runJob('enable', upcoming)).resolves.toEqual({ enabled: 0, saved: 0 });
    expect(enableMeetAutoTranscription).toHaveBeenCalledTimes(1);
  });

  it('leaves users who did not opt in alone, and never changes settings for a guest', async () => {
    const guest = call({ id: 'g', startsAt: at(10), endsAt: at(40), metadata: { calendarOwnerEmail: 'me@juspay.in', organizer: { email: 'boss@other.com' } } });
    const notOptedIn = call({ id: 'n', createdByUserId: 'u2', startsAt: at(10), endsAt: at(40) });
    await expect(runJob('enable', guest)).resolves.toEqual({ enabled: 0, saved: 0 });
    await expect(runJob('enable', notOptedIn)).resolves.toEqual({ enabled: 0, saved: 0 });
    await expect(runJob('capture', notOptedIn)).resolves.toEqual({ enabled: 0, saved: 0 });
    await expect(runJob('save', notOptedIn)).resolves.toEqual({ enabled: 0, saved: 0 });
    // The organiser's own live meeting is not captured as an attendee's: Meet records it for them.
    await runJob('capture', call({ startsAt: at(-10), endsAt: at(20) }));
    expect(enableMeetAutoTranscription).not.toHaveBeenCalled();
    expect(getMeetSpace).not.toHaveBeenCalled();
    expect(listMeetConferenceRecords).not.toHaveBeenCalled();
  });

  it("captures the sitting in progress for an attendee's live meeting", async () => {
    const guest = call({ id: 'g', startsAt: at(-10), endsAt: at(20), metadata: { calendarOwnerEmail: 'me@juspay.in', organizer: { email: 'boss@other.com' } } });
    (getMeetSpace as jest.Mock).mockResolvedValue({ name: 'spaces/s', activeConference: { conferenceRecord: 'conferenceRecords/live' } });
    await runJob('capture', guest);
    expect(getMeetSpace).toHaveBeenCalledTimes(1);
    expect(redisService.sadd).toHaveBeenCalledWith('meet-transcript:records:g', 'conferenceRecords/live');
  });

  it("saves an attendee's transcript from the sittings captured during the meeting", async () => {
    const guest = call({ id: 'g', metadata: { calendarOwnerEmail: 'me@juspay.in', organizer: { email: 'boss@other.com' } } });
    const full = { ...guest, status: 'SCHEDULED' };
    (findMeetTranscriptCall as jest.Mock).mockResolvedValue(full);
    (redisService.smembers as jest.Mock).mockResolvedValue(['conferenceRecords/r-60']);
    (getMeetConferenceRecord as jest.Mock).mockResolvedValue(record(-60));
    (listMeetTranscripts as jest.Mock).mockResolvedValue([{ name: 't1', state: 'ENDED' }]);
    (listMeetTranscriptEntries as jest.Mock).mockResolvedValue([{ participant: 'p', text: 'hi', startTime: at(-55).toISOString() }]);

    await expect(runJob('save', guest)).resolves.toEqual({ enabled: 0, saved: 1 });
    expect(listMeetConferenceRecords).not.toHaveBeenCalled();
    expect(getMeetConferenceRecord).toHaveBeenCalledWith('tok', 'conferenceRecords/r-60');
    expect(noteTakerTranscriptService.processTranscript).toHaveBeenCalledWith(full, true);
  });

  it('skips an attendee meeting whose sitting was never captured', async () => {
    const guest = call({ id: 'g', metadata: { calendarOwnerEmail: 'me@juspay.in', organizer: { email: 'boss@other.com' } } });
    await expect(runJob('save', guest)).resolves.toEqual({ enabled: 0, saved: 0 });
    expect(getMeetConferenceRecord).not.toHaveBeenCalled();
  });

  it('stops trying a meeting Google refuses', async () => {
    (enableMeetAutoTranscription as jest.Mock).mockRejectedValue(new GoogleMeetApiError(403, 'no scope'));
    await expect(runJob('enable', call({ startsAt: at(10), endsAt: at(40) }))).resolves.toEqual({ enabled: 0, saved: 0 });
    expect(redisService.set).toHaveBeenCalledWith('meet-transcript:enable:call-1', 'failed', 6 * 3600);
  });

  it('saves the transcript of an ended meeting and runs the transcript pipeline', async () => {
    const full = { ...call(), status: 'SCHEDULED' };
    (findMeetTranscriptCall as jest.Mock).mockResolvedValue(full);
    (listMeetConferenceRecords as jest.Mock).mockResolvedValue([record(-60)]);
    (listMeetTranscripts as jest.Mock).mockResolvedValue([{ name: 't1', state: 'ENDED' }]);
    (listMeetTranscriptEntries as jest.Mock).mockResolvedValue([{ participant: 'p', text: 'hello', startTime: at(-55).toISOString() }]);

    await expect(runJob('save', call())).resolves.toEqual({ enabled: 0, saved: 1 });
    expect(transcriptService.storeRawTranscript).toHaveBeenCalledWith('gcal__u1__evt', [
      expect.objectContaining({ text: 'hello' }),
    ]);
    expect(noteTakerTranscriptService.processTranscript).toHaveBeenCalledWith(full, true);
  });

  it('waits longer between tries, and saves nothing while there is no transcript', async () => {
    (redisService.get as jest.Mock).mockResolvedValue('2');
    (listMeetConferenceRecords as jest.Mock).mockResolvedValue([]);
    await expect(runJob('save', call())).resolves.toEqual({ enabled: 0, saved: 0 });
    expect(redisService.set).toHaveBeenCalledWith('meet-transcript:wait:call-1', '1', 8 * 60, true);
    expect(transcriptService.storeRawTranscript).not.toHaveBeenCalled();
  });
});
