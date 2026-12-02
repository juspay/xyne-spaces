import { EXTRACTORS, EXTRACTOR_KINDS } from '../enc-contracts/extractors.js';
import type { DerivedFacts, ExtractorGroups, ExtractorName, ExtractorOfKind, ExtractorOutput, FieldFacts } from '../enc-contracts/extractors.js';
import { holdsKind, type JsonValue, type Plaintext, type UnreadableKind } from '../enc-contracts/unreadable-kind.js';
import { extractMentions } from './mentions.js';
import { extractLinks } from './links.js';
import { extractCommand } from './command.js';
import { extractText } from './text.js';
import { extractForwardedRefs } from './forwarded.js';
import { extractFlowJsonPresent } from './flow.js';
import { extractFileExtension, extractIsHeic } from './files.js';
import { extractAllMentions } from '../utils/mentionParser.js';
import { keptExtensionOf } from '../sdlc.js';
import { parseSlashCommandArtifactMessage } from '../utils/slashCommandArtifact.js';
import { parseForwardedMessageXml } from '../forwardedMessage.js';
import { getMessageContentLength } from '../utils/messageContent.js';
import { parseParentMessageMd, resolveConversationAnchorType } from '../utils/activityMetadataParser.js';
import { findSlackIdsInText } from '../slack/flow.js';
import { collectShortcodeNames } from '../utils/customEmoji.js';
import { normalizeTextForHash } from '../utils/formEntityValueColumns.js';
import { textHash } from './textHash.js';

export { setTextHashKey, textHash } from './textHash.js';
export { extractMentions, extractSpecialMentionFlags } from './mentions.js';
export {
  extractLinks,
  extractUrls,
  extractFirstUrl,
  stripAndDecodeHtml,
  trimSurroundingPunctuation,
  URL_REGEX,
  PR_LINK_REGEX,
  GOOGLE_MEET_REGEX,
} from './links.js';
export {
  extractCommand,
  parseBotCommandText,
  isBotCommandContent,
  stripBotCommandContent,
  BOT_COMMAND_REGEX,
  BOT_PARAM_REGEX,
} from './command.js';
export type { ParsedBotCommandText } from './command.js';
export { extractText } from './text.js';
export { extractForwardedRefs } from './forwarded.js';
export type { ForwardedRefs } from './forwarded.js';
export { extractFlowJsonPresent } from './flow.js';
export { extractFileExtension, extractIsHeic } from './files.js';

/**
 * The parsers the facts come from, each run at most once per text however many of its facts
 * are asked for, plus the raw text for single-step facts.
 */
type Groups = { [G in keyof ExtractorGroups]: () => ExtractorGroups[G] } & { readonly raw: string };

function groupsFor(text: string): Groups {
  const memo: Partial<ExtractorGroups> = {};
  return {
    mentions: () => (memo.mentions ??= extractMentions(text)),
    links: () => (memo.links ??= extractLinks(text)),
    command: () => (memo.command === undefined ? (memo.command = extractCommand(text)) : memo.command),
    text: () => (memo.text ??= extractText(text)),
    forwarded: () => (memo.forwarded ??= extractForwardedRefs(text)),
    raw: text,
  };
}

/**
 * One function per fact, typed against ExtractorOutput: a name in EXTRACTORS without a
 * function here, or a function returning the wrong type, does not compile.
 */
/** The text extractors, over the parsed groups of one text. */
const EXTRACTOR_FNS: { [K in ExtractorOfKind<'string'>]: (g: Groups) => ExtractorOutput[K] } = {
  userIds: g => g.mentions().userIds,
  groupIds: g => g.mentions().groupIds,
  handles: g => g.mentions().handles,
  mentionsChannel: g => g.mentions().channel,
  mentionsHere: g => g.mentions().here,
  allUrls: g => g.links().all,
  firstUrl: g => g.links().first,
  prLinks: g => g.links().pr,
  meetLinks: g => g.links().meet,
  isBotCommand: g => g.command()?.isBot ?? false,
  commandName: g => g.command()?.name ?? null,
  commandArgs: g => g.command()?.args ?? null,
  textLength: g => g.text().length,
  textIsEmpty: g => g.text().isEmpty,
  rawLength: g => g.raw.length,
  flowJsonPresent: g => extractFlowJsonPresent(g.raw),
  forwardedMessageId: g => g.forwarded().messageId,
  forwardedConversationId: g => g.forwarded().conversationId,
  forwardedChannelId: g => g.forwarded().channelId,
  forwardedSenderId: g => g.forwarded().senderId,
  fileExtension: g => extractFileExtension(g.raw),
  isHeic: g => extractIsHeic(g.raw),
  spanMentionUserIds: g => extractAllMentions(g.raw).userIds,
  fileExtensionAsIs: g => keptExtensionOf(g.raw),
  spanMentionGroupIds: g => extractAllMentions(g.raw).groupIds,
  slashArtifactCommand: g => parseSlashCommandArtifactMessage(g.raw)?.definition.command ?? null,
  forwardedOptionalTextUserIds: g => extractAllMentions(forwardedOptionalTextOf(g.raw)).userIds,
  forwardedOptionalTextGroupIds: g => extractAllMentions(forwardedOptionalTextOf(g.raw)).groupIds,
  forwardedOptionalTextLength: g => getMessageContentLength(forwardedOptionalTextOf(g.raw)),
  forwardedHasOptionalText: g => forwardedOptionalTextOf(g.raw) !== '',
  parentAnchorType: g => {
    const parent = parseParentMessageMd(g.raw);
    return parent ? resolveConversationAnchorType(parent) : null;
  },
  slackMentionUserIds: g => findSlackIdsInText(g.raw).users,
  slackMentionGroupIds: g => findSlackIdsInText(g.raw).groups,
  slackMentionChannels: g => findSlackIdsInText(g.raw).channels,
  emojiShortcodes: g => collectShortcodeNames(g.raw),
  textHash: g => (normalizeTextForHash(g.raw) === '' ? null : textHash(g.raw)),
};

