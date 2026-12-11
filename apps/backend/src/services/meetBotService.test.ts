jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));
jest.mock('@xyne/shared', () => ({
  CallStatus: { PENDING: 'PENDING', ACTIVE: 'ACTIVE', SCHEDULED: 'SCHEDULED', ENDED: 'ENDED', CANCELLED: 'CANCELLED' },
  CallType: { HEADLESS: 'HEADLESS' },
  CallOrigin: { GOOGLE_CALENDAR: 'GOOGLE_CALENDAR', MEET_BOT: 'MEET_BOT' },
}));
jest.mock('@/config/env', () => ({
  config: { meetBot: { enabled: true, url: 'http://bot:3010', apiKey: 'k'.repeat(32) } },
}));
jest.mock('@/bypassAcl/meetBotServices', () => ({
  createMeetBotCarrier: jest.fn(),
  createMeetLinkCall: jest.fn(),
  findCalendarCopiesOfMeeting: jest.fn(),
  findCalendarMeetsStarting: jest.fn(),
  findLiveMeetBotCarrierForMeeting: jest.fn(),
  findMeetBotCarrier: jest.fn(),
  findMeetBotCarrierByExternalId: jest.fn(),
  findMeetLinkCalls: jest.fn(),
  findClosedCarriersWithLiveBot: jest.fn(),
  findOpenMeetBotCarriers: jest.fn(),
  findXyneAutomaticUserId: jest.fn(),
  mirrorMeetBotOnLinkCalls: jest.fn(),
  updateMeetBotCarrier: jest.fn(),
}));
jest.mock('@/bypassAcl/meetTranscriptServices', () => ({
  processMeetTranscriptAsOwner: jest.fn(),
  storeMeetTranscriptAsOwner: jest.fn(),
}));
jest.mock('@/services/meetTranscriptQueries', () => ({
  findMeetTranscriptCall: jest.fn(),
  findMeetTranscriptUserIds: jest.fn(),
}));
jest.mock('@/services/callSttRouting', () => ({ resolveCallSttRouting: jest.fn(async () => ({ sttModel: 'stt' })) }));
jest.mock('@/services/liveKitService', () => ({
  LIVEKIT_ROOM_MAX_PARTICIPANTS: 100,
  livekitService: {
    createRoom: jest.fn(),
    deleteRoom: jest.fn(),
    dispatchTranscriptionAgentForCall: jest.fn(),
    generateAccessToken: jest.fn(async () => 'jwt'),
    getServerUrl: jest.fn(() => 'wss://livekit'),
    resolveAgentNameForUser: jest.fn(async () => 'agent-a'),
  },
}));
jest.mock('@/utils/distributedLock', () => ({
  acquireLock: jest.fn(async (key: string) => ({ key, token: 't' })),
  releaseLock: jest.fn(),
}));

import {
  createMeetBotCarrier,
  createMeetLinkCall,
  findCalendarCopiesOfMeeting,
  findCalendarMeetsStarting,
  findLiveMeetBotCarrierForMeeting,
  findMeetBotCarrier,
  findMeetBotCarrierByExternalId,
  findMeetLinkCalls,
  findClosedCarriersWithLiveBot,
  findOpenMeetBotCarriers,
  findXyneAutomaticUserId,
  mirrorMeetBotOnLinkCalls,
  updateMeetBotCarrier,
  type MeetBotCalendarCall,
} from '@/bypassAcl/meetBotServices';
import { processMeetTranscriptAsOwner, storeMeetTranscriptAsOwner } from '@/bypassAcl/meetTranscriptServices';
import { findMeetTranscriptCall, findMeetTranscriptUserIds } from '@/services/meetTranscriptQueries';
import { livekitService } from '@/services/liveKitService';
import type { DbCall } from '@/database/db';
import {
  MeetBotError,
  botIdentity,
  dispatchDecision,
  hashToken,
  isAutoJoinCandidate,
  manualSendRefusal,
  meetBotService,
  meetCodeFromLink,
  occurrenceOf,
  speakerName,
  tokenMatches,
  type MeetBotMetadata,
} from './meetBotService';

