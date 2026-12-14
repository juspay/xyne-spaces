import type { Prisma } from '@prisma/client';
import { api } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { ContractError, controller } from '@/framework/api';

// ─── Attachments for Claw (/attachments/claw/...): an attachment's details, not its bytes ──
// `originalFilename` is sealed: through the transit proxy the answer is re-encrypted (encryptAnswer).

/** The contract's fields, and only those. */
const attachmentFields = {
  id: true,
  entityType: true,
  entityId: true,
  conversationId: true,
  originalFilename: true,
  mimetype: true,
  size: true,
  uploadedByUserId: true,
  createdAt: true,
} as const;

/** How many of a thread's newest messages with files are searched for attachments that lack the conversation stamp. */
const THREAD_MESSAGE_CAP = 1000;

const answerAttachment = <A extends { createdAt: Date }>({ createdAt, ...rest }: A) => ({ ...rest, createdAt: createdAt.toISOString() });

/** GET /attachments/claw: one page of the attachments matching any of the selectors. */
export const clawAttachments = controller(api.attachments.claw.list, { encryptAnswer: true }, async ({ query, user }) => {
  const reader = clawReader(user);
  const { conversationId, ids, sort, limit, offset } = query;
  if (!conversationId && !query.entityId && !ids) {
    throw new ContractError(400, { error: 'conversationId, entityId or ids is required' });
  }
  const entityIds = [...(query.entityId ?? [])];
  if (conversationId) {
    // Not every message-create path stamps conversationId on the attachment row: its messages' ids
    // (entityId of a CHAT attachment) find the rest.
    const messages = await reader.db.message.findMany({
      where: await reader.scope('message', { conversationId, hasAttachment: true }),
      select: { messageId: true },
      orderBy: { createdAt: 'desc' },
      take: THREAD_MESSAGE_CAP,
    });
    entityIds.push(...messages.map((m) => m.messageId));
  }
  const selectors: Prisma.MessageAttachmentWhereInput[] = [
    ...(conversationId ? [{ conversationId }] : []),
    ...(entityIds.length ? [{ entityId: { in: entityIds } }] : []),
    ...(ids ? [{ id: { in: ids } }] : []),
  ];
  const where = await reader.scope('messageAttachment', { isDeleted: false, OR: selectors });
  const [rows, total] = await Promise.all([
    reader.db.messageAttachment.findMany({
      where,
      select: attachmentFields,
      orderBy: [{ createdAt: sort }, { id: sort }],
      take: limit,
      skip: offset,
    }),
    reader.db.messageAttachment.count({ where }),
  ]);
  return { attachments: rows.map(answerAttachment), total };
});

/** GET /attachments/claw/:attachmentId */
export const clawAttachment = controller(api.attachments.claw.get, { encryptAnswer: true }, async ({ params, user }) => {
  const reader = clawReader(user);
  const row = await reader.db.messageAttachment.findFirst({
    where: await reader.scope('messageAttachment', { id: params.attachmentId, isDeleted: false }),
    select: attachmentFields,
  });
  if (!row) throw new ContractError(404, { error: 'Attachment not found' });
  return answerAttachment(row);
});
