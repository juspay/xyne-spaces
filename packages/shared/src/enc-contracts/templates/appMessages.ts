/**
 * Compose templates for app and bot message content (app shortcuts, ticket suggestions, Pulse
 * items and merchants, app actions, bot mentions, stored message content). Each one:
 * `export const fooTemplate = defineComposeTemplate({ name: 'foo', inputs: z.object({ … }), build })`
 * and an entry `foo: fooTemplate` below; compose.ts registers them all (COMPOSE_TEMPLATES).
 */
import { z } from 'zod';
import { defineComposeTemplate } from '../composeDefine.js';
import { unreadableString } from '../unreadable-string.js';
import { extractFlowJSONFromHtml, resolveMentionsFromHtml } from '../../utils/appCommandMessage.js';
import {
  markAppActionActioned,
  markPulseItemAsSent,
  replaceTicketSuggestionWithCreated,
  updatePulseMerchant,
} from '../../utils/messageFrontmatter.js';
import { applyCustomEmojis, type CustomEmojiRef } from '../../utils/customEmoji.js';

/** An unreadable input as `build` gets it: the plain string. */
const text = (value: unknown) => value as string;

/**
 * A message shortcut's `context.flowJSON` for the app: the message's FlowJSON as JSON text, or ''
 * when the message is not a flow message (or its FlowJSON does not parse).
 */
export const appShortcutFlowJsonTemplate = defineComposeTemplate({
  name: 'appShortcutFlowJson',
  inputs: z.object({ content: unreadableString() }),
  build: inputs => {
    const flowJSON = extractFlowJSONFromHtml(text(inputs.content));
    return flowJSON ? JSON.stringify(flowJSON) : '';
  },
});

/** A message shortcut's `values.text` for the app: the message text with mentions as `<userid:…>` / `<groupid:…>`. */
export const appShortcutTextTemplate = defineComposeTemplate({
  name: 'appShortcutText',
  inputs: z.object({ content: unreadableString() }),
  build: inputs => resolveMentionsFromHtml(text(inputs.content)),
});

/** A bot message's content with a ticket suggestion moved to `created` in its frontmatter. */
export const ticketSuggestionCreatedTemplate = defineComposeTemplate({
  name: 'ticketSuggestionCreated',
  inputs: z.object({
    content: unreadableString(),
    suggestionId: z.string(),
    ticket: z.object({
      ticketId: z.string(),
      xyneId: z.string(),
      title: z.string(),
      conversationId: z.string(),
      createdBy: z.string(),
      createdAt: z.string(),
    }),
  }),
  build: inputs => replaceTicketSuggestionWithCreated(text(inputs.content), inputs.suggestionId, inputs.ticket),
});

/** A Pulse actionables message's content with item `itemId` moved to `pulseSent`. */
export const pulseItemSentTemplate = defineComposeTemplate({
  name: 'pulseItemSent',
  inputs: z.object({ content: unreadableString(), itemId: z.string(), sentAt: z.string() }),
  build: inputs => markPulseItemAsSent(text(inputs.content), inputs.itemId, inputs.sentAt),
});

/** A Pulse actionables message's content with merchant `localMerchantId` updated. */
export const pulseMerchantTemplate = defineComposeTemplate({
  name: 'pulseMerchant',
  inputs: z.object({
    content: unreadableString(),
    localMerchantId: z.string(),
    update: z.object({
      name: z.string(),
      orgId: z.string(),
      merchantId: z.string().nullable(),
      productId: z.string().nullable(),
    }),
  }),
  build: inputs => updatePulseMerchant(text(inputs.content), inputs.localMerchantId, inputs.update),
});

/** A bot message's content with its app actions moved to `actioned` after action `actionId` was clicked. */
export const appActionActionedTemplate = defineComposeTemplate({
  name: 'appActionActioned',
  inputs: z.object({ content: unreadableString(), actionId: z.string(), actionedAt: z.string() }),
  build: inputs => markAppActionActioned(text(inputs.content), inputs.actionId, inputs.actionedAt),
});

/**
 * A channel message that @mentions a bot, without the bot's own mention span: the question the
 * bot is asked (the caller then turns the HTML into text with joinText's `stripHtml`).
 */
export const botMentionQuestionHtmlTemplate = defineComposeTemplate({
  name: 'botMentionQuestionHtml',
  inputs: z.object({ content: unreadableString(), botUserId: z.string() }),
  build: inputs =>
    text(inputs.content).replace(new RegExp(`<span[^>]*data-user-id="${inputs.botUserId}"[^>]*>@[^<]*</span>`, 'g'), ''),
});

/**
 * A sealed message's content as conversationService stores it (delayed, draft and scheduled
 * messages delivered by the server): trimmed, then custom emoji shortcodes as inline images
 * (`emojis`, looked up by the backend for the `emojiShortcodes` facts); a flow card only trimmed.
 */
export const storedMessageContentTemplate = defineComposeTemplate({
  name: 'storedMessageContent',
  inputs: z.object({ content: unreadableString(), emojis: z.array(z.object({ name: z.string(), id: z.string() })) }),
  build: inputs => {
    const trimmed = text(inputs.content).trim();
    return trimmed.includes('data-flow-json') ? trimmed : applyCustomEmojis(trimmed, inputs.emojis as CustomEmojiRef[]);
  },
});

/**
 * An external bot's streamed (SSE) reply as the message it posts, read as the bot runtime's
 * default SSE parser reads it: blank-line separated messages; each `data:` that is JSON adds its
 * `content` string, any other `data:` (except `[DONE]`) adds itself.
 */
export const botStreamTextTemplate = defineComposeTemplate({
  name: 'botStreamText',
  inputs: z.object({ reply: unreadableString() }),
  build: ({ reply }) => {
    let full = '';
    const flush = (lines: string[]) => {
      let data: string | undefined;
      for (const line of lines) {
        if (line.startsWith('data:')) data = line.slice(5).trim();
      }
      if (data === undefined || data === '' || data === '[DONE]') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        full += data;
        return;
      }
      if (parsed && typeof parsed === 'object' && typeof (parsed as { content?: unknown }).content === 'string') {
        full += (parsed as { content: string }).content;
      }
    };
    let message: string[] = [];
    for (const raw of (reply as unknown as string).split('\n')) {
      const line = raw.trim();
      if (!line) {
        if (message.length > 0) flush(message);
        message = [];
        continue;
      }
      if (line.startsWith('event:') || line.startsWith('data:')) message.push(line);
    }
    if (message.length > 0) flush(message);
    return full;
  },
});

export const APP_MESSAGE_TEMPLATES = {
  storedMessageContent: storedMessageContentTemplate,
  appShortcutFlowJson: appShortcutFlowJsonTemplate,
  appShortcutText: appShortcutTextTemplate,
  ticketSuggestionCreated: ticketSuggestionCreatedTemplate,
  pulseItemSent: pulseItemSentTemplate,
  pulseMerchant: pulseMerchantTemplate,
  appActionActioned: appActionActionedTemplate,
  botMentionQuestionHtml: botMentionQuestionHtmlTemplate,
  botStreamText: botStreamTextTemplate,
} as const;
