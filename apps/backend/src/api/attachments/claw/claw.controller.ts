import type { Prisma } from '@prisma/client';
import { api } from '@xyne/spec';
import { clawReader, readEach } from '@/api/clawReader';
import type { DbMessageAttachment } from '@/database/db';
import { ContractError, controller } from '@/framework/api';
import { assertAttachmentAccess } from '@/services/attachmentAccessService';

// ─── Attachments for Claw (/attachments/claw/...): an attachment's details, not its bytes ──
// `originalFilename` is sealed: through the transit proxy the answer is re-encrypted (encryptAnswer).

/** The response fields and the two fields used only for authorization. */
const attachmentFields = {
  id: true,
  workspaceId: true,
  createdBy: true,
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

type AttachmentRow = DbMessageAttachment<{ select: typeof attachmentFields }>;

const answerAttachment = ({ workspaceId: _workspaceId, createdBy: _createdBy, createdAt, ...rest }: AttachmentRow) =>
  ({ ...rest, createdAt: createdAt.toISOString() });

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
  // Apply offset, limit and total to the authorized rows in the requested order.
  const attachments: ReturnType<typeof answerAttachment>[] = [];
  let total = 0;
  let cursor: string | undefined;
  const batchSize = 100;
  while (true) {
    const rows: AttachmentRow[] = await reader.db.messageAttachment.findMany({
      where,
      select: attachmentFields,
      orderBy: [{ createdAt: sort }, { id: sort }],
      take: batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const access = await readEach(rows, (row) => assertAttachmentAccess(row, user!.id, user!.workspaceId));
    for (const [index, row] of rows.entries()) {
      if (!access[index].ok) continue;
      if (total >= offset && attachments.length < limit) attachments.push(answerAttachment(row));
      total++;
    }
    if (rows.length < batchSize) break;
    cursor = rows[rows.length - 1].id;
  }
  return { attachments, total };
});

/** GET /attachments/claw/:attachmentId */
export const clawAttachment = controller(api.attachments.claw.get, { encryptAnswer: true }, async ({ params, user }) => {
  const reader = clawReader(user);
  const row = await reader.db.messageAttachment.findFirst({
    where: await reader.scope('messageAttachment', { id: params.attachmentId, isDeleted: false }),
    select: attachmentFields,
  });
  if (!row || !(await assertAttachmentAccess(row, user!.id, user!.workspaceId)).ok) {
    throw new ContractError(404, { error: 'Attachment not found' });
  }
  return answerAttachment(row);
});
