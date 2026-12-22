import { derive, UnreadableString, type FieldFacts } from '@xyne/spec';
import {
  vespaPlainTextTemplate,
  vespaTextChunksTemplate,
  vespaTicketDescriptionCleanTemplate,
} from '@xyne/spec';
import { composeIndexValues } from '@/services/encryption/unreadableBuilder';
import { textForIndex } from '@/vespa/indexText';
import { sealedValue } from './sealedValue';
import { deriveStoredFacts } from '@/zero/unreadableTransaction';
import { VespaDocType } from '@/vespa/src/types';
import { buildTicketDoc, type TicketDoc } from './buildTicketDoc';
import type { TICKET_THREAD_FIELDS, TicketRow, TicketThreadRow } from './fetchTicket';

/**
 * A ticket's Vespa document from its row, without reading its description or first message here. With client
 * encryption on, the encryption service builds the chunks, the cleaned description and the first message's text next
 * to the plaintext and returns them encrypted, and returns the mentioned names as facts. With it off, the same
 * templates and extractors run here.
 */
export async function shapeTicket(row: TicketRow): Promise<TicketDoc> {
  const { ticket, firstMessage } = row;
  const description = sealedValue(ticket.description);

  // Separate calls: the description and the first message are each encrypted under their own row's workspace.
  const [descriptionValues, initialMessage, mentions] = await Promise.all([
    composeDescriptionValues(description, ticket.workspaceId),
    composeFirstMessageText(firstMessage),
    deriveDescriptionMentions(ticket),
  ]);
  const [chunks, descriptionClean] = descriptionValues.map(value => textForIndex(value));

  return buildTicketDoc(row, {
    title: textForIndex(ticket.title) ?? '',
    description: textForIndex(ticket.description) ?? '',
    chunks: chunks ?? '[""]',
    descriptionClean: descriptionClean ?? '',
    initialMessage: initialMessage ?? '',
    ticketMentions: mentions.mentionUsernames ?? [],
  });
}

/** A ticket's TICKET_THREAD_FIELDS, the first message's text built as shapeTicket builds it. */
export async function shapeTicketThread(row: TicketThreadRow): Promise<Pick<TicketDoc, (typeof TICKET_THREAD_FIELDS)[number]>> {
  return {
    docType: VespaDocType.TICKET,
    docId: row.ticket.id,
    threadSenders: row.threadSenders,
    threadMentions: row.threadMentions,
    replyCount: row.conversation.replyCount,
    initialMessage: (await composeFirstMessageText(row.firstMessage)) ?? '',
    initialMessageSender: row.firstMessage?.senderName ?? '',
  };
}

/** The description's chunks and its cleaned text, built next to the plaintext. */
function composeDescriptionValues(description: UnreadableString, workspaceId: string): Promise<UnreadableString[]> {
  const requests = [
    { template: vespaTextChunksTemplate, inputs: { content: description } },
    { template: vespaTicketDescriptionCleanTemplate, inputs: { content: description } },
  ];
  return composeIndexValues(requests, { workspaceId });
}

/** The thread's first message as plain text; '' when the thread has none. */
async function composeFirstMessageText(firstMessage: TicketRow['firstMessage']): Promise<string | undefined> {
  if (!firstMessage) {
    return '';
  }
  const content = sealedValue(firstMessage.content);
  const requests = [{ template: vespaPlainTextTemplate, inputs: { content } }];
  const [text] = await composeIndexValues(requests, { workspaceId: firstMessage.workspaceId });
  return textForIndex(text);
}

/** The names mentioned in the description. */
async function deriveDescriptionMentions(ticket: TicketRow['ticket']): Promise<FieldFacts> {
  const spec = { description: { mentionUsernames: derive.mentionUsernames } };
  const [facts] = await deriveStoredFacts('tickets', [ticket], spec, ticket.workspaceId);
  return facts?.['description'] ?? {};
}
