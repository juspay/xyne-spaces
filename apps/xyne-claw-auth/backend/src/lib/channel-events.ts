/**
 * Messages claw-auth's pods send each other over Redis pub/sub: live answers, page calls, device
 * wakes, restarts. Redis is shared with other services, so each is sealed for its channel
 * (session-note.ts) and carries an id and its time: a receiver takes it once, and only while fresh.
 *
 * Channels start with `sealed:`, so a pod of the release before, which sent them plain, and a pod of
 * this one never hear each other. A receiver must do without a message: what most announce is
 * stored, and who waits for it also looks there (stored-turn.ts, the device and page streams).
 */
import { randomUUID } from "node:crypto";
import { createLogger } from "../logger.js";
import { readNote, signNote } from "./session-note.js";

const log = createLogger("channel-events");

/** How far a message's time may be from the receiver's, for delivery and the pods' clocks. */
export const EVENT_WINDOW_MS = 60_000;

interface ChannelEvent {
  id: string;
  at: number;
  value: unknown;
}

const WARN_EVERY_MS = 60_000;
let warnedAt = 0;

/** One line a minute: a pod whose clock is off drops every message of the others. */
function warnOutside(channel: string, ageMs: number): void {
  if (Date.now() - warnedAt < WARN_EVERY_MS) return;
  warnedAt = Date.now();
  log.warn(`message outside its window channel=${/^(?:sealed:)?(?:claw:)?[a-z-]*/.exec(channel)![0]} age=${Math.round(ageMs / 1000)}s`);
}

/** `value` as published on `channel`. */
export function sealEvent(channel: string, value: unknown): string {
  return signNote(channel, { id: randomUUID(), at: Date.now(), value } satisfies ChannelEvent);
}

/**
 * Opens what sealEvent made, for one subscription. Undefined for anything else, for a message that is
 * too old, and for one this subscription already had.
 */
export function eventReader(): <T>(channel: string, raw: string) => T | undefined {
  // Ids in the order they came, with until when each is kept.
  const had = new Map<string, number>();
  return <T>(channel: string, raw: string): T | undefined => {
    const event = readNote<ChannelEvent>(channel, raw);
    const now = Date.now();
    if (!event) return undefined;
    if (Math.abs(now - event.at) > EVENT_WINDOW_MS) {
      warnOutside(channel, now - event.at);
      return undefined;
    }
    for (const [id, until] of had) {
      if (until >= now) break;
      had.delete(id);
    }
    if (had.has(event.id)) return undefined;
    // A clock ahead of ours keeps a message fresh for up to two windows.
    had.set(event.id, now + 2 * EVENT_WINDOW_MS);
    return event.value as T;
  };
}
