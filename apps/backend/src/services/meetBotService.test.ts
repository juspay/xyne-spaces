jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));
jest.mock('@xyne/shared', () => ({
  CallStatus: { PENDING: 'PENDING', ACTIVE: 'ACTIVE', SCHEDULED: 'SCHEDULED', ENDED: 'ENDED', CANCELLED: 'CANCELLED' },
  CallType: { HEADLESS: 'HEADLESS' },
  CallOrigin: { GOOGLE_CALENDAR: 'GOOGLE_CALENDAR', MEET_BOT: 'MEET_BOT' },
}));
jest.mock('@/config/env', () => ({
  config: {
    meetBot: { enabled: true, url: 'http://bot:3010', apiKey: 'k'.repeat(32) },
    internal: { transcriptSealingEnabled: true, transitProxyEgressKeyVersion: 3 },
  },
}));
jest.mock('@/bypassAcl/meetBotServices', () => ({
  createMeetBotCarrier: jest.fn(),
  findCalendarCopiesOfMeeting: jest.fn(),
  findCalendarMeetsStarting: jest.fn(),
  findLiveMeetBotCarrierForMeeting: jest.fn(),
  findMeetBotCarrier: jest.fn(),
  findMeetBotCarrierByExternalId: jest.fn(),
  findMeetLinkCalls: jest.fn(),
  findClosedCarriersWithLiveBot: jest.fn(),
  findOpenMeetBotCarriers: jest.fn(),
  findUserEmails: jest.fn(),
  findXyneAutomaticUserId: jest.fn(),
  mirrorMeetBotOnLinkCalls: jest.fn(),
  updateMeetBotCarrier: jest.fn(),
}));
jest.mock('@/services/meetBotSenderQueries', () => ({
  countLiveMeetLinkCalls: jest.fn(),
  createMeetLinkCall: jest.fn(),
  findOwnCalendarMeetsBetween: jest.fn(),
  findOwnEmail: jest.fn(),
}));
jest.mock('@/bypassAcl/meetBotTranscriptSource', () => ({ setMeetBotTranscriptSource: jest.fn() }));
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
jest.mock('@/database/repositories/noteTakerCallRepository', () => ({ noteTakerCallRepository: { activateMeetBotCarrier: jest.fn() } }));
jest.mock('@/services/noteTakerTranscriptService', () => ({ noteTakerTranscriptService: { reconcileTranscript: jest.fn() } }));
const mockOpenMeetTicket = jest.fn();
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ openMeetTicket: mockOpenMeetTicket }) }));
jest.mock('@/bypassAcl/callServices', () => ({ pinCallEncryptionKeyVersion: jest.fn() }));
jest.mock('@/services/callEncryptionService', () => ({
  callEncryptionService: {
    stateForMeetBotCall: jest.fn(() => ({ enabled: true, keyVersion: 0 })),
    isUsableAgentPublicKey: jest.fn((value: string) => value === mockBotPublicKey),
    isServiceKeyedForJoin: jest.fn(async () => true),
    credentialsForMeetBot: jest.fn(async () => ({ encryptedKey: 'ENC:v1|tk-1|c2VhbGVk' })),
    sealKeyForAgent: jest.fn(() => ({ ephemeralPublicKey: 'e', nonce: 'n', ciphertext: 'c' })),
  },
}));
jest.mock('@/utils/distributedLock', () => ({
  acquireLock: jest.fn(async (key: string) => ({ key, token: 't' })),
  releaseLock: jest.fn(),
}));

const mockBotPublicKey = Buffer.alloc(32, 7).toString('base64');
const keyRequest = { publicKey: mockBotPublicKey, transitKeyVersion: 1 };

