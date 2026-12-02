import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── In-call chat (/calls/chat), for accepted participants of a live call ──
// Call chat messages (call_messages) are not stored encrypted.

const params = z.object({ externalId: z.string().min(1) });
/** The answer once the call has ended (every chat route answers it, with 200). */
const ended = z.object({ status: z.literal('ended') });
const rows = z.array(z.record(z.string(), z.unknown()));

/** `/calls/chat`. Key order is the mount order. */
export const chat = route('/chat', {
  /** Post a message (201 with the stored message, its sender's name and whether they are a guest). */
  send: {
    method: 'POST',
    path: '/:externalId/messages',
    params,
    body: z.object({ message: z.string() }),
    response: z.union([ended, z.looseObject({ displayName: z.string(), isExternal: z.boolean() })]),
  },
  /** The messages, newest `limit` (at most 200, default 100) before `before`. */
  messages: {
    method: 'GET',
    path: '/:externalId/messages',
    params,
    query: z.object({ limit: z.string().optional(), before: z.string().optional() }),
    response: z.union([ended, z.object({ messages: rows })]),
  },
  participants: {
    method: 'GET',
    path: '/:externalId/participants',
    params,
    response: z.union([ended, z.object({ participants: rows })]),
  },
});
