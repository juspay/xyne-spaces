import type { Prisma } from '@prisma/client';
import { api, type RouteQuery } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { ContractError, controller } from '@/framework/api';

// ─── Messages for Claw (/messages/claw/...): the Spaces MCP tools' and claw-auth's reads ──
// `content` is sealed: a call through the transit proxy runs with DEK passthrough and gets the
// answer re-encrypted for the proxy (encryptAnswer).

/** The contract's fields, and only those (a sealed column left out must not be read). */
const messageFields = {
  messageId: true,
  conversationId: true,
  senderId: true,
  content: true,
  msgType: true,
  hasAttachment: true,
  edited: true,
  createdAt: true,
  reactions_md: true,
} as const;

type MessageFilters = RouteQuery<typeof api.messages.claw.count>;

/** The filters as a where; one of conversationId, ids or senderId is required (no workspace-wide scan). */
function messageWhere(q: MessageFilters): Prisma.MessageWhereInput {
  if (!q.conversationId && !q.ids && !q.senderId) {
    throw new ContractError(400, { error: 'conversationId, ids or senderId is required' });
  }
  return {
    isDeleted: false,
    conversationId: q.conversationId && { in: q.conversationId },
    messageId: q.ids && { in: q.ids },
    senderId: { equals: q.senderId, not: q.excludeSenderId },
    hasAttachment: q.hasAttachment,
    msgType: q.msgType && { in: q.msgType },
    createdAt: { gte: q.createdFrom, gt: q.createdAfter, lte: q.createdTo },
  };
}

const answerMessage = <M extends { createdAt: Date }>({ createdAt, ...rest }: M) => ({ ...rest, createdAt: createdAt.toISOString() });

/** Public messages and those for the caller. A bot also has its own cards for one person, which are not for its answers. */
const forCaller = (userId: string | undefined): Prisma.MessageWhereInput => ({ OR: [{ visibleTo: null }, ...(userId ? [{ visibleTo: userId }] : [])] });

/** GET /messages/claw: one page of the matching messages, by time then id (a stable page order). */
export const clawMessages = controller(api.messages.claw.list, { encryptAnswer: true }, async ({ query, user }) => {
  const reader = clawReader(user);
  const rows = await reader.db.message.findMany({
    where: await reader.scope('message', { ...messageWhere(query), ...forCaller(user?.id) }),
    select: messageFields,
    orderBy: [{ createdAt: query.sort }, { messageId: query.sort }],
    take: query.limit,
    skip: query.offset,
  });
  return { messages: rows.map(answerMessage) };
});

/** GET /messages/claw/count */
export const clawMessageCount = controller(api.messages.claw.count, async ({ query, user }) => {
  const reader = clawReader(user);
  return { count: await reader.db.message.count({ where: await reader.scope('message', { ...messageWhere(query), ...forCaller(user?.id) }) }) };
});

/** GET /messages/claw/:messageId */
export const clawMessage = controller(api.messages.claw.get, { encryptAnswer: true }, async ({ params, user }) => {
  const reader = clawReader(user);
  const row = await reader.db.message.findFirst({
    where: await reader.scope('message', { messageId: params.messageId, isDeleted: false, ...forCaller(user?.id) }),
    select: messageFields,
  });
  if (!row) throw new ContractError(404, { error: 'Message not found' });
  return answerMessage(row);
});
