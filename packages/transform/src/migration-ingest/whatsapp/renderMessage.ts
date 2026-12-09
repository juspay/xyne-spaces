import { z } from 'zod';
import { defineIngestParser } from '@xyne/spec';
import { applyCustomEmojis, type CustomEmojiRef } from '../../utils/customEmoji.js';
import { keepMentionsWithin } from '../../utils/mentionParser.js';
import { importedWhatsAppText, renderWhatsAppMessageHtml, whatsappMentionLookup } from './content.js';

/**
 * An imported WhatsApp message's content (HTML), from what the `whatsappChat` parser read: the
 * same rendering `whatsappImportedMessageTemplate` (compose) used to do, now run where `ingest`
 * already opens the body, media reference and shared-contact text as workspace-DEK ciphertext.
 */

const contextSchema = z.object({
  omitted: z.boolean(),
  hasAttachment: z.boolean(),
  /** The import's name→user mapping, as the parser read the names mentioned. */
  mentionNames: z.array(z.string()),
  /** Resolved by name key (`whatsappNameKey`). */
  users: z.record(z.string(), z.object({ userId: z.string().min(1), displayName: z.string() })),
  emojis: z.array(z.object({ name: z.string(), id: z.string() })),
  /** A guest sender: only mentions of these users are kept. `null` elsewhere. */
  guestAllowedUserIds: z.array(z.string()).nullable(),
});

export type WhatsAppRenderMessageContext = z.input<typeof contextSchema>;

/** `input`: the chat text, its media reference (`null` for none), and shared contacts' text. All may be ciphertext. */
export type WhatsAppRenderMessageInput = { body: string; mediaRef: string | null; contacts: string[] };

export const whatsappRenderMessageParser = defineIngestParser({
  name: 'whatsappImportedMessage',
  context: contextSchema,
  parse: (rawInput, context) => {
    const input = (rawInput ?? {}) as WhatsAppRenderMessageInput;
    let text = importedWhatsAppText(input.body, input.mediaRef ?? null, context.hasAttachment, context.omitted);
    const contacts = input.contacts.filter(Boolean).join('\n\n');
    if (contacts) text = text ? `${text}\n\n${contacts}` : contacts;
    const html = renderWhatsAppMessageHtml(text, whatsappMentionLookup(context.mentionNames), context.users);
    const trimmed = html.trim();
    const stored = trimmed.includes('data-flow-json') ? trimmed : applyCustomEmojis(trimmed, context.emojis as readonly CustomEmojiRef[]);
    const kept = context.guestAllowedUserIds ? keepMentionsWithin(stored, new Set(context.guestAllowedUserIds)) : stored;
    return { items: [{ facts: {}, values: { content: kept }, columns: { content: 'messages.content' } }] };
  },
});
