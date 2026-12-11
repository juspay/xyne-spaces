import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import type { Prisma } from '@prisma/client';
import { CallStatus, CallType } from '@xyne/shared';
import { config } from '@/config/env';
import type { DbCall } from '@/database/db';
import {
  createMeetBotCarrier,
  findCalendarCopiesOfMeeting,
  createMeetLinkCall,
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
  type MeetOccurrence,
} from '@/bypassAcl/meetBotServices';
import { processMeetTranscriptAsOwner, storeMeetTranscriptAsOwner } from '@/bypassAcl/meetTranscriptServices';
import { findMeetTranscriptCall, findMeetTranscriptUserIds } from '@/services/meetTranscriptQueries';
import { resolveCallSttRouting } from '@/services/callSttRouting';
import { LIVEKIT_ROOM_MAX_PARTICIPANTS, livekitService } from '@/services/liveKitService';
import type { TranscriptEntry } from '@/services/transcriptService';
import { acquireLock, releaseLock } from '@/utils/distributedLock';
import { logger } from '@/utils/logger';

/**
 * Xyne Automatic, the Meet bot (apps/meet-bot), as the source of Google Meet transcripts.
 * On when MEET_BOT_URL is set; the Meet REST API flow (meetTranscriptService.ts) is used
 * otherwise. People see the same thing either way: the transcript, summary and the rest on
 * their own calendar Call.
 *
 * 1. Sending. Once a minute (queues/meetBotQueue.ts) the bot is sent to every Google Meet
 *    about to start on the calendar of someone who turned "Google Meet transcripts" on
 *    (user_preferences.meetTranscripts), and anyone with the event on their own calendar can
 *    send it by hand. One bot per meeting occurrence per workspace: the carrier Call.
 * 2. The bot signs its Google account in, joins (or waits in the lobby), and reports each
 *    step to /api/meet-bot/sessions/:id/status. Once in, it asks /livekit for credentials:
 *    the carrier's LiveKit room is made and the transcription agent sent there only then,
 *    and every speaker gets their own participant, named after them.
 * 3. The carrier is a HEADLESS call, so the note-taker pipeline takes it from there
 *    (noteTakerWebhookController, transcript-ready), except that a carrier is never a
 *    recording: no canvases, no audio recording, no automations, never listed. Its
 *    transcript is delivered to the calendar Call of everyone who opted in or sent the bot.
 */

export const MEET_BOT_STATUSES = ['requested', 'joining', 'waiting_room', 'in_call', 'ended', 'failed'] as const;
export type MeetBotStatus = (typeof MEET_BOT_STATUSES)[number];
/** What the bot itself reports (the backend sets `requested`). */
export type MeetBotReportedStatus = Exclude<MeetBotStatus, 'requested'>;

/** The bot's state, on the carrier Call's metadata.meetBot. */
export interface MeetBotMetadata {
  meetCode: string;
  status: MeetBotStatus;
  reason: string | null;
  message: string | null;
  updatedAt: string;
  /** sha256 of the session's callback token; the token itself is only ever with the bot. */
  tokenHash: string;
  /** The LiveKit room exists (made on the bot's first /livekit request). */
  roomCreated: boolean;
  /** People who sent the bot by hand: they get the transcript even without the setting on. */
  requestedBy: string[];
}

/** What people see of the bot in a meeting. */
export interface MeetBotState {
  status: MeetBotStatus;
  reason: string | null;
  updatedAt: string;
}

export class MeetBotError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Send the bot this long before the start, so it is in the lobby when people arrive. */
export const AUTO_JOIN_LEAD_MS = 60_000;
/** Keep trying this long after the start (worker down, bot busy). */
export const AUTO_JOIN_LATE_MS = 5 * 60_000;
/** By hand, the bot can be sent from this long before the start. */
export const MANUAL_SEND_LEAD_MS = 15 * 60_000;
/** A meeting with no end time counts as running this long. */
const DEFAULT_MEETING_MS = 4 * 60 * 60_000;
/** Longer calendar blocks with a Meet link (all-day, multi-day) are not meetings to join. */
const MAX_MEETING_MS = 12 * 60 * 60_000;
/** Dispatch failures a later pass may retry: no bot ever went into the meeting. */
const RETRYABLE_REASONS = new Set(['bot_busy', 'bot_unreachable']);
/** The bot reports within seconds of a session starting; past this a silent one is lost. */
const LOST_AFTER_MS = 3 * 60_000;
/** How far back the sweep looks for carriers closed while their bot still looked live. */
const CLOSED_SWEEP_MS = 24 * 60 * 60_000;
/** Bot participants' LiveKit identities. Never `agent-…`: the note-taker pipeline skips those. */
const BOT_IDENTITY_PREFIX = 'meet-bot-';
const DEFAULT_PARTICIPANT_NAME = 'Google Meet';
const BOT_TOKEN_TTL = '1h';
const BOT_REQUEST_TIMEOUT_MS = 15_000;
const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;

