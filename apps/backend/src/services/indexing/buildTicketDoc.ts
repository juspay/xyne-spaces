import { isCiphertextValue, type TicketStatus, type TicketStatusV2 } from '@xyne/shared';
import { channelSchema, projectSchema, VespaDocType, type VespaTicketDocument } from '@/vespa/src/types';
import {
  channelWeightedSetFor,
  getRef,
  mapStatusToStatusV2,
  toDateString,
  toTimestamp,
} from '@/zero/vespa-injection/core/docHelpers';
import type { TicketRow } from './fetchTicket';

/**
 * The fields built from a ticket's encrypted description and its thread's first message. Without client encryption they
 * are plaintext; with it, the text fields are the encryption service's ciphertext and the mentions come from its facts.
 */
export interface TicketContentFields {
  /** The title as stored (Ticket.title is sealed), opened by shapeTicket (textForIndex). */
  title: string;
  /** The description as stored, passed on unread. */
  description: string;
  /** The vespaTextChunks template's result: a JSON array of chunks, or its ciphertext. */
  chunks: string;
  /** The vespaTicketDescriptionClean template's result. */
  descriptionClean: string;
  /** The vespaPlainText template's result for the thread's first message; '' when the thread has none. */
  initialMessage: string;
  /** Facts mentionUsernames of the description. */
  ticketMentions: string[];
}

/** A ticket document as written: chunks differ only while they are still encrypted. */
export type TicketDoc = Omit<VespaTicketDocument, 'chunks'> & { chunks: string[] | string };

/**
 * The ticket's Vespa document, field for field as mapTicket builds it, plus the `description_clean` the post-ingest hook
 * writes after it today. Pure: no database, no network, and it never reads the content itself.
 */
export function buildTicketDoc(row: TicketRow, content: TicketContentFields): TicketDoc {
  const { ticket, conversation } = row;

  // Encrypted chunks stay one ciphertext for the gateway to open.
  let chunks: string[] | string;
  if (isCiphertextValue(content.chunks)) {
    chunks = content.chunks;
  } else {
    chunks = JSON.parse(content.chunks) as string[];
  }
  const status = ticket.statusV2 || mapStatusToStatusV2(ticket.status as TicketStatus);

  const doc: TicketDoc = {
    docId: ticket.id,
    docType: VespaDocType.TICKET,
    convId: ticket.conversationId,
    userGroupId: ticket.userGroupId as string,
    channelRef: getRef(channelSchema, conversation?.channelId || ''),
    channelWeightedSet: channelWeightedSetFor(conversation?.channelId),
    projectRef: getRef(projectSchema, ticket.projectId),
    threadId: ticket.conversationId,
    status: status as TicketStatusV2,
    ownerEmail: ticket.createdBy,
    assignedTo: ticket.assignedTo || '',
    createdBy: ticket.createdBy,
    closedBy: ticket.closedBy || '',
    title: content.title,
    workflowType: '',
    description: content.description,
    chunks,
    ticketType: ticket.ticketType ?? '',
    isArchived: ticket.isArchived ?? false,
    priority: ticket.priority as VespaTicketDocument['priority'],
    stage: ticket.stageName,
    createdAtTimestamp: toTimestamp(ticket.createdAt),
    createdAt: toDateString(ticket.createdAt),
    updatedAt: toDateString(ticket.updatedAt),
    closedAt: toDateString(ticket.closedAt),
    deletedAt: toDateString(ticket.closedAt),
    parentTicketId: row.parentTicketId,
    boardId: ticket.boardId,
    attachmentIds: row.attachmentIds,
    metadata: JSON.stringify(ticket.metadata),
    formFields: row.formFields,
    formFieldGrams: row.formFieldGrams,
    eta: toDateString(ticket.eta),
    channelName: row.channelName,
    boardName: row.boardName,
    xyneId: ticket.xyneId,
    tags: row.tags,
    generatedTags: row.generatedTags,
    createdByName: row.createdByName,
    assignedToName: row.assignedToName,
    closedByName: row.closedByName,
    projectName: row.projectName,
    projectCode: row.projectCode,
    ticketMentions: content.ticketMentions,
    threadMentions: row.threadMentions,
    threadSenders: row.threadSenders,
    replyCount: conversation?.replyCount || 0,
    initialMessage: content.initialMessage,
    initialMessageSender: row.firstMessage?.senderName || '',
    parentTicketXyneId: row.parentTicketXyneId,
    childTicketXyneIds: row.childTicketXyneIds,
  };
  // Today the post-ingest hook writes it only when the cleaned text is not empty; tickets are upserted, so leaving it
  // out keeps what is stored, as the hook does.
  if (content.descriptionClean) {
    doc.description_clean = content.descriptionClean;
  }
  return doc;
}
