import { route } from '../../../../core/api-route.js';
import { derive } from '../../../../core/extractors.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';

// ── In-call chat (/calls/chat), for accepted participants of a live call ──

const params = z.object({ externalId: z.string().min(1) });
/** The answer once the call has ended (every chat route answers it, with 200). */
const ended = z.object({ status: z.literal('ended') });
const rows = z.array(z.record(z.string(), z.unknown()));
/** A call_messages row; its `message` is sealed. */
export const callChatMessage = z.looseObject({ message: unreadableString() });

/** `/calls/chat`. Key order is the mount order. */
export const chat = route('/chat', {
  /** Post a message (201 with the stored message, its sender's name and whether they are a guest). */
  send: {
    method: 'POST',
    path: '/:externalId/messages',
    params,
    body: z.object({ message: unreadableString() }),
    sourceToDerived: { message: { textIsEmpty: derive.textIsEmpty, rawLength: derive.rawLength } },
    // One object, not a union with `ended`: the answer boundary does not look into unions, and
    // the sealed `message` must be found. An ended call answers only `status`.
    response: z.looseObject({
      status: z.literal('ended').optional(),
      message: unreadableString().optional(),
      displayName: z.string().optional(),
      isExternal: z.boolean().optional(),
    }),
  },
  /** The messages, newest `limit` (at most 200, default 100) before `before`. */
  messages: {
    method: 'GET',
    path: '/:externalId/messages',
    params,
    query: z.object({ limit: z.string().optional(), before: z.string().optional() }),
    // One object (see send): `messages`, or `status` once the call has ended.
    response: z.object({ status: z.literal('ended').optional(), messages: z.array(callChatMessage).optional() }),
  },
  participants: {
    method: 'GET',
    path: '/:externalId/participants',
    params,
    response: z.union([ended, z.object({ participants: rows })]),
  },
});
