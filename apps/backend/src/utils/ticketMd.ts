import {
  serializeSubTicketsMd,
  resolveConversationAnchorType,
  buildTicketCardSummary,
  SUB_TICKETS_MD_LIMIT,
} from '@xyne/shared';
import { parentMessageMdTemplate, ticketMdTemplate } from '@xyne/spec';
import { UnreadableString, derive } from '@xyne/spec';
import type { TicketCardSummary, ParentMessageSummary } from '@xyne/shared';
import type { Db, DbTicket } from '@/database/db';
import { readRowFacts } from '@/database/readFacts';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { composeWithTicketTitle } from '@/utils/ticketTitle';

type PrismaTransaction = Omit<
  Db,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;

/** The ticket card fields of `conversation.ticket_md` other than its id and sealed description. */
type TicketMdOverrides = Omit<Partial<TicketCardSummary>, 'title' | 'description' | 'id'>;

/**
 * `conversation.ticket_md`, the ticket card snapshot, for `ticket`: built through compose
 * (ticketMdTemplate) because it carries the sealed title and description, so the encryption service builds
 * it and it comes back sealed. `current` (the stored value) makes an unchanged rebuild return null.
 */
export const composeTicketMd = async (
  ticket: DbTicket,
  options: { current?: UnreadableString | null; overrides?: TicketMdOverrides } = {},
): Promise<UnreadableString | null> => {
  const result = await composeSafe(
    {
      template: ticketMdTemplate,
      inputs: {
        id: ticket.id,
        title: ticket.title,
        description: ticket.description ?? null,
        statusV2: ticket.statusV2,
        priority: ticket.priority,
        assignedTo: ticket.assignedTo ?? null,
        createdBy: ticket.createdBy,
        createdAt: ticket.createdAt.getTime(),
        eta: ticket.eta ? ticket.eta.getTime() : null,
        xyneId: ticket.xyneId,
        stageName: ticket.stageName,
        ticketType: ticket.ticketType ?? null,
        channelId: ticket.channelId,
        conversationId: ticket.conversationId,
        ...options.overrides,
      },
      current: options.current ?? null,
    },
    { workspaceId: ticket.workspaceId },
  );
  return result.unchanged ? null : result.value;
};

/** Rebuilds `conversation.ticket_md` from `ticket` (composeTicketMd); written only when it changed. */
export const syncConversationTicketMdFromPrismaTicket = async (
  tx: PrismaTransaction,
  ticket: DbTicket,
  overrides: TicketMdOverrides = {},
): Promise<void> => {
  if (!ticket.conversationId) return;

  const conversation = await tx.conversation.findUnique({
    where: { conversationId: ticket.conversationId },
    select: { ticket_md: true },
  });
  if (!conversation) return;

  const ticketMd = await composeTicketMd(ticket, { current: conversation.ticket_md, overrides });
  if (!ticketMd) return;

  await tx.conversation.update({
    where: { conversationId: ticket.conversationId },
    data: { ticket_md: ticketMd },
  });

  await syncParentConversationsSubTicketsMd(tx, ticket.id);

  const childMappings = await tx.ticketSubTicketMapping.findMany({
    where: { ticketId: ticket.id },
    select: { subTicket: { select: { mappedTicketId: true } } },
  });
  for (const mapping of childMappings) {
    const childTicketId = mapping.subTicket?.mappedTicketId;
    if (childTicketId && childTicketId !== ticket.id) {
      await linkSubTicketConversationToParent(tx, childTicketId, ticket.id);
    }
  }
};

export const syncConversationSubTicketsMd = async (
  tx: PrismaTransaction,
  parentTicketId: string,
): Promise<void> => {
  const parent = await tx.ticket.findUnique({
    where: { id: parentTicketId },
    select: { conversationId: true },
  });
  if (!parent?.conversationId) return;

  const mappings = await tx.ticketSubTicketMapping.findMany({
    where: { ticketId: parentTicketId },
    select: { subTicket: { select: { mappedTicketId: true } } },
  });
  const mappedTicketIds = mappings
    .map((mapping) => mapping.subTicket?.mappedTicketId)
    .filter((id): id is string => Boolean(id) && id !== parentTicketId);

  const [children, totalChildren] = await Promise.all([
    tx.ticket.findMany({
      where: { id: { in: mappedTicketIds } },
      orderBy: { createdAt: 'asc' },
      take: SUB_TICKETS_MD_LIMIT,
    }),
    tx.ticket.count({ where: { id: { in: mappedTicketIds } } }),
  ]);
  const summaries = children.map((child) =>
    buildTicketCardSummary({
      id: child.id,
      // No title or description: both are sealed and sub_tickets_md is plain (as updateSubTicketsMdFromZero).
      title: '',
      description: null,
      statusV2: child.statusV2 as TicketCardSummary['statusV2'],
      priority: child.priority as TicketCardSummary['priority'],
      assignedTo: child.assignedTo ?? null,
      createdBy: child.createdBy,
      createdAt: child.createdAt,
      eta: child.eta,
      xyneId: child.xyneId,
      stageName: child.stageName,
      ticketType: child.ticketType ?? null,
      channelId: child.channelId,
      conversationId: child.conversationId,
    })
  );

  const subTicketsMd = serializeSubTicketsMd(totalChildren, summaries);

  const conversation = await tx.conversation.findUnique({
    where: { conversationId: parent.conversationId },
    select: { sub_tickets_md: true },
  });
  if (!conversation) return;
  if ((conversation.sub_tickets_md ?? null) === subTicketsMd) return;

  await tx.conversation.update({
    where: { conversationId: parent.conversationId },
    data: { sub_tickets_md: subTicketsMd },
  });
};

