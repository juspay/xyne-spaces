import { z } from 'zod';
import type { UnreadableKind } from './unreadable-kind.js';

/**
 * Server-side facts the encryption service (or the backend, for plaintext) can derive from an
 * encrypted field's plaintext. One name = one fact = one value; a contract lists the names it
 * reads under each source field, nothing nested.
 *
 * Each name maps to the kind of plaintext its extractor reads (see `unreadable-kind.ts`). A
 * contract can only ask a field for the facts of extractors of its own kind: deriving from a
 * field of another kind is a compile error.
 */
export const EXTRACTOR_KINDS = {
  userIds: 'string',
  groupIds: 'string',
  handles: 'string',
  mentionsChannel: 'string',
  mentionsHere: 'string',
  allUrls: 'string',
  firstUrl: 'string',
  prLinks: 'string',
  meetLinks: 'string',
  isBotCommand: 'string',
  commandName: 'string',
  commandArgs: 'string',
  textLength: 'string',
  textIsEmpty: 'string',
  flowJsonPresent: 'string',
  forwardedMessageId: 'string',
  forwardedConversationId: 'string',
  forwardedChannelId: 'string',
  forwardedSenderId: 'string',
  fileExtension: 'string',
  isHeic: 'string',
  spanMentionUserIds: 'string',
  fileExtensionAsIs: 'string',
  spanMentionGroupIds: 'string',
  slashArtifactCommand: 'string',
  forwardedOptionalTextUserIds: 'string',
  forwardedOptionalTextGroupIds: 'string',
  forwardedOptionalTextLength: 'string',
  forwardedHasOptionalText: 'string',
  rawLength: 'string',
  parentAnchorType: 'string',
  slackMentionUserIds: 'string',
  slackMentionGroupIds: 'string',
  slackMentionChannels: 'string',
  emojiShortcodes: 'string',
  textHash: 'string',
  textDigest: 'string',
  titleKeyDigest: 'string',
  flowAppId: 'string',
  stageMoveTo: 'string',
  markupFormat: 'string',
  externalId: 'string',
  httpsUrl: 'string',
  decisionAnswers: 'string',
  templateChoice: 'string',
  threadTypeCitations: 'string',
  duplicateVerdict: 'string',
  messageRef: 'string',
} as const satisfies Readonly<Record<string, UnreadableKind>>;
export type ExtractorName = keyof typeof EXTRACTOR_KINDS;
export const EXTRACTORS = Object.keys(EXTRACTOR_KINDS) as ExtractorName[];

/** The kind of plaintext extractor `N` reads. */
export type ExtractorKind<N extends ExtractorName> = (typeof EXTRACTOR_KINDS)[N];

/** The extractors that read plaintext of kind `K`. */
export type ExtractorOfKind<K extends UnreadableKind> = { [N in ExtractorName]: ExtractorKind<N> extends K ? N : never }[ExtractorName];

/**
 * What each fact is. The extractor functions in @xyne/transform (extract/) are typed against
 * this, so a contract that lists `userIds` is promising exactly `string[]` to its handler,
 * whoever runs the extractor.
 */