const NOW = new Date('2026-12-10T10:00:00Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

function calendarCall(overrides: Partial<MeetBotCalendarCall> = {}): MeetBotCalendarCall {
  return {
    id: 'cal-1',
    externalId: 'gcal__u1__e1',
    workspaceId: 'ws',
    createdByUserId: 'u1',
    title: null as never,
    roomLink: 'https://meet.google.com/abc-defg-hij',
    startsAt: minutes(0),
    endsAt: minutes(30),
    status: 'SCHEDULED',
    metadata: { attendees: [{ email: 'b@x.com' }] },
    ...overrides,
  } as MeetBotCalendarCall;
}

function meetBot(overrides: Partial<MeetBotMetadata> = {}): MeetBotMetadata {
  return {
    meetCode: 'abc-defg-hij',
    status: 'requested',
    reason: null,
    message: null,
    updatedAt: NOW.toISOString(),
    tokenHash: hashToken('secret-token'),
    roomCreated: false,
    requestedBy: [],
    ...overrides,
  };
}

function carrier(status: string, bot: Partial<MeetBotMetadata> = {}): DbCall {
  return {
    id: 'carrier-1',
    externalId: 'room-1',
    workspaceId: 'ws',
    createdByUserId: 'bot-user',
    status,
    startsAt: minutes(0),
    callOrigin: 'MEET_BOT',
    metadata: { meetBot: meetBot(bot) },
  } as unknown as DbCall;
}

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;

beforeEach(() => {
  jest.clearAllMocks();
  (findMeetLinkCalls as jest.Mock).mockResolvedValue([]);
  (findClosedCarriersWithLiveBot as jest.Mock).mockResolvedValue([]);
  (mirrorMeetBotOnLinkCalls as jest.Mock).mockResolvedValue(undefined);
  (updateMeetBotCarrier as jest.Mock).mockImplementation(async (id: string, data: { metadata?: unknown }) => ({
    ...carrier('PENDING'),
    id,
    ...(data.metadata ? { metadata: data.metadata } : {}),
  }));
});

describe('rules', () => {
  it('reads the meeting occurrence from a calendar copy', () => {
    expect(occurrenceOf(calendarCall())).toEqual({ workspaceId: 'ws', meetCode: 'abc-defg-hij', startsAt: minutes(0) });
    expect(occurrenceOf(calendarCall({ roomLink: 'https://zoom.us/j/1' }))).toBeNull();
    expect(occurrenceOf(calendarCall({ startsAt: null }))).toBeNull();
  });

  it('lets people send the bot from 15 minutes before until the end', () => {
    expect(manualSendRefusal(calendarCall({ startsAt: minutes(20) }), NOW)?.code).toBe('meeting_not_started');
    expect(manualSendRefusal(calendarCall({ startsAt: minutes(10) }), NOW)).toBeNull();
    expect(manualSendRefusal(calendarCall({ startsAt: minutes(-60), endsAt: minutes(-1) }), NOW)?.code).toBe('meeting_over');
    expect(manualSendRefusal(calendarCall({ status: 'CANCELLED' }), NOW)?.code).toBe('meeting_cancelled');
    expect(manualSendRefusal(calendarCall({ roomLink: null }), NOW)?.code).toBe('not_a_google_meet');
  });

  it('auto-joins Google Meet events from a minute before to five after the start', () => {
    expect(isAutoJoinCandidate(calendarCall({ startsAt: minutes(1) }), NOW)).toBe(true);
    expect(isAutoJoinCandidate(calendarCall({ startsAt: minutes(-5) }), NOW)).toBe(true);
    expect(isAutoJoinCandidate(calendarCall({ startsAt: minutes(2) }), NOW)).toBe(false);
    expect(isAutoJoinCandidate(calendarCall({ startsAt: minutes(-6) }), NOW)).toBe(false);
    // No other invitee: still sent, since people can join by the link.
    expect(isAutoJoinCandidate(calendarCall({ metadata: { attendees: [] } }), NOW)).toBe(true);
    expect(isAutoJoinCandidate(calendarCall({ metadata: {} }), NOW)).toBe(true);
    expect(isAutoJoinCandidate(calendarCall({ endsAt: minutes(13 * 60) }), NOW)).toBe(false);
    expect(isAutoJoinCandidate(calendarCall({ status: 'CANCELLED' }), NOW)).toBe(false);
  });

  it('sends one bot per occurrence and never sends it back on its own', () => {
    expect(dispatchDecision(null, false)).toBe('send');
    expect(dispatchDecision(carrier('ACTIVE', { status: 'in_call' }), false)).toBe('join');
    expect(dispatchDecision(carrier('PENDING', { status: 'waiting_room' }), true)).toBe('join');
    expect(dispatchDecision(carrier('ENDED', { status: 'ended', reason: 'alone' }), false)).toBe('skip');
    expect(dispatchDecision(carrier('ENDED', { status: 'ended', reason: 'alone' }), true)).toBe('send');
    expect(dispatchDecision(carrier('CANCELLED', { status: 'failed', reason: 'bot_busy' }), false)).toBe('send');
  });

  it('checks callback tokens against their hash', () => {
    expect(tokenMatches('secret-token', hashToken('secret-token'))).toBe(true);
    expect(tokenMatches('other', hashToken('secret-token'))).toBe(false);
  });

  it('gives speakers stable bot identities and clean names', () => {
    expect(botIdentity('p1')).toBe(botIdentity('p1'));
    expect(botIdentity('p1')).not.toBe(botIdentity('p2'));
    expect(botIdentity(null)).toBe('meet-bot-default');
    expect(botIdentity('p1').startsWith('agent-')).toBe(false);
    expect(speakerName('  Ana \n Lima ')).toBe('Ana Lima');
    expect(speakerName('')).toBe('Google Meet');
  });
});

describe('sending the bot', () => {
  beforeEach(() => {
    // Sending to a calendar meeting needs "Google Meet transcripts" on.
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set(['u1']));
  });

  it('refuses a calendar meeting while "Google Meet transcripts" is off', async () => {
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set());
    await expect(meetBotService.sendFor('u1', calendarCall(), NOW)).rejects.toMatchObject({
      status: 403,
      code: 'meet_transcripts_off',
    });
    expect(createMeetBotCarrier).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('starts a session with a fresh callback token, storing only its hash', async () => {
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(null);
    (findXyneAutomaticUserId as jest.Mock).mockResolvedValue('bot-user');
    (createMeetBotCarrier as jest.Mock).mockImplementation(async (data) => ({ ...data, status: 'PENDING' }));
    fetchMock.mockResolvedValue(new Response('{}', { status: 202 }));

    const state = await meetBotService.sendFor('u1', calendarCall(), NOW);

    expect(state.status).toBe('requested');
    const created = (createMeetBotCarrier as jest.Mock).mock.calls[0][0];
    expect(created).toMatchObject({ createdByUserId: 'bot-user', roomLink: 'https://meet.google.com/abc-defg-hij', title: null });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://bot:3010/sessions');
    const sent = JSON.parse(init.body);
    expect(sent).toMatchObject({ sessionId: created.externalId, meetingUrl: 'https://meet.google.com/abc-defg-hij' });
    expect(created.metadata.meetBot.tokenHash).toBe(hashToken(sent.callbackToken));
    expect(created.metadata.meetBot.requestedBy).toEqual(['u1']);
    expect(JSON.stringify(created)).not.toContain(sent.callbackToken);
  });

  it("refuses someone else's calendar call", async () => {
    await expect(meetBotService.sendFor('u2', calendarCall(), NOW)).rejects.toMatchObject({ status: 404 });
    expect(createMeetBotCarrier).not.toHaveBeenCalled();
  });

  it('adds the requester to a bot already in the meeting', async () => {
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(carrier('ACTIVE', { status: 'in_call', requestedBy: ['u9'] }));
    await meetBotService.sendFor('u1', calendarCall(), NOW);
    expect(createMeetBotCarrier).not.toHaveBeenCalled();
    const update = (updateMeetBotCarrier as jest.Mock).mock.calls[0][1];
    expect(update.metadata.meetBot.requestedBy).toEqual(['u9', 'u1']);
  });

  it('retires the carrier and says so when the bot is busy', async () => {
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(null);
    (findXyneAutomaticUserId as jest.Mock).mockResolvedValue('bot-user');
    (createMeetBotCarrier as jest.Mock).mockImplementation(async (data) => ({ ...data, status: 'PENDING' }));
    (findMeetBotCarrierByExternalId as jest.Mock).mockImplementation(async () => carrier('PENDING'));
    fetchMock.mockResolvedValue(new Response('{}', { status: 503 }));

    await expect(meetBotService.sendFor('u1', calendarCall(), NOW)).rejects.toMatchObject({ code: 'bot_busy', status: 503 });
    const calls = (updateMeetBotCarrier as jest.Mock).mock.calls;
    expect(calls[0][1].metadata.meetBot).toMatchObject({ status: 'failed', reason: 'bot_busy' });
    expect(calls[1][1]).toMatchObject({ status: 'CANCELLED' });
  });

  it('auto-joins once per occurrence, only for people who opted in', async () => {
    (findCalendarMeetsStarting as jest.Mock).mockResolvedValue([
      calendarCall({ id: 'a', createdByUserId: 'u1' }),
      calendarCall({ id: 'b', createdByUserId: 'u2' }),
      calendarCall({ id: 'c', createdByUserId: 'u3', roomLink: 'https://meet.google.com/xyz-wxyz-xyz' }),
    ]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set(['u1', 'u2']));
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(null);
    (findOpenMeetBotCarriers as jest.Mock).mockResolvedValue([]);
    (findXyneAutomaticUserId as jest.Mock).mockResolvedValue('bot-user');
    (createMeetBotCarrier as jest.Mock).mockImplementation(async (data) => ({ ...data, status: 'PENDING' }));
    fetchMock.mockResolvedValue(new Response('{}', { status: 202 }));

    await meetBotService.runOnce(NOW);

    expect(createMeetBotCarrier).toHaveBeenCalledTimes(1);
    expect((createMeetBotCarrier as jest.Mock).mock.calls[0][0].metadata.meetBot.requestedBy).toEqual([]);
  });
});

describe('sending the bot to a link', () => {
  it.each([
    ['https://meet.google.com/abc-defg-hij', 'abc-defg-hij'],
    ['https://meet.google.com/ABC-DEFG-HIJ?authuser=1&hs=122', 'abc-defg-hij'],
    ['meet.google.com/abc-defg-hij/', 'abc-defg-hij'],
    ['  abc-defg-hij  ', 'abc-defg-hij'],
  ])('reads the meeting code of %s', (input, code) => {
    expect(meetCodeFromLink(input)).toBe(code);
  });

  it.each([
    'https://evil.example/meet.google.com/abc-defg-hij',
    'https://meet.google.com.evil.example/abc-defg-hij',
    'https://user@meet.google.com/abc-defg-hij',
    'https://meet.google.com:8443/abc-defg-hij',
    'javascript://meet.google.com/abc-defg-hij',
    'https://meet.google.com/lookup/abc-defg-hij',
    'https://zoom.us/j/123456789',
    'not a link',
  ])('refuses %s', (input) => {
    expect(meetCodeFromLink(input)).toBeNull();
  });

  it("makes the user's own call for the meeting, listed with the bot's progress, and sends the bot", async () => {
    // A pasted link works whether or not "Google Meet transcripts" is on.
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set());
    (findLiveMeetBotCarrierForMeeting as jest.Mock).mockResolvedValue(null);
    (createMeetLinkCall as jest.Mock).mockImplementation(async (data) =>
      calendarCall({ id: 'link-call', externalId: 'link-room', createdByUserId: data.userId, startsAt: data.startsAt, endsAt: null }),
    );
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(null);
    (findXyneAutomaticUserId as jest.Mock).mockResolvedValue('bot-user');
    (createMeetBotCarrier as jest.Mock).mockImplementation(async (data) => ({ ...data, status: 'PENDING' }));
    fetchMock.mockResolvedValue(new Response('{}', { status: 202 }));

    const result = await meetBotService.sendToLink({ id: 'u1', workspaceId: 'w1' }, 'https://meet.google.com/abc-defg-hij', NOW);

    expect(result).toMatchObject({ callId: 'link-call', externalId: 'link-room', joined: false, bot: { status: 'requested' } });
    expect(createMeetLinkCall).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', workspaceId: 'w1', meetCode: 'abc-defg-hij', meetBot: expect.objectContaining({ status: 'requested' }) }),
    );
    const created = (createMeetBotCarrier as jest.Mock).mock.calls[0][0];
    expect(created.metadata.meetBot.requestedBy).toEqual(['u1']);
    expect(created.startsAt).toEqual((createMeetLinkCall as jest.Mock).mock.calls[0][0].startsAt);
  });

  it('joins the bot already in that meeting, reusing the call the user has for it', async () => {
    const live = carrier('ACTIVE', { status: 'in_call', requestedBy: ['u9'] });
    (findLiveMeetBotCarrierForMeeting as jest.Mock).mockResolvedValue(live);
    (findMeetLinkCalls as jest.Mock).mockResolvedValue([calendarCall({ id: 'mine', createdByUserId: 'u1', startsAt: live.startsAt })]);
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(live);

    const result = await meetBotService.sendToLink({ id: 'u1', workspaceId: 'w1' }, 'abc-defg-hij', NOW);

    expect(result).toMatchObject({ callId: 'mine', joined: true });
    expect(createMeetLinkCall).not.toHaveBeenCalled();
    expect(createMeetBotCarrier).not.toHaveBeenCalled();
    expect((updateMeetBotCarrier as jest.Mock).mock.calls[0][1].metadata.meetBot.requestedBy).toEqual(['u9', 'u1']);
  });

  it('refuses a link that is not a Google Meet', async () => {
    await expect(meetBotService.sendToLink({ id: 'u1', workspaceId: 'w1' }, 'https://zoom.us/j/1', NOW)).rejects.toMatchObject({
      status: 400,
      code: 'not_a_google_meet',
    });
    expect(createMeetLinkCall).not.toHaveBeenCalled();
  });
});

