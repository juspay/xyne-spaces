import { z } from 'zod';
import { defineIngestParser, type IngestRecord } from '@xyne/spec';
import { textHash } from '../../extract.js';
import { whatsappMediaLookupText } from './content.js';

/** The value name of every `whatsappNames` record: the name itself. */
export const whatsappNameValue = { name: 'name' } as const;

/**
 * The names an uploaded WhatsApp export carries, as the dashboard sends them (one JSON text,
 * encrypted): the archive's, the chat's (derived from the export) and its files', in upload order.
 */
export const whatsappExportNamesSchema = z.object({
  archiveName: z.string().nullish(),
  chatName: z.string().nullish(),
  files: z.array(z.string()).default([]),
});

export type WhatsAppExportNames = z.input<typeof whatsappExportNamesSchema>;

/**
 * A source key from before the import kept the chat's name encrypted: `whatsapp-<channel>-<slug>`.
 * Folds character by character (no quantified regex) since the name is attacker-controlled and
 * unbounded in length — a chat name is whatever the export's uploader typed.
 */
export const slugifyWhatsAppChatName = (value: string): string => {
  let slug = '';
  let needsDash = false;
  for (const ch of value.trim().toLowerCase()) {
    const isAlnum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
    if (isAlnum) {
      if (needsDash && slug) slug += '-';
      slug += ch;
      needsDash = false;
    } else {
      needsDash = true;
    }
  }
  return slug || 'chat';
};

const extensionOf = (name: string): string | null => /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1]?.toLowerCase() ?? null;

/**
 * An export's names (`{ names }`: `WhatsAppExportNames` as JSON text, or the object), one record
 * each, all values encrypted but file names, which come back as
 * `message_attachments.originalFilename` stores them:
 * - `{ kind: 'archive' }`, value `name`;
 * - `{ kind: 'chat', slugKey }`, value `name`: `slugKey` is the keyed hash of the slug earlier
 *   imports named their source by, to find it again;
 * - `{ kind: 'file', index, keys, extension }`, value `name`: `keys` are the keyed hashes a
 *   message's file reference is matched by (the name, and without its extension).
 */
export const whatsappNamesParser = defineIngestParser({
  name: 'whatsappNames',
  context: z.object({}).default({}),
  parse: input => {
    const raw = (input as { names?: unknown } | null)?.names;
    const names = whatsappExportNamesSchema.parse(typeof raw === 'string' ? JSON.parse(raw) : raw);
    const items: IngestRecord[] = [];
    if (names.archiveName) items.push({ facts: { kind: 'archive' }, values: { [whatsappNameValue.name]: names.archiveName } });
    if (names.chatName) {
      items.push({ facts: { kind: 'chat', slugKey: textHash(slugifyWhatsAppChatName(names.chatName)) }, values: { [whatsappNameValue.name]: names.chatName } });
    }
    names.files.forEach((name, index) => {
      const lookup = whatsappMediaLookupText(name);
      const dot = lookup.lastIndexOf('.');
      const keys = [...new Set([lookup, dot > 0 ? lookup.slice(0, dot) : ''].filter(Boolean))].map(textHash);
      const extension = extensionOf(name);
      items.push({
        facts: { kind: 'file', index, keys, extension },
        values: { [whatsappNameValue.name]: name },
        columns: { [whatsappNameValue.name]: 'message_attachments.originalFilename' },
      });
    });
    return { items };
  },
});