export const writeConversationAnchor = async (
  tx: PrismaTransaction,
  conversationId: string,
  summary: Omit<ParentMessageSummary, 'content'> & { content: string | UnreadableString },
): Promise<void> => {
  if (summary.conversationId && summary.conversationId === conversationId) return;

  const conversation = await tx.conversation.findUnique({
    where: { conversationId },
    select: { parent_message_md: true, workspaceId: true },
  });
  if (!conversation) return;

  // parent_message_md is sealed: the existing anchor's kind comes from facts, and the new md is
  // composed (parentMessageMdTemplate), skipped when it equals the stored one.
  const facts = await readRowFacts(
    'Conversation',
    conversation,
    { parent_message_md: { parentAnchorType: derive.parentAnchorType } },
    conversation.workspaceId,
  );
  const existingAnchorType = facts.parent_message_md?.parentAnchorType;
  if (existingAnchorType && existingAnchorType !== resolveConversationAnchorType(summary)) {
    return;
  }

  const anchor = await composeSafe(
    {
      template: parentMessageMdTemplate,
      inputs: {
        messageId: summary.messageId,
        conversationId: summary.conversationId ?? null,
        channelId: summary.channelId ?? null,
        senderId: summary.senderId,
        content: summary.content instanceof UnreadableString ? summary.content : UnreadableString.make(summary.content),
        msgType: summary.msgType,
        createdAt: summary.createdAt,
        anchorType: summary.anchorType ?? null,
      },
      current: conversation.parent_message_md,
    },
    { workspaceId: conversation.workspaceId },
  );
  if (anchor.unchanged) return;

  await tx.conversation.update({
    where: { conversationId },
    data: {
      parentMessageId: summary.messageId,
      parent_message_md: anchor.value,
    },
  });
};

export const linkSubTicketConversationToParent = async (
  tx: PrismaTransaction,
  childTicketId: string,
  parentTicketId: string,
): Promise<void> => {
  const child = await tx.ticket.findUnique({
    where: { id: childTicketId },
    select: { conversationId: true },
  });
  if (!child?.conversationId) return;

  const parent = await tx.ticket.findUnique({
    where: { id: parentTicketId },
    select: {
      conversationId: true,
      channelId: true,
      xyneId: true,
      title: true,
      createdBy: true,
      createdAt: true,
      workspaceId: true,
    },
  });
  if (!parent?.conversationId) return;

  if (child.conversationId === parent.conversationId) return;

  const parentConversation = await tx.conversation.findUnique({
    where: { conversationId: parent.conversationId },
    select: { initialMessageId: true },
  });
  if (!parentConversation) return;

  await writeConversationAnchor(tx, child.conversationId, {
    messageId: parentConversation.initialMessageId,
    conversationId: parent.conversationId,
    channelId: parent.channelId,
    senderId: parent.createdBy,
    // The title is sealed: the anchor's text is built by compose.
    content: await composeWithTicketTitle({ before: `${parent.xyneId} · `, title: parent.title, fallback: '' }, parent.workspaceId),
    msgType: 'SYSTEM' as ParentMessageSummary['msgType'],
    createdAt: parent.createdAt.getTime(),
    anchorType: 'SUBTICKET',
  });
};

export const syncParentConversationsSubTicketsMd = async (
  tx: PrismaTransaction,
  childTicketId: string,
): Promise<void> => {
  const subTicketRows = await tx.subTicket.findMany({
    where: { mappedTicketId: childTicketId },
    select: { ticketMappings: { select: { ticketId: true } } },
  });

  const parentTicketIds = new Set<string>();
  for (const row of subTicketRows) {
    for (const mapping of row.ticketMappings) {
      if (mapping.ticketId !== childTicketId) parentTicketIds.add(mapping.ticketId);
    }
  }

  for (const parentTicketId of parentTicketIds) {
    await syncConversationSubTicketsMd(tx, parentTicketId);
  }

  const [firstParentTicketId] = parentTicketIds;
  if (firstParentTicketId) {
    await linkSubTicketConversationToParent(tx, childTicketId, firstParentTicketId);
  }
};
