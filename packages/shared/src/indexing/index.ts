// Indexing helpers that run in the transformer, next to plaintext. A subpath of its own so the
// dashboard, which imports the package root, never bundles their server-side dependencies.
export { extractPlainTextFromHtml, flowMessageSearchText, messagePlainText } from './messageText.js';
export { extractLinksFromContent } from './messageLinks.js';
export { chunkPlainText, cleanTicketDescriptionHtml } from './ticketText.js';
export {
  INDEXING_COMPOSE_TEMPLATES,
  vespaMessageLinksTemplate,
  vespaMessageHasLinksTemplate,
  vespaLabeledTextTemplate,
  vespaMessageTextTemplate,
  vespaPlainTextTemplate,
  vespaTextChunksTemplate,
  vespaTicketDescriptionCleanTemplate,
} from './templates.js';
