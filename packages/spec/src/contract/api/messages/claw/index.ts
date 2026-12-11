import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { MessageType } from '../../../enums.js';
import { clawPage, commaList, queryFlag } from '../../claw-query.js';

// ── Messages for Claw (/messages/claw), app login ──
// Reads for the Spaces MCP tools and claw-auth, with the caller's message ACL and workspace.
// `content` is sealed: through the transit proxy it goes out re-encrypted for the caller.

/** Which messages: at least one of `conversationId`, `ids` or `senderId`. Deleted messages never match. */
const filters = {
  /** Messages of these conversations (threads). */
  conversationId: commaList(100).optional(),
  /** These messages. */
  ids: commaList(100).optional(),
  senderId: z.string().min(1).max(64).optional(),
  /** Leave out this sender's messages (an agent's own posts). */
  excludeSenderId: z.string().min(1).max(64).optional(),
  hasAttachment: queryFlag.optional(),
  /** Only these types, comma-separated. */
  msgType: commaList(100, z.nativeEnum(MessageType)).optional(),
  /** Sent at or after. */
  createdFrom: z.coerce.date().optional(),
  /** Sent strictly after. */
  createdAfter: z.coerce.date().optional(),
  /** Sent at or before. */
  createdTo: z.coerce.date().optional(),
};

/** A message as Claw reads it. */
const message = z.object({
  messageId: z.string(),
  conversationId: z.string(),
  senderId: z.string(),
  /** Sealed (Message.content): the stored rich-text HTML. */
  content: unreadableString(),
  msgType: z.string(),
  hasAttachment: z.boolean(),
  edited: z.boolean(),
  createdAt: z.string(),
  /** Who reacted with what, as stored (`:::reactions\n<emoji>: [userId,…]\n:::`). */
  reactions_md: z.string().nullable(),
});

/** `/messages/claw`. Key order is the mount order: the literal paths before `/:messageId`. */
export const claw = route('/claw', {
  /** One page of the matching messages, by time (`sort`, then messageId). */
  list: {
    method: 'GET',
    path: '',
    query: z.object({ ...filters, sort: z.enum(['asc', 'desc']).default('asc'), ...clawPage(500, 100, 10_000) }),
    response: z.object({ messages: z.array(message) }),
  },
  /** How many messages match. */
  count: {
    method: 'GET',
    path: '/count',
    query: z.object(filters),
    response: z.object({ count: z.number() }),
  },
  /** One message; 404 when it is deleted or the caller cannot read it. */
  get: {
    method: 'GET',
    path: '/:messageId',
    params: z.object({ messageId: z.string().min(1) }),
    response: message,
  },
});
