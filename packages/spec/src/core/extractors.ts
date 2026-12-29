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
  'prRefUrls',
  'prRefNumbers',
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
  'textHash',
  'textHashes',
  'textDigest',
  'titleKeyDigest',
  'flowAppId',
  'stageMoveTo',
  'markupFormat',
  'externalId',
  'httpsUrl',
  'decisionAnswers',
  'templateChoice',
  'threadTypeCitations',
  'duplicateVerdict',
  'messageRef',
  'envVarNameDigests',
  'nameDigests',
  'brainRefs',
  'brainTaskDigest',
  'imgCids',
  'subjectPriority',
  'xchatPlaceholder',
  'callState',
  'channelMentionIds',
  'mentionUsernames',
  'slackMentionTokens',
  'blockKitUserIds',
  'blockKitGroupIds',
  'flowErrors',
  'chosenId',
  'tagPicks',
  'ticketTitleReply',
  'resourceName',
  'emailAddress',
  'hrefUrls',
  'isoDateTime',
  'httpEtag',
  'pageToken',
  'gmailMessage',
  'messageRefs',
  'verifiedIdToken',
  'shortText',
  'shortName',
  'token',
  'timestampMs',
  'shortList',
] as const;
export type ExtractorName = (typeof EXTRACTORS)[number];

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
  /** Pull requests the text links to, in any pasted form (scheme or www optional), canonicalised (radar). */
  prRefUrls: string[];
  /** Pull requests named by number with a PR word in front: "PR 42", "MR !42" (radar). */
  prRefNumbers: number[];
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
  /** `textHash` of each text in a JSON object of texts, by key; blank texts are absent. Needs `setTextHashKey`. */
  textHashes: Record<string, string>;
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
  /** SHA-256 of each environment variable name an env file sets (`NAME=…`, `NAME: …`), each once: for counting them. */
  envVarNameDigests: string[];
  /**
   * A digest of each person's name in a text with one name per line (a Brain row's names), in that order, each once;
   * spellings that differ only in case and punctuation give the same one. Hashed under a key only the transformer has.
   */
  nameDigests: string[];
  /** The Brain page each line of a text names, in order: a slug's digest under that key, an id as it is, '' for anything else. */
  brainRefs: string[];
  /** A new Brain task's digest under that key, from its source's id (the first line) and its text. */
  brainTaskDigest: string | null;
  /** Every `cid:<value>` an `<img>` tag of an email's HTML references (the images of a quoted trail). */
  imgCids: string[];
  /** A ticket's priority from keywords in its email subject (critical/sev0/p0, urgent/high/…). */
  subjectPriority: SubjectPriority;
  /** The text is the placeholder stored for a locked / unreadable XChat message. */
  xchatPlaceholder: boolean;
  /** A telephony call email's body: the call's plain state (no disposition, comments or AI summary); null when not a call. */
  callState: TelephonyCallState | null;
  /** Channels referenced as `#channel` spans (`data-channel-mention` with `data-channel-id`), deduplicated; not `@channel`. */
  channelMentionIds: string[];
  /** Names of the users mentioned, one per user: a span's `data-username`, a `<userid:…>` token's id (no name to read). */
  mentionUsernames: string[];
  /**
   * Slack-format text or a serialised Slack message part: the distinct `<@token>` tokens, legacy
   * handles (`<@harry.sharma>`) included (findSlackMentionTokens). The backend resolves the handles.
   */
  slackMentionTokens: string[];
  /**
   * A serialised Slack `blocks` or `attachments` array (JSON): every Slack user id in it, the
   * `user_id`s of rich_text elements included (collectAllSlackUserIds), each once.
   */
  blockKitUserIds: string[];
  /** A serialised Slack `blocks` or `attachments` array (JSON): every Slack user group id in it, each once. */
  blockKitGroupIds: string[];
  /**
   * A serialised Flow UI definition (JSON): null when it is a valid flow (validateFlowDefinition),
   * else what is wrong with it (formatValidationErrors), for the app's 400.
   */
  flowErrors: string[] | null;
  /** A model's pick among candidates the backend sent (`{ "id": … }`): the id when id-shaped, else null. */
  chosenId: string | null;
  /**
   * A tagging reply (`{ tags: [{ category, tag, reason }] }`): per well-formed entry, its place in
   * `tags`, the category and tag names (lowercase, hyphen-separated), and whether it gave a reason.
   * The reason itself stays sealed (compose `replyJsonText`).
   */
  tagPicks: { index: number; category: string; tag: string; hasReason: boolean }[] | null;
  /**
   * A ticket title reply (`{ title, ticketType }`): whether it has a title, and the ticket type
   * when id-shaped. The title itself stays sealed (compose `replyJsonText`).
   */
  ticketTitleReply: { hasTitle: boolean; ticketType: string | null } | null;
  /**
   * An identifier that may hold `/`: a repository (`owner/repo`), a branch (`feature/x`), a Google
   * resource name (`spaces/abc`). The value when it is letters, numerals and `. _ : @ - /` (at most
   * 512, no empty, `.` or `..` part, no `/` at either end); null otherwise.
   */
  resourceName: string | null;
  /** An email address (`local@domain.tld`, at most 254, no spaces or `<>`), as it came; null otherwise. */
  emailAddress: string | null;
  /** The https URLs in the text's `href="…"` attributes, as written there (HTML-escaped). */
  hrefUrls: string[];
  /** An ISO 8601 date (`2026-12-01`) or date-time (`2026-12-01T10:00:00+05:30`), as it came; null otherwise. */
  isoDateTime: string | null;
  /** An HTTP entity tag (`"3181161784712000"`, `W/"…"`), as it came; null otherwise. */
  httpEtag: string | null;
  /** An opaque paging or sync token (letters, numerals, `- _ . ~ + / =`, at most 2048); null otherwise. */
  pageToken: string | null;
  /**
   * A desk mailbox's Gmail message (users.messages.get, format `full`, as JSON): what the backend may
   * read of it, every value shaped (ids, addresses, dates, numbers) or a keyed hash, never its text. The
   * subject, body, sender name and attachment names stay sealed (compose `gmailMessageText`). Null when
   * it is not a Gmail message.
   */
  gmailMessage: GmailMessageFacts | null;
  /** A whitespace-separated list of message references (a References header): each `messageRef`-shaped one, at most 100. */
  messageRefs: string[];
  /**
   * An OpenID Connect ID token's identity, only when it checks out against `extractorParams.verifiedIdToken`: an RS256
   * signature by one of `keys`, an issuer in `issuers`, an audience in `audience`, not expired. Null otherwise (and
   * without those params). `name` and `picture` are short profile values a sign-in creates a user with.
   */
  verifiedIdToken: VerifiedIdToken | null;
  /**
   * One line of at most 20 characters, trimmed: a person's name or a picked option from another
   * app's answer. Null for anything longer or with a line break, so a message doesn't come back.
   */
  shortText: string | null;
  /**
   * The first 20 characters of a person's name, on one line; null when blank. A longer value is cut, so at
   * most its first 20 characters come back.
   */
  shortName: string | null;
  /** A value without spaces or line breaks, at most 2048: another app's id, cursor or URL; null otherwise. */
  token: string | null;
  /** A date or date-time, in any form `Date` parses (at most 64 characters), as epoch milliseconds: never its text. */
  timestampMs: number | null;
  /** A JSON list of at most 20 options, each a `shortText` or a `token`; null for anything else. */
  shortList: string[] | null;
}

