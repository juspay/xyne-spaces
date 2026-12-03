import { derive, UnreadableString, type FieldFacts } from '@xyne/shared';
import {
  vespaPlainTextTemplate,
  vespaTextChunksTemplate,
  vespaTicketDescriptionCleanTemplate,
} from '@xyne/shared/indexing';
import { composeIndexValues } from '@/services/encryption/compose';
import { deriveStoredFacts } from '@/zero/unreadableTransaction';
import { buildTicketDoc, type TicketDoc } from './buildTicketDoc';
import type { TicketRow } from './fetchTicket';

/**
 * A ticket's Vespa document from its row, without reading its description or first message here. With client
 * encryption on, the encryption service builds the chunks, the cleaned description and the first message's text next
 * to the plaintext and returns them encrypted, and returns the mentioned names as facts. With it off, the same
 * templates and extractors run here.
 */
export async function shapeTicket(row: TicketRow): Promise<TicketDoc> {
  const { ticket, firstMessage } = row;
  const description = UnreadableString.make(ticket.description || '');

  // Separate calls: the description and the first message are each encrypted under their own row's workspace.
  const [descriptionValues, initialMessage, mentions] = await Promise.all([
    composeDescriptionValues(description, ticket.workspaceId),
    composeFirstMessageText(firstMessage),
    deriveDescriptionMentions(ticket),
  ]);
  const [chunks, descriptionClean] = descriptionValues;

  return buildTicketDoc(row, {
    description: ticket.description,
    chunks: chunks ?? '[""]',
    descriptionClean: descriptionClean ?? '',
    initialMessage: initialMessage ?? '',
    ticketMentions: mentions.mentionUsernames ?? [],
  });
}

/** The description's chunks and its cleaned text, built next to the plaintext. */
function composeDescriptionValues(description: UnreadableString, workspaceId: string): Promise<string[]> {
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
  const content = UnreadableString.make(firstMessage.content);
  const requests = [{ template: vespaPlainTextTemplate, inputs: { content } }];
  const [text] = await composeIndexValues(requests, { workspaceId: firstMessage.workspaceId });
  return text;
}

/** The names mentioned in the description. */
async function deriveDescriptionMentions(ticket: TicketRow['ticket']): Promise<FieldFacts> {
  const spec = { description: { mentionUsernames: derive.mentionUsernames } };
  const [facts] = await deriveStoredFacts('tickets', [ticket], spec, ticket.workspaceId);
  return facts?.['description'] ?? {};
}
