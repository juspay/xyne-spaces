// Every extractor: plaintext -> facts. runExtractors runs the ones a request names; the fact names
// and output types are in @xyne/spec (core/extractors.ts). Helpers shared with compose and the
// clients are in utils/.
import { type ExtractorGroups, EXTRACTORS, TAG_FORMAT_REGEX, type DerivedFacts, type ExtractorName, type ExtractorOutput, type ExtractorParams, type FieldFacts, parseRequestPath } from '@xyne/spec';
import { bytesToHex, utf8ToBytes, hexToBytes } from '@noble/hashes/utils';
import { isHeicAttachment } from './utils/heic.js';
import { parseForwardedMessageXml } from './utils/forwardedMessage.js';
import { closedSpans, extractAllMentions, extractChannelMentionIds, extractMentionUsernames, stripCodeRegions } from './utils/mentionParser.js';
import { keptExtensionOf } from './utils/sdlc.js';
import { extractPrNumbers, extractPrUrls } from './utils/prRefs.js';
import { parseSlashCommandArtifactMessage } from './utils/slashCommandArtifact.js';
import { getMessageContentLength } from './utils/messageContent.js';
import { parseParentMessageMd, resolveConversationAnchorType } from './utils/activityMetadataParser.js';
import { collectAllSlackGroupIds, collectAllSlackUserIds, findSlackIdsInText } from './utils/slack/flow.js';
import { findSlackMentionTokens } from './utils/slack/mentions.js';
import type { SlackAttachment, SlackBlock } from './utils/slack/blockKitTypes.js';
import { flowErrorsOf } from './utils/appFlowMessage.js';
import { collectShortcodeNames } from './utils/customEmoji.js';
import { normalizeTextForHash } from './utils/formEntityValueColumns.js';
import { containsDlpToken } from './utils/dlpTokens.js';
import { imgCids, isXChatPlaceholder, subjectPriority, telephonyCallState } from './utils/deskEmail.js';
import { gmailMessageBody, parseGmailMessage, senderAddress } from './utils/gmailMessage.js';
import { verifyIdToken } from './utils/idToken.js';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha2';
import { nameDigest, normalizeName, PAGE_ID_RE, pageDigest, SOURCE_ID_RE, taskDigest } from './utils/brain/ids.js';
import { SLUG_RE } from './utils/brain/page.js';
import { TASK_ID_RE } from './utils/brain/task.js';

// ─── run / table ─────────────────────────────────────────────────────────────────────────────────────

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
const EXTRACTOR_FNS: { [K in ExtractorName]: (g: Groups, params: ExtractorParams) => ExtractorOutput[K] } = {
  userIds: g => g.mentions().userIds,
  groupIds: g => g.mentions().groupIds,
  handles: g => g.mentions().handles,
  mentionsChannel: g => g.mentions().channel,
  mentionsHere: g => g.mentions().here,
  allUrls: g => g.links().all,
  firstUrl: g => g.links().first,
  prLinks: g => g.links().pr,
  prRefUrls: g => extractPrUrls(g.raw),
  prRefNumbers: g => extractPrNumbers(g.raw),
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
  channelMentionIds: g => extractChannelMentionIds(g.raw),
  mentionUsernames: g => extractMentionUsernames(g.raw),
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
  textHash: g => (normalizeTextForHash(g.raw) === '' ? null : textHashForStorage(g.raw)),
  textHashes: g => extractTextHashes(g.raw),
  textDigest: g => extractTextDigest(g.raw),
  titleKeyDigest: g => extractTitleKeyDigest(g.raw),
  flowAppId: g => extractFlowAppId(g.raw),
  stageMoveTo: g => extractStageMoveTo(g.raw),
  markupFormat: g => extractMarkupFormat(g.raw),
  externalId: g => extractExternalId(g.raw),
  httpsUrl: g => extractHttpsUrl(g.raw),
  decisionAnswers: g => extractDecisionAnswers(g.raw),
  templateChoice: g => extractTemplateChoice(g.raw),
  threadTypeCitations: g => extractThreadTypeCitations(g.raw),
  duplicateVerdict: g => extractDuplicateVerdict(g.raw),
  messageRef: g => extractMessageRef(g.raw),
  envVarNameDigests: g => extractEnvVarNameDigests(g.raw),
  nameDigests: g => extractNameDigests(g.raw),
  brainRefs: g => extractBrainRefs(g.raw),
  brainTaskDigest: g => extractBrainTaskDigest(g.raw),
  imgCids: g => imgCids(g.raw),
  subjectPriority: g => subjectPriority(g.raw),
  xchatPlaceholder: g => isXChatPlaceholder(g.raw),
  callState: g => telephonyCallState(g.raw),
  slackMentionTokens: g => findSlackMentionTokens(g.raw),
  blockKitUserIds: g => collectAllSlackUserIds(blockKitPart(g.raw)),
  blockKitGroupIds: g => collectAllSlackGroupIds(blockKitPart(g.raw)),
  flowErrors: g => flowErrorsOf(g.raw),
  chosenId: g => extractChosenId(g.raw),
  tagPicks: g => extractTagPicks(g.raw),
  ticketTitleReply: g => extractTicketTitleReply(g.raw),
  resourceName: g => extractResourceName(g.raw),
  emailAddress: g => extractEmailAddress(g.raw),
  gmailMessage: g => extractGmailMessage(g.raw),
  messageRefs: g => shapedList(g.raw.split(/\s+/).filter(Boolean), extractMessageRef).slice(0, 100),
  hrefUrls: g => extractHrefUrls(g.raw),
  isoDateTime: g => extractIsoDateTime(g.raw),
  httpEtag: g => extractHttpEtag(g.raw),
  pageToken: g => extractPageToken(g.raw),
  shortText: g => extractShortText(g.raw),
  shortName: g => extractShortName(g.raw),
  token: g => extractToken(g.raw),
  timestampMs: g => extractTimestampMs(g.raw),
  shortList: g => extractShortList(g.raw),
  verifiedIdToken: (g, params) => (params.verifiedIdToken ? verifyIdToken(g.raw, params.verifiedIdToken) : null),
};

