import {
  CALL_BUTTON_HEIGHT,
  CALL_ENDED_HEAD_HEIGHT,
  CALL_ENDED_PANEL_GAP,
  CALL_ENDED_PANEL_PADDING,
  CALL_ICON_TILE_SIZE,
  CALL_LIVE_PADDING_Y,
  MESSAGE_CARD_FRAME_PADDING,
} from '../constants';
import { parseJsonRecord } from './json-record';
import { clockLabel } from './message-time';

/**
 * A call's message, as the flat row draws it (Figma Widgets "Calls"). Live:
 * still going. Ended: its length and when it ran, with the summary and the
 * transcript a tap away.
 *
 * Figma also draws who was in the call ("4 people", their faces), whether you
 * were, and a Join button. The call message carries none of that (its
 * metadata is the call id, title, stage and length), so the card leaves them
 * out; the classic card does the same.
 */
export type CallCardModel =
  | { state: 'live'; title: string; startedLabel: string }
  | { state: 'ended'; title: string; lengthLabel: string | null; timesLabel: string };

/** The fields of a call message's metadata the card reads (see the backend's call system message). */
type CallMetadata = {
  isCallMessage?: unknown;
  callTitle?: unknown;
  operation?: unknown;
  durationMs?: unknown;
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

/**
 * The card for a call message. The message is written when the call starts
 * (stage `call_active`) and rewritten when it ends, so any other stage, or
 * none, is an ended call. `createdAt` is when the call started.
 */
export function callCardModel(metadata: CallMetadata, createdAt: number): CallCardModel {
  const title =
    typeof metadata.callTitle === 'string' && metadata.callTitle.trim()
      ? metadata.callTitle.trim()
      : 'Call';
  if (metadata.operation === 'call_active') {
    return { state: 'live', title, startedLabel: `Started ${clockLabel(new Date(createdAt))}` };
  }
  const durationMs =
    typeof metadata.durationMs === 'number' &&
    Number.isFinite(metadata.durationMs) &&
    metadata.durationMs >= 0
      ? metadata.durationMs
      : null;
  return {
    state: 'ended',
    title,
    lengthLabel: durationMs === null ? null : callLengthLabel(durationMs),
    timesLabel: callTimesLabel(createdAt, durationMs),
  };
}

/** The ended card's length line (16 on 20) and times line (12 on 16). */
const LENGTH_LINE_HEIGHT = 20;
const TIMES_LINE_HEIGHT = 16;

/** The card's height for a call in `state`, for the list's first guess at the row. */
export function callCardHeight(state: CallCardModel['state']): number {
  if (state === 'live') return CALL_LIVE_PADDING_Y * 2 + CALL_ICON_TILE_SIZE;
  return (
    CALL_ENDED_HEAD_HEIGHT +
    MESSAGE_CARD_FRAME_PADDING +
    CALL_ENDED_PANEL_PADDING * 2 +
    LENGTH_LINE_HEIGHT +
    TIMES_LINE_HEIGHT +
    CALL_ENDED_PANEL_GAP +
    CALL_BUTTON_HEIGHT
  );
}
