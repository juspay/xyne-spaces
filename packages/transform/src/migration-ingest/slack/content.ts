import { SlackBlockKitParser } from '../../utils/slack/blockKitParser.js';
import { applySlackMentions, findSlackMentionIds, mergeSlackMentionIds, type SlackMentionIds, type SlackMentionTargets } from '../../utils/slack/mentions.js';

/**
 * A Slack message as an import renders it: the parts of a `conversations.history` /
 * `conversations.replies` message its HTML is built from. Pure, so the encryption service renders
 * it next to the text (compose template `slackImportedMessage`) and the backend renders it the
 * same way with the migration gateway off.
 */
export type SlackImportedMessageBody = {
  text?: string;
  blocks?: unknown[];
  attachments?: unknown[];
  subtype?: string;
  room?: Record<string, unknown>;
};

/**
 * Every raw file a Slack message carries: `files` plus files nested in `attachments[]`
 * (forwarded or shared messages), each once (by id, else its URL or permalink).
 */
export function collectRawSlackFiles(message: any): any[] {
  const out: any[] = [];
  const seen = new Set<string>();
  const push = (file: any) => {
    if (!file) return;
    const key = file.id || file.url_private || file.permalink;
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    out.push(file);
  };
  if (Array.isArray(message?.files)) message.files.forEach(push);
  if (Array.isArray(message?.attachments)) {
    for (const attachment of message.attachments) {
      if (Array.isArray(attachment?.files)) attachment.files.forEach(push);
    }
  }
  return out;
}

/**
 * The attachments worth rendering for a person's message: forwarded or shared messages, Slack
 * message unfurls, and attachments with their own files or rich content; not plain link
 * unfurls. Forwarded rich content (`message_blocks[].message.blocks`) is lifted into `blocks`.
 */
export function renderableSlackAttachments(attachments: unknown[] | undefined): any[] | undefined {
  const all: any[] = Array.isArray(attachments) ? attachments : [];
  if (!all.length) return undefined;
  const renderable = all
    .filter(att => att?.is_share || att?.is_msg_unfurl || att?.files?.length || att?.message_blocks?.length || att?.blocks?.length)
    .map(att => {
      if (!att.blocks?.length && Array.isArray(att.message_blocks) && att.message_blocks.length) {
        const lifted = att.message_blocks.flatMap((mb: any) => mb?.message?.blocks ?? []).filter(Boolean);
        if (lifted.length) return { ...att, blocks: lifted };
      }
      return att;
    });
  return renderable.length ? renderable : undefined;
}

const isHuddle = (body: SlackImportedMessageBody): boolean =>
  body.subtype === 'huddle_thread' || Boolean((body.room as { call_family?: unknown } | undefined)?.call_family);

/** Every string in `value` mapped by `fn`, the structure kept. */
function mapStrings<T>(value: T, fn: (text: string) => string): T {
  if (typeof value === 'string') return fn(value) as unknown as T;
  if (Array.isArray(value)) return value.map(item => mapStrings(item, fn)) as unknown as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = mapStrings(item, fn);
    return out as T;
  }
  return value;
}

/** The mention ids rich-text elements carry as data (`{ type: 'user', user_id }`), which the parser renders as tags. */
function richTextMentionIds(value: unknown, into: SlackMentionIds): void {
  if (Array.isArray(value)) {
    value.forEach(item => richTextMentionIds(item, into));
    return;
  }
  if (!value || typeof value !== 'object') return;
  const node = value as Record<string, unknown>;
  if (node.type === 'user' && typeof node.user_id === 'string') into.users.push(node.user_id);
  if (node.type === 'usergroup' && typeof node.usergroup_id === 'string') into.groups.push(node.usergroup_id);
  if (node.type === 'channel' && typeof node.channel_id === 'string') into.channels.push({ id: node.channel_id });
  for (const item of Object.values(node)) richTextMentionIds(item, into);
}

/** What a message's rendering reads, by whether it is a bot's (blocks first) or a person's. */
function renderedParts(body: SlackImportedMessageBody, isBotContext: boolean) {
  if (!isBotContext) {
    return { text: body.text || '', blocks: undefined, attachments: renderableSlackAttachments(body.attachments) };
  }
  const blocks = body.blocks?.length ? body.blocks : undefined;
  return {
    text: !blocks && body.text ? body.text : undefined,
    blocks,
    attachments: body.attachments?.length ? body.attachments : undefined,
  };
}

/** The Slack ids a message's rendering mentions: what the backend resolves before it is rendered. */
export function slackImportedMessageMentionIds(body: SlackImportedMessageBody, isBotContext: boolean): SlackMentionIds {
  const parts = renderedParts(body, isBotContext);
  const found: SlackMentionIds[] = [];
  if (parts.text) found.push(findSlackMentionIds(parts.text));
  mapStrings([parts.blocks, parts.attachments], text => {
    found.push(findSlackMentionIds(text));
    return text;
  });
  const rich: SlackMentionIds = { users: [], groups: [], channels: [] };
  richTextMentionIds([parts.blocks, parts.attachments], rich);
  found.push(rich);
  return mergeSlackMentionIds(found);
}

/** The Slack user ids of a huddle's participants, whose names its summary shows. */
export function slackHuddleParticipantIds(body: SlackImportedMessageBody): string[] {
  if (!isHuddle(body) || !body.room) return [];
  const room = body.room as { participant_history?: unknown; participants?: unknown };
  const ids = Array.isArray(room.participant_history) && room.participant_history.length ? room.participant_history : room.participants;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

// Tags the parser emits for rich-text user, user-group and broadcast elements.
const RAW_MENTION_TAG = /<@[UW][A-Z0-9]+>|<!subteam\^[A-Z0-9]+>|<!(?:here|channel|everyone)>/g;

/**
 * A message's HTML, as the Slack import's `extractMessageContent` built it: a person's message is
 * its text with forwarded or shared attachments (a huddle's summary from its room); a bot's is
 * its blocks (else its text) with every attachment. Mentions resolve through `targets`, and a
 * huddle's participants show by `huddleNames`.
 */
export function renderSlackImportedMessage(
  body: SlackImportedMessageBody,
  isBotContext: boolean,
  targets: SlackMentionTargets,
  huddleNames: readonly string[] = [],
  parser: SlackBlockKitParser = new SlackBlockKitParser(),
): string {
  const parts = renderedParts(body, isBotContext);
  const resolve = (text: string) => applySlackMentions(text, targets, false);
  const huddle = !isBotContext && isHuddle(body);
  const room = huddle && body.room ? (huddleNames.length ? { ...body.room, participant_names: [...huddleNames] } : body.room) : undefined;
  const html = parser.parse({
    text: parts.text !== undefined ? resolve(parts.text) : undefined,
    blocks: parts.blocks ? (mapStrings(parts.blocks, resolve) as never) : undefined,
    attachments: parts.attachments ? (mapStrings(parts.attachments, resolve) as never) : undefined,
    ...(huddle ? { subtype: body.subtype, room: room as never } : {}),
  });
  // Rich-text mentions are data, rendered as raw tags: each distinct tag resolves on its own, so
  // mentions already converted above are not wrapped again.
  const tags = [...new Set(html.match(RAW_MENTION_TAG) ?? [])];
  return tags.reduce((out, tag) => out.split(tag).join(resolve(tag)), html);
}