/**
 * A serialised Slack `blocks` or `attachments` array (JSON) as Block Kit input: an item with a
 * `type` is a block, any other an attachment (Slack attachments have no `type`). Empty when it is
 * not a JSON array.
 */
function blockKitPart(raw: string): { blocks: SlackBlock[]; attachments: SlackAttachment[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { blocks: [], attachments: [] };
  }
  const items = Array.isArray(parsed) ? parsed.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object') : [];
  return {
    blocks: items.filter((item) => typeof item.type === 'string') as unknown as SlackBlock[],
    attachments: items.filter((item) => typeof item.type !== 'string') as unknown as SlackAttachment[],
  };
}

/** A forwarded message's optional text ('' when none, or when the text is not a forward). */
function forwardedOptionalTextOf(text: string): string {
  return parseForwardedMessageXml(text)?.optionalText ?? '';
}

/**
 * Computes the named facts for ONE field's plaintext. Pure (no I/O), so the encryption service
 * can run it next to the plaintext and hand the backend only the facts. Each underlying parser
 * runs once however many of its facts are asked for.
 */
export function runExtractors(text: string, names: readonly ExtractorName[], params: ExtractorParams = {}): FieldFacts {
  const groups = groupsFor(text);
  const facts: FieldFacts = {};
  for (const name of names) {
    (facts as Record<string, unknown>)[name] = EXTRACTOR_FNS[name](groups, params);
  }
  return facts;
}

/**
 * The facts for a request body whose source fields arrived as plaintext: per field, the facts
 * its contract entry names are computed from the field's text, and the results are keyed by
 * field. Nothing is merged across fields. A field is skipped when it is not a non-empty
 * string or is already ciphertext (`ENC:`). A nested field (`values[].textValue`) gets facts per
 * element, keyed by its indexed path (`values[0].textValue`). This is the backend's path for a
 * body the client did not encrypt, so a handler reads the same `derived` either way. Returns
 * undefined when no field produced facts.
 */
export function deriveFactsFromPlaintext(
  body: Record<string, unknown>,
  selection: Readonly<Record<string, readonly string[] | undefined>>,
  params: ExtractorParams = {},
): DerivedFacts | undefined {
  const fields: Record<string, FieldFacts> = {};
  for (const field of Object.keys(selection).sort()) {
    const names = (selection[field] ?? []).filter((n): n is ExtractorName => (EXTRACTORS as readonly string[]).includes(n));
    if (names.length === 0) continue;
    for (const [key, found] of valuesAt(body, parseRequestPath(field) ?? [field])) {
      // An unreadableJson() field sent as the value itself (no client encryption): its JSON text.
      const value = found !== null && typeof found === 'object' ? JSON.stringify(found) : found;
      if (typeof value !== 'string' || value.length === 0 || value.startsWith('ENC:')) continue;
      fields[key] = runExtractors(value, names, params);
    }
  }
  return Object.keys(fields).length === 0 ? undefined : { version: 2, fields };
}

/** What sits at `path` in `value` (every element at `[]`), each with its indexed key (`values[0].textValue`). */
function valuesAt(value: unknown, path: readonly string[], key = ''): [string, unknown][] {
  if (path.length === 0) return [[key, value]];
  const [segment, ...rest] = path;
  if (segment === '[]') {
    return Array.isArray(value) ? value.flatMap((item, index) => valuesAt(item, rest, `${key}[${index}]`)) : [];
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !(segment! in value)) return [];
  return valuesAt((value as Record<string, unknown>)[segment!], rest, key === '' ? segment! : `${key}.${segment}`);
}

// ─── mentions ──────────────────────────────────────────────────────────────────────────────────

const ZWSP = '\u200B';

/**
 * Parsing half of the backend's extractAllUsersForNotification (utils/mentionUtils.ts):
 * the same token formats, with every DB/Redis lookup left to the caller. `handles` are
 * the ZWSP `@name` tokens, which the backend resolves as user names and group
 * aliases/names exactly as it does today.
 */
export function extractMentions(text: string): ExtractorGroups['mentions'] {
  // A mention inside <pre>/<code> is a false positive and must not notify.
  const content = stripCodeRegions(text);
  const userIds = new Set<string>();
  const groupIds = new Set<string>();
  const handles = new Set<string>();

  // <userid:ID> mrkdwn tokens (FlowJSON text components).
  for (const match of content.matchAll(/<userid:([\w-]+)>/g)) {
    userIds.add(match[1]);
  }

  const spans = closedSpans(content);
  // User mention spans: data-user-id with data-username (spans missing either are skipped).
  for (const { tag: spanTag } of spans) {
    const userId = spanTag.match(/data-user-id=["']([^"']+)["']/i)?.[1];
    const username = spanTag.match(/data-username=["']([^"']+)["']/i)?.[1];
    if (userId && username) userIds.add(userId);
  }

  // <groupid:ID(:alias)> mrkdwn tokens.
  for (const match of content.matchAll(/<groupid:([\w-]+)(?::([^<>]+))?>/g)) {
    groupIds.add(match[1]);
  }

  // Group mention spans: data-group-id with data-group-name.
  for (const { tag: spanTag } of spans) {
    const groupId = spanTag.match(/data-group-id=["']([^"']+)["']/i)?.[1];
    const groupName = spanTag.match(/data-group-name=["']([^"']+)["']/i)?.[1];
    if (groupId && groupName) groupIds.add(groupId);
  }

  // Legacy ZWSP-delimited `@name` tokens; need a name lookup, so they stay unresolved here.
  for (const match of content.matchAll(new RegExp(`${ZWSP}@([^${ZWSP}]+)${ZWSP}`, 'g'))) {
    handles.add(match[1]);
  }

  const { channel, here } = extractSpecialMentionFlags(text);

  return {
    userIds: [...userIds],
    groupIds: [...groupIds],
    handles: [...handles],
    channel,
    here,
  };
}