import { callEncryptionService } from '@/services/callEncryptionService';
import {
  createMeetBotCarrier,
  findCalendarCopiesOfMeeting,
  findCalendarMeetsStarting,
  findLiveMeetBotCarrierForMeeting,
  findMeetBotCarrier,
  findMeetBotCarrierByExternalId,
  findMeetLinkCalls,
  findClosedCarriersWithLiveBot,
  findOpenMeetBotCarriers,
  findUserEmails,
  findXyneAutomaticUserId,
  mirrorMeetBotOnLinkCalls,
  updateMeetBotCarrier,
  type MeetBotCalendarCall,
} from '@/bypassAcl/meetBotServices';
import { countLiveMeetLinkCalls, createMeetLinkCall, findOwnCalendarMeetsBetween, findOwnEmail } from '@/services/meetBotSenderQueries';
import { processMeetTranscriptAsOwner, storeMeetTranscriptAsOwner } from '@/bypassAcl/meetTranscriptServices';
import { setMeetBotTranscriptSource } from '@/bypassAcl/meetBotTranscriptSource';
import { findMeetTranscriptCall, findMeetTranscriptUserIds } from '@/services/meetTranscriptQueries';
import { livekitService } from '@/services/liveKitService';
import { noteTakerCallRepository } from '@/database/repositories/noteTakerCallRepository';
import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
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
    metadata: { calendarOwnerEmail: 'u1@x.com', attendees: [{ email: 'b@x.com' }] },
    ...overrides,
  } as MeetBotCalendarCall;
}

/** A callback token as the backend makes them: `<workspaceId>.<random>`. */
const SESSION_TOKEN = `ws.${'t'.repeat(43)}`;