describe("the bot's callbacks", () => {
  it('accepts only the bot key together with that session token', async () => {
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(carrier('PENDING'));
    const key = 'k'.repeat(32);
    await expect(meetBotService.authenticate('room-1', key, 'Bearer secret-token')).resolves.toMatchObject({ id: 'carrier-1' });
    await expect(meetBotService.authenticate('room-1', 'wrong', 'Bearer secret-token')).rejects.toMatchObject({ status: 401 });
    await expect(meetBotService.authenticate('room-1', key, 'Bearer other')).rejects.toMatchObject({ status: 403 });
    await expect(meetBotService.authenticate('room-1', key, undefined)).rejects.toBeInstanceOf(MeetBotError);
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(null);
    await expect(meetBotService.authenticate('room-9', key, 'Bearer secret-token')).rejects.toMatchObject({ status: 403 });
  });

  it('makes the room and sends the agent on the first LiveKit request only', async () => {
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValueOnce(carrier('PENDING'));
    const credentials = await meetBotService.livekitCredentials(carrier('PENDING', { status: 'joining' }), { key: 'p1', name: 'Ana' });
    expect(credentials).toEqual({ livekitUrl: 'wss://livekit', token: 'jwt' });
    expect(livekitService.createRoom).toHaveBeenCalledWith(expect.objectContaining({ name: 'room-1' }));
    expect(livekitService.dispatchTranscriptionAgentForCall).toHaveBeenCalledWith('room-1', 'agent-a');
    expect(livekitService.generateAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ userIdentity: botIdentity('p1'), userName: 'Ana', roomName: 'room-1' }),
    );

    jest.clearAllMocks();
    await meetBotService.livekitCredentials(carrier('ACTIVE', { status: 'in_call', roomCreated: true }));
    expect(livekitService.createRoom).not.toHaveBeenCalled();
    await expect(meetBotService.livekitCredentials(carrier('ENDED', { status: 'ended', roomCreated: true }))).rejects.toMatchObject({
      status: 409,
    });
  });

  it('closes the room when the bot is done, so the pipeline ends the call and transcribes', async () => {
    const live = carrier('ACTIVE', { status: 'in_call', roomCreated: true });
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(live);
    await meetBotService.reportStatus(live, { status: 'ended', reason: 'meeting_ended' });
    expect(livekitService.deleteRoom).toHaveBeenCalledWith('room-1');
    expect((updateMeetBotCarrier as jest.Mock).mock.calls[0][1].metadata.meetBot).toMatchObject({
      status: 'ended',
      reason: 'meeting_ended',
    });
  });

  it('retires a carrier that never got a room', async () => {
    const pending = carrier('PENDING', { status: 'waiting_room' });
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(pending);
    await meetBotService.reportStatus(pending, { status: 'failed', reason: 'denied' });
    expect(livekitService.deleteRoom).not.toHaveBeenCalled();
    expect((updateMeetBotCarrier as jest.Mock).mock.calls[1][1]).toMatchObject({ status: 'CANCELLED' });
  });

  it("shows the bot's progress on the calls of people who sent it by link", async () => {
    const bot = carrier('PENDING', { status: 'joining' });
    await meetBotService.reportStatus(bot, { status: 'waiting_room' });
    expect(mirrorMeetBotOnLinkCalls).toHaveBeenCalledWith(
      { workspaceId: bot.workspaceId, meetCode: 'abc-defg-hij', startsAt: bot.startsAt },
      { status: 'waiting_room', reason: null },
    );
  });

  it('ignores reports after the session is over', async () => {
    await meetBotService.reportStatus(carrier('ENDED', { status: 'ended' }), { status: 'in_call' });
    expect(updateMeetBotCarrier).not.toHaveBeenCalled();
  });
});