/** Same detection as the backend's extractSpecialMentions, without its logging. */
export function extractSpecialMentionFlags(content: string): { channel: boolean; here: boolean } {
  // A special-mention chip: its tag read on its own, then its text.
  const chip = (kind: string) =>
    closedSpans(content).some(
      ({ tag, text }) => (/\bclass="([^"]*)"/i.exec(tag)?.[1] ?? '').toLowerCase().includes('chat-input-special-mention') && new RegExp(`data-mention-type="${kind}"`, 'i').test(tag) && text.toLowerCase() === `@${kind}`,
    );
  let channel = chip('channel');
  let here = chip('here');

  // Plain `@channel`/`@here`, or the FlowJSON broadcast tokens, outside code regions.
  const contentWithoutCode = stripCodeRegions(content);
  if (!channel && (/@channel\b/i.test(contentWithoutCode) || /<broadcast:channel>/i.test(contentWithoutCode))) {
    channel = true;
  }
  if (!here && (/@here\b/i.test(contentWithoutCode) || /<broadcast:here>/i.test(contentWithoutCode))) {
    here = true;
  }

  return { channel, here };
}

// ─── links ─────────────────────────────────────────────────────────────────────────────────────

const TOP_TLDS = [
  // global / generic
  "com","org","net","info","biz","io","app","dev","ai","xyz","online","site","tech","cloud","shop","store",
  "blog","live","pro","me","tv","fm","gg","loan","media","design","solutions","systems","agency","network",
  "company","digital","group","software","tools","support","data",

  // country / major
  "us","uk","de","jp","fr","nl","ru","br","au","ca","in","it","es","se","no","fi","be","ch","pl","pt","mx","ar",
  "cl","co","tr","kr","tw","hk","sg","id","my","th","vn","ph","za","eg","ae","sa","il","gr","ie","cz","hu","ro",

  // misc commons
  "edu","gov","mil","int"
];

// Add a few multi-part ccTLDs common in the wild (escaped)
const EXTRA_MULTI_PART_TLDS = ["co\\.uk", "co\\.in", "com\\.au", "com\\.br", "com\\.mx"];

// Build the final TLD group for regex. Escape any dots already present.
const ALL_TLDS = [...TOP_TLDS.map(t => t.replace(/\./g, "\\.")), ...EXTRA_MULTI_PART_TLDS];
const TLD_GROUP = ALL_TLDS.join("|");

/**
 * Remove HTML tags and replace them with spaces (so adjacent words don't glue together).
 * Also performs a lightweight decode of common HTML entities and collapses whitespace.
 */
export function stripAndDecodeHtml(input: string): string {
  if (!input) return "";

  // 1) Remove tags
  let s = input.replace(/<script[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, " ");
  s = s.replace(/<pre[\s\S]*?<\/pre>/gi, " ");
  s = s.replace(/<code[\s\S]*?<\/code>/gi, " ");
  s = s.replace(/<\/?[^>]+>/g, " "); // remove remaining tags

  // 2) Decode common entities (basic, covers majority cases)
  s = s.replace(/&amp;/g, "&")
       .replace(/&lt;/g, "<")
       .replace(/&gt;/g, ">")
       .replace(/&quot;/g, '"')
       .replace(/&#39;/g, "'");

  // Numeric entities (decimal & hex)
  s = s.replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)));
  s = s.replace(/&#x([0-9A-Fa-f]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));

  // 3) Collapse whitespace
  s = s.replace(/\s+/g, " ").trim();

  return s;
}

/**
 * Main regex:
 * - Optional protocol (http/https)
 * - Optional www.
 * - domain/subdomains (letters/digits/hyphen)
 * - a dot + TLD (from curated list), TLD is required
 * - optional path/query/fragment until whitespace or < " ' >
 *
 * We use a negative lookbehind to avoid matching things that look like emails (user@domain)
 * and simple trimming of surrounding punctuation is done after matching.
 */
export const URL_REGEX = new RegExp(
  String.raw`(?<![@\w\/])((?:https?:\/\/)?(?:www\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:${TLD_GROUP})(?:\/[^\s<>"')\]]*)?)`,
  "gi"
);