export interface ExtractorOutput {
  /** Users mentioned directly: `<userid:…>` tokens and `data-user-id` spans. */
  userIds: string[];
  /** User groups mentioned: `<groupid:…>` tokens and `data-group-id` spans. */
  groupIds: string[];
  /** Zero-width-space `@name` handles the backend resolves to users and group aliases. */
  handles: string[];
  /** The message addresses `@channel`. */
  mentionsChannel: boolean;
  /** The message addresses `@here`. */
  mentionsHere: boolean;
  /** Every URL in the text, in order, deduplicated. */
  allUrls: string[];
  /** The first URL, for the link preview; null when there is none. */
  firstUrl: string | null;
  /** URLs of pull requests. */
  prLinks: string[];
  /** Google Meet URLs. */
  meetLinks: string[];
  /** The text starts with `/`: a bot command. */
  isBotCommand: boolean;
  /** The command's bot name (`/<name> …`); null when the text is not a parseable command. */
  commandName: string | null;
  /** The command's parameter string after the name; null when not a parseable command. */
  commandArgs: string | null;
  /** Visible length, the same rule the composer and the message repository limit apply. */
  textLength: number;
  /** The text is blank once trimmed. */
  textIsEmpty: boolean;
  /**
   * The stored string's length (`text.length`, markup included): what a storage limit checks,
   * where `textLength` (visible characters) would let mostly-markup text through.
   */
  rawLength: number;
  /** What a conversation's `parent_message_md` anchors: a thread reply or a sub-ticket; null when there is none. */
  parentAnchorType: 'THREAD_REPLY' | 'SUBTICKET' | null;
  /** The message carries FlowJSON (a card, a plan, a slash-command artifact). */
  flowJsonPresent: boolean;
  /** Forwarded message: the original message id; null when the content is not a forward. */
  forwardedMessageId: string | null;
  /** Forwarded message: the original conversation id; null when not a forward. */
  forwardedConversationId: string | null;
  /** Forwarded message: the original channel id; null when not a forward or it had none. */
  forwardedChannelId: string | null;
  /** Forwarded message: the original sender id; null when not a forward. */
  forwardedSenderId: string | null;
  /** File name source: the lowercase extension without the dot; null when there is none. */
  fileExtension: string | null;
  /** File name source: a HEIC/HEIF image by its extension. */
  isHeic: boolean;
  /**
   * Users mentioned, by the rule participant cleanup uses (`extractAllMentions`): span tags with
   * `data-mention-type="user"` and `data-user-id`, code regions excluded. Unlike `userIds`, it
   * ignores `<userid:…>` tokens and needs neither `data-username` nor a closing tag.
   */
  spanMentionUserIds: string[];
  /**
   * File name source: the extension after the last dot, as written (case kept), no dot; null
   * when there is none. The rule a rename keeps the extension by (`withKeptExtension`).
   */
  fileExtensionAsIs: string | null;
  /** Groups mentioned, by the same rule as `spanMentionUserIds` (`extractAllMentions`). */
  spanMentionGroupIds: string[];
  /**
   * The registered slash-command artifact the message is (its FlowJSON card's command, e.g.
   * `sev2`); null when it is not one.
   */
  slashArtifactCommand: string | null;
  /**
   * Forwarded message: users mentioned in its optional text (the forwarder's own words), by the
   * `extractAllMentions` rule; empty when not a forward. The forwarded body is not looked at.
   */
  forwardedOptionalTextUserIds: string[];
  /** Forwarded message: groups mentioned in its optional text, same rule. */
  forwardedOptionalTextGroupIds: string[];
  /** Forwarded message: the optional text's visible length (as `textLength`); 0 when none. */
  forwardedOptionalTextLength: number;
  /** Forwarded message: it carries optional text. */
  forwardedHasOptionalText: boolean;
  /**
   * Slack-format text (bots on the Slack-compatible or native Xyne Apps API): the Slack user ids
   * it mentions, `<@U…>`, each once (findSlackMentionIds). The backend looks them up and the
   * compose template botMessageContent turns them into Xyne mention spans.
   */
  slackMentionUserIds: string[];
  /** Slack-format text: the Slack user group ids it mentions, `<!subteam^S…>`, each once. */
  slackMentionGroupIds: string[];
  /** Slack-format text: the channels it mentions, `<#C…|name>`, each once, with the link's name if any. */
  slackMentionChannels: { id: string; name?: string }[];
  /**
   * Custom emoji shortcode names (`:party:` → `party`) in the text, each once, outside markup
   * (collectShortcodeNames). The backend looks them up and the bot message templates turn them
   * into inline images, as conversationService does for plaintext.
   */
  emojiShortcodes: string[];
  /**
   * Keyed hash of the trimmed, lowercased text, for exact-match filters on a column whose text is
   * encrypted (`form_entity_values.textHash`); null when the text is blank. Needs `setTextHashKey`.
   */
  textHash: string | null;
  /** SHA-256 of the text as stored: equal digests, equal text. For "did it change" checks. */
  textDigest: string;
  /** SHA-256 of the trimmed, lowercased text: a case-insensitive duplicate-title check. */
  titleKeyDigest: string;
  /** The app a message's flow card belongs to (`data-flow-appid`); null when there is none. */
  flowAppId: string | null;
  /** A "moved ticket from "A" to "B"" activity message: B; null otherwise. */
  stageMoveTo: string | null;
  /** HTML (has tags) or markdown (starts with a heading); null when neither. */
  markupFormat: 'html' | 'markdown' | null;
  /**
   * The value when it is identifier-shaped (letters, digits and `-_.:@`, at most 256): an id a
   * remote API answered (an event id, a message id). Null for anything else, so free text never
   * comes back as a fact.
   */
  externalId: string | null;
  /** The value when it is an https URL (at most 2048 characters); null otherwise. */
  httpsUrl: string | null;
  /** An LLM decision reply: per question id, its probability, integer level and id-shaped option. */
  decisionAnswers: Record<string, { noul?: number; level?: number; choice?: string }> | null;
  /** A summary template selection reply: the id-shaped template id. */
  templateChoice: string | null;
  /** A message classification reply: thread type names (upper snake case) and cited message ids. */
  threadTypeCitations: { name: string; sourceMessageIds: string[] }[] | null;
  /** A duplicate analysis reply: the verdict, without the model's reason. */
  duplicateVerdict: { isDuplicate: boolean; duplicateTicketId: string | null; confidence: number } | null;
  /** A mail service's message or conversation reference (Microsoft Graph ids, `<…@…>` message ids); null when it is not one. */
  messageRef: string | null;
}

/**
 * The parsers the facts are computed from, each run once per text: the mention tokens, the
 * URLs, the slash command, the visible text. Internal to @xyne/transform (extract/).
 */