describe('delivering the transcript', () => {
  it('goes to the calendar call of everyone with "Google Meet transcripts" on, as each of them', async () => {
    const bot = carrier('ENDED', { status: 'ended', requestedBy: ['u3'] });
    (findCalendarCopiesOfMeeting as jest.Mock).mockResolvedValue([
      calendarCall({ id: 'a', createdByUserId: 'u1' }),
      calendarCall({ id: 'b', createdByUserId: 'u2' }),
      calendarCall({ id: 'c', createdByUserId: 'u3' }),
    ]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set(['u1']));
    (findMeetTranscriptCall as jest.Mock).mockImplementation(async (id: string) => ({ id }));
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(bot);
    const entries = [{ user: 'Ana', text: 'hi', timestamp: 1, participant_identity: 'meet-bot-x' }];

    await meetBotService.deliverTranscript(bot, entries as never);

    // u3 sent the bot but has the setting off now: their calendar call gets nothing.
    expect((storeMeetTranscriptAsOwner as jest.Mock).mock.calls.map(([call]) => call.id)).toEqual(['a']);
    expect((processMeetTranscriptAsOwner as jest.Mock).mock.calls.map(([call]) => call.id)).toEqual(['a']);
  });

  it('also goes to the call of everyone who sent the bot by link', async () => {
    const bot = carrier('ENDED', { status: 'ended', requestedBy: ['u4'] });
    (findCalendarCopiesOfMeeting as jest.Mock).mockResolvedValue([]);
    (findMeetLinkCalls as jest.Mock).mockResolvedValue([calendarCall({ id: 'link', createdByUserId: 'u4' })]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set());
    (findMeetTranscriptCall as jest.Mock).mockImplementation(async (id: string) => ({ id }));
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(bot);
    const entries = [{ user: 'Ana', text: 'hi', timestamp: 1, participant_identity: 'meet-bot-x' }];

    await meetBotService.deliverTranscript(bot, entries as never);

    expect((storeMeetTranscriptAsOwner as jest.Mock).mock.calls.map(([call]) => call.id)).toEqual(['link']);
    const lastUpdate = (updateMeetBotCarrier as jest.Mock).mock.calls.at(-1)[1];
    expect(lastUpdate.metadata.transcriptEntryCount).toBe(1);
  });

  it("ends the senders' calls when the bot left without saying it was done", async () => {
    // The bot crashed or restarted mid-meeting: its last word was in_call.
    const bot = carrier('ENDED', { status: 'in_call' });
    (findCalendarCopiesOfMeeting as jest.Mock).mockResolvedValue([]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set());
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(bot);

    await meetBotService.deliverTranscript(bot, [] as never);

    expect(mirrorMeetBotOnLinkCalls).toHaveBeenCalledWith(expect.objectContaining({ meetCode: 'abc-defg-hij' }), {
      status: 'ended',
      reason: null,
    });
    const lastUpdate = (updateMeetBotCarrier as jest.Mock).mock.calls.at(-1)[1];
    expect(lastUpdate.metadata.meetBot.status).toBe('ended');
  });

  it("leaves a finished bot's state alone", async () => {
    const bot = carrier('ENDED', { status: 'ended', reason: 'alone' });
    (findCalendarCopiesOfMeeting as jest.Mock).mockResolvedValue([]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set());
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(bot);

    await meetBotService.deliverTranscript(bot, [] as never);

    expect(mirrorMeetBotOnLinkCalls).not.toHaveBeenCalled();
  });
});