/** Trim leading/trailing punctuation that can get captured in loose contexts. */
export function trimSurroundingPunctuation(s: string): string {
  return s.replace(/^[\(\[\<"'“‘\s]+|[\)\]\>\.'"”’\s,:;]+$/g, "");
}

/**
 * Extract all unique URLs from some (possibly HTML) text.
 * Returns array in order of first occurrence.
 */
export function extractUrls(text: string): string[] {
  if (!text) return [];

  const clean = stripAndDecodeHtml(text);
  const matches = [...clean.matchAll(URL_REGEX)].map(m => m[1]);

  if (!matches || matches.length === 0) return [];

  // Trim punctuation and dedupe while preserving first-occurrence order
  const seen = new Set<string>();
  const result: string[] = [];
  for (let raw of matches) {
    const trimmed = trimSurroundingPunctuation(raw);
    if (!trimmed) continue;

    // If protocol missing and it looks like a bare domain, keep as-is (frontend can add https://)
    // Normalize trailing punctuation removed above.
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }

  return result;
}

/**
 * Extract first URL or null.
 */
export function extractFirstUrl(text: string): string | null {
  const urls = extractUrls(text);
  return urls.length > 0 ? urls[0] : null;
}

/** Candidate Bitbucket PR URLs; the backend still checks the host against its config. */
export const PR_LINK_REGEX = /https?:\/\/[^\s"'<>]+\/pull-requests\/\d+/g;

/**
 * Google Meet link, e.g. https://meet.google.com/abc-defg-hij (protocol optional).
 */
export const GOOGLE_MEET_REGEX = /(?:https?:\/\/)?meet\.google\.com\/([a-z]+(?:-[a-z]+){2})/gi;

/** Mention spans are dropped before URL detection, as the link-preview path does. */
const MENTION_SPAN_REGEX = /<span[^>]*class="[^"]*chat-input-mention[^"]*"[^>]*>@[^<]+<\/span>/g;

export function extractLinks(text: string): ExtractorGroups['links'] {
  const contentWithoutMentions = text.replace(MENTION_SPAN_REGEX, '');
  const all = extractUrls(contentWithoutMentions);

  const pr = [...new Set([...text.matchAll(PR_LINK_REGEX)].map(match => match[0]))];

  const meetCodes = new Set<string>();
  for (const match of text.matchAll(GOOGLE_MEET_REGEX)) meetCodes.add(match[1].toLowerCase());
  const meet = [...meetCodes].map(code => `https://meet.google.com/${code}`);

  return { all, first: all[0] ?? null, pr, meet };
}

// ─── text ──────────────────────────────────────────────────────────────────────────────────────

/** Visible length (same rule as the composer/repository limit) and emptiness. */
export function extractText(text: string): ExtractorGroups['text'] {
  return { length: getMessageContentLength(text), isEmpty: text.trim() === '' };
}

// ─── command ───────────────────────────────────────────────────────────────────────────────────

/** `/<bot-name> <params…>` once HTML tags are stripped. */
export const BOT_COMMAND_REGEX = /\/([a-zA-Z-]+)\s+(.*)/;
/** `--key value`, `--key "quoted value"` or `--key 'quoted value'`. */
export const BOT_PARAM_REGEX = /--(\w+)\s+(?:"([^"]*)"|'([^']*)'|([^\s]+))/g;

/** Message content with HTML tags removed and trimmed, as bot commands are parsed. */
export function stripBotCommandContent(content: string): string {
  return content.replace(/<[^>]*>/g, '').trim();
}

export function isBotCommandContent(content: string): boolean {
  return stripBotCommandContent(content).startsWith('/');
}

export interface ParsedBotCommandText {
  botName: string;
  parameters: Record<string, string>;
  rawCommand: string;
  paramString: string;
}

/** Bot name and `--key value` parameters of a `/command`, or null when it is not one. */
export function parseBotCommandText(content: string): ParsedBotCommandText | null {
  const strippedContent = stripBotCommandContent(content);
  if (!strippedContent.startsWith('/')) return null;

  const match = strippedContent.match(BOT_COMMAND_REGEX);
  if (!match) return null;

  const botName = match[1];
  const paramString = match[2];
  const parameters: Record<string, string> = {};
  for (const paramMatch of paramString.matchAll(BOT_PARAM_REGEX)) {
    parameters[paramMatch[1]] = paramMatch[2] || paramMatch[3] || paramMatch[4];
  }

  return { botName, parameters, rawCommand: strippedContent, paramString };
}

export function extractCommand(text: string): ExtractorGroups['command'] {
  const parsed = parseBotCommandText(text);
  return {
    isBot: isBotCommandContent(text),
    name: parsed?.botName ?? null,
    args: parsed?.paramString ?? null,
  };
}

// ─── files ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The lowercase extension of a file name, without the dot ("Report.PDF" → "pdf"); null when
 * the name has none. A leading dot alone (".env") is a name, not an extension.
 */
export function extractFileExtension(fileName: string): string | null {
  const base = fileName.trim().split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return null;
  return base.slice(dot + 1).toLowerCase();
}

/**
 * Whether a file name is a HEIC/HEIF image by its extension, the same rule the dashboard and
 * the backend use (utils/heic.ts). The MIME type is not part of the encrypted name; a caller
 * that has it can still check it in plaintext.
 */
export function extractIsHeic(fileName: string): boolean {
  return isHeicAttachment('', fileName);
}

// ─── flow ──────────────────────────────────────────────────────────────────────────────────────

/** A FlowJSON envelope embedded in message HTML (`data-flow-json="…"`). */
const FLOW_JSON_ATTRIBUTE = /data-flow-json="[^"]+"/i;
/** A bot's raw FlowJSON marker before it is rendered (`flowjson|<bot>@{…}`). */
const FLOW_JSON_BOT_MARKER = /flowjson\|[^@]+@\{/;

/** Whether the message carries FlowJSON (a card, a plan, a slash-command artifact), in either stored form. */
export function extractFlowJsonPresent(text: string): boolean {
  return FLOW_JSON_ATTRIBUTE.test(text) || FLOW_JSON_BOT_MARKER.test(text);
}

// ─── forwarded ─────────────────────────────────────────────────────────────────────────────────

/** The ids a forwarded message refers to; all null when the content is not a forwarded message. */
export interface ForwardedRefs {
  messageId: string | null;
  conversationId: string | null;
  channelId: string | null;
  senderId: string | null;
}

/** The references of a forwarded-message XML body (forwardedMessage.ts), never its text. */
export function extractForwardedRefs(text: string): ForwardedRefs {
  const parsed = parseForwardedMessageXml(text);
  return {
    messageId: parsed?.originalMessageId ?? null,
    conversationId: parsed?.originalConversationId ?? null,
    channelId: parsed?.originalChannelId ?? null,
    senderId: parsed?.originalSenderId ?? null,
  };
}

// ─── digest ────────────────────────────────────────────────────────────────────────────────────

/** SHA-256 of `text` (UTF-8), as lowercase hex. */
export function sha256Hex(text: string): string {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

/** Digest of the text as stored: equal digests mean equal text. */
export function extractTextDigest(text: string): string {
  return sha256Hex(text);
}

/** Digest of a title as a case-insensitive duplicate check sees it (trimmed, lowercased). */
export function extractTitleKeyDigest(text: string): string {
  return sha256Hex(text.trim().toLowerCase());
}

/** Digests of the variable names an env file's lines set, each once. */
export function extractEnvVarNameDigests(text: string): string[] {
  const names = [...text.matchAll(/^\s*([A-Za-z][A-Za-z0-9_]*)\s*[=:]/gm)].map(match => match[1]!);
  return [...new Set(names)].map(sha256Hex);
}

/** Keyed digest of each person's name in a text with one name per line, each once (utils/brain/ids.ts nameDigest). */
export function extractNameDigests(text: string): string[] {
  return [...new Set(text.split('\n').map(nameDigest).filter(Boolean))];
}

/** The Brain page each line of a text names: a slug's keyed digest, an id (`p_…`, `t_…`) as it is, '' for anything else. */
export function extractBrainRefs(text: string): string[] {
  if (text === '') return [];
  return text.split('\n').map((line) => (PAGE_ID_RE.test(line) || TASK_ID_RE.test(line) ? line : SLUG_RE.test(line) ? pageDigest(line) : ''));
}

/** Keyed digest of a new task: the source's id on the first line, the task's text after it. Null for anything else. */
export function extractBrainTaskDigest(text: string): string | null {
  const [sourceId = '', ...task] = text.split('\n');
  return SOURCE_ID_RE.test(sourceId) && normalizeName(task.join(' ')) !== '' ? taskDigest(sourceId, task.join(' ')) : null;
}

/** `data-flow-appid="…"` of a message's flow card; null when there is none. */
export function extractFlowAppId(text: string): string | null {
  return /data-flow-appid="([^"]+)"/.exec(text)?.[1] ?? null;
}

/** The target stage of a "moved ticket from "A" to "B"" activity message; null otherwise. */
export function extractStageMoveTo(text: string): string | null {
  return /moved ticket from "(.{1,200})" to "(.{1,200})"/.exec(text.slice(0, 1000))?.[2] ?? null;
}

/** Whether text is HTML (has tags) or markdown (starts with a heading); null when neither. */
export function extractMarkupFormat(text: string): 'html' | 'markdown' | null {
  if (/<[^<>]+>/.test(text)) return 'html';
  if (/^##?\s/.test(text.trim())) return 'markdown';
  return null;
}

// ─── textHash ──────────────────────────────────────────────────────────────────────────────────

let textHashKey: Uint8Array | null = null;

/**
 * Sets the key for textHash. A server calls it once at startup with FORM_FIELD_TEXT_HASH_KEY;
 * the browser never does, so it can't compute a textHash. Changing the key means recomputing
 * every stored textHash.
 */
export function setTextHashKey(hexKey: string): void {
  textHashKey = hexToBytes(hexKey);
}

/** textHash of a STRING custom-field value: hex HMAC-SHA256 of the lowercased, trimmed text. */
export function textHash(text: string): string {
  if (!textHashKey) throw new Error('textHash needs setTextHashKey() at startup');
  return bytesToHex(hmac(sha256, textHashKey, utf8ToBytes(normalizeTextForHash(text))));
}

/**
 * What a writer stores as `textHash` for text that holds a DLP token: nothing new. The hash of
 * such text would be the hash of the token, not of the value; the DLP scan that follows the
 * write stores the fingerprint of the original value instead. A writer that gets this leaves the
 * column as it is on an update and sets it to null on a create. Never a valid hash (those are
 * 64 hex characters), and never null, which means "the text is blank".
 */
export const TEXT_HASH_KEEP = 'dlp:keep';

/** The `textHash` to store for a non-blank text: its hash, or TEXT_HASH_KEEP when it holds a DLP token. */
export function textHashForStorage(text: string): string {
  return containsDlpToken(text) ? TEXT_HASH_KEEP : textHash(text);
}

/** textHash of each non-blank text in a JSON object of texts, by key (TEXT_HASH_KEEP for text with a DLP token). */
export function extractTextHashes(json: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(JSON.parse(json) as Record<string, unknown>).flatMap(([key, text]) =>
      typeof text === 'string' && normalizeTextForHash(text) !== '' ? [[key, textHashForStorage(text)] as const] : [],
    ),
  );
}

// ─── answerValues ──────────────────────────────────────────────────────────────────────────────

/**
 * Facts read from a remote API's answer (an egress gateway answer): bounded, typed values only,
 * so a contract can never ask for free text back. Anything that is not the expected shape is null.
 */

// By characters, not UTF-16 units, so a name in any script gets the same room.
const MAX_SHORT_TEXT = 20;

/** The value when it is one short line (a name, an option); null otherwise. */
export function extractShortText(raw: string): string | null {
  const value = raw.trim();
  return value && [...value].length <= MAX_SHORT_TEXT && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) ? value : null;
}

