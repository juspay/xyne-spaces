import { z } from 'zod';
import { defineIngestParser, type IngestFact, type IngestRecord } from '@xyne/spec';
import { adfMediaRefs, adfMentions, adfToText } from './adf.js';
import { jiraUserView } from './fields.js';

/** Value names of a `jiraComments` record. */
export const jiraCommentValue = {
  bodyAdf: 'bodyAdf',
} as const;

const FACT_TEXT_MAX = 512;
const short = (value: unknown): string | null => (typeof value === 'string' && [...value].length <= FACT_TEXT_MAX ? value : null);

/** How the importer compares names and text loosely: ASCII letters and digits only, lower case. */
export const comparableText = (value?: string | null): string =>
  (value || '')
    .normalize('NFKD')
    .replace(/[^\x00-\x7F]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const opened = (value: unknown): any => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

/**
 * One page of an issue's comments (`GET /rest/api/3/issue/{key}/comment`), as
 * `{ answer, attachmentFilenames? }`: `attachmentFilenames` are the issue's attachment names by id
 * (the backend holds them as stored), so each comment can say which of them its text names
 * (`facts.namesAttachmentIds`) for the importer to match comment attachments.
 *
 * One record per comment, in order: `facts` `{ id, created, updated, author, mentions, mediaRefs,
 * namesAttachmentIds }`, `values.bodyAdf` the body as ADF JSON, rendered once its mentions are
 * resolved.
 */
export const jiraCommentsParser = defineIngestParser({
  name: 'jiraComments',
  context: z.object({}).default({}),
  parse: input => {
    const { answer, attachmentFilenames } = (input ?? {}) as { answer?: any; attachmentFilenames?: Record<string, unknown> };
    const comments: any[] = Array.isArray(answer?.comments) ? answer.comments : [];
    const filenameBases = Object.entries(attachmentFilenames ?? {})
      .map(([id, name]) => [id, comparableText(typeof name === 'string' ? name.replace(/\.[^.]+$/, '') : '')] as const)
      .filter(([, base]) => base.length > 0);

    const items: IngestRecord[] = [];
    for (const comment of comments) {
      if (!comment || typeof comment.id !== 'string') continue;
      const body = opened(comment.body) ?? null;
      const text = comparableText(adfToText(body));
      items.push({
        facts: {
          id: comment.id,
          created: short(comment.created),
          updated: short(comment.updated),
          author: jiraUserView(comment.author),
          mentions: adfMentions(body).map(m => ({ id: m.id ?? null, text: short(m.text) ?? null, displayName: short(m.displayName) ?? null })),
          mediaRefs: adfMediaRefs(body) as unknown as IngestFact[],
          namesAttachmentIds: text ? filenameBases.filter(([, base]) => text.includes(base)).map(([id]) => id) : [],
        },
        values: body ? { [jiraCommentValue.bodyAdf]: JSON.stringify(body) } : {},
      });
    }
    return { items };
  },
});
