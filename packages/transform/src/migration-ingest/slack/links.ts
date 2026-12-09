import { z } from 'zod';
import { defineIngestParser, type IngestRecord } from '@xyne/spec';

/** Value names of a `slackLinks` record. */
export const slackLinkValue = {
  url: 'url',
  title: 'title',
} as const;

const FACT_TEXT_MAX = 512;
const short = (value: unknown): string | null => (typeof value === 'string' && [...value].length <= FACT_TEXT_MAX ? value : null);

const CANVAS_FILETYPES = new Set(['quip', 'canvas']);

/** A file in a channel's Files & links tab is a canvas (vs an external link or an upload). */
export const isSlackCanvasFile = (file: { filetype?: unknown; mode?: unknown }): boolean =>
  (typeof file.filetype === 'string' && CANVAS_FILETYPES.has(file.filetype)) || file.mode === 'quip' || file.mode === 'canvas';

/**
 * A channel's links, as `{ bookmarks, files }`: its bookmark bar (`bookmarks.list`, the `link`
 * bookmarks) and the external or shared files in its file list (`files.list`); uploads and
 * canvases are not links. One record per link: `facts` `{ slackUserId, favicon }`, `values`
 * its `url` (`links.url`) and `title` (`links.title`, the URL when it has none).
 */
export const slackLinksParser = defineIngestParser({
  name: 'slackLinks',
  context: z.object({}).default({}),
  parse: input => {
    const { bookmarks, files } = (input ?? {}) as { bookmarks?: unknown; files?: unknown };
    const items: IngestRecord[] = [];
    const push = (url: string, title: string, slackUserId: unknown, favicon: unknown) => {
      items.push({
        facts: { slackUserId: short(slackUserId), favicon: short(favicon) },
        values: { [slackLinkValue.url]: url, [slackLinkValue.title]: title },
        columns: { [slackLinkValue.url]: 'links.url', [slackLinkValue.title]: 'links.title' },
      });
    };
    for (const bookmark of Array.isArray(bookmarks) ? (bookmarks as any[]) : []) {
      if (bookmark?.type === 'link' && typeof bookmark.link === 'string' && bookmark.link) {
        push(bookmark.link, typeof bookmark.title === 'string' && bookmark.title ? bookmark.title : bookmark.link, bookmark.last_updated_by_user_id, bookmark.icon_url || null);
      }
    }
    for (const file of Array.isArray(files) ? (files as any[]) : []) {
      if (!file || isSlackCanvasFile(file) || !(file.is_external || file.external_url)) continue;
      const url = file.external_url || file.url_private;
      if (typeof url !== 'string' || !url) continue;
      push(url, file.title || file.name || url, file.user, null);
    }
    return { items };
  },
});