export interface ExtractorGroups {
  mentions: { userIds: string[]; groupIds: string[]; handles: string[]; channel: boolean; here: boolean };
  links: { all: string[]; first: string | null; pr: string[]; meet: string[] };
  command: { isBot: boolean; name: string | null; args: string | null } | null;
  text: { length: number; isEmpty: boolean };
  forwarded: { messageId: string | null; conversationId: string | null; channelId: string | null; senderId: string | null };
}

/** A typed handle on one fact, for a contract's `sourceToDerived`: `derive.userIds`. */
export interface Derivable<N extends ExtractorName = ExtractorName> {
  readonly name: N;
  readonly kind: ExtractorKind<N>;
}

/** `derive.userIds`, `derive.meetLinks`, …: one handle per fact in `EXTRACTORS`. */
export const derive: { readonly [N in ExtractorName]: Derivable<N> } = Object.fromEntries(
  EXTRACTORS.map(name => [name, { name, kind: EXTRACTOR_KINDS[name] }]),
) as { readonly [N in ExtractorName]: Derivable<N> };

/** The facts for ONE field's plaintext: the names its contract listed, each with its value. */
export type FieldFacts = { [N in ExtractorName]?: ExtractorOutput[N] };

/**
 * The facts for a request: per source field, the facts its contract lists. Keyed by field, so
 * a handler reads `derived.fields.content.userIds` and facts of different fields are never
 * merged. A field is absent when it carried no text (empty, null, not sent).
 */
export type DerivedFacts = { version: 2; fields: Record<string, FieldFacts> };

/**
 * Runtime shape check only: every fact optional, since a contract lists a subset. The strict
 * per-contract type (`RequestDerived`) is what handlers are checked against.
 */
export const fieldFactsSchema: z.ZodType<FieldFacts> = z.object({
  userIds: z.array(z.string()).optional(),
  groupIds: z.array(z.string()).optional(),
  handles: z.array(z.string()).optional(),
  mentionsChannel: z.boolean().optional(),
  mentionsHere: z.boolean().optional(),
  allUrls: z.array(z.string()).optional(),
  firstUrl: z.string().nullable().optional(),
  prLinks: z.array(z.string()).optional(),
  meetLinks: z.array(z.string()).optional(),
  isBotCommand: z.boolean().optional(),
  commandName: z.string().nullable().optional(),
  commandArgs: z.string().nullable().optional(),
  textLength: z.number().int().nonnegative().optional(),
  textIsEmpty: z.boolean().optional(),
  rawLength: z.number().int().nonnegative().optional(),
  parentAnchorType: z.enum(['THREAD_REPLY', 'SUBTICKET']).nullable().optional(),
  flowJsonPresent: z.boolean().optional(),
  forwardedMessageId: z.string().nullable().optional(),
  forwardedConversationId: z.string().nullable().optional(),
  forwardedChannelId: z.string().nullable().optional(),
  forwardedSenderId: z.string().nullable().optional(),
  fileExtension: z.string().nullable().optional(),
  isHeic: z.boolean().optional(),
  spanMentionUserIds: z.array(z.string()).optional(),
  fileExtensionAsIs: z.string().nullable().optional(),
  spanMentionGroupIds: z.array(z.string()).optional(),
  slashArtifactCommand: z.string().nullable().optional(),
  forwardedOptionalTextUserIds: z.array(z.string()).optional(),
  forwardedOptionalTextGroupIds: z.array(z.string()).optional(),
  forwardedOptionalTextLength: z.number().optional(),
  forwardedHasOptionalText: z.boolean().optional(),
  slackMentionUserIds: z.array(z.string()).optional(),
  slackMentionGroupIds: z.array(z.string()).optional(),
  slackMentionChannels: z.array(z.object({ id: z.string(), name: z.string().optional() })).optional(),
  emojiShortcodes: z.array(z.string()).optional(),
  textHash: z.string().nullable().optional(),
  textDigest: z.string().optional(),
  titleKeyDigest: z.string().optional(),
  flowAppId: z.string().nullable().optional(),
  stageMoveTo: z.string().nullable().optional(),
  markupFormat: z.enum(['html', 'markdown']).nullable().optional(),
  externalId: z.string().nullable().optional(),
  httpsUrl: z.string().nullable().optional(),
  decisionAnswers: z.record(z.string(), z.object({ noul: z.number().optional(), level: z.number().optional(), choice: z.string().optional() })).nullable().optional(),
  templateChoice: z.string().nullable().optional(),
  threadTypeCitations: z.array(z.object({ name: z.string(), sourceMessageIds: z.array(z.string()) })).nullable().optional(),
  duplicateVerdict: z.object({ isDuplicate: z.boolean(), duplicateTicketId: z.string().nullable(), confidence: z.number() }).nullable().optional(),
  messageRef: z.string().nullable().optional(),
});

export const derivedFactsSchema: z.ZodType<DerivedFacts> = z.object({
  version: z.literal(2),
  fields: z.record(z.string(), fieldFactsSchema),
});