/** fact `gmailMessage`: a Gmail message's shaped values (each null or left out when not shaped). */
export interface GmailMessageFacts {
  /** Gmail's message and thread ids (`externalId` shape). */
  id: string | null;
  threadId: string | null;
  /** Label ids (INBOX, SENT, DRAFT, Label_12…), the id-shaped ones. */
  labelIds: string[];
  /** When Gmail received it, milliseconds since the epoch. */
  internalDate: number | null;
  /** The Date header as ISO 8601; null when it does not parse. */
  date: string | null;
  /** Message-ID, In-Reply-To and References (`messageRef` shape). */
  rfcMessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  /** The From address (its display name stays sealed), and the To / Cc / Bcc / Reply-To addresses (`emailAddress` shape). */
  from: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  /** Whether it has a non-empty subject; its priority keywords. */
  hasSubject: boolean;
  subjectPriority: SubjectPriority;
  /** Which body the desk stores: the HTML part, else the text part; null when it has neither. */
  bodyFormat: 'html' | 'text' | null;
  /** Google Meet links in the stored body (as fact `meetLinks`). */
  meetLinks: string[];
  /** The attachment-like parts, in order (compose `gmailMessageText` `attachmentName` takes the same index). */
  attachments: GmailAttachmentFacts[];
}

/** One attachment of fact `gmailMessage`: never its name or bytes. */
export interface GmailAttachmentFacts {
  /** Its place in `attachments`. */
  index: number;
  partId: string | null;
  /** For attachments.get (`pageToken` shape); null when the bytes are in the message (`inline`). */
  attachmentId: string | null;
  /** A small `cid:` image whose bytes are in the message itself. */
  inline: boolean;
  /** `type/subtype`, lowercase, at most 127; `application/octet-stream` when not shaped. */
  mimeType: string;
  size: number;
  /** The Content-ID without angle brackets (`externalId` shape). */
  contentId: string | null;
  /** The file name's extension, lowercase letters and numerals, at most 10; null otherwise. */
  extension: string | null;
}