const LIVE_CARRIER = [CallStatus.PENDING, CallStatus.ACTIVE];
const isTerminal = (status: MeetBotStatus) => status === 'ended' || status === 'failed';

// ── Pure rules (unit-tested in meetBotService.test.ts) ──

function metadataObject(call: Pick<DbCall, 'metadata'>): Record<string, unknown> {
  const metadata = call.metadata;
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>) : {};
}

/** The bot's state on a carrier Call, or null for any other call. */
export function meetBotOf(call: Pick<DbCall, 'metadata'>): MeetBotMetadata | null {
  const meetBot = metadataObject(call).meetBot;
  return meetBot && typeof meetBot === 'object' ? (meetBot as MeetBotMetadata) : null;
}

export function publicState(meetBot: MeetBotMetadata): MeetBotState {
  return { status: meetBot.status, reason: meetBot.reason, updatedAt: meetBot.updatedAt };
}

/** The meeting occurrence a calendar copy stands for, or null when it isn't a Google Meet the bot can join. */
export function occurrenceOf(call: Pick<MeetBotCalendarCall, 'workspaceId' | 'roomLink' | 'startsAt'>): MeetOccurrence | null {
  // A real https://meet.google.com/<code> link only (not any URL mentioning one).
  const meetCode = call.roomLink ? meetCodeFromLink(call.roomLink) : null;
  if (!meetCode || !call.startsAt || !call.workspaceId) return null;
  return { workspaceId: call.workspaceId, meetCode, startsAt: call.startsAt };
}

/**
 * The meeting code of a Google Meet link someone pasted (`https://meet.google.com/abc-defg-hij`,
 * with or without the scheme, query or a trailing slash) or of a bare code; null for anything
 * else, so the bot is only ever sent to Google Meet.
 */
export function meetCodeFromLink(input: string): string | null {
  const text = input.trim();
  if (MEET_CODE.test(text.toLowerCase())) return text.toLowerCase();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.hostname.toLowerCase() !== 'meet.google.com' || url.username || url.password || url.port) return null;
  const code = url.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  return MEET_CODE.test(code) ? code : null;
}

/** When the meeting is over, for deciding whether the bot can still go. */
export function meetingEndsAt(call: Pick<MeetBotCalendarCall, 'startsAt' | 'endsAt'>): Date | null {
  if (!call.startsAt) return null;
  return call.endsAt ?? new Date(call.startsAt.getTime() + DEFAULT_MEETING_MS);
}

/** Why the bot can't be sent to this calendar copy by hand right now, or null when it can. */
export function manualSendRefusal(call: MeetBotCalendarCall, now: Date): MeetBotError | null {
  if (!occurrenceOf(call)) return new MeetBotError(400, 'not_a_google_meet', 'This event has no Google Meet link');
  if (call.status === CallStatus.CANCELLED) return new MeetBotError(409, 'meeting_cancelled', 'This meeting was cancelled');
  const startsAt = call.startsAt!.getTime();
  if (now.getTime() < startsAt - MANUAL_SEND_LEAD_MS) {
    return new MeetBotError(409, 'meeting_not_started', 'Xyne Automatic can join from 15 minutes before the meeting');
  }
  if (now >= meetingEndsAt(call)!) return new MeetBotError(409, 'meeting_over', 'This meeting is over');
  return null;
}

