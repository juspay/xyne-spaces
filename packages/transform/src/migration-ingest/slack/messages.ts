import { z } from 'zod';
import { defineIngestParser, type IngestFact, type IngestRecord } from '@xyne/spec';
import { NO_SLACK_MENTION_TARGETS } from '../../utils/slack/mentions.js';
import { collectShortcodeNames } from '../../utils/customEmoji.js';
import {
  collectRawSlackFiles,
  renderSlackImportedMessage,
  slackHuddleParticipantIds,
  slackImportedMessageMentionIds,
  type SlackImportedMessageBody,
} from './content.js';

/** Value names of a `slackMessages` record. */
export const slackMessageValue = {
  /** The message's body (`SlackImportedMessageBody` as JSON), rendered by `slackImportedMessage`. */
  body: 'body',
  /** The name of the message's file at `index` in `facts.files`. */
  fileName: (index: number) => `file.${index}.name`,
} as const;

const FACT_TEXT_MAX = 512;
const short = (value: unknown): string | null => (typeof value === 'string' && [...value].length <= FACT_TEXT_MAX ? value : null);

/** A field the egress proxy sealed `as: "json"` opens to its JSON text; read directly, it is the value. */
const opened = (value: unknown): any => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

/** A Slack-hosted file the importer can download; external, tombstoned or deleted ones are metadata only. */
const isDownloadable = (file: any): boolean =>
  Boolean(file?.id) &&
  typeof file?.url_private === 'string' &&
  !file.is_external &&
  !file.external_type &&
  file.mode !== 'external' &&
  file.mode !== 'tombstone' &&
  !file.file_deleted;

const contextSchema = z.object({
  /** A reply page's thread parent (`conversations.replies` answers it first): left out. */
  skipTs: z.string().optional(),
  /** The workspace's custom emoji names: which of them a message uses is a fact (`emojiNames`). */
  customEmojiNames: z.array(z.string()).default([]),
});

export type SlackMessagesContext = z.input<typeof contextSchema>;

/**
 * A page of Slack messages (`conversations.history`, `conversations.replies`), as
 * `{ messages }`: one record per message, in order.
 *
 * `facts`: who sent it and how (`user`, `bot_id`, `subtype`, the bot's names), when and where
 * (`ts`, `thread_ts`, `reply_count`, `latest_reply`), the Slack ids its rendering mentions
 * (`mentions`), its huddle's participants, the custom emojis it uses, and its files without
 * their names (`files`, with whether each can be downloaded). `values`: its body (JSON, rendered
 * by `slackImportedMessage` once its mentions are resolved) and each file's name
 * (`message_attachments.originalFilename`).
 */
export const slackMessagesParser = defineIngestParser({
  name: 'slackMessages',
  context: contextSchema,
  parse: (input, context) => {
    const messages: any[] = Array.isArray((input as { messages?: unknown } | null)?.messages) ? (input as { messages: any[] }).messages : [];
    const customEmojiNames = new Set(context.customEmojiNames);
    const items: IngestRecord[] = [];
    for (const raw of messages) {
      if (!raw || typeof raw.ts !== 'string' || raw.ts === context.skipTs) continue;
      const body: SlackImportedMessageBody = {
        ...(typeof raw.text === 'string' ? { text: raw.text } : {}),
        ...(raw.blocks !== undefined ? { blocks: opened(raw.blocks) } : {}),
        ...(raw.attachments !== undefined ? { attachments: opened(raw.attachments) } : {}),
        ...(typeof raw.subtype === 'string' ? { subtype: raw.subtype } : {}),
        ...(raw.room && typeof raw.room === 'object' ? { room: raw.room } : {}),
      };
      const isBotContext = Boolean(raw.bot_id);
      const values: Record<string, string> = { [slackMessageValue.body]: JSON.stringify(body) };
      const columns: Record<string, string> = {};

      const files: IngestFact[] = collectRawSlackFiles({ files: raw.files, attachments: body.attachments }).map((file, index) => {
        if (typeof file?.name === 'string') {
          values[slackMessageValue.fileName(index)] = file.name;
          columns[slackMessageValue.fileName(index)] = 'message_attachments.originalFilename';
        }
        return {
          id: short(file?.id),
          mimetype: short(file?.mimetype),
          size: typeof file?.size === 'number' ? file.size : null,
          url_private: short(file?.url_private),
          url_private_download: short(file?.url_private_download),
          hasName: typeof file?.name === 'string' && file.name.length > 0,
          downloadable: isDownloadable(file),
        };
      });

      const emojiNames = customEmojiNames.size
        ? collectShortcodeNames(renderSlackImportedMessage(body, isBotContext, NO_SLACK_MENTION_TARGETS)).filter(name => customEmojiNames.has(name))
        : [];

      items.push({
        facts: {
          ts: raw.ts,
          thread_ts: short(raw.thread_ts),
          user: short(raw.user),
          bot_id: short(raw.bot_id),
          subtype: short(raw.subtype),
          username: short(raw.username),
          app_name: short(raw.app_name),
          botProfileName: short(raw.bot_profile?.name),
          reply_count: typeof raw.reply_count === 'number' ? raw.reply_count : 0,
          latest_reply: short(raw.latest_reply),
          mentions: slackImportedMessageMentionIds(body, isBotContext) as unknown as IngestFact,
          huddleParticipants: slackHuddleParticipantIds(body),
          emojiNames,
          files,
        },
        values,
        columns,
      });
    }
    return { items };
  },
});