/** A person's name, cut to one short line; null when blank. */
export function extractShortName(raw: string): string | null {
  const line = raw.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return [...line].slice(0, MAX_SHORT_TEXT).join('').trim() || null;
}

const TOKEN = /^[^\s\p{Cc}]{1,2048}$/u;

/** The value when it holds no space or line break (an id, a cursor, a URL); null otherwise. */
export function extractToken(raw: string): string | null {
  return TOKEN.test(raw) ? raw : null;
}

const MAX_SHORT_LIST = 20;

/** A multi-value field's JSON list of options; null unless every item is short or holds no space. */
export function extractShortList(raw: string): string[] | null {
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(list) || list.length > MAX_SHORT_LIST) return null;
  const items = list.map(item => (typeof item === 'string' ? (extractShortText(item) ?? extractToken(item)) : null));
  return items.every((item): item is string => item !== null) ? items : null;
}

/** The instant a date or date-time text names, in epoch milliseconds; null when it is not one. */
export function extractTimestampMs(raw: string): number | null {
  const ms = raw.length <= 64 ? Date.parse(raw) : Number.NaN;
  return Number.isNaN(ms) ? null : ms;
}

const EXTERNAL_ID = /^[A-Za-z0-9._:@-]{1,256}$/;
const MAX_URL_LENGTH = 2048;