describe('the sweep', () => {
  beforeEach(() => {
    (findCalendarMeetsStarting as jest.Mock).mockResolvedValue([]);
    (findOpenMeetBotCarriers as jest.Mock).mockResolvedValue([]);
  });

  it("finishes carriers closed while their bot still looked live, and the senders' calls with them", async () => {
    const inCall = { ...carrier('ENDED', { status: 'in_call' }), externalId: 'room-a' } as DbCall;
    const neverIn = { ...carrier('CANCELLED', { status: 'waiting_room' }), externalId: 'room-b' } as DbCall;
    (findClosedCarriersWithLiveBot as jest.Mock).mockResolvedValue([inCall, neverIn]);
    (findMeetBotCarrierByExternalId as jest.Mock).mockImplementation(async (id: string) =>
      id === 'room-a' ? inCall : neverIn,
    );

    await meetBotService.runOnce(NOW);

    expect((mirrorMeetBotOnLinkCalls as jest.Mock).mock.calls.map(([, state]) => state)).toEqual([
      { status: 'ended', reason: null },
      { status: 'failed', reason: 'bot_lost' },
    ]);
    // No call to the bot: the room is already over.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('closes a session the bot says ended when its last callback never arrived', async () => {
    const live = carrier('ACTIVE', { status: 'in_call' });
    (findOpenMeetBotCarriers as jest.Mock).mockResolvedValue([live]);
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(live);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ sessionId: 'room-1', status: 'ended' }), { status: 200 }));

    await meetBotService.runOnce(NOW);

    expect(mirrorMeetBotOnLinkCalls).toHaveBeenCalledWith(expect.anything(), { status: 'ended', reason: null });
  });

  it('leaves a session the bot is still running', async () => {
    const live = carrier('ACTIVE', { status: 'in_call' });
    (findOpenMeetBotCarriers as jest.Mock).mockResolvedValue([live]);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ sessionId: 'room-1', status: 'in_call' }), { status: 200 }));

    await meetBotService.runOnce(NOW);

    expect(mirrorMeetBotOnLinkCalls).not.toHaveBeenCalled();
    expect(updateMeetBotCarrier).not.toHaveBeenCalled();
  });
});
