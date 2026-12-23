// @xyne/transform: the code that runs on the plaintext of sealed values, inside the encryption
// service (through the backend's /internal/content/* routes) or in the backend when client
// encryption is off. Pure: no keys, no ciphertext, no I/O. Imports only @xyne/spec. See README.md.
//
// extract.ts: every extractor (plaintext -> facts). compose.ts: every compose template's build.
// utils/: the helpers they use. Nothing else lives at the top level.
// Extraction: plaintext -> facts.
export * from './extract.js';
export { forgetParsedGmailMessage } from './utils/gmailMessage.js';
// Compose: each declared template's build (declarations are in @xyne/spec).
export { COMPOSE_BUILDERS, fillBrainGenerated, runComposeTemplate } from './compose.js';
export { extractPlainTextFromHtml, messagePlainText } from './indexing/messageText.js';
export { extractLinksFromContent } from './indexing/messageLinks.js';
export { chunkPlainText, cleanTicketDescriptionHtml } from './indexing/ticketText.js';
// File transforms: a file's plaintext, streamed, to JSON or bytes (declared in files.ts).
export { FILE_TRANSFORMS, FileTransformRejected, runFileTransform, type FileTransform, type FileTransformAnswer } from './files.js';
export { extractTemplatePaths, sameTemplatePaths, decodeTemplateUtf8, renderTemplateText } from './files/automationTemplates.js';
// Helpers the backend also calls.
export * from './utils/appCommandMessage.js';
export * from './utils/callInvitationIcs.js';
export * from './utils/slack/index.js';
export { sanitizeMessageContent } from './utils/sanitize.js';
export * from './utils/callSummary.js';
export { escapeHtmlAttribute, upsertManagedDescription } from './utils/calendarDescription.js';
export { linkPreviewDomainName, linkPreviewFromHtml } from './utils/linkPreviewPage.js';
export {
  NO_TRANSCRIPT,
  TRANSCRIPT_CONSOLIDATION_GAP_SECONDS,
  consolidateTranscriptEntries,
  formatTranscriptText,
  formatTranscriptTimestamp,
  numberTranscriptSegments,
  type CitationSegment,
  type SealedTranscriptDocumentStats,
  type TranscriptEntry,
} from './utils/transcriptFormat.js';
export { cleanNotificationText, extractCleanTextFromFlowJson, extractTextFromFlowJson, flowMessagePreviewText, flowMessageSearchText } from './utils/flowText.js';
export { buildKeywordRegex, matchKeywordsForUsers } from './utils/keywordMatch.js';
export { CALL_PROVIDER_IDS, type CallProviderId, cleanEmailBodyHtml, cleanEmailBodyText, hasExistingQuote, imgCids, isCallProviderSourceType, isXChatPlaceholder, sanitizeEmailBodyHtml, SUBJECT_PREFIX_REGEX } from './utils/deskEmail.js';
export { extractPrNumbers, extractPrUrls, normalisePrUrl } from './utils/prRefs.js';
export { applyCustomEmojis, collectShortcodeNames, type CustomEmojiRef } from './utils/customEmoji.js';
export { buildMailMime, bytesToBase64, textToBase64, toBase64Url, type MailMimeAttachment, type MailMimeInput } from './utils/mailMime.js';
export { setBrainHashKey } from './utils/brain/ids.js';
