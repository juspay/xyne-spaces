import { z } from 'zod';
import { defineIngestParser } from '@xyne/spec';
import { whatsappContactsText } from './content.js';

/** The value name of a `whatsappContacts` record: the contacts as a message shows them. */
export const whatsappContactsValue = { text: 'text' } as const;

/**
 * A shared contact file (`.vcf`, the file's text): one record with its contacts as the text the
 * importing message shows (`text`, encrypted), or none when it holds no contact.
 */
export const whatsappContactsParser = defineIngestParser({
  name: 'whatsappContacts',
  context: z.object({}).default({}),
  parse: input => {
    if (typeof input !== 'string') throw new Error('whatsappContacts takes the file text');
    const text = whatsappContactsText(input);
    return { items: text ? [{ facts: {}, values: { [whatsappContactsValue.text]: text } }] : [] };
  },
});