/** The value when it is identifier-shaped (an event id, a message id); null otherwise. */
export function extractExternalId(raw: string): string | null {
  const value = raw.trim();
  return EXTERNAL_ID.test(value) ? value : null;
}

const RESOURCE_NAME = /^[A-Za-z0-9._:@\-/]{1,512}$/;

/**
 * The value when it is an identifier that may hold `/` (a repository, a branch, a Google resource
 * name): letters, numerals and `. _ : @ - /`, at most 512, with no empty, `.` or `..` part and no
 * `/` at either end. Null otherwise.
 */
export function extractResourceName(raw: string): string | null {
  const value = raw.trim();
  if (!RESOURCE_NAME.test(value)) return null;
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..') ? value : null;
}

// An allowlist, Unicode letters included (internationalised addresses): the local part is letters,
// marks, digits and . _ % + ' -; each domain label is letters, marks, digits and -; the top-level
// label is letters and marks. Nothing else matches: no , ; : " ( ) [ ] \ / ? # or spaces, and no
// control, format (e.g. U+202E right-to-left override, U+200B zero-width space) or separator characters.
const EMAIL_ADDRESS = /^[\p{L}\p{M}\p{N}._%+'-]{1,64}@[\p{L}\p{M}\p{N}-]+(\.[\p{L}\p{M}\p{N}-]+)*\.[\p{L}\p{M}]{2,63}$/u;

/** An email address, as it came (trimmed): `local@domain.tld`, at most 254. Null otherwise. */
export function extractEmailAddress(raw: string): string | null {
  const value = raw.trim();
  return value.length <= 254 && EMAIL_ADDRESS.test(value) ? value : null;
}

const HREF_URL = /href\s*=\s*"(https:\/\/[^"\s<>]{1,2048})"/gi;

/** The https URLs in `href="…"` attributes, as written (HTML-escaped), each once, in order. */
export function extractHrefUrls(raw: string): string[] {
  return [...new Set([...raw.matchAll(HREF_URL)].map(match => match[1]!))];
}

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/** An ISO 8601 date or date-time that parses, as it came (trimmed); null otherwise. */
export function extractIsoDateTime(raw: string): string | null {
  const value = raw.trim();
  return ISO_DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;
}

const HTTP_ETAG = /^(W\/)?"[\x21\x23-\x7E]{1,256}"$/;

/** An HTTP entity tag, as it came (trimmed); null otherwise. */
export function extractHttpEtag(raw: string): string | null {
  const value = raw.trim();
  return HTTP_ETAG.test(value) ? value : null;
}

const PAGE_TOKEN = /^[A-Za-z0-9\-_.~+/=]{1,2048}$/;

/** An opaque paging or sync token, as it came; null otherwise. */
export function extractPageToken(raw: string): string | null {
  return PAGE_TOKEN.test(raw) ? raw : null;
}

/** Microsoft Graph ids are base64 (`+`, `/`, `=`); RFC 5322 message ids are `<…@…>`. No spaces, no other punctuation. */
const MESSAGE_REF = /^[A-Za-z0-9._:@=+/<>-]{1,512}$/;

/** The value when it is a mail service's message or conversation reference; null otherwise. */
export function extractMessageRef(raw: string): string | null {
  const value = raw.trim();
  return MESSAGE_REF.test(value) ? value : null;
}