/** An ID token's checked identity (verifiedIdToken). */
export interface VerifiedIdToken {
  sub: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

/**
 * Public inputs a fact needs besides the text (`extractorParams`, by fact name): passed as they are with every field,
 * never a field's own text.
 */
export interface ExtractorParams {
  verifiedIdToken?: {
    /** The issuer's signing keys (its JWKS `keys`: RSA JWKs with `kid`). */
    keys: readonly Record<string, unknown>[];
    /** The client ids the token may be for. */
    audience: readonly string[];
    /** The issuers the token may come from. */
    issuers: readonly string[];
  };
}

/** A ticket priority as an email subject's keywords give it. */
export type SubjectPriority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

/**
 * A telephony call email's body (telephonyEmailService) as the backend may read it: every plain
 * key, and the transcription state with whether it has a summary. The agent's disposition and
 * comments and the AI summary stay sealed.
 */
export interface TelephonyCallState {
  provider: string;
  from?: string;
  agent?: string;
  monitorUcid?: string;
  ucid?: string;
  uui?: string;
  callType?: string;
  campaignName?: string;
  startTime?: string;
  endTime?: string;
  duration?: string;
  status?: string;
  transferType?: string;
  transferredTo?: string;
  recording?: string;
  transcription?: {
    status: 'queued' | 'processing' | 'done' | 'failed';
    error?: string;
    attachmentId?: string;
    updatedAt: string;
    hasSummary: boolean;
  };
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
  prRefUrls: z.array(z.string()).optional(),
  prRefNumbers: z.array(z.number()).optional(),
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
  textHashes: z.record(z.string(), z.string()).optional(),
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
  envVarNameDigests: z.array(z.string()).optional(),
  nameDigests: z.array(z.string()).optional(),
  brainRefs: z.array(z.string()).optional(),
  brainTaskDigest: z.string().nullable().optional(),
  imgCids: z.array(z.string()).optional(),
  subjectPriority: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']).optional(),
  xchatPlaceholder: z.boolean().optional(),
  callState: z
    .object({
      provider: z.string(),
      ...Object.fromEntries(
        (['from', 'agent', 'monitorUcid', 'ucid', 'uui', 'callType', 'campaignName', 'startTime', 'endTime', 'duration', 'status', 'transferType', 'transferredTo', 'recording'] as const).map(
          (key) => [key, z.string().optional()],
        ),
      ),
      transcription: z
        .object({
          status: z.enum(['queued', 'processing', 'done', 'failed']),
          error: z.string().optional(),
          attachmentId: z.string().optional(),
          updatedAt: z.string(),
          hasSummary: z.boolean(),
        })
        .optional(),
    })
    .nullable()
    .optional() as z.ZodType<TelephonyCallState | null | undefined>,
  channelMentionIds: z.array(z.string()).optional(),
  mentionUsernames: z.array(z.string()).optional(),
  slackMentionTokens: z.array(z.string()).optional(),
  blockKitUserIds: z.array(z.string()).optional(),
  blockKitGroupIds: z.array(z.string()).optional(),
  flowErrors: z.array(z.string()).nullable().optional(),
  chosenId: z.string().nullable().optional(),
  tagPicks: z.array(z.object({ index: z.number(), category: z.string(), tag: z.string(), hasReason: z.boolean() })).nullable().optional(),
  ticketTitleReply: z.object({ hasTitle: z.boolean(), ticketType: z.string().nullable() }).nullable().optional(),
  resourceName: z.string().nullable().optional(),
  emailAddress: z.string().nullable().optional(),
  hrefUrls: z.array(z.string()).optional(),
  isoDateTime: z.string().nullable().optional(),
  httpEtag: z.string().nullable().optional(),
  shortText: z.string().nullable().optional(),
  shortName: z.string().nullable().optional(),
  token: z.string().nullable().optional(),
  timestampMs: z.number().nullable().optional(),
  shortList: z.array(z.string()).nullable().optional(),
  pageToken: z.string().nullable().optional(),
  gmailMessage: z
    .object({
      id: z.string().nullable(),
      threadId: z.string().nullable(),
      labelIds: z.array(z.string()),
      internalDate: z.number().nullable(),
      date: z.string().nullable(),
      rfcMessageId: z.string().nullable(),
      inReplyTo: z.string().nullable(),
      references: z.array(z.string()),
      from: z.string().nullable(),
      to: z.array(z.string()),
      cc: z.array(z.string()),
      bcc: z.array(z.string()),
      replyTo: z.array(z.string()),
      hasSubject: z.boolean(),
      subjectPriority: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']),
      bodyFormat: z.enum(['html', 'text']).nullable(),
      meetLinks: z.array(z.string()),
      attachments: z.array(
        z.object({
          index: z.number(),
          partId: z.string().nullable(),
          attachmentId: z.string().nullable(),
          inline: z.boolean(),
          mimeType: z.string(),
          size: z.number(),
          contentId: z.string().nullable(),
          extension: z.string().nullable(),
        }),
      ),
    })
    .nullable()
    .optional(),
  messageRefs: z.array(z.string()).optional(),
  verifiedIdToken: z
    .object({ sub: z.string(), email: z.string().nullable(), emailVerified: z.boolean(), name: z.string().nullable(), picture: z.string().nullable() })
    .nullable()
    .optional(),
});

export const derivedFactsSchema: z.ZodType<DerivedFacts> = z.object({
  version: z.literal(2),
  fields: z.record(z.string(), fieldFactsSchema),
});