/** Whether a calendar copy is one the worker should send the bot to now. */
export function isAutoJoinCandidate(call: MeetBotCalendarCall, now: Date): boolean {
  if (!occurrenceOf(call) || call.status !== CallStatus.SCHEDULED) return false;
  const start = call.startsAt!.getTime();
  if (start > now.getTime() + AUTO_JOIN_LEAD_MS || start < now.getTime() - AUTO_JOIN_LATE_MS) return false;
  const end = meetingEndsAt(call)!.getTime();
  if (end <= now.getTime() || end - start > MAX_MEETING_MS) return false;
  // A meeting needs someone else in it: with no other attendee it's a block on one calendar.
  const attendees = metadataObject(call).attendees;
  return Array.isArray(attendees) && attendees.length > 0;
}

/**
 * What to do with an occurrence given its latest carrier: `send` a new bot, `join` the
 * live one (by hand: add the requester), or `skip` (the bot already came and went; only
 * a person sending it again brings it back).
 */
export function dispatchDecision(carrier: DbCall | null, manual: boolean): 'send' | 'join' | 'skip' {
  if (!carrier) return 'send';
  const meetBot = meetBotOf(carrier);
  if (LIVE_CARRIER.includes(carrier.status as CallStatus) && meetBot && !isTerminal(meetBot.status)) return 'join';
  if (manual) return 'send';
  return meetBot?.reason && RETRYABLE_REASONS.has(meetBot.reason) ? 'send' : 'skip';
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function tokenMatches(token: string, tokenHash: string): boolean {
  const given = Buffer.from(hashToken(token), 'hex');
  const expected = Buffer.from(tokenHash, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function keyMatches(given: string | undefined, expected: string): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * A bot participant's LiveKit identity: stable per speaker for the meeting (so a reconnect
 * is the same participant), and nothing a person's id or the agent's could be.
 */
export function botIdentity(speakerKey: string | null): string {
  if (!speakerKey) return `${BOT_IDENTITY_PREFIX}default`;
  return `${BOT_IDENTITY_PREFIX}${createHash('sha256').update(speakerKey).digest('hex').slice(0, 16)}`;
}

/** A speaker's name as the transcript should show it. */
export function speakerName(name: string | null | undefined): string {
  const cleaned = (name ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  return cleaned || DEFAULT_PARTICIPANT_NAME;
}

// ── The service ──

/** The meeting occurrence a carrier Call stands for. */
function carrierOccurrence(carrier: DbCall): MeetOccurrence | null {
  const meetBot = meetBotOf(carrier);
  if (!meetBot || !carrier.workspaceId || !carrier.startsAt) return null;
  return { workspaceId: carrier.workspaceId, meetCode: meetBot.meetCode, startsAt: carrier.startsAt };
}

function withMeetBot(call: Pick<DbCall, 'metadata'>, patch: Partial<MeetBotMetadata>): Prisma.InputJsonValue {
  const current = meetBotOf(call);
  return {
    ...metadataObject(call),
    meetBot: { ...current, ...patch, updatedAt: new Date().toISOString() },
  } as Prisma.InputJsonValue;
}

class MeetBotService {
  get enabled(): boolean {
    return config.meetBot.enabled;
  }

  // ── People (api/calendar/sync) ──

  /** The bot in the meeting of one of the user's calendar Calls, or null when it was never sent. */
  async stateFor(calendarCall: MeetBotCalendarCall): Promise<MeetBotState | null> {
    const occurrence = occurrenceOf(calendarCall);
    if (!occurrence) return null;
    const carrier = await findMeetBotCarrier(occurrence);
    const meetBot = carrier && meetBotOf(carrier);
    return meetBot ? publicState(meetBot) : null;
  }

  /**
   * Sends the bot by hand to the meeting of the user's own calendar Call. Calendar meetings
   * are for those who turned "Google Meet transcripts" on; a pasted link (sendToLink) is not.
   */
  async sendFor(userId: string, calendarCall: MeetBotCalendarCall, now = new Date()): Promise<MeetBotState> {
    this.assertEnabled();
    if (calendarCall.createdByUserId !== userId) throw new MeetBotError(404, 'not_found', 'Meeting not found');
    if (!(await findMeetTranscriptUserIds([userId])).has(userId)) {
      throw new MeetBotError(
        403,
        'meet_transcripts_off',
        'Turn on Google Meet transcripts in Preferences to send Xyne Automatic to your calendar meetings',
      );
    }
    const refusal = manualSendRefusal(calendarCall, now);
    if (refusal) throw refusal;
    const carrier = await this.dispatch(occurrenceOf(calendarCall)!, calendarCall, { requestedBy: userId });
    return publicState(meetBotOf(carrier)!);
  }

  /**
   * Sends the bot into a Google Meet by its link. The user gets a Call of their own for it
   * (MEET_LINK), at the top of Calls with the bot's progress, where the transcript lands;
   * when the bot is already on its way to or in that meeting, they join that session.
   */
  async sendToLink(
    user: { id: string; workspaceId: string },
    meetingUrl: string,
    now = new Date(),
  ): Promise<{ callId: string; externalId: string; joined: boolean; bot: MeetBotState }> {
    this.assertEnabled();
    const meetCode = meetCodeFromLink(meetingUrl);
    if (!meetCode) throw new MeetBotError(400, 'not_a_google_meet', 'Paste a Google Meet link, like https://meet.google.com/abc-defg-hij');

    // One at a time per meeting: two people pasting the same link at once get one bot.
    const lock = await acquireLock(`lock:meet-bot:link:${user.workspaceId}:${meetCode}`, { ttlSeconds: 60, waitTimeoutMs: 20_000 });
    if (!lock) throw new MeetBotError(409, 'busy', 'Xyne Automatic is already being sent to this meeting');
    try {
      return await this.sendToLinkLocked(user, meetCode, now);
    } finally {
      await releaseLock(lock);
    }
  }

  private async sendToLinkLocked(
    user: { id: string; workspaceId: string },
    meetCode: string,
    now: Date,
  ): Promise<{ callId: string; externalId: string; joined: boolean; bot: MeetBotState }> {
    const live = await findLiveMeetBotCarrierForMeeting(user.workspaceId, meetCode);
    // Whole seconds: the occurrence is matched on startsAt exactly.
    const startsAt = live?.startsAt ?? new Date(Math.floor(now.getTime() / 1000) * 1000);
    const occurrence: MeetOccurrence = { workspaceId: user.workspaceId, meetCode, startsAt };
    const liveBot = live ? meetBotOf(live) : null;
    const own = live ? (await findMeetLinkCalls(occurrence)).find((call) => call.createdByUserId === user.id) : undefined;
    const call =
      own ??
      (await createMeetLinkCall({
        userId: user.id,
        workspaceId: user.workspaceId,
        meetCode,
        startsAt,
        meetBot: { meetCode, status: liveBot?.status ?? 'requested', reason: null, updatedAt: now.toISOString() },
      }));
    logger.info('[MEET-BOT] link_send_requested', { callId: call.externalId, meetCode, joinsLive: !!live, userId: user.id });
    const carrier = await this.dispatch(occurrence, call, { requestedBy: user.id });
    return { callId: call.id, externalId: call.externalId, joined: !!live, bot: publicState(meetBotOf(carrier)!) };
  }

  /** Asks the bot to leave the meeting of the user's own calendar Call. */
  async stopFor(userId: string, calendarCall: MeetBotCalendarCall): Promise<MeetBotState> {
    this.assertEnabled();
    if (calendarCall.createdByUserId !== userId) throw new MeetBotError(404, 'not_found', 'Meeting not found');
    const occurrence = occurrenceOf(calendarCall);
    const carrier = occurrence && (await findMeetBotCarrier(occurrence));
    const meetBot = carrier && meetBotOf(carrier);
    if (!carrier || !meetBot) throw new MeetBotError(404, 'not_sent', 'Xyne Automatic is not in this meeting');
    if (isTerminal(meetBot.status)) return publicState(meetBot);

    logger.info('[MEET-BOT] stop_requested', { callId: carrier.externalId, userId });
    const response = await this.botRequest('DELETE', `/sessions/${encodeURIComponent(carrier.externalId)}`).catch(() => null);
    // The bot leaves and reports `ended`; when it no longer knows the session, end it here.
    if (response?.status === 404) await this.finish(carrier, 'ended', 'stopped');
    const latest = await findMeetBotCarrierByExternalId(carrier.externalId);
    return publicState(meetBotOf(latest ?? carrier)!);
  }

  // ── The worker (queues/meetBotQueue.ts) ──

  /** One pass: sends the bot to meetings about to start, and ends sessions the bot lost. */
  async runOnce(now = new Date()): Promise<void> {
    if (!this.enabled) return;
    await this.autoJoin(now).catch((error) => logger.error('[MEET-BOT] auto_join_pass_failed', { error }));
    await this.sweepLost(now).catch((error) => logger.error('[MEET-BOT] sweep_failed', { error }));
  }

  private async autoJoin(now: Date): Promise<void> {
    const starting = await findCalendarMeetsStarting(
      new Date(now.getTime() - AUTO_JOIN_LATE_MS),
      new Date(now.getTime() + AUTO_JOIN_LEAD_MS),
    );
    const candidates = starting.filter((call) => isAutoJoinCandidate(call, now));
    if (candidates.length === 0) return;
    const optedIn = await findMeetTranscriptUserIds([...new Set(candidates.map((call) => call.createdByUserId))]);

    // One bot per occurrence, however many attendees opted in.
    const byOccurrence = new Map<string, MeetBotCalendarCall>();
    for (const call of candidates) {
      if (!optedIn.has(call.createdByUserId)) continue;
      const occurrence = occurrenceOf(call)!;
      const key = `${occurrence.workspaceId}:${occurrence.meetCode}:${occurrence.startsAt.toISOString()}`;
      if (!byOccurrence.has(key)) byOccurrence.set(key, call);
    }
    for (const call of byOccurrence.values()) {
      await this.dispatch(occurrenceOf(call)!, call, {}).catch((error) => {
        // Logged in dispatch when the bot refused; anything else is unexpected.
        if (!(error instanceof MeetBotError)) logger.error('[MEET-BOT] auto_join_failed', { callId: call.externalId, error });
      });
    }
  }

  /** Ends carriers whose bot no longer has the session (bot restarted or crashed mid-meeting). */
  private async sweepLost(now: Date): Promise<void> {
    for (const carrier of await findOpenMeetBotCarriers(new Date(now.getTime() - LOST_AFTER_MS))) {
      const meetBot = meetBotOf(carrier);
      if (!meetBot || isTerminal(meetBot.status)) continue;
      const response = await this.botRequest('GET', `/sessions/${encodeURIComponent(carrier.externalId)}`).catch(() => null);
      if (response?.status === 200) {
        // The bot finished but its last callback never arrived (the backend was down or
        // restarting): take its word for how it ended.
        const reported = ((await response.json().catch(() => null)) as { status?: unknown } | null)?.status;
        if (reported !== 'ended' && reported !== 'failed') continue;
        logger.warn('[MEET-BOT] session_finished_unreported', { callId: carrier.externalId, status: reported });
        await this.finish(carrier, reported, reported === 'failed' ? 'bot_lost' : null);
        continue;
      }
      // Bot unreachable: leave it be, a later pass will know more.
      if (response?.status !== 404) continue;
      logger.warn('[MEET-BOT] session_lost', { callId: carrier.externalId, status: meetBot.status });
      await this.finish(carrier, 'failed', 'bot_lost');
    }
    // Carriers already closed by the note-taker pipeline while the bot never said it was
    // done: without this the senders' own Calls would stay live.
    for (const carrier of await findClosedCarriersWithLiveBot(new Date(now.getTime() - CLOSED_SWEEP_MS))) {
      logger.warn('[MEET-BOT] session_closed_without_bot', { callId: carrier.externalId, status: meetBotOf(carrier)?.status });
      await this.markBotDone(carrier);
    }
  }

  /**
   * The carrier's room is over (the bot left it), so whatever the bot last said, it is
   * done: record that and close the senders' own Calls. A later report from the bot is
   * ignored, as for any finished session.
   */
  private async markBotDone(carrier: DbCall): Promise<void> {
    const latest = (await findMeetBotCarrierByExternalId(carrier.externalId)) ?? carrier;
    const meetBot = meetBotOf(latest);
    if (!meetBot || isTerminal(meetBot.status)) return;
    // Only ever joined people get notes; one that never got in couldn't take any.
    const status = meetBot.status === 'in_call' ? 'ended' : 'failed';
    const reason = status === 'ended' ? null : 'bot_lost';
    await updateMeetBotCarrier(latest.id, { metadata: withMeetBot(latest, { status, reason, message: null }) });
    await this.mirrorOnLinkCalls(latest, { status, reason });
  }

  /**
   * Gets a bot into the occurrence: joins the requester to the live carrier, or makes a
   * new carrier and starts a bot session for it. Serialised per occurrence, so the worker
   * and a person clicking "send" never start two.
   */
  private async dispatch(
    occurrence: MeetOccurrence,
    source: MeetBotCalendarCall,
    options: { requestedBy?: string },
  ): Promise<DbCall> {
    const manual = !!options.requestedBy;
    const lockKey = `lock:meet-bot:dispatch:${occurrence.workspaceId}:${occurrence.meetCode}:${occurrence.startsAt.toISOString()}`;
    const lock = await acquireLock(lockKey, { ttlSeconds: 60, waitTimeoutMs: manual ? 20_000 : 0 });
    if (!lock) throw new MeetBotError(409, 'busy', 'Xyne Automatic is already being sent to this meeting');
    try {
      const existing = await findMeetBotCarrier(occurrence);
      const decision = dispatchDecision(existing, manual);
      if (decision === 'skip') return existing!;
      if (decision === 'join') {
        const meetBot = meetBotOf(existing!)!;
        if (!options.requestedBy || meetBot.requestedBy.includes(options.requestedBy)) return existing!;
        return (
          (await updateMeetBotCarrier(existing!.id, {
            metadata: withMeetBot(existing!, { requestedBy: [...meetBot.requestedBy, options.requestedBy] }),
          })) ?? existing!
        );
      }
      return await this.startSession(occurrence, source, options.requestedBy);
    } finally {
      await releaseLock(lock);
    }
  }

  private async startSession(occurrence: MeetOccurrence, source: MeetBotCalendarCall, requestedBy?: string): Promise<DbCall> {
    const botUserId = await findXyneAutomaticUserId(occurrence.workspaceId);
    if (!botUserId) throw new Error(`Xyne Automatic bot user missing in workspace ${occurrence.workspaceId}`);
    const callbackToken = randomBytes(32).toString('base64url');
    const externalId = randomUUID();
    const meetingUrl = `https://meet.google.com/${occurrence.meetCode}`;
    const meetBot: MeetBotMetadata = {
      meetCode: occurrence.meetCode,
      status: 'requested',
      reason: null,
      message: null,
      updatedAt: new Date().toISOString(),
      tokenHash: hashToken(callbackToken),
      roomCreated: false,
      requestedBy: requestedBy ? [requestedBy] : [],
    };
    const carrier = await createMeetBotCarrier({
      id: randomUUID(),
      externalId,
      workspaceId: occurrence.workspaceId,
      createdByUserId: botUserId,
      callType: CallType.HEADLESS,
      // Never shown, and a calendar title is sealed to its own row: the carrier has none.
      title: null,
      roomLink: meetingUrl,
      startsAt: occurrence.startsAt,
      endsAt: source.endsAt,
      metadata: {
        intent: { createdBy: botUserId, workspaceId: occurrence.workspaceId, callType: CallType.HEADLESS },
        meetBot,
      } as unknown as Prisma.InputJsonValue,
    });
    logger.info('[MEET-BOT] session_requested', {
      callId: externalId,
      meetCode: occurrence.meetCode,
      workspaceId: occurrence.workspaceId,
      requestedBy: requestedBy ?? 'auto_join',
    });

    const response = await this.botRequest('POST', '/sessions', { sessionId: externalId, meetingUrl, callbackToken }).catch(
      (error: unknown) => {
        logger.error('[MEET-BOT] bot_unreachable', { callId: externalId, error });
        return null;
      },
    );
    if (response?.ok) return carrier;

    const reason = response?.status === 503 ? 'bot_busy' : 'bot_unreachable';
    logger.warn('[MEET-BOT] dispatch_refused', { callId: externalId, reason, status: response?.status });
    await this.finish(carrier, 'failed', reason);
    throw new MeetBotError(
      503,
      reason,
      reason === 'bot_busy' ? 'Xyne Automatic is busy in other meetings, try again in a minute' : 'Could not reach Xyne Automatic',
    );
  }

  // ── The bot's callbacks (api/meet-bot) ──

  /** The carrier of a session, when the request carries the bot's key and that session's token. */
  async authenticate(sessionId: string, key: string | undefined, bearer: string | undefined): Promise<DbCall> {
    if (!this.enabled || !keyMatches(key, config.meetBot.apiKey)) throw new MeetBotError(401, 'unauthorized', 'Invalid bot key');
    const token = bearer?.startsWith('Bearer ') ? bearer.slice('Bearer '.length).trim() : '';
    const carrier = await findMeetBotCarrierByExternalId(sessionId);
    const meetBot = carrier && meetBotOf(carrier);
    if (!carrier || !meetBot || !token || !tokenMatches(token, meetBot.tokenHash)) {
      throw new MeetBotError(403, 'forbidden', 'Not this session');
    }
    return carrier;
  }

  /** The bot's progress. Terminal statuses close the carrier and its room. */
  async reportStatus(carrier: DbCall, event: { status: MeetBotReportedStatus; reason?: string; message?: string }): Promise<void> {
    const meetBot = meetBotOf(carrier)!;
    logger.info('[MEET-BOT] session_status', {
      callId: carrier.externalId,
      status: event.status,
      reason: event.reason,
      message: event.message,
    });
    if (isTerminal(meetBot.status)) return;
    if (isTerminal(event.status)) {
      await this.finish(carrier, event.status, event.reason ?? null, event.message ?? null);
      return;
    }
    const updated = await updateMeetBotCarrier(
      carrier.id,
      { metadata: withMeetBot(carrier, { status: event.status, reason: event.reason ?? null, message: event.message ?? null }) },
      LIVE_CARRIER,
    );
    if (updated) await this.mirrorOnLinkCalls(carrier, { status: event.status, reason: event.reason ?? null });
  }

  /** The bot's progress on the Calls of people who sent it by link; never fails the caller. */
  private async mirrorOnLinkCalls(carrier: DbCall, meetBot: { status: MeetBotStatus; reason: string | null }): Promise<void> {
    const occurrence = carrierOccurrence(carrier);
    if (!occurrence) return;
    await mirrorMeetBotOnLinkCalls(occurrence, meetBot).catch((error) =>
      logger.error('[MEET-BOT] link_calls_update_failed', { callId: carrier.externalId, error }),
    );
  }

  /**
   * LiveKit credentials for the bot in the meeting. The first request makes the room and
   * sends the transcription agent; each speaker is their own participant.
   */
  async livekitCredentials(carrier: DbCall, speaker?: { key: string; name: string }): Promise<{ livekitUrl: string; token: string }> {
    const meetBot = meetBotOf(carrier)!;
    if (!LIVE_CARRIER.includes(carrier.status as CallStatus) || isTerminal(meetBot.status)) {
      throw new MeetBotError(409, 'session_over', 'This session is over');
    }
    if (!meetBot.roomCreated) await this.createRoom(carrier);
    const token = await livekitService.generateAccessToken({
      userIdentity: botIdentity(speaker?.key ?? null),
      roomName: carrier.externalId,
      userName: speakerName(speaker?.name),
      ttl: BOT_TOKEN_TTL,
    });
    return { livekitUrl: livekitService.getServerUrl(), token };
  }

  private async createRoom(carrier: DbCall): Promise<void> {
    const lock = await acquireLock(`lock:meet-bot:room:${carrier.externalId}`, { ttlSeconds: 60, waitTimeoutMs: 20_000 });
    try {
      const latest = (await findMeetBotCarrierByExternalId(carrier.externalId)) ?? carrier;
      if (meetBotOf(latest)?.roomCreated) return;
      const workspaceId = latest.workspaceId!;
      const agentName = await livekitService.resolveAgentNameForUser(latest.createdByUserId, { roomName: latest.externalId });
      const sttRouting = await resolveCallSttRouting({ workspaceId });
      await livekitService.createRoom({
        name: latest.externalId,
        maxParticipants: LIVEKIT_ROOM_MAX_PARTICIPANTS,
        // The bot reconnects within seconds; an empty room this long means it is gone.
        emptyTimeout: 120,
        metadata: JSON.stringify({
          callType: CallType.HEADLESS,
          ...sttRouting,
          createdBy: latest.createdByUserId,
          workspaceId,
          ...(agentName && { agentName }),
        }),
      });
      await updateMeetBotCarrier(latest.id, { metadata: withMeetBot(latest, { roomCreated: true }) });
      logger.info('[MEET-BOT] livekit_room_created', { callId: latest.externalId, agentName });
      if (agentName) {
        await livekitService.dispatchTranscriptionAgentForCall(latest.externalId, agentName);
      } else {
        // The agent's automatic dispatch still covers the room.
        logger.info('[MEET-BOT] transcription_agent_explicit_dispatch_skipped', { callId: latest.externalId });
      }
    } finally {
      await releaseLock(lock);
    }
  }

  /**
   * Closes a session. With a room, deleting it ends the carrier through the note-taker
   * pipeline (room_finished: end, then the transcript); without one there is nothing to
   * transcribe, so the carrier is retired here.
   */
  private async finish(carrier: DbCall, status: 'ended' | 'failed', reason: string | null, message: string | null = null): Promise<void> {
    const latest = (await findMeetBotCarrierByExternalId(carrier.externalId)) ?? carrier;
    const updated = await updateMeetBotCarrier(latest.id, { metadata: withMeetBot(latest, { status, reason, message }) });
    await this.mirrorOnLinkCalls(latest, { status, reason });
    if (meetBotOf(latest)?.roomCreated) {
      try {
        await livekitService.deleteRoom(latest.externalId);
        return;
      } catch (error) {
        // Already gone (room_finished may have come first); retire the row below if it's still open.
        logger.warn('[MEET-BOT] room_delete_failed', { callId: latest.externalId, error });
      }
    }
    await updateMeetBotCarrier(
      latest.id,
      { status: latest.status === CallStatus.ACTIVE ? CallStatus.ENDED : CallStatus.CANCELLED, endedAt: new Date() },
      LIVE_CARRIER,
    );
    logger.info('[MEET-BOT] session_closed', { callId: latest.externalId, status, reason, updated: !!updated });
  }

  // ── The note-taker pipeline's hooks ──

  /**
   * Delivers a carrier's transcript to the calendar Call of everyone who opted in or sent
   * the bot, as each of them, through the same pipeline the Meet REST API flow uses.
   */
  async deliverTranscript(carrier: DbCall, entries: TranscriptEntry[]): Promise<void> {
    const meetBot = meetBotOf(carrier);
    const occurrence = carrierOccurrence(carrier);
    if (!meetBot || !occurrence) {
      logger.error('[MEET-BOT] deliver_skipped', { callId: carrier.externalId, reason: 'not_a_carrier' });
      return;
    }
    const copies = await findCalendarCopiesOfMeeting(occurrence);
    const optedIn = await findMeetTranscriptUserIds(copies.map((copy) => copy.createdByUserId));
    // A calendar copy gets it only while its owner has "Google Meet transcripts" on.
    const recipients = [
      ...copies.filter((copy) => optedIn.has(copy.createdByUserId)),
      // Everyone who sent the bot by link has a Call of their own for the meeting.
      ...(await findMeetLinkCalls(occurrence)),
    ];
    logger.info('[MEET-BOT] transcript_delivering', {
      callId: carrier.externalId,
      entries: entries.length,
      recipients: recipients.length,
      calendarCopies: copies.length,
    });
    for (const copy of recipients) {
      try {
        await storeMeetTranscriptAsOwner(copy, entries);
        const full = await findMeetTranscriptCall(copy.id);
        if (full) await processMeetTranscriptAsOwner(full);
        logger.info('[MEET-BOT] transcript_delivered', { callId: carrier.externalId, calendarCallId: copy.externalId });
      } catch (error) {
        logger.error('[MEET-BOT] transcript_delivery_failed', { callId: carrier.externalId, calendarCallId: copy.externalId, error });
      }
    }
    // processTranscript skips a carrier whose transcript has no new entries since this.
    const latest = (await findMeetBotCarrierByExternalId(carrier.externalId)) ?? carrier;
    await updateMeetBotCarrier(latest.id, {
      metadata: { ...metadataObject(latest), transcriptEntryCount: entries.length } as Prisma.InputJsonValue,
    });
    // The pipeline runs once the bot has left the room, so the notes are done even if the
    // bot never reported it (it crashed or restarted): the senders' Calls stop showing live.
    await this.markBotDone(latest);
  }

  private assertEnabled(): void {
    if (!this.enabled) throw new MeetBotError(503, 'not_enabled', 'Xyne Automatic is not enabled');
  }

  private async botRequest(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<Response> {
    return fetch(`${config.meetBot.url}${path}`, {
      method,
      headers: { 'x-meet-bot-key': config.meetBot.apiKey, ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(BOT_REQUEST_TIMEOUT_MS),
    });
  }
}

export const meetBotService = new MeetBotService();
