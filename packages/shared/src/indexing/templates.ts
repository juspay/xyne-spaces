import { z } from 'zod';
import { defineComposeTemplate, type ComposeTemplate } from '../enc-contracts/compose.js';
import { unreadableString } from '../enc-contracts/unreadable-string.js';
import { extractLinksFromContent } from './messageLinks.js';
import { extractPlainTextFromHtml, messagePlainText } from './messageText.js';
import { chunkPlainText, cleanTicketDescriptionHtml } from './ticketText.js';

/**
 * A message's searchable text, built next to the plaintext: with DB encryption on the encryption
 * service decrypts `content`, runs this in the transformer and returns the text encrypted, so the
 * indexer never reads it; with it off, the backend runs it on the content it holds.
 */
export const vespaMessageTextTemplate = defineComposeTemplate({
  name: 'vespaMessageText',
  inputs: z.object({ content: unreadableString() }),
  build: ({ content }) => messagePlainText(content),
});

/**
 * A message's links, built next to the plaintext like vespaMessageText. A template builds one
 * string, so the list comes back as a JSON array: `["https://…", …]`, `[]` when there are none.
 */
export const vespaMessageLinksTemplate = defineComposeTemplate({
  name: 'vespaMessageLinks',
  inputs: z.object({ content: unreadableString() }),
  build: ({ content }) => JSON.stringify(extractLinksFromContent(content)),
});

/**
 * Whether a message has links, from the same parse as vespaMessageLinks: `"true"` or `"false"`, which Vespa takes for
 * a bool. With DB encryption on it comes back encrypted, so the indexer cannot count the links it cannot read.
 */
export const vespaMessageHasLinksTemplate = defineComposeTemplate({
  name: 'vespaMessageHasLinks',
  inputs: z.object({ content: unreadableString() }),
  build: ({ content }) => String(extractLinksFromContent(content).length > 0),
});

/** HTML as plain text, as a ticket's thread fields index its first message (initialMessage). */
export const vespaPlainTextTemplate = defineComposeTemplate({
  name: 'vespaPlainText',
  inputs: z.object({ content: unreadableString() }),
  build: ({ content }) => extractPlainTextFromHtml(content),
});

/**
 * HTML as plain text in chunks of up to 1500 characters, as a ticket's `chunks` are indexed. A JSON array, like
 * vespaMessageLinks: `[""]` for empty HTML, as chunkPlainText returns.
 */
export const vespaTextChunksTemplate = defineComposeTemplate({
  name: 'vespaTextChunks',
  inputs: z.object({ content: unreadableString() }),
  build: ({ content }) => JSON.stringify(chunkPlainText(extractPlainTextFromHtml(content))),
});

/** A ticket description with its HTML, quoting and mail headers cleaned off: the ticket's `description_clean`. */
export const vespaTicketDescriptionCleanTemplate = defineComposeTemplate({
  name: 'vespaTicketDescriptionClean',
  inputs: z.object({ content: unreadableString() }),
  build: ({ content }) => cleanTicketDescriptionHtml(content).cleaned,
});

/** A `label: value` line, as an RCA's chunks are indexed (`Title: …`, `Impact 2: …`); the value is the unreadable part. */
export const vespaLabeledTextTemplate = defineComposeTemplate({
  name: 'vespaLabeledText',
  inputs: z.object({ label: z.string(), value: unreadableString() }),
  build: ({ label, value }) => `${label}: ${value}`,
});

/** The indexing templates, by name: the transformer runs them alongside COMPOSE_TEMPLATES. */
export const INDEXING_COMPOSE_TEMPLATES: Readonly<Record<string, ComposeTemplate>> = {
  vespaMessageText: vespaMessageTextTemplate,
  vespaMessageLinks: vespaMessageLinksTemplate,
  vespaMessageHasLinks: vespaMessageHasLinksTemplate,
  vespaPlainText: vespaPlainTextTemplate,
  vespaTextChunks: vespaTextChunksTemplate,
  vespaTicketDescriptionClean: vespaTicketDescriptionCleanTemplate,
  vespaLabeledText: vespaLabeledTextTemplate,
};
