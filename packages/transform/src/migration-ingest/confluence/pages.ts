import { z } from 'zod';
import { defineIngestParser, type IngestFact, type IngestRecord } from '@xyne/spec';
import { hasMeaningfulConfluenceContent, shouldPreferRenderedConfluenceView } from './contentTransformer.js';

/** Value names of a `confluencePages` record. */
export const confluencePageValue = {
  title: 'title',
  ancestorTitle: (ancestorId: string) => `ancestor.${ancestorId}.title`,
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

/** A Confluence user as the importer resolves people: who, never anything they wrote. */
export function confluenceUserView(user: unknown): IngestFact {
  if (!user || typeof user !== 'object') return null;
  const u = user as Record<string, unknown>;
  const view: Record<string, IngestFact> = {};
  for (const key of ['accountId', 'accountType', 'email', 'emailAddress', 'displayName', 'publicName', 'username', 'userKey'] as const) {
    const value = short(u[key]);
    if (value !== null) view[key] = value;
  }
  return view;
}

/** The body an import turns into a canvas: the rendered view where macros need it, else the storage format. */
export function confluencePageBodyForTransform(body: { storage?: { value?: string }; view?: { value?: string } } | null | undefined): string {
  const storage = body?.storage?.value || '';
  const view = body?.view?.value || '';
  return shouldPreferRenderedConfluenceView(storage) && view ? view : storage || view;
}

/**
 * A page of Confluence pages (`GET /wiki/rest/api/content?expand=body.storage,body.view,
 * ancestors,version,history`): one record per page, in order. The answer's paging (`_links.next`)
 * stays readable in the answer itself.
 *
 * `facts`: `{ id, type, status, version, history, ancestors: [{ id }], hasMeaningfulContent }`,
 * the people in `history` as `confluenceUserView`. `values`: the title (`canvases.title`) and
 * each ancestor's title (the folders a page sits in). The body never leaves: only whether it has
 * content worth a canvas.
 */
export const confluencePagesParser = defineIngestParser({
  name: 'confluencePages',
  context: z.object({}).default({}),
  parse: input => {
    const answer = (input ?? {}) as { results?: unknown };
    const pages: any[] = Array.isArray(answer.results) ? answer.results : [];
    const items: IngestRecord[] = [];
    for (const page of pages) {
      if (!page || typeof page.id !== 'string') continue;
      const values: Record<string, string> = {};
      const columns: Record<string, string> = {};
      if (typeof page.title === 'string') {
        values[confluencePageValue.title] = page.title;
        columns[confluencePageValue.title] = 'canvases.title';
      }
      const ancestors: IngestFact[] = [];
      for (const ancestor of Array.isArray(page.ancestors) ? page.ancestors : []) {
        if (!ancestor || typeof ancestor.id !== 'string') continue;
        ancestors.push({ id: ancestor.id });
        if (typeof ancestor.title === 'string') values[confluencePageValue.ancestorTitle(ancestor.id)] = ancestor.title;
      }
      const history = page.history && typeof page.history === 'object' ? page.history : null;
      items.push({
        facts: {
          id: page.id,
          type: short(page.type),
          status: short(page.status),
          version: {
            number: typeof page.version?.number === 'number' ? page.version.number : null,
            when: short(page.version?.when),
          },
          history: history
            ? {
                createdDate: short(history.createdDate),
                createdBy: confluenceUserView(history.createdBy),
                lastUpdated: { when: short(history.lastUpdated?.when), by: confluenceUserView(history.lastUpdated?.by) },
              }
            : null,
          ancestors,
          hasMeaningfulContent: hasMeaningfulConfluenceContent(confluencePageBodyForTransform(opened(page.body))),
        },
        values,
        columns,
      });
    }
    return { items };
  },
});
