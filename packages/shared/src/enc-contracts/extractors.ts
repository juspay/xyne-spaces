import { z } from 'zod';

/**
 * Server-side facts the encryption service (or the backend, for plaintext) can derive from an
 * encrypted field's plaintext. One name = one fact = one value; a contract lists the names it
 * reads under each source field, nothing nested.
 */
export const EXTRACTORS = [
  'userIds',
  'groupIds',
  'handles',
  'mentionsChannel',
  'mentionsHere',
  'allUrls',
  'firstUrl',
  'prLinks',
  'meetLinks',
  'isBotCommand',
  'commandName',
  'commandArgs',
  'textLength',
  'textIsEmpty',
  'flowJsonPresent',
  'forwardedMessageId',
  'forwardedConversationId',
  'forwardedChannelId',
  'forwardedSenderId',
  'fileExtension',
  'isHeic',
  'spanMentionUserIds',
  'fileExtensionAsIs',
  'spanMentionGroupIds',
  'slashArtifactCommand',
  'forwardedOptionalTextUserIds',
  'forwardedOptionalTextGroupIds',
  'forwardedOptionalTextLength',
  'forwardedHasOptionalText',
  'rawLength',
  'parentAnchorType',
  'slackMentionUserIds',
  'slackMentionGroupIds',
  'slackMentionChannels',
  'emojiShortcodes',
  'textDigest',
  'titleKeyDigest',
  'flowAppId',
  'stageMoveTo',
  'markupFormat',
  'token',
  'httpsUrl',
  'threadTypesReply',
  'classificationReply',
] as const;
export type ExtractorName = (typeof EXTRACTORS)[number];

/**
 * What each fact is. The extractor functions in encryption-transformation/ are typed against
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
  /** The text as one token (an id, an error code, a choice key: printable, no whitespace); null otherwise. */
  token: string | null;
  /** The text as one https URL; null otherwise. */
  httpsUrl: string | null;
  /**
   * The thread-type classifier's reply (services/messageClassification), read as it reads it: its
   * `threadTypes` (still to coerce onto the vocabulary); null when the reply does not parse.
   */
  threadTypesReply: { threadTypes: unknown } | null;
  /**
   * An email desk's classification reply (services/emailClassificationService), read as it reads
   * it: the JSON object, `{}` when the reply holds none or it does not parse.
   */
  classificationReply: Record<string, unknown>;
}

/**
 * The parsers the facts are computed from, each run once per text: the mention tokens, the
 * URLs, the slash command, the visible text. Internal to encryption-transformation/.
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
}

/** `derive.userIds`, `derive.meetLinks`, …: one handle per fact in `EXTRACTORS`. */
export const derive: { readonly [N in ExtractorName]: Derivable<N> } = Object.fromEntries(
  EXTRACTORS.map(name => [name, { name }]),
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
  token: z.string().nullable().optional(),
  httpsUrl: z.string().nullable().optional(),
  threadTypesReply: z.object({ threadTypes: z.unknown() }).nullable().optional(),
  classificationReply: z.record(z.string(), z.unknown()).optional(),
});

export const derivedFactsSchema: z.ZodType<DerivedFacts> = z.object({
  version: z.literal(2),
  fields: z.record(z.string(), fieldFactsSchema),
});
