import { unreadableEventPaths, type AnyEventContract, type EventPayload, type EventWire } from '@xyne/spec';
import { openMarkedFields } from './unreadableResponse';

/**
 * The event boundary, as unreadableResponse.ts is the answer's: an event's UnreadableString
 * fields are opened only here, as the event leaves the process (a Redis publish, a queue's job),
 * and wrapped again where it is consumed. Between the two the fields hold what the boxes held:
 * stored ciphertext, never read.
 *
 * - An UnreadableString in a field the contract does not mark is refused, and so is readable
 *   text in a marked one (UnreadableResponseError, naming the field).
 * - A payload the contract does not accept is refused on both sides (ZodError): nothing is
 *   published or handled that the contract does not describe.
 */

/** The event as it is published: checked against its contract, its marked fields opened. JSON-safe. */
export function eventForWire<E extends AnyEventContract>(event: E, payload: EventPayload<E>): EventWire<E> {
  const paths = unreadableEventPaths(event);
  // The check wraps the marked fields again (unreadableString()), so they are opened once more.
  return openMarkedFields(paths, event.payload.parse(openMarkedFields(paths, payload))) as EventWire<E>;
}

/** The event as a consumer holds it: `wire` (parsed JSON) checked against the contract, its marked fields wrapped. */
export function eventFromWire<E extends AnyEventContract>(event: E, wire: unknown): EventPayload<E> {
  return event.payload.parse(wire) as EventPayload<E>;
}