/** The value when it is an https URL of at most MAX_URL_LENGTH characters; null otherwise. */
export function extractHttpsUrl(raw: string): string | null {
  const value = raw.trim();
  if (value.length === 0 || value.length > MAX_URL_LENGTH) return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

// ─── desk Gmail ──────────────────────────────────────────────────────────────────────────────────

const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/;
const FILE_EXTENSION = /^[a-z0-9]{1,10}$/;

function shapedList(values: string[], shape: (raw: string) => string | null): string[] {
  return [...new Set(values.map(shape).filter((value): value is string => value !== null))];
}

/**
 * fact `gmailMessage`: a Gmail message's ids, addresses, dates and attachment list, each shaped (anything else null or left out). Null when the text is not a Gmail message.
 */
export function extractGmailMessage(json: string): ExtractorOutput['gmailMessage'] {
  let parsed: ReturnType<typeof parseGmailMessage>;
  try {
    parsed = parseGmailMessage(json);
  } catch {
    return null;
  }
  const internalDate = parsed.internalDate !== null && /^\d{1,15}$/.test(parsed.internalDate) ? Number(parsed.internalDate) : null;
  const dateMs = parsed.date ? Date.parse(parsed.date) : Number.NaN;
  const from = senderAddress(parsed.from);
  const subject = parsed.subject ?? '';
  return {
    id: parsed.id === null ? null : extractExternalId(parsed.id),
    threadId: parsed.threadId === null ? null : extractExternalId(parsed.threadId),
    labelIds: shapedList(parsed.labelIds, extractExternalId),
    internalDate,
    date: Number.isNaN(dateMs) ? null : new Date(dateMs).toISOString(),
    rfcMessageId: parsed.rfcMessageId === null ? null : extractMessageRef(parsed.rfcMessageId),
    inReplyTo: parsed.inReplyTo === null ? null : extractMessageRef(parsed.inReplyTo),
    references: shapedList(parsed.references, extractMessageRef),
    from: from === null ? null : extractEmailAddress(from),
    to: shapedList(parsed.to, extractEmailAddress),
    cc: shapedList(parsed.cc, extractEmailAddress),
    bcc: shapedList(parsed.bcc, extractEmailAddress),
    replyTo: shapedList(parsed.replyTo, extractEmailAddress),
    hasSubject: subject.trim() !== '',
    subjectPriority: subjectPriority(subject),
    bodyFormat: parsed.htmlBody ? 'html' : parsed.textBody ? 'text' : null,
    meetLinks: extractLinks(gmailMessageBody(parsed)).meet,
    attachments: parsed.attachments.map((attachment, index) => {
      const mimeType = attachment.mimeType.trim().toLowerCase();
      const extension = extractFileExtension(attachment.filename);
      return {
        index,
        partId: attachment.partId === null ? null : extractExternalId(attachment.partId),
        attachmentId: attachment.attachmentId === null ? null : extractPageToken(attachment.attachmentId),
        inline: attachment.inlineData !== null,
        mimeType: MIME_TYPE.test(mimeType) ? mimeType : 'application/octet-stream',
        size: Number.isSafeInteger(attachment.size) && attachment.size >= 0 ? attachment.size : 0,
        contentId: attachment.contentId === null ? null : extractExternalId(attachment.contentId),
        extension: extension !== null && FILE_EXTENSION.test(extension) ? extension : null,
      };
    }),
  };
}

// ── Model answers: facts read from an AI model's JSON reply ────────────────────────────────────
// The model's reply is free text holding JSON. Each extractor below parses it as the backend
// did and returns only bounded values (numbers, booleans, id-shaped strings), never its prose.

const MAX_ANSWER_KEYS = 64;
const MAX_THREAD_TYPES = 20;
const MAX_CITED_IDS = 20;
const THREAD_TYPE_NAME = /^[A-Z0-9_]{1,64}$/;

/** The reply without its reasoning blocks (`<think>` / `<thinking>`). */
function withoutReasoning(raw: string): string {
  // One pass forward: each block ends at the first matching close tag after its open tag, and no
  // close tag after an open one means no later block closes either (linear, unlike a lazy regex).
  const open = /<(think|thinking)>/gi;
  let result = '';
  let position = 0;
  for (let found = open.exec(raw); found; found = open.exec(raw)) {
    const close = new RegExp(`</${found[1]}>`, 'gi');
    close.lastIndex = found.index + found[0].length;
    const end = close.exec(raw);
    if (!end) break;
    result += raw.slice(position, found.index);
    position = end.index + end[0].length;
    open.lastIndex = position;
  }
  return (result + raw.slice(position)).trim();
}

/**
 * The JSON object from the first `{` to the last `}` of a model reply (reasoning blocks dropped);
 * null when there is none. Shared by the answer extractors and the model-reply compose templates.
 */
export function outermostJsonObject(raw: string): Record<string, unknown> | null {
  const text = withoutReasoning(raw);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const idShaped = (value: unknown): string | null => (typeof value === 'string' ? extractExternalId(value) : null);

/** A probability as the model may give it: a number, or yes/no/true/false. */
function probabilityOf(value: unknown): number | undefined {
  const n = typeof value === 'string' && /^(yes|no|true|false)$/i.test(value.trim()) ? (/^(yes|true)$/i.test(value.trim()) ? 1 : 0) : Number(value);
  return typeof value !== 'boolean' && value !== null && value !== '' && Number.isFinite(n) && n >= 0 && n <= 1 ? n : undefined;
}

/** One decision answer's bounded values. */
export type DecisionAnswerFact = { noul?: number; level?: number; choice?: string };

/**
 * An LLM decision reply (`{ answers: { <question id>: { noul | choice | level } | <bare value> } }`):
 * per question id, the probability, the integer level and the id-shaped option it may hold. The
 * backend applies each question's type to these (llmDecision's readAnswer).
 */
export function extractDecisionAnswers(raw: string): Record<string, DecisionAnswerFact> | null {
  const answers = outermostJsonObject(raw)?.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return null;
  const out: Record<string, DecisionAnswerFact> = {};
  for (const [id, value] of Object.entries(answers as Record<string, unknown>).slice(0, MAX_ANSWER_KEYS)) {
    if (!extractExternalId(id)) continue;
    const wrapped = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
    const fact: DecisionAnswerFact = {};
    const noul = probabilityOf(wrapped ? wrapped.noul : value);
    if (noul !== undefined) fact.noul = noul;
    const level = Number(wrapped ? wrapped.level : value);
    if (Number.isInteger(level) && level >= 0 && level <= 100) fact.level = level;
    const choice = idShaped(wrapped ? wrapped.choice : value);
    if (choice) fact.choice = choice;
    out[id] = fact;
  }
  return out;
}

/** A summary template selection reply (`{ "templateId": "…" }`): the id-shaped template id. */
export function extractTemplateChoice(raw: string): string | null {
  // From the first `{` to the first `}` after it (indexOf, so many `{` cannot make it slow).
  const start = raw.indexOf('{');
  const end = start < 0 ? -1 : raw.indexOf('}', start);
  if (end < 0) return null;
  try {
    return idShaped((JSON.parse(raw.slice(start, end + 1)) as { templateId?: unknown }).templateId);
  } catch {
    return null;
  }
}

/** One thread type the classifier cited: its name (upper snake case) and the message ids it cites. */
export type ThreadTypeCitation = { name: string; sourceMessageIds: string[] };

/**
 * A message classification reply (`{ threadTypes: <name | { name, sourceMessageIds }> | [...] }`):
 * the names normalised as the classifier does (upper snake case) and the id-shaped message ids.
 * The backend keeps those in its vocabulary and the ids it sent. Null when there is no JSON.
 */
export function extractThreadTypeCitations(raw: string): ThreadTypeCitation[] | null {
  const parsed = outermostJsonObject(raw);
  if (!parsed) return null;
  const items = Array.isArray(parsed.threadTypes) ? parsed.threadTypes : parsed.threadTypes == null ? [] : [parsed.threadTypes];
  const out: ThreadTypeCitation[] = [];
  for (const item of items.slice(0, MAX_THREAD_TYPES)) {
    const rawName = typeof item === 'string' ? item : item && typeof item === 'object' ? (item as { name?: unknown }).name : null;
    if (typeof rawName !== 'string') continue;
    const name = rawName.trim().toUpperCase().replace(/[\s-]+/g, '_');
    if (!THREAD_TYPE_NAME.test(name)) continue;
    const cited = item && typeof item === 'object' ? (item as { sourceMessageIds?: unknown }).sourceMessageIds : undefined;
    const ids = (Array.isArray(cited) ? cited : cited == null ? [] : [cited])
      .map(idShaped)
      .filter((id): id is string => id !== null)
      .slice(0, MAX_CITED_IDS);
    out.push({ name, sourceMessageIds: ids });
  }
  return out;
}

/** A duplicate check's verdict: whether, which candidate (id-shaped), how sure. */
export type DuplicateVerdict = { isDuplicate: boolean; duplicateTicketId: string | null; confidence: number };

/**
 * A duplicate analysis reply (`{ isDuplicate, duplicateTicketId, confidence, reason }`): the verdict
 * without the model's reason. Null when the reply does not hold a valid verdict.
 */
/**
 * A model's pick among candidates the backend sent (`{ "id": "<candidate id>" | null }`): the id when
 * id-shaped, else null. The backend checks it is one of the ids it sent.
 */
export function extractChosenId(raw: string): string | null {
  const parsed = outermostJsonObject(raw);
  return parsed ? idShaped(parsed.id) : null;
}

/** One tag a tagging reply picked: where it is in `tags`, its names, and whether it gave a reason. */
export type TagPick = { index: number; category: string; tag: string; hasReason: boolean };

/** At most this many entries of a tagging reply are read. */
const MAX_TAG_PICKS = 100;
/** A longer category or tag name is not one. */
const MAX_TAG_NAME_LENGTH = 100;

/**
 * A tagging reply (`{ tags: [{ category, tag, reason }] }`): per entry whose category and tag are
 * tag names (lowercase, hyphen-separated, as the tag pipeline stores them), its index in `tags`,
 * the two names and whether it has a reason. Null when there is no `tags` list. The backend
 * keeps only the categories and tags its config allows.
 */
export function extractTagPicks(raw: string): TagPick[] | null {
  const parsed = outermostJsonObject(raw);
  if (!parsed || !Array.isArray(parsed.tags)) return null;
  const tagName = (value: unknown): string | null => {
    const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return name.length <= MAX_TAG_NAME_LENGTH && TAG_FORMAT_REGEX.test(name) ? name : null;
  };
  const picks: TagPick[] = [];
  parsed.tags.slice(0, MAX_TAG_PICKS).forEach((entry: unknown, index) => {
    if (!entry || typeof entry !== 'object') return;
    const { category, tag, reason } = entry as Record<string, unknown>;
    const categoryName = tagName(category);
    const tagValue = tagName(tag);
    if (!categoryName || !tagValue) return;
    picks.push({ index, category: categoryName, tag: tagValue, hasReason: typeof reason === 'string' && reason.length > 0 });
  });
  return picks;
}

/**
 * A ticket title reply (`{ title, ticketType }`): whether it has a non-blank title, and the ticket
 * type when id-shaped (the backend keeps only its own types). Null when there is no JSON object.
 */
export function extractTicketTitleReply(raw: string): { hasTitle: boolean; ticketType: string | null } | null {
  const parsed = outermostJsonObject(raw);
  if (!parsed) return null;
  return { hasTitle: typeof parsed.title === 'string' && parsed.title.trim().length > 0, ticketType: idShaped(parsed.ticketType) };
}

export function extractDuplicateVerdict(raw: string): DuplicateVerdict | null {
  const parsed = outermostJsonObject(raw);
  if (!parsed || typeof parsed.isDuplicate !== 'boolean') return null;
  const confidence = parsed.confidence;
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  if (parsed.duplicateTicketId !== null && typeof parsed.duplicateTicketId !== 'string') return null;
  const duplicateTicketId = parsed.duplicateTicketId === null ? null : idShaped(parsed.duplicateTicketId);
  return { isDuplicate: parsed.isDuplicate, duplicateTicketId, confidence };
}
