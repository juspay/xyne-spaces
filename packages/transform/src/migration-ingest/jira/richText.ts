import { z } from 'zod';
import { defineIngestParser } from '@xyne/spec';
import { adfMentionKey, adfToHtml } from './adf.js';

/**
 * A Jira description or comment's HTML, from its ADF and the backend's mention resolution: the
 * same rendering `jiraRichTextTemplate` (compose) used to do, now run where `ingest` already
 * opens the ADF (and, for a re-import, the stored HTML it compares against) as workspace-DEK
 * ciphertext — so a re-import can tell whether the rendered value changed without the backend
 * ever reading either side.
 */

const contextSchema = z.object({
  /** Each mention the record's facts listed, by `adfMentionKey`, resolved to a Xyne user. */
  mentions: z.record(z.string(), z.object({ userId: z.string().min(1), username: z.string().min(1) })),
  /** Stored when there is no text. */
  fallbackHtml: z.string(),
});

export type JiraRichTextContext = z.input<typeof contextSchema>;

/** `input`: the ADF (`null` for none) and, for a re-import, the HTML already stored. Both may be ciphertext: `ingest` opens them. */
export type JiraRichTextInput = { adf: string | null; current?: string | null };

export const jiraRichTextParser = defineIngestParser({
  name: 'jiraRichText',
  context: contextSchema,
  parse: (rawInput, context) => {
    const input = (rawInput ?? {}) as JiraRichTextInput;
    const html = (input.adf ? adfToHtml(JSON.parse(input.adf), { resolveUserMention: mention => context.mentions[adfMentionKey(mention)] ?? null }).trim() : '') || context.fallbackHtml;
    if (input.current !== undefined && input.current !== null && input.current === html) {
      return { items: [{ facts: { changed: false }, values: {} }] };
    }
    return { items: [{ facts: { changed: true }, values: { content: html }, columns: { content: 'messages.content' } }] };
  },
});
