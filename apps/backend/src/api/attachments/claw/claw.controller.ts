import type { Prisma } from '@prisma/client';
import { api } from '@xyne/spec';
import { clawReader, readEach } from '@/api/clawReader';
import type { DbMessageAttachment } from '@/database/db';
import { attachmentController } from '@/controllers/attachmentController';
import { ContractError, controller } from '@/framework/api';
import { assertAttachmentAccess } from '@/services/attachmentAccessService';
import type { AuthenticatedUser } from '@/types/express';

// ─── Attachments for Claw (/attachments/claw/...) ──
// `originalFilename` is sealed: through the transit proxy the answer is re-encrypted (encryptAnswer).

/** The response fields and the two fields used only for authorization. */
const attachmentFields = {
  id: true,
  workspaceId: true,
  createdBy: true,
  entityType: true,
  entityId: true,
  conversationId: true,
  metadata: true,
  originalFilename: true,
  mimetype: true,
  size: true,
  uploadedByUserId: true,
  createdAt: true,
} as const;

/** How many of a thread's newest messages with files are searched for attachments that lack the conversation stamp. */
const THREAD_MESSAGE_CAP = 1000;

type AttachmentRow = DbMessageAttachment<{ select: typeof attachmentFields }>;

const answerAttachment = ({ workspaceId: _workspaceId, createdBy: _createdBy, metadata: _metadata, createdAt, ...rest }: AttachmentRow) =>
  ({ ...rest, createdAt: createdAt.toISOString() });

/** GET /attachments/claw: one page of the attachments matching any of the selectors. */
export const clawAttachments = controller(api.attachments.claw.list, { encryptAnswer: true }, async ({ query, user }) => {
  const reader = clawReader(user);
  const { conversationId, ids, sort, limit, offset } = query;
  if (!conversationId && !query.entityId && !ids) {
    throw new ContractError(400, { error: 'conversationId, entityId or ids is required' });
  }
  const entityIds = [...(query.entityId ?? [])];
  // The messages among them that the caller can read.
  const messageIds: string[] = [];
  if (entityIds.length) {
    const messages = await reader.db.message.findMany({
      where: await reader.scope('message', { messageId: { in: entityIds } }),
      select: { messageId: true },
    });
    messageIds.push(...messages.map((m) => m.messageId));
  }
  if (conversationId) {
    // Not every message-create path stamps conversationId on the attachment row: its messages' ids
    // (entityId of a CHAT attachment) find the rest.
    const messages = await reader.db.message.findMany({
      where: await reader.scope('message', { conversationId, hasAttachment: true }),
      select: { messageId: true },
      orderBy: { createdAt: 'desc' },
      take: THREAD_MESSAGE_CAP,
    });
    const found = messages.map((m) => m.messageId);
    entityIds.push(...found);
    messageIds.push(...found);
  }
  const selectors: Prisma.MessageAttachmentWhereInput[] = [
    ...(conversationId ? [{ conversationId }] : []),
    ...(entityIds.length ? [{ entityId: { in: entityIds } }] : []),
    ...(ids ? [{ id: { in: ids } }] : []),
  ];
  const { id: userId, workspaceId } = user!;
  const match = { workspaceId, isDeleted: false, OR: selectors };
  const scope = await reader.scope('messageAttachment', {});
  const participant = { participants: { some: { userId } } };
  const conversation = { OR: [{ conversationId: null }, { conversation: { channel: participant } }] };
  const unsent = ['DRAFT', 'DELAYED_MESSAGE'];
  const ticketEntities = ['IMPACT', 'FORM_ENTITY_VALUE'];
  const entities = ['CANVAS', 'SDLC_HUB', 'RECORDING', ...ticketEntities];

  // These files use their owning entity's access rules. Check each owner once.
  const owners = await reader.db.messageAttachment.groupBy({
    by: ['entityType', 'entityId'],
    where: { AND: [match, scope, { entityType: { in: entities } }] },
    _min: { id: true, createdBy: true },
  });
  const allowed = await readEach(owners, async ({ entityType, entityId, _min }) => {
    // Conversation membership is checked separately in the page filter.
    const access = await assertAttachmentAccess({
      id: _min.id!, createdBy: _min.createdBy!, workspaceId, entityType, entityId, conversationId: null, metadata: null,
    }, userId, workspaceId);
    return access.ok ? { entityType, entityId } : null;
  });

  // Live sync includes the creator's own chat files even without a conversation.
  const visible: Prisma.MessageAttachmentWhereInput[] = [
    { entityType: 'CHAT', conversation: await reader.scope('conversation', {}) },
    { entityType: 'CHAT', conversationId: null, entityId: { in: messageIds } },
    { entityType: { in: unsent }, createdBy: userId },
    { entityType: { notIn: ['CHAT', ...unsent, ...entities] }, ...conversation },
  ];
  for (const owner of allowed) {
    if (!owner) continue;
    visible.push(ticketEntities.includes(owner.entityType) ? { ...owner, ...conversation } : owner);
  }
  const where: Prisma.MessageAttachmentWhereInput = {
    ...match,
    AND: [{ OR: [
      { entityType: 'CHAT', createdBy: userId },
      { AND: [scope, { OR: visible }] },
    ] }],
  };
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

/** The attachment, when it is not deleted and `user` can open it; 404 otherwise. */
async function readableAttachment(user: AuthenticatedUser | undefined, attachmentId: string): Promise<AttachmentRow> {
  const reader = clawReader(user);
  const row = await reader.db.messageAttachment.findFirst({
    where: await reader.scope('messageAttachment', { id: attachmentId, isDeleted: false }),
    select: attachmentFields,
  });
  if (!row || !(await assertAttachmentAccess(row, user!.id, user!.workspaceId)).ok) {
    throw new ContractError(404, { error: 'Attachment not found' });
  }
  return row;
}

/** GET /attachments/claw/:attachmentId */
export const clawAttachment = controller(api.attachments.claw.get, { encryptAnswer: true }, async ({ params, user }) =>
  answerAttachment(await readableAttachment(user, params.attachmentId)),
);

/** GET /attachments/claw/:attachmentId/download */
export const clawDownloadAttachment = controller(api.attachments.claw.download, async ({ params, user }, reply) => {
  await readableAttachment(user, params.attachmentId);
  return attachmentController.attachmentFile(user, params.attachmentId, undefined, reply);
});
