import { z } from 'zod';
import { defineIngestParser } from '@xyne/spec';
import { applyCustomEmojis, type CustomEmojiRef } from '../../utils/customEmoji.js';
import { keepMentionsWithin } from '../../utils/mentionParser.js';
import { renderSlackImportedMessage, type SlackImportedMessageBody } from './content.js';

/**
 * An imported Slack message's content (HTML), from the message `ingest`'s `slackMessages` parser
 * read: the same rendering `slackImportedMessageTemplate` (compose) used to do, now run where
 * `ingest` already opens the body (and file names) as workspace-DEK ciphertext.
 */

const userMentionSchema = z.union([
  z.object({ id: z.string(), name: z.string(), email: z.string().optional(), picture: z.string().optional() }),
  z.object({ unknownName: z.string() }),
]);
const groupMentionSchema = z.union([
  z.object({ id: z.string(), name: z.string(), alias: z.string().optional(), description: z.string().optional() }),
  z.object({ unknownName: z.string() }),
]);
const channelMentionSchema = z.union([
  z.object({ id: z.string(), name: z.string(), isPrivate: z.boolean() }),
  z.object({ unknownName: z.string() }),
]);

const contextSchema = z.object({
  isBotContext: z.boolean(),
  mentions: z.object({
    users: z.record(z.string(), userMentionSchema),
    groups: z.record(z.string(), groupMentionSchema),
    channels: z.record(z.string(), channelMentionSchema),
  }),
  huddleNames: z.array(z.string()),
  emojis: z.array(z.object({ name: z.string(), id: z.string() })),
  /** A guest sender: only mentions of these users are kept. `null` elsewhere. */
  guestAllowedUserIds: z.array(z.string()).nullable(),
});

export type SlackRenderMessageContext = z.input<typeof contextSchema>;

/** `input`: the message body (JSON, as `slackMessages` stored it) and, when no file was imported, its file names. Both may be ciphertext. */
export type SlackRenderMessageInput = { body: string; fileNames: string[] };

export const slackRenderMessageParser = defineIngestParser({
  name: 'slackImportedMessage',
  context: contextSchema,
  parse: (rawInput, context) => {
    const input = (rawInput ?? {}) as SlackRenderMessageInput;
    const body = JSON.parse(input.body) as SlackImportedMessageBody;
    let content = renderSlackImportedMessage(body, context.isBotContext, context.mentions, context.huddleNames);
    if (!content.trim() && input.fileNames.length > 0) content = input.fileNames.map(name => `📎 ${name}`).join(' ');
    const trimmed = content.trim();
    const stored = trimmed.includes('data-flow-json') ? trimmed : applyCustomEmojis(trimmed, context.emojis as readonly CustomEmojiRef[]);
    const kept = context.guestAllowedUserIds ? keepMentionsWithin(stored, new Set(context.guestAllowedUserIds)) : stored;
    return { items: [{ facts: {}, values: { content: kept }, columns: { content: 'messages.content' } }] };
  },
});
