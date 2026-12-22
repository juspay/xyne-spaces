import type { Transaction } from '@rocicorp/zero';
import { updateParentSubTicketsMdFromZero } from '@xyne/shared';
import { initialMessageMdTemplate, parentMessageMdTemplate } from '@xyne/spec';
import { derive } from '@xyne/spec';
import type { Schema } from '@xyne/shared';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { composeWithTicketTitle } from '@/utils/ticketTitle';
import { zql } from '../queries';
import { type UnreadableTransaction, unreadableTransaction } from '../unreadableTransaction';

// Md columns made from a message's text (and a sub-ticket's anchor), built by compose so ciphertext
// never ends up inside an md and they are stored already encrypted.

/** A message row as a sync handler reads it: content and link_preview_md as stored. */
type StoredMessage = {
  messageId: string;
  conversationId: string;
  workspaceId?: string | null;
  senderId: string;
  content: string;
  msgType: string;
  createdAt: number;
  hasAttachment?: boolean;
  edited?: boolean;
  isDeleted?: boolean;
  showInChannel?: boolean;
  visibleTo?: string | null;
  metadata?: unknown;
  nudgeCount?: number | null;
  isSent?: boolean;
  reactions_md?: string | null;
  link_preview_md?: string | null;
  childConversationId?: string | null;
};

type TargetConversation = { conversationId: string; workspaceId: string };

/**
 * The sealed values compose needs, read through unreadableTransaction (the reader boxes them): the
 * message's content and link preview, and the conversation's current md column.
 */
async function sealedParts(tx: Transaction<Schema>, workspaceId: string, messageId: string, conversationId: string) {
  const sealedTx = unreadableTransaction(tx, workspaceId);
  const [message, conversation] = await Promise.all([
    sealedTx.run(zql.messages.where('messageId', messageId).one()),
    sealedTx.run(zql.conversations.where('conversationId', conversationId).one()),
  ]);
  return { message, conversation };
}

/** Rebuilds `conversation.initial_message_md` from `message`; writes it only when it changed. */
export async function composeInitialMessageMd(
  tx: Transaction<Schema>,
  message: StoredMessage,
  conversation: TargetConversation & { initial_message_md: string | null },
): Promise<void> {
  const sealed = await sealedParts(tx, conversation.workspaceId, message.messageId, conversation.conversationId);
  if (!sealed.message) return;
  const result = await composeSafe(
    {
      template: initialMessageMdTemplate,
      inputs: {
        messageId: message.messageId,
        conversationId: message.conversationId,
        workspaceId: message.workspaceId,
        senderId: message.senderId,
        content: sealed.message.content,
        msgType: message.msgType,
        createdAt: message.createdAt,
        hasAttachment: message.hasAttachment,
        edited: message.edited,
        isDeleted: message.isDeleted,
        showInChannel: message.showInChannel,
        visibleTo: message.visibleTo,
        metadata: message.metadata,
        nudgeCount: message.nudgeCount,
        isSent: message.isSent,
        reactions_md: message.reactions_md,
        link_preview_md: sealed.message.link_preview_md ?? null,
        childConversationId: message.childConversationId,
      },
      current: sealed.conversation?.initial_message_md ?? null,
    },
    { workspaceId: conversation.workspaceId },
  );
  if (result.unchanged) return;
  // Written sealed: unreadableTransaction unwraps it for the database.
  await unreadableTransaction(tx, conversation.workspaceId).mutate.conversations.update({
    conversationId: conversation.conversationId,
    initial_message_md: result.value,
  });
}