/** A forwarded message's optional text ('' when none, or when the text is not a forward). */
function forwardedOptionalTextOf(text: string): string {
  return parseForwardedMessageXml(text)?.optionalText ?? '';
}

/** The JSON extractors, over one field's JSON value. */
const JSON_EXTRACTOR_FNS: { [K in ExtractorOfKind<'json'>]: (value: JsonValue) => ExtractorOutput[K] } = {};

/** An extractor asked for a value of another kind than it reads. */
export class ExtractorKindError extends Error {
  constructor(
    readonly extractor: ExtractorName,
    readonly expected: UnreadableKind,
    readonly actual: UnreadableKind,
  ) {
    super(`extractor ${extractor} reads ${expected}, got ${actual}`);
    this.name = 'ExtractorKindError';
  }
}

/**
 * Computes the named facts for ONE field's text. Pure (no I/O), so the encryption service
 * can run it next to the plaintext and hand the backend only the facts. Each underlying parser
 * runs once however many of its facts are asked for.
 */
export function runExtractors(text: string, names: readonly ExtractorName[]): FieldFacts {
  return runExtractorsOn({ kind: 'string', value: text }, names);
}

/**
 * Computes the named facts for ONE field's value, of the kind it was decoded as
 * (`decodePlaintext`). Every extractor must read that kind: throws `ExtractorKindError` otherwise.
 */
export function runExtractorsOn(plaintext: Plaintext, names: readonly ExtractorName[]): FieldFacts {
  for (const name of names) {
    if (EXTRACTOR_KINDS[name] !== plaintext.kind) throw new ExtractorKindError(name, EXTRACTOR_KINDS[name], plaintext.kind);
  }
  const facts: Record<string, unknown> = {};
  if (plaintext.kind === 'string') {
    const groups = groupsFor(plaintext.value);
    for (const name of names as readonly ExtractorOfKind<'string'>[]) facts[name] = EXTRACTOR_FNS[name](groups);
  } else {
    const jsonFns: Readonly<Record<string, (value: JsonValue) => unknown>> = JSON_EXTRACTOR_FNS;
    for (const name of names) facts[name] = jsonFns[name](plaintext.value);
  }
  return facts as FieldFacts;
}

/**
 * The facts for a request body whose source fields arrived as plaintext: per field, the facts
 * its contract entry names are computed from the field's value, of the kind `kinds` gives it
 * (text when it gives none), and the results are keyed by field. Nothing is merged across
 * fields. A field is skipped when it holds no value of its kind (absent, null, an empty string) or
 * is already ciphertext (`ENC:`). This is the backend's stand-in for the encryption service's
 * transform when the client did not encrypt, so a handler reads the same `derived` either
 * way. Returns undefined when no field produced facts.
 */
export function deriveFactsFromPlaintext(
  body: Record<string, unknown>,
  selection: Readonly<Record<string, readonly string[] | undefined>>,
  kinds: Readonly<Record<string, UnreadableKind>> = {},
): DerivedFacts | undefined {
  const fields: Record<string, FieldFacts> = {};
  for (const field of Object.keys(selection).sort()) {
    const names = (selection[field] ?? []).filter((n): n is ExtractorName => (EXTRACTORS as readonly string[]).includes(n));
    if (names.length === 0) continue;
    const kind = kinds[field] ?? 'string';
    const value = body[field];
    if (value === undefined || value === null || value === '' || (typeof value === 'string' && value.startsWith('ENC:'))) continue;
    if (!holdsKind(kind, value)) continue;
    fields[field] = runExtractorsOn({ kind, value } as Plaintext, names);
  }
  return Object.keys(fields).length === 0 ? undefined : { version: 2, fields };
}
