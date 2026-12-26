/**
 * The indexing orchestrator's compose templates: a search document's text, links and chunks, built next to the
 * plaintext. With client encryption on, the encryption service decrypts the inputs, the transformer builds the value
 * and the service returns it encrypted, so the indexer never reads it; with it off, the backend runs the build on the
 * plaintext it holds. The builds are in @xyne/transform (COMPOSE_BUILDERS).
 */
import { z } from 'zod';
import { declareComposeTemplate } from '../core/compose.js';
import { unreadableString } from '../core/unreadable-string.js';

/** A message's searchable text: a FlowJSON message's label and text, else the HTML as plain text. */
export const vespaMessageTextTemplate = declareComposeTemplate({
  name: 'vespaMessageText',
  inputs: z.object({ content: unreadableString() }),
});

/**
 * A message's links. A template builds one string, so the list comes back as a JSON array: `["https://…", …]`, `[]`
 * when there are none.
 */
export const vespaMessageLinksTemplate = declareComposeTemplate({
  name: 'vespaMessageLinks',
  inputs: z.object({ content: unreadableString() }),
});

/**
 * Whether a message has links, from the same parse as vespaMessageLinks: `"true"` or `"false"`, which Vespa takes for
 * a bool. With client encryption on it comes back encrypted, so the indexer cannot count the links it cannot read.
 */
export const vespaMessageHasLinksTemplate = declareComposeTemplate({
  name: 'vespaMessageHasLinks',
  inputs: z.object({ content: unreadableString() }),
});

/** HTML as plain text, as a ticket's thread fields index its first message (initialMessage). */
export const vespaPlainTextTemplate = declareComposeTemplate({
  name: 'vespaPlainText',
  inputs: z.object({ content: unreadableString() }),
});

/**
 * HTML as plain text in chunks of up to 1500 characters, as a ticket's `chunks` are indexed. A JSON array, like
 * vespaMessageLinks: `[""]` for empty HTML.
 */
export const vespaTextChunksTemplate = declareComposeTemplate({
  name: 'vespaTextChunks',
  inputs: z.object({ content: unreadableString() }),
});

/** A ticket description with its HTML, quoting and mail headers cleaned off: the ticket's `description_clean`. */
export const vespaTicketDescriptionCleanTemplate = declareComposeTemplate({
  name: 'vespaTicketDescriptionClean',
  inputs: z.object({ content: unreadableString() }),
});

/** A `label: value` line, as an RCA's chunks are indexed (`Title: …`, `Impact 2: …`); the value is the unreadable part. */
export const vespaLabeledTextTemplate = declareComposeTemplate({
  name: 'vespaLabeledText',
  inputs: z.object({ label: z.string(), value: unreadableString() }),
});

/**
 * A Brain page's generated sections (Tracks, Logbook, Timeline …): the block the backend built from the plain fields
 * it holds, with `{{v:N}}` where the N-th sealed value goes (another page's title or one-liner, a task's text). Each
 * value is put in as one line with `|`, `[` and `]` replaced by spaces, so it can't break a link, a table cell or
 * the line. The result is the block as the search index stores it, never read by the backend.
 */
export const brainGeneratedTemplate = declareComposeTemplate({
  name: 'brainGenerated',
  inputs: z.object({ block: z.string().max(400_000), values: z.array(unreadableString()).max(5_000) }),
});
