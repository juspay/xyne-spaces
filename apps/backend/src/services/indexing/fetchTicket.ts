import type { IndexJob } from '@xyne/orchestrator';
import { db } from '@/database/client';
import { DESK_EMAIL_SOURCE_TYPE } from '@/tags';
import type { VespaTicketDocument } from '@/vespa/src/types';
import { loadTicketFormFields, resolveTicketRelationships } from '@/zero/vespa-injection/core/mapper';
import { channelDisplayName, readThreadPeople } from './fetchMessage';

/**
 * Everything a ticket's Vespa document is built from, read from the database only, as mapTicket reads it. The
 * description and the first message's content stay as stored: the shape step turns them into fields.
 */
export function fetchTicket(job: IndexJob) {
  return readTicket(job.docId);
}

/** The row fetchTicket reads for an existing ticket. */
export type TicketRow = Exclude<Awaited<ReturnType<typeof readTicket>>, null>;

/** The ticket fields a thread sync writes. */
export const TICKET_THREAD_FIELDS = [
  'docType',
  'docId',
  'threadSenders',
  'threadMentions',
  'replyCount',
  'initialMessage',
  'initialMessageSender',
] as const satisfies readonly (keyof VespaTicketDocument)[];

/** What a thread sync reads for its ticket: only what TICKET_THREAD_FIELDS are built from, named as in TicketRow. */
export type TicketThreadRow = Pick<TicketRow, 'threadSenders' | 'threadMentions' | 'firstMessage'> & {
  threadOnly: true;
  ticket: Pick<TicketRow['ticket'], 'id' | 'workspaceId'>;
  conversation: { replyCount: number };
};

export async function readTicket(ticketId: string) {
  const ticket = await db.ticket.findUnique({ where: { id: ticketId } });
  if (!ticket) {
    return null;
  }

  const [
    conversation,
    attachments,
    subTicket,
    tags,
    board,
    channel,
    project,
    createdByName,
    assignedToName,
    closedByName,
    relationships,
    form,
    people,
    firstMessage,
    generatedTags,
  ] = await Promise.all([
    db.conversation.findUnique({ where: { conversationId: ticket.conversationId }, select: { channelId: true, replyCount: true } }),
    db.messageAttachment.findMany({ where: { conversationId: ticket.conversationId }, select: { id: true } }),
    db.subTicket.findFirst({ where: { mappedTicketId: ticket.id }, select: { mappedTicketId: true } }),
    db.ticketTag.findMany({ where: { ticketId: ticket.id }, select: { name: true } }),
    db.board.findUnique({ where: { id: ticket.boardId }, select: { name: true } }),
    db.channel.findUnique({ where: { id: ticket.channelId }, select: { name: true, scopeType: true } }),
    db.project.findUnique({ where: { id: ticket.projectId }, select: { name: true, code: true } }),
    userName(ticket.createdBy),
    userName(ticket.assignedTo),
    userName(ticket.closedBy),
    resolveTicketRelationships(ticket.id),
    loadTicketFormFields(ticket.id),
    readThreadPeople(ticket.conversationId),
    readFirstMessage(ticket.conversationId),
    readGeneratedTags(ticket.conversationId, ticket.workspaceId),
  ]);
  const channelName = await channelDisplayName(channel?.name || '', channel?.scopeType);

  return {
    ticket,
    conversation,
    attachmentIds: attachments.map(attachment => attachment.id),
    parentTicketId: subTicket?.mappedTicketId || '',
    tags: tags.map(tag => tag.name),
    boardName: board?.name || '',
    channelName,
    projectName: project?.name || '',
    projectCode: project?.code || '',
    createdByName,
    assignedToName,
    closedByName,
    ...relationships,
    ...form,
    ...people,
    firstMessage,
    generatedTags,
  };
}

/** A user's name, '' when there is no user. */
async function userName(id: string | null): Promise<string> {
  if (!id) {
    return '';
  }
  const user = await db.user.findUnique({ where: { id }, select: { name: true } });
  return user?.name || '';
}

/**
 * The first message of a thread, deleted or not, as mapTicket and updateTicketThreadFields pick it, with its content
 * as stored (ciphertext under client encryption) and its sender's name. Null for a thread with no messages.
 */
export async function readFirstMessage(conversationId: string) {
  const first = await db.message.findFirst({
    where: { conversationId },
    orderBy: { createdAt: 'asc' },
    select: { content: true, senderId: true, workspaceId: true },
  });
  if (!first) {
    return null;
  }
  const sender = await db.user.findUnique({ where: { id: first.senderId }, select: { name: true } });
  return { content: first.content || '', workspaceId: first.workspaceId, senderName: sender?.name || '' };
}

/** The tag framework's tags on the thread's latest desk email (it tags desk email, not tickets), as `category:tag`. */
async function readGeneratedTags(conversationId: string, workspaceId: string): Promise<string[]> {
  if (!conversationId) {
    return [];
  }
  const latestEmail = await db.email.findFirst({
    where: { conversationId },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  if (!latestEmail) {
    return [];
  }
  const rows = await db.tag.findMany({
    where: { sourceId: latestEmail.id, sourceType: DESK_EMAIL_SOURCE_TYPE, isDeleted: false, workspaceId },
    select: { tag: true, tagCategory: true },
  });
  return rows.map(row => `${row.tagCategory}:${row.tag}`);
}
