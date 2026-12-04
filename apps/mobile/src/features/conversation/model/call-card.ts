import { CallStatus } from '@xyne/shared';

import {
  CALL_BUTTON_HEIGHT,
  CALL_DETAIL_LINE_HEIGHT,
  CALL_ENDED_FACE_SIZE,
  CALL_ENDED_HEAD_HEIGHT,
  CALL_ENDED_PANEL_GAP,
  CALL_ENDED_PANEL_PADDING,
  CALL_HEADER_HEIGHT,
  CALL_ICON_TILE_SIZE,
  CALL_JOIN_HEIGHT,
  CALL_LENGTH_LINE_HEIGHT,
  CALL_LIVE_PADDING_Y,
  CALL_TITLE_LINE_HEIGHT,
  MESSAGE_CARD_FRAME_PADDING,
} from '../constants';
import { parseJsonRecord } from './json-record';
import { clockLabel } from './message-time';

/**
 * A call's message, as the flat row draws it (Figma Widgets "Calls"). The
 * message carries only the call's id, stage and length; who was in it, and
 * whether you were, come from the call itself (see `useCallCard`).
 */
export type CallCardModel = {
  /** The call's public id (its `externalId`), to look the call up by. */
  callId: string | null;
  /** The title the message gives, if any; the call's own is the fallback (see `callTitleOf`). */
  title: string | null;
  isActive: boolean;
  startedLabel: string;
  lengthLabel: string | null;
  timesLabel: string;
};

/**
 * Figma's four call cards. Live: going, with a Join button. In: going, and you
 * are in it on this device. Ended: over, and you were in it. Missed: over,
 * and you never joined.
 */
export type CallCardState = 'live' | 'in' | 'ended' | 'missed';

/** The fields of a call message's metadata the card reads (see the backend's call system message). */
type CallMetadata = {
  isCallMessage?: unknown;
  callId?: unknown;
  callTitle?: unknown;
  operation?: unknown;
  durationMs?: unknown;
};

/** A call's participant row, as far as the card needs it. */
export type CallParticipantRow = {
  userId: string;
  joinedAt?: number | null | undefined;
  leftAt?: number | null | undefined;
};

/** The metadata of a call message, or null for any other system message (or none). */
export function parseCallMetadata(raw: string | null | undefined): CallMetadata | null {
  const metadata: CallMetadata | null = parseJsonRecord(raw);
  return metadata?.isCallMessage === true ? metadata : null;
}

/** "14 min", "1 hr 5 min", or "40 sec" under a minute. */
export function callLengthLabel(durationMs: number): string {
  if (durationMs < 60_000) return `${Math.max(1, Math.floor(durationMs / 1000))} sec`;
  const minutes = Math.floor(durationMs / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} hr ${rest} min` : `${hours} hr`;
}

/**
 * "11:20–11:34 am": the start and end clock times, the meridiem said once when
 * both share it. Without a length, just the start.
 */
export function callTimesLabel(startedAt: number, durationMs: number | null): string {
  const start = clockLabel(new Date(startedAt));
  if (durationMs === null) return start;
  const end = clockLabel(new Date(startedAt + durationMs));
  const startMeridiem = start.slice(-2);
  if (startMeridiem === end.slice(-2)) return `${start.slice(0, -3)}–${end}`;
  return `${start}–${end}`;
}

/** "12:40" for how long the call has been going, "1:02:05" past an hour, as the in-call timer counts. */
export function callElapsedLabel(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** "1 person", "4 people"; nothing when no one is known to be in it. */
export function callPeopleLabel(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? '1 person' : `${count} people`;
}

/** Someone who came into the call at some point. */
export function hasJoinedCall(row: CallParticipantRow): boolean {
  return row.joinedAt != null;
}

/** Someone in the call now: joined, and not left since (a rejoin leaves an older `leftAt`). */
export function isInCallNow(row: CallParticipantRow): boolean {
  if (row.joinedAt == null) return false;
  return row.leftAt == null || row.leftAt < row.joinedAt;
}

/**
 * Whether you ever joined, from your own participant rows on the call (the
 * call query brings only yours), or null while the call has not loaded, so a
 * call is never called missed on a roster still arriving.
 */
export function selfJoinedCall(ownRows: readonly CallParticipantRow[] | undefined): boolean | null {
  if (ownRows === undefined) return null;
  return ownRows[0] ? hasJoinedCall(ownRows[0]) : false;
}

/**
 * Whether a call is still going. The message says so until it is rewritten at
 * the end, which can lag or never come, so a call the call row says is over
 * wins. Its status, not `endedAt`: a rejoin in a scheduled window keeps
 * `endedAt` while the status goes back to active.
 */
export function isCallActive(messageIsActive: boolean, status: CallStatus | undefined): boolean {
  return messageIsActive && status !== CallStatus.ENDED && status !== CallStatus.CANCELLED;
}

/**
 * Whether the room machine's state is a call under way, as `useIsInCall`
 * reads it, for a press that needs the state at that moment.
 */
export function isRoomInCall(stateValue: unknown): boolean {
  const topState =
    typeof stateValue === 'object' && stateValue !== null
      ? (Object.keys(stateValue)[0] ?? 'idle')
      : stateValue;
  return (
    topState === 'initiating' ||
    topState === 'connecting' ||
    topState === 'connected' ||
    topState === 'disconnecting'
  );
}

/**
 * Who the card shows: those in a live call now, everyone who joined an ended
 * one. The live line counts the same people its faces show.
 */
export function callPeopleIds(rows: readonly CallParticipantRow[], isActive: boolean): string[] {
  return rows.filter(isActive ? isInCallNow : hasJoinedCall).map(row => row.userId);
}

/** Up to `max` faces, and how many more the "+N" tile stands for. */
export function callFaceStack(
  userIds: readonly string[],
  max: number,
): { faceIds: string[]; moreCount: number } {
  return { faceIds: userIds.slice(0, max), moreCount: Math.max(0, userIds.length - max) };
}

/** Which of Figma's four cards a call is; see `CallCardState`. */
export function callCardState({
  isActive,
  isInItNow,
  selfJoined,
}: {
  isActive: boolean;
  isInItNow: boolean;
  selfJoined: boolean | null;
}): CallCardState {
  if (isActive) return isInItNow ? 'in' : 'live';
  return selfJoined === false ? 'missed' : 'ended';
}

/**
 * The quiet line under the title (live, in) or under the length (ended,
 * missed): "12 min · 4 people", "You're in · 12:40", "4 people · 11:20–11:34
 * am", "You missed it · 4 people". A live call under a minute old reads
 * "1 min", as the minute clock that moves it cannot count seconds.
 */
export function callCardLine(
  state: CallCardState,
  {
    elapsedMs = 0,
    peopleCount = 0,
    timesLabel = '',
  }: { elapsedMs?: number; peopleCount?: number; timesLabel?: string },
): string {
  const people = callPeopleLabel(peopleCount);
  switch (state) {
    case 'live':
      return joinLine([callLengthLabel(Math.max(elapsedMs, 60_000)), people]);
    case 'in':
      return `You're in · ${callElapsedLabel(elapsedMs)}`;
    case 'ended':
      return joinLine([people, timesLabel]);
    case 'missed':
      return joinLine(['You missed it', people]);
  }
}

