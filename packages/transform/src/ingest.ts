import { checkIngestResult, isIngestParserName, type IngestParser, type IngestParserName, type IngestResult } from '@xyne/spec';
import { confluencePagesParser } from './migration-ingest/confluence/pages.js';
import { jiraCommentsParser } from './migration-ingest/jira/comments.js';
import { jiraIssuesParser } from './migration-ingest/jira/issues.js';
import { jiraRichTextParser } from './migration-ingest/jira/richText.js';
import { slackGroupMentionsParser } from './migration-ingest/slack/groupMentions.js';
import { slackLinksParser } from './migration-ingest/slack/links.js';
import { slackMessagesParser } from './migration-ingest/slack/messages.js';
import { slackRenderMessageParser } from './migration-ingest/slack/renderMessage.js';
import { whatsappChatParser } from './migration-ingest/whatsapp/chat.js';
import { whatsappContactsParser } from './migration-ingest/whatsapp/contacts.js';
import { whatsappNamesParser } from './migration-ingest/whatsapp/names.js';
import { whatsappRenderMessageParser } from './migration-ingest/whatsapp/renderMessage.js';

/** Every ingest parser, by name (`INGEST_PARSER_NAMES` in @xyne/spec): exactly one per name. */
export const INGEST_PARSERS: { [N in IngestParserName]: IngestParser } = {
  jiraIssues: jiraIssuesParser,
  jiraComments: jiraCommentsParser,
  jiraRichText: jiraRichTextParser,
  confluencePages: confluencePagesParser,
  slackMessages: slackMessagesParser,
  slackLinks: slackLinksParser,
  slackGroupMentions: slackGroupMentionsParser,
  slackImportedMessage: slackRenderMessageParser,
  whatsappChat: whatsappChatParser,
  whatsappNames: whatsappNamesParser,
  whatsappContacts: whatsappContactsParser,
  whatsappImportedMessage: whatsappRenderMessageParser,
};

/**
 * Runs parser `name` on `input` (what the importer read, in plaintext) with `context` as it
 * arrives over the wire: the context validated against the parser's shape, the result against
 * the rules the encryption service holds it to. The transformer's one entry point; the backend
 * runs it too when the migration gateway is off. Throws on an unknown parser, a context that
 * does not match, or a result that breaks the rules.
 */
export function runIngestParser(name: string, input: unknown, context: unknown): IngestResult {
  if (!isIngestParserName(name)) throw new Error(`unknown ingest parser "${name}"`);
  const parser = INGEST_PARSERS[name];
  return checkIngestResult(parser.parse(input, parser.context.parse(context ?? {})));
}