function meetBot(overrides: Partial<MeetBotMetadata> = {}): MeetBotMetadata {
  return {
    meetCode: 'abc-defg-hij',
    status: 'requested',
    reason: null,
    message: null,
    updatedAt: NOW.toISOString(),
    tokenHash: hashToken(SESSION_TOKEN),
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
  (findOwnCalendarMeetsBetween as jest.Mock).mockResolvedValue([]);
  (countLiveMeetLinkCalls as jest.Mock).mockResolvedValue(0);
  // Everyone signs in as <id>@x.com.
  (findUserEmails as jest.Mock).mockImplementation(
    async (_ws: string, ids: string[]) => new Map(ids.map((id) => [id, `${id}@x.com`])),
  );
  (findOwnEmail as jest.Mock).mockImplementation(async (id: string) => `${id}@x.com`);
  (updateMeetBotCarrier as jest.Mock).mockImplementation(async ({ id }: { id: string }, data: { metadata?: unknown }) => ({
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
    // The token names the carrier's workspace, for the callbacks to look it up in.
    expect(sent.callbackToken).toMatch(new RegExp(`^${created.workspaceId}\\.[A-Za-z0-9_-]{43}$`));
    expect(created.metadata.meetBot.requestedBy).toEqual(['u1']);
    // Who was invited, as the sender's own calendar event lists them.
    expect(created.metadata.meetBot.invited).toEqual(['u1@x.com', 'b@x.com']);
    expect(JSON.stringify(created)).not.toContain(sent.callbackToken);
    // The bot's call is end-to-end encrypted from the start.
    expect(created.metadata.e2ee).toEqual({ enabled: true, keyVersion: 0 });
  });

  it("refuses someone else's calendar call", async () => {
    await expect(meetBotService.sendFor('u2', calendarCall(), NOW)).rejects.toMatchObject({ status: 404 });
    expect(createMeetBotCarrier).not.toHaveBeenCalled();
  });

  it('adds an invitee to the bot already in the meeting', async () => {
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(
      carrier('ACTIVE', { status: 'in_call', requestedBy: ['u9'], invited: ['u9@x.com', 'u1@x.com'] }),
    );
    await meetBotService.sendFor('u1', calendarCall(), NOW);
    expect(createMeetBotCarrier).not.toHaveBeenCalled();
    const update = (updateMeetBotCarrier as jest.Mock).mock.calls[0][1];
    expect(update.metadata.meetBot.requestedBy).toEqual(['u9', 'u1']);
  });

  it("refuses to add someone who isn't on the invite of the session already in the meeting", async () => {
    // u1's own event has the same link, but the session's invite (from u9's event) doesn't list them.
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(
      carrier('ACTIVE', { status: 'in_call', requestedBy: ['u9'], invited: ['u9@x.com', 'c@x.com'] }),
    );
    await expect(meetBotService.sendFor('u1', calendarCall(), NOW)).rejects.toMatchObject({ status: 403, code: 'not_invited' });
    expect(updateMeetBotCarrier).not.toHaveBeenCalled();
  });

  it('retires the carrier and says so when the bot is busy', async () => {
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(null);
    (findXyneAutomaticUserId as jest.Mock).mockResolvedValue('bot-user');
    (createMeetBotCarrier as jest.Mock).mockImplementation(async (data) => ({ ...data, status: 'PENDING' }));
    (findMeetBotCarrierByExternalId as jest.Mock).mockImplementation(async () => carrier('PENDING'));
    fetchMock.mockResolvedValue(new Response('{"error":"Bot is at capacity"}', { status: 503 }));

    await expect(meetBotService.sendFor('u1', calendarCall(), NOW)).rejects.toMatchObject({ code: 'bot_busy', status: 503 });
    const calls = (updateMeetBotCarrier as jest.Mock).mock.calls;
    expect(calls[0][1].metadata.meetBot).toMatchObject({ status: 'failed', reason: 'bot_busy' });
    expect(calls[1][1]).toMatchObject({ status: 'CANCELLED' });
  });

  it("doesn't call it busy when the 503 is the mesh's, with no bot running", async () => {
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(null);
    (findXyneAutomaticUserId as jest.Mock).mockResolvedValue('bot-user');
    (createMeetBotCarrier as jest.Mock).mockImplementation(async (data) => ({ ...data, status: 'PENDING' }));
    (findMeetBotCarrierByExternalId as jest.Mock).mockImplementation(async () => carrier('PENDING'));
    fetchMock.mockResolvedValue(new Response('no healthy upstream', { status: 503 }));

    await expect(meetBotService.sendFor('u1', calendarCall(), NOW)).rejects.toMatchObject({ code: 'bot_unreachable', status: 503 });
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
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(null);
    (findXyneAutomaticUserId as jest.Mock).mockResolvedValue('bot-user');
    (createMeetBotCarrier as jest.Mock).mockImplementation(async (data) => ({ ...data, status: 'PENDING' }));
    fetchMock.mockResolvedValue(new Response('{}', { status: 202 }));

    await meetBotService.runOnce(NOW);

    expect(createMeetBotCarrier).toHaveBeenCalledTimes(1);
    expect((createMeetBotCarrier as jest.Mock).mock.calls[0][0].metadata.meetBot.requestedBy).toEqual([]);
  });

  it("auto-joins with the organizer's own event as the invite list", async () => {
    (findCalendarMeetsStarting as jest.Mock).mockResolvedValue([
      calendarCall({ id: 'a', createdByUserId: 'u1', metadata: { calendarOwnerEmail: 'u1@x.com', attendees: [] } }),
      calendarCall({
        id: 'b',
        createdByUserId: 'u2',
        metadata: { calendarOwnerEmail: 'u2@x.com', organizer: { email: 'u2@x.com', self: true }, attendees: [{ email: 'u1@x.com' }] },
      }),
    ]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set(['u1', 'u2']));
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(null);
    (findOpenMeetBotCarriers as jest.Mock).mockResolvedValue([]);
    (findXyneAutomaticUserId as jest.Mock).mockResolvedValue('bot-user');
    (createMeetBotCarrier as jest.Mock).mockImplementation(async (data) => ({ ...data, status: 'PENDING' }));
    fetchMock.mockResolvedValue(new Response('{}', { status: 202 }));

    await meetBotService.runOnce(NOW);

    expect((createMeetBotCarrier as jest.Mock).mock.calls[0][0].metadata.meetBot.invited).toEqual(['u2@x.com', 'u1@x.com']);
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
    // No calendar event of their own for it: only the sender is on the invite.
    expect(created.metadata.meetBot.invited).toEqual(['u1@x.com']);
    expect(created.startsAt).toEqual((createMeetLinkCall as jest.Mock).mock.calls[0][0].startsAt);
  });

  it("takes the invite from the sender's own calendar event of that meeting", async () => {
    (findLiveMeetBotCarrierForMeeting as jest.Mock).mockResolvedValue(null);
    (findOwnCalendarMeetsBetween as jest.Mock).mockResolvedValue([
      calendarCall({ roomLink: 'https://meet.google.com/abc-defg-hij', metadata: { calendarOwnerEmail: 'u1@x.com', attendees: [{ email: 'b@x.com' }] } }),
    ]);
    (createMeetLinkCall as jest.Mock).mockImplementation(async (data) =>
      calendarCall({ id: 'link-call', createdByUserId: data.userId, startsAt: data.startsAt }),
    );
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(null);
    (findXyneAutomaticUserId as jest.Mock).mockResolvedValue('bot-user');
    (createMeetBotCarrier as jest.Mock).mockImplementation(async (data) => ({ ...data, status: 'PENDING' }));
    fetchMock.mockResolvedValue(new Response('{}', { status: 202 }));

    await meetBotService.sendToLink({ id: 'u1', workspaceId: 'w1' }, 'abc-defg-hij', NOW);

    expect((createMeetBotCarrier as jest.Mock).mock.calls[0][0].metadata.meetBot.invited).toEqual(['u1@x.com', 'b@x.com']);
  });

  it("refuses to join someone else's session for a person not on its invite, before making them a call", async () => {
    const live = carrier('ACTIVE', { status: 'in_call', requestedBy: ['u9'], invited: ['u9@x.com'] });
    (findLiveMeetBotCarrierForMeeting as jest.Mock).mockResolvedValue(live);
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(live);

    await expect(meetBotService.sendToLink({ id: 'u1', workspaceId: 'w1' }, 'abc-defg-hij', NOW)).rejects.toMatchObject({
      status: 403,
      code: 'not_invited',
    });
    expect(createMeetLinkCall).not.toHaveBeenCalled();
    expect(updateMeetBotCarrier).not.toHaveBeenCalled();
  });

  it('joins the bot already in that meeting, reusing the call the user has for it', async () => {
    const live = carrier('ACTIVE', { status: 'in_call', requestedBy: ['u9'], invited: ['u9@x.com', 'u1@x.com'] });
    (findLiveMeetBotCarrierForMeeting as jest.Mock).mockResolvedValue(live);
    (findMeetLinkCalls as jest.Mock).mockResolvedValue([calendarCall({ id: 'mine', createdByUserId: 'u1', startsAt: live.startsAt })]);
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(live);

    const result = await meetBotService.sendToLink({ id: 'u1', workspaceId: 'w1' }, 'abc-defg-hij', NOW);

    expect(result).toMatchObject({ callId: 'mine', joined: true });
    expect(createMeetLinkCall).not.toHaveBeenCalled();
    expect(createMeetBotCarrier).not.toHaveBeenCalled();
    expect((updateMeetBotCarrier as jest.Mock).mock.calls[0][1].metadata.meetBot.requestedBy).toEqual(['u9', 'u1']);
  });

  it('refuses a third meeting at once for the same person', async () => {
    (findLiveMeetBotCarrierForMeeting as jest.Mock).mockResolvedValue(null);
    (countLiveMeetLinkCalls as jest.Mock).mockResolvedValue(2);
    await expect(meetBotService.sendToLink({ id: 'u1', workspaceId: 'w1' }, 'abc-defg-hij', NOW)).rejects.toMatchObject({
      status: 429,
      code: 'too_many_meetings',
    });
    expect(createMeetLinkCall).not.toHaveBeenCalled();
  });

  it('refuses a link that is not a Google Meet', async () => {
    await expect(meetBotService.sendToLink({ id: 'u1', workspaceId: 'w1' }, 'https://zoom.us/j/1', NOW)).rejects.toMatchObject({
      status: 400,
      code: 'not_a_google_meet',
    });
    expect(createMeetLinkCall).not.toHaveBeenCalled();
  });
});

describe('taking the bot out', () => {
  beforeEach(() => {
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(carrier('ACTIVE', { status: 'in_call' }));
    fetchMock.mockResolvedValue(new Response('{}', { status: 202 }));
  });

  it.each([
    ['who started it', { startedBy: 'u1' }, {}],
    ['who sent it', { startedBy: 'u9', requestedBy: ['u1'] }, {}],
    ['the organizer', { startedBy: 'u9' }, { metadata: { calendarOwnerEmail: 'u1@x.com', organizer: { email: 'u1@x.com', self: true } } }],
  ])('lets %s remove it for everyone', async (_who, bot, own) => {
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(carrier('ACTIVE', { status: 'in_call', ...bot }));
    await meetBotService.stopFor('u1', calendarCall(own));
    expect(fetchMock).toHaveBeenCalledWith('http://bot:3010/sessions/room-1', expect.objectContaining({ method: 'DELETE' }));
  });

  it("only opts out anyone else, who then doesn't get the transcript", async () => {
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(carrier('ACTIVE', { status: 'in_call', startedBy: 'u9', invited: ['u1@x.com'] }));
    await expect(meetBotService.stopFor('u1', calendarCall())).rejects.toMatchObject({ status: 403, code: 'not_your_bot' });
    expect(fetchMock).not.toHaveBeenCalled();
    const optedOut = (updateMeetBotCarrier as jest.Mock).mock.calls[0][1].metadata.meetBot;
    expect(optedOut.optedOut).toEqual(['u1']);

    const ended = carrier('ENDED', { status: 'ended', invited: ['u1@x.com'], optedOut: ['u1'] });
    (findCalendarCopiesOfMeeting as jest.Mock).mockResolvedValue([calendarCall({ id: 'a' })]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set(['u1']));
    await meetBotService.deliverTranscript(ended, { entries: [] } as never);
    expect(storeMeetTranscriptAsOwner).not.toHaveBeenCalled();
  });
});

describe("the bot's callbacks", () => {
  it('accepts only the bot key together with that session token', async () => {
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(carrier('PENDING'));
    const key = 'k'.repeat(32);
    await expect(meetBotService.authenticate('room-1', key, `Bearer ${SESSION_TOKEN}`)).resolves.toMatchObject({ id: 'carrier-1' });
    // The carrier is looked up in the workspace the token names.
    expect(findMeetBotCarrierByExternalId).toHaveBeenCalledWith('room-1', 'ws');
    await expect(meetBotService.authenticate('room-1', 'wrong', `Bearer ${SESSION_TOKEN}`)).rejects.toMatchObject({ status: 401 });
    await expect(meetBotService.authenticate('room-1', key, 'Bearer other')).rejects.toMatchObject({ status: 403 });
    await expect(meetBotService.authenticate('room-1', key, undefined)).rejects.toBeInstanceOf(MeetBotError);
    // The token's workspace is covered by its hash: another workspace in it matches nothing.
    await expect(meetBotService.authenticate('room-1', key, `Bearer other-ws.${'t'.repeat(43)}`)).rejects.toMatchObject({ status: 403 });
    (findMeetBotCarrierByExternalId as jest.Mock).mockClear();
    await expect(meetBotService.authenticate('room-1', key, 'Bearer no-workspace')).rejects.toMatchObject({ status: 403 });
    expect(findMeetBotCarrierByExternalId).not.toHaveBeenCalled();
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(null);
    await expect(meetBotService.authenticate('room-9', key, `Bearer ${SESSION_TOKEN}`)).rejects.toMatchObject({ status: 403 });
  });

  it('makes the room and sends the agent on the first LiveKit request only', async () => {
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValueOnce(carrier('PENDING'));
    const credentials = await meetBotService.livekitCredentials(carrier('PENDING', { status: 'joining' }), { key: 'p1', name: 'Ana' }, keyRequest);
    expect(credentials).toEqual({ livekitUrl: 'wss://livekit', token: 'jwt', encrypted: true, encryptedKey: 'ENC:v1|tk-1|c2VhbGVk' });
    expect(callEncryptionService.credentialsForMeetBot).toHaveBeenCalledWith(expect.objectContaining({ externalId: 'room-1' }), expect.any(Function), 1);
    expect(livekitService.createRoom).toHaveBeenCalledWith(expect.objectContaining({ name: 'room-1' }));
    expect(livekitService.dispatchTranscriptionAgentForCall).toHaveBeenCalledWith('room-1', 'agent-a');
    expect(livekitService.generateAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ userIdentity: botIdentity('p1'), userName: 'Ana', roomName: 'room-1' }),
    );

    jest.clearAllMocks();
    await meetBotService.livekitCredentials(carrier('ACTIVE', { status: 'in_call', roomCreated: true }), undefined, keyRequest);
    expect(livekitService.createRoom).not.toHaveBeenCalled();
    await expect(
      meetBotService.livekitCredentials(carrier('ENDED', { status: 'ended', roomCreated: true }), undefined, keyRequest),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('seals a derived call key to the one-time key the bot sent', async () => {
    (callEncryptionService.credentialsForMeetBot as jest.Mock).mockResolvedValueOnce({ key: 'derived' });
    const credentials = await meetBotService.livekitCredentials(
      carrier('ACTIVE', { status: 'in_call', roomCreated: true }),
      undefined,
      { publicKey: mockBotPublicKey },
    );
    expect(callEncryptionService.sealKeyForAgent).toHaveBeenCalledWith('room-1', 'derived', mockBotPublicKey);
    expect(credentials).toMatchObject({ encrypted: true, sealedKey: { ephemeralPublicKey: 'e', nonce: 'n', ciphertext: 'c' } });
    expect(credentials).not.toHaveProperty('encryptedKey');
  });

  it('answers nothing, and makes no room, without the call key', async () => {
    const pending = carrier('PENDING', { status: 'joining' });
    (callEncryptionService.credentialsForMeetBot as jest.Mock).mockRejectedValueOnce(new Error('version not pinned'));
    await expect(meetBotService.livekitCredentials(pending, undefined, keyRequest)).rejects.toMatchObject({
      status: 503,
      code: 'call_key_unavailable',
    });
    // A carrier that isn't encrypted is never published into in clear.
    (callEncryptionService.credentialsForMeetBot as jest.Mock).mockResolvedValueOnce(undefined);
    await expect(meetBotService.livekitCredentials(pending, undefined, keyRequest)).rejects.toMatchObject({
      status: 409,
      code: 'call_not_encrypted',
    });
    await expect(meetBotService.livekitCredentials(pending, undefined, { publicKey: 'nope' })).rejects.toMatchObject({ status: 400 });
    expect(livekitService.createRoom).not.toHaveBeenCalled();
    expect(livekitService.generateAccessToken).not.toHaveBeenCalled();
  });

  it("gives the bot a ticket for the gateway's relay, and remembers that there is no room", async () => {
    const joining = carrier('PENDING', { status: 'joining' });
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(joining);
    mockOpenMeetTicket.mockResolvedValue({ ticket: 'sealed' });
    await expect(meetBotService.relayTicket(joining)).resolves.toBe('sealed');
    expect(mockOpenMeetTicket).toHaveBeenCalledWith({ workspaceId: 'ws', callId: 'room-1', proxyClient: { role: 'egress', version: 3 } });
    expect((updateMeetBotCarrier as jest.Mock).mock.calls[0][1].metadata.meetBot.relayed).toBe(true);
    expect(livekitService.createRoom).not.toHaveBeenCalled();
  });

  it('gives no ticket for a call the gateway could not transcribe, or that is over', async () => {
    const joining = carrier('PENDING', { status: 'joining' });
    (callEncryptionService.isServiceKeyedForJoin as jest.Mock).mockResolvedValueOnce(false);
    await expect(meetBotService.relayTicket(joining)).rejects.toMatchObject({ status: 409, code: 'not_service_keyed' });
    mockOpenMeetTicket.mockRejectedValueOnce(new Error('down'));
    await expect(meetBotService.relayTicket(joining)).rejects.toMatchObject({ status: 503 });
    await expect(meetBotService.relayTicket(carrier('ENDED', { status: 'ended' }))).rejects.toMatchObject({ status: 409, code: 'session_over' });
    expect(updateMeetBotCarrier).not.toHaveBeenCalled();
  });

  it('runs a relayed meeting without a room, and takes what was stored if no transcript comes', async () => {
    jest.useFakeTimers();
    try {
      const joining = carrier('PENDING', { status: 'joining', relayed: true });
      await meetBotService.reportStatus(joining, { status: 'waiting_room' });
      expect(noteTakerCallRepository.activateMeetBotCarrier).not.toHaveBeenCalled();
      await meetBotService.reportStatus(joining, { status: 'in_call' });
      expect(noteTakerCallRepository.activateMeetBotCarrier).toHaveBeenCalledWith(joining, expect.any(Date));

      const live = carrier('ACTIVE', { status: 'in_call', relayed: true });
      (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(live);
      await meetBotService.reportStatus(live, { status: 'ended', reason: 'meeting_ended' });
      expect(livekitService.deleteRoom).not.toHaveBeenCalled();
      expect((updateMeetBotCarrier as jest.Mock).mock.calls.at(-1)[1]).toMatchObject({ status: 'ENDED' });
      expect(noteTakerTranscriptService.reconcileTranscript).not.toHaveBeenCalled();
      jest.runAllTimers();
      expect(noteTakerTranscriptService.reconcileTranscript).toHaveBeenCalledWith('room-1');
    } finally {
      jest.useRealTimers();
    }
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

  it('forgets the callback token when the session closes', async () => {
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(carrier('PENDING'));
    (findMeetBotCarrier as jest.Mock).mockResolvedValue(carrier('PENDING', { startedBy: 'u1' }));
    fetchMock.mockResolvedValue(new Response('{}', { status: 404 }));
    await meetBotService.stopFor('u1', calendarCall());
    expect((updateMeetBotCarrier as jest.Mock).mock.calls[0][1].metadata.meetBot.tokenHash).toBe('');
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
  it('goes to the calendar call of every invitee with "Google Meet transcripts" on, as each of them', async () => {
    const bot = carrier('ENDED', { status: 'ended', requestedBy: ['u3'], invited: ['u1@x.com', 'u2@x.com', 'u3@x.com'] });
    (findCalendarCopiesOfMeeting as jest.Mock).mockResolvedValue([
      calendarCall({ id: 'a', createdByUserId: 'u1' }),
      calendarCall({ id: 'b', createdByUserId: 'u2', metadata: { calendarOwnerEmail: 'u2@x.com' } }),
      calendarCall({ id: 'c', createdByUserId: 'u3', metadata: { calendarOwnerEmail: 'u3@x.com' } }),
    ]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set(['u1']));
    (findMeetTranscriptCall as jest.Mock).mockImplementation(async (id: string) => ({ id }));
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(bot);
    const entries = [{ user: 'Ana', text: 'hi', timestamp: 1, participant_identity: 'meet-bot-x' }];

    await meetBotService.deliverTranscript(bot, { entries: entries } as never);

    // u3 sent the bot but has the setting off now: their calendar call gets nothing.
    expect((storeMeetTranscriptAsOwner as jest.Mock).mock.calls.map(([call]) => call.id)).toEqual(['a']);
    expect((processMeetTranscriptAsOwner as jest.Mock).mock.calls.map(([call]) => call.id)).toEqual(['a']);
  });

  it("skips a copy whose owner isn't on the invite, or that isn't exactly this meeting", async () => {
    const bot = carrier('ENDED', { status: 'ended', invited: ['u1@x.com'] });
    (findCalendarCopiesOfMeeting as jest.Mock).mockResolvedValue([
      calendarCall({ id: 'invited', createdByUserId: 'u1' }),
      // Same link and time in an event of their own making: not on the session's invite.
      calendarCall({ id: 'own-event', createdByUserId: 'u5', metadata: { calendarOwnerEmail: 'u5@x.com', attendees: [{ email: 'u1@x.com' }] } }),
      // Merely mentions the code (the query matches the link loosely).
      calendarCall({ id: 'mentions', createdByUserId: 'u1', roomLink: 'https://example.com/?next=meet.google.com/abc-defg-hij' }),
    ]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set(['u1', 'u5']));
    (findMeetTranscriptCall as jest.Mock).mockImplementation(async (id: string) => ({ id }));
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(bot);

    await meetBotService.deliverTranscript(bot, { entries: [{ user: 'Ana', text: 'hi', timestamp: 1 }] } as never);

    expect((storeMeetTranscriptAsOwner as jest.Mock).mock.calls.map(([call]) => call.id)).toEqual(['invited']);
  });

  it('gives a session from before invite lists only to its senders', async () => {
    const bot = carrier('ENDED', { status: 'ended', requestedBy: ['u4'] });
    (findCalendarCopiesOfMeeting as jest.Mock).mockResolvedValue([calendarCall({ id: 'a', createdByUserId: 'u1' })]);
    (findMeetLinkCalls as jest.Mock).mockResolvedValue([
      calendarCall({ id: 'link-4', createdByUserId: 'u4' }),
      calendarCall({ id: 'link-6', createdByUserId: 'u6' }),
    ]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set(['u1']));
    (findMeetTranscriptCall as jest.Mock).mockImplementation(async (id: string) => ({ id }));
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(bot);

    await meetBotService.deliverTranscript(bot, { entries: [{ user: 'Ana', text: 'hi', timestamp: 1 }] } as never);

    expect((storeMeetTranscriptAsOwner as jest.Mock).mock.calls.map(([call]) => call.id)).toEqual(['link-4']);
  });

  it('delivers a sealed transcript by pointing each invitee at the carrier, never copying it', async () => {
    const bot = carrier('ENDED', { status: 'ended', invited: ['u1@x.com'] });
    (findCalendarCopiesOfMeeting as jest.Mock).mockResolvedValue([
      calendarCall({ id: 'a', externalId: 'gcal-a', createdByUserId: 'u1' }),
      calendarCall({ id: 'b', externalId: 'gcal-b', createdByUserId: 'u5', metadata: { calendarOwnerEmail: 'u5@x.com' } }),
    ]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set(['u1', 'u5']));
    (findMeetTranscriptCall as jest.Mock).mockImplementation(async (id: string) => ({ id }));
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(bot);
    const sealed = { callId: 'room-1', sealed: 'WEVGMQ==', nonce: 'n', stats: { entryCount: 7 } };

    await meetBotService.deliverTranscript(bot, { sealed } as never);

    // The carrier names the invitee's call before the call points at it.
    const updates = (updateMeetBotCarrier as jest.Mock).mock.calls.map(([, data]) => data.metadata);
    expect(updates[0].meetBot.deliveredTo).toEqual(['gcal-a']);
    expect(setMeetBotTranscriptSource).toHaveBeenCalledTimes(1);
    expect(setMeetBotTranscriptSource).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), 'room-1');
    expect(storeMeetTranscriptAsOwner).not.toHaveBeenCalled();
    expect((processMeetTranscriptAsOwner as jest.Mock).mock.calls.map(([call]) => call.id)).toEqual(['a']);
    expect(updates.at(-1).transcriptEntryCount).toBe(7);
  });

  it('also goes to the call of everyone who sent the bot by link', async () => {
    const bot = carrier('ENDED', { status: 'ended', requestedBy: ['u4'] });
    (findCalendarCopiesOfMeeting as jest.Mock).mockResolvedValue([]);
    (findMeetLinkCalls as jest.Mock).mockResolvedValue([calendarCall({ id: 'link', createdByUserId: 'u4' })]);
    (findMeetTranscriptUserIds as jest.Mock).mockResolvedValue(new Set());
    (findMeetTranscriptCall as jest.Mock).mockImplementation(async (id: string) => ({ id }));
    (findMeetBotCarrierByExternalId as jest.Mock).mockResolvedValue(bot);
    const entries = [{ user: 'Ana', text: 'hi', timestamp: 1, participant_identity: 'meet-bot-x' }];

    await meetBotService.deliverTranscript(bot, { entries: entries } as never);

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
