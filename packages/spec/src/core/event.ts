// An event: what the backend publishes to itself (a Redis channel, a queue's job) or emits on a
// socket. Its payload is a schema like a route's response: `unreadableString()` marks the fields
// the backend carries but does not read. The publisher opens those fields as the event leaves the
// process and the consumer's parse wraps them again, so a sealed value is an UnreadableString on
// both sides (the backend's framework/unreadableEvent.ts).
import type { z } from 'zod';
import { unreadableSchemaPaths, type ResponseFieldPath } from './api-route.js';

export type EventContract<Name extends string = string, Payload extends z.ZodType = z.ZodType> = {
  readonly name: Name;
  readonly payload: Payload;
};

export type AnyEventContract = EventContract<string, z.ZodType>;

/** `payload` is the whole value published: an envelope's own fields are part of it. */
export function defineEvent<const Name extends string, Payload extends z.ZodType>(name: Name, payload: Payload): EventContract<Name, Payload> {
  return { name, payload };
}

/** The event as the backend holds it: its unreadable fields as UnreadableString. */
export type EventPayload<E extends AnyEventContract> = z.output<E['payload']>;

/** The event as it travels and as a client receives it: its unreadable fields as strings (ciphertext). */
export type EventWire<E extends AnyEventContract> = z.input<E['payload']>;

/** The payload's `unreadableString()` fields, at any depth. */
export function unreadableEventPaths(event: AnyEventContract): ResponseFieldPath[] {
  return unreadableSchemaPaths(event.payload);
}