function joinLine(parts: readonly (string | null)[]): string {
  return parts.filter(Boolean).join(' · ');
}

/** A call's title when neither the message nor the call gives one. */
const DEFAULT_CALL_TITLE = 'Call';

/** The message's title, else the call's own, else "Call". */
export function callTitleOf(
  messageTitle: string | null,
  callTitle: string | null | undefined,
): string {
  return messageTitle ?? (callTitle?.trim() || DEFAULT_CALL_TITLE);
}

/**
 * The card's part of a call message. The message is written when the call
 * starts (stage `call_active`) and rewritten when it ends, so any other stage,
 * or none, is an ended call. `createdAt` is when the call started.
 */
export function callCardModel(metadata: CallMetadata, createdAt: number): CallCardModel {
  const durationMs =
    typeof metadata.durationMs === 'number' &&
    Number.isFinite(metadata.durationMs) &&
    metadata.durationMs >= 0
      ? metadata.durationMs
      : null;
  return {
    callId: typeof metadata.callId === 'string' && metadata.callId ? metadata.callId : null,
    title:
      typeof metadata.callTitle === 'string' && metadata.callTitle.trim()
        ? metadata.callTitle.trim()
        : null,
    isActive: metadata.operation === 'call_active',
    startedLabel: `Started ${clockLabel(new Date(createdAt))}`,
    lengthLabel: durationMs === null ? null : callLengthLabel(durationMs),
    timesLabel: callTimesLabel(createdAt, durationMs),
  };
}

/**
 * The height of a call in `state`, with the starter's header above the card
 * once the call is known, for the list's first guess at the row.
 */
export function callCardHeight(state: CallCardState, withHeader = false): number {
  const header = withHeader ? CALL_HEADER_HEIGHT : 0;
  if (state === 'live' || state === 'in') {
    const row = Math.max(
      CALL_ICON_TILE_SIZE,
      CALL_TITLE_LINE_HEIGHT + CALL_DETAIL_LINE_HEIGHT,
      CALL_JOIN_HEIGHT,
    );
    return header + CALL_LIVE_PADDING_Y * 2 + row;
  }
  const summary = Math.max(CALL_LENGTH_LINE_HEIGHT + CALL_DETAIL_LINE_HEIGHT, CALL_ENDED_FACE_SIZE);
  return (
    header +
    CALL_ENDED_HEAD_HEIGHT +
    CALL_ENDED_PANEL_PADDING * 2 +
    summary +
    CALL_ENDED_PANEL_GAP +
    CALL_BUTTON_HEIGHT +
    MESSAGE_CARD_FRAME_PADDING
  );
}
