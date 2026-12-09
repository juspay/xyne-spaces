import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../core/unreadable-string.js';

// ─── The second brain (/brain): session login. ────────────────────────────────────────────
// Spaces channels' compiled wiki (brain_page), its raw sources (brain_source) and folders
// (brain_folder), in Vespa through vespa-gateway, which hashes their text and keeps its encrypted
// twins. A caller sees every brain document whose channel they may read (filtered on the channel's
// permissions in Vespa). Read only: the documents are fed straight through the
// gateway's document API, not through these routes. The SDK reaches them as direct routes
// (/api/sdk/v3/brain/...), for the MCP.
//
// Reads answer the documents' text as the gateway's ciphertext (marked `unreadableString()`), which
// the answer step re-encrypts for the caller's transit key; a marked field holding readable text is
// refused, so a misconfigured gateway fails closed. Ids, enums, dates and scores are plain.

/** A key in a request: a page slug, a source id (s_…) or a folder id (f_…). */
const id = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'letters, digits, ".", "_" and "-" only');
const text = (max: number) => z.string().max(max);
const sealed = unreadableString();

const pageHit = z.object({
  slug: sealed,
  title: sealed,
  aliases: z.array(sealed).optional(),
  pageType: z.string().optional(),
  kind: z.string().optional(),
  date: z.number().optional(),
  state: z.string().optional(),
  oneLiner: sealed.optional(),
  status: z.string().optional(),
  updatedAt: z.number().optional(),
  folderIds: z.array(z.string()).optional(),
  score: z.number(),
});

const sourceHit = z.object({
  sourceId: z.string(),
  title: sealed.optional(),
  synopsis: sealed.optional(),
  origin: sealed.optional(),
  ingestedAt: z.number().optional(),
  folderIds: z.array(z.string()).optional(),
  /** The source's best chunks for the query, best first. */
  passages: z.array(z.object({ text: sealed, span: z.string().optional() })),
  score: z.number(),
});

const page = z.object({
  slug: sealed,
  title: sealed,
  aliases: z.array(sealed).optional(),
  pageType: z.string().optional(),
  kind: z.string().optional(),
  identifiers: z.array(sealed).optional(),
  affects: z.array(sealed).optional(),
  participants: z.array(sealed).optional(),
  causedBy: z.array(sealed).optional(),
  supersedes: z.array(sealed).optional(),
  partOf: sealed.optional(),
  state: z.string().optional(),
  date: z.number().optional(),
  folderIds: z.array(z.string()).optional(),
  oneLiner: sealed.optional(),
  body: sealed,
  /** The reference links (number -> target slug) as one JSON object, encrypted whole. */
  links: sealed.optional(),
  sources: z.array(z.object({ sourceId: z.string(), span: z.string().optional() })).optional(),
  status: z.string().optional(),
  updatedAt: z.number().optional(),
});

/** A page that links to the one read: enough to choose which to open next. */
const linkingPage = z.object({
  slug: sealed,
  title: sealed.optional(),
  pageType: z.string().optional(),
  kind: z.string().optional(),
  date: z.number().optional(),
});

/** Lines of a raw source: chunks of its text, each covering lines `L<a>-<b>` (a long run may be several chunks with one span, in order). */
const sourceLines = z.object({
  source: z.object({
    sourceId: z.string(),
    title: sealed.optional(),
    origin: sealed.optional(),
    /** link to the source in Spaces (a thread's URL) */
    url: sealed.optional(),
    ingestedAt: z.number().optional(),
  }),
  chunks: z.array(z.object({ text: sealed, span: z.string() })),
  /** the lines asked for, after clamping: at most 400, within the source */
  from: z.number().int(),
  to: z.number().int(),
  /** the source's last line */
  total: z.number().int(),
});

const folder = z.object({
  /** What search's `folderId` takes: the folder and its subfolders. */
  folderId: z.string(),
  name: sealed,
  path: sealed.optional(),
  kind: z.string().optional(),
  parentId: z.string().optional(),
  ancestorIds: z.array(z.string()).optional(),
  createdAt: z.number().optional(),
});

/** `/brain`. Key order is the mount order. */
export const brain = route('/brain', {
  /** Hybrid search over the pages and sources the caller may read (gte vectors and hashed words). */
  search: {
    method: 'POST',
    path: '/search',
    body: z.object({
      query: text(2_000).min(1),
      /** a folderId from `folders`: limits the search to it and its subfolders */
      folderId: id.optional(),
      /** pages per answer (default 6); sources are the best 3, on the first page only */
      limit: z.number().int().min(1).max(20).optional(),
      /** pages to skip: the previous answer's `nextOffset` */
      offset: z.number().int().min(0).max(200).optional(),
      include: z.array(z.enum(['pages', 'sources'])).max(2).optional(),
    }),
    response: z.object({
      pages: z.array(pageHit),
      sources: z.array(sourceHit),
      /** the `offset` for the next page, or null when there is none */
      nextOffset: z.number().int().nullable(),
    }),
  },
  /** A page by slug, with the pages that link to it; 404 when the caller can read none by that slug. */
  page: {
    method: 'GET',
    path: '/page',
    query: z.object({ slug: id }),
    response: z.object({ page, linkedFrom: z.array(linkingPage) }),
  },
  /** A raw source (the thread behind a footnote) by id, lines `from`..`to` (default 1..400); 404 when the caller can read none. */
  source: {
    method: 'GET',
    path: '/source',
    query: z.object({
      sourceId: id,
      from: z.coerce.number().int().min(1).optional(),
      to: z.coerce.number().int().min(1).optional(),
    }),
    response: sourceLines,
  },
  /** The folders the caller may read (at most 400). */
  folders: {
    method: 'GET',
    path: '/folders',
    response: z.object({ folders: z.array(folder) }),
  },
  /** How many pages, sources and folders the caller may read. */
  stats: {
    method: 'GET',
    path: '/stats',
    response: z.object({ pages: z.number().int(), sources: z.number().int(), folders: z.number().int() }),
  },
});