/** Rebuilds `conversation.parent_message_md` from its parent `message`; writes it only when it changed. */
export async function composeParentMessageMd(
  tx: Transaction<Schema>,
  message: Pick<StoredMessage, 'messageId' | 'conversationId' | 'senderId' | 'content' | 'msgType' | 'createdAt'>,
  conversation: TargetConversation & { parent_message_md: string | null },
): Promise<void> {
  const sealed = await sealedParts(tx, conversation.workspaceId, message.messageId, conversation.conversationId);
  if (!sealed.message) return;
  const result = await composeSafe(
    {
      template: parentMessageMdTemplate,
      inputs: {
        messageId: message.messageId,
        conversationId: message.conversationId,
        senderId: message.senderId,
        content: sealed.message.content,
        msgType: message.msgType,
        createdAt: message.createdAt,
      },
      current: sealed.conversation?.parent_message_md ?? null,
    },
    { workspaceId: conversation.workspaceId },
  );
  if (result.unchanged) return;
  // Written sealed: unreadableTransaction unwraps it for the database.
  await unreadableTransaction(tx, conversation.workspaceId).mutate.conversations.update({
    conversationId: conversation.conversationId,
    parent_message_md: result.value,
  });
}

/**
 * Links sub-ticket `childTicketId`'s conversation to its parent ticket's: its parent_message_md
 * becomes a SUBTICKET anchor on the parent's initial message, unless it already anchors a thread.
 * `linkSubTicketConversationToParentFromZero` on the server, with the md built by compose.
 */
export async function composeSubTicketAnchorMd(
  tx: UnreadableTransaction,
  childTicketId: string,
  parentTicketId: string,
): Promise<void> {
  const child = await tx.run(zql.tickets.where('id', childTicketId).one());
  if (!child?.conversationId) return;
  const parent = await tx.run(zql.tickets.where('id', parentTicketId).one());
  if (!parent?.conversationId) return;
  if (child.conversationId === parent.conversationId) return;

  const parentConversation = await tx.run(zql.conversations.where('conversationId', parent.conversationId).one());
  if (!parentConversation?.initialMessageId) return;
  const read = await tx.read(zql.conversations.where('conversationId', child.conversationId).one(), {
    parent_message_md: { parentAnchorType: derive.parentAnchorType },
  });
  const conversation = read?.row;
  if (!read || !conversation) return;

  // A thread's anchor is kept (writeConversationAnchorFromZero).
  if (read.facts.parent_message_md?.parentAnchorType === 'THREAD_REPLY') return;

  const result = await composeSafe(
    {
      template: parentMessageMdTemplate,
      inputs: {
        messageId: parentConversation.initialMessageId,
        conversationId: parent.conversationId,
        channelId: parent.channelId ?? null,
        senderId: parent.createdBy,
        // The xyneId and the sealed title, joined by compose.
        content: await composeWithTicketTitle({ before: `${parent.xyneId} · `, title: parent.title, fallback: '' }, conversation.workspaceId),
        msgType: 'SYSTEM',
        createdAt: parent.createdAt,
        anchorType: 'SUBTICKET',
      },
      current: conversation.parent_message_md,
    },
    { workspaceId: conversation.workspaceId },
  );
  if (result.unchanged) return;
  await tx.mutate.conversations.update({
    conversationId: child.conversationId,
    parentMessageId: parentConversation.initialMessageId,
    parent_message_md: result.value,
  });
}

/** `syncTicketRelativesFromZero` on the server: the sub-ticket anchors through composeSubTicketAnchorMd. */
export async function syncTicketRelatives(tx: Transaction<Schema>, ticketId: string): Promise<void> {
  await updateParentSubTicketsMdFromZero(tx, zql, ticketId);

  const childMappings = await tx.run(zql.ticket_sub_ticket_mappings.where('ticketId', ticketId));
  for (const mapping of childMappings) {
    const subTicket = await tx.run(zql.sub_tickets.where('id', mapping.subTicketId).one());
    if (subTicket?.mappedTicketId && subTicket.mappedTicketId !== ticketId) {
      await composeSubTicketAnchorMd(unreadableTransaction(tx, subTicket.workspaceId), subTicket.mappedTicketId, ticketId);
    }
  }
}
