/**
 * The second brain in Vespa, read side: Spaces channels' compiled wiki (brain_page), its raw sources (brain_source)
 * and folders (brain_folder), searched and read for the MCP. The documents are fed straight through vespa-gateway
 * (its document API), not through the backend: it hashes their text fields, writes their encrypted `_enc` twins under
 * the workspace's key and embeds pages and chunks through its brain route. A search over brain_* returns those twins'
 * storage ciphertext; the route re-encrypts it for the caller (answerForCaller), so plaintext never passes through here.
 *
 * Privacy rests on two rules kept in this file:
 *  - the workspace and the reader come from the login, never from the request;
 *  - every query filters on workspaceId and, per document, its channel's permissions for the reader (imported from the
 *    chat_container), and only brain_* is ever queried (one schema per request).
 */

import { vespaClient } from '@/services/vespaSearch';
import { escapeYqlString } from '@/utils/yqlEscape';

export const BRAIN_PAGE = 'brain_page';
export const BRAIN_SOURCE = 'brain_source';
export const BRAIN_FOLDER = 'brain_folder';

/** Which brain a request reads, and for whom: from the route, never from the body. */
export interface BrainScope {
  /** Who is reading: every read is filtered on each document's channel permissions for this user. */
  readonly readerId: string;
  readonly workspaceId: string;
}

// ---- reads ---------------------------------------------------------------------------------------------------

/**
 * Every brain document the reader may see in the workspace: added to every brain query. Not scoped to one channel:
 * today the brain holds one channel's data. Once it holds several, a slug may repeat across channels, and a page read
 * by slug should name its channel too.
 */
export function scopeFilter(scope: BrainScope): string {
  // Fails closed: a read that names no reader is a bug, never an unfiltered query.
  if (!scope.readerId) throw new Error('a brain read needs its reader');
  const reader = escapeYqlString(scope.readerId);
  return (
    `workspaceId contains "${escapeYqlString(scope.workspaceId)}"` +
    // each document's channel access, imported from its chat_container, as chat_message is searched
    ` and (permissions contains "${reader}" or isPrivate contains "false")`
  );
}

interface VespaHit {
  relevance?: number;
  fields?: Record<string, unknown>;
}
interface VespaResult {
  root?: { fields?: { totalCount?: number }; children?: VespaHit[]; errors?: unknown[] };
}

async function query(payload: Record<string, unknown>): Promise<VespaResult> {
  // A brain query carries the user's own words: never logged.
  return vespaClient.search<VespaResult>({ timeout: '10s', ...payload }, { privateQuery: true });
}

export interface BrainSearchInput {
  query: string;
  /** a folder id as returned by listBrainFolders: limits to it and its subfolders */
  folderId?: string;
  limit?: number;
  /** how many hits of each kind to skip: the previous answer's `nextOffset` (at most MAX_SEARCH_OFFSET) */
  offset?: number;
  include?: ('pages' | 'sources')[];
}

/** How deep a search pages: a brain search is for finding, not for walking the whole brain. */
export const MAX_SEARCH_OFFSET = 200;

const PAGE_HIT_FIELDS = ['slug', 'title', 'aliases', 'pageType', 'kind', 'date', 'state', 'oneLiner', 'status', 'updatedAt', 'folderIds'];

function pick(fields: Record<string, unknown> | undefined, names: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const n of names) if (fields && fields[n] !== undefined) out[n] = fields[n];
  return out;
}

/** Read cell labels out of a Vespa tensor summary feature in either JSON rendering (as the second brain does). */
function tensorCells(value: unknown): { label: string; value: number }[] {
  if (!value || typeof value !== 'object') return [];
  const v = value as { cells?: unknown };
  const cells = v.cells ?? value;
  if (Array.isArray(cells)) {
    return cells.map((c: { address?: Record<string, string>; value?: number }) => ({
      label: Object.values(c.address ?? {})[0] ?? '',
      value: Number(c.value ?? 0),
    }));
  }
  if (cells && typeof cells === 'object') {
    return Object.entries(cells as Record<string, number>).map(([label, val]) => ({ label, value: Number(val) }));
  }
  return [];
}

/**
 * The chunks of a source hit to show, as the second brain picks them (its pickChunks): the closest chunk by vector,
 * then chunks by lexical score, best first, then the first chunks until `want`.
 */
export function pickChunks(features: Record<string, unknown>, count: number, want: number): number[] {
  const order: number[] = [];
  const add = (i: number) => {
    if (Number.isInteger(i) && i >= 0 && i < count && !order.includes(i)) order.push(i);
  };
  const featureKey = (name: string) => Object.keys(features).find((k) => k === name || k.startsWith(`${name}`));
  const vecKey = featureKey('chunk_vector');
  const lexKey = featureKey('chunk_lexical');
  for (const c of tensorCells(vecKey ? features[vecKey] : undefined)) if (c.value > 0) add(Number(c.label));
  const lex = tensorCells(lexKey ? features[lexKey] : undefined).sort((x, y) => y.value - x.value);
  for (const c of lex) if (c.value > 0) add(Number(c.label));
  for (let i = 0; order.length < Math.min(want, count) && i < count; i++) add(i);
  return order.slice(0, want);
}

/**
 * Tokens that look like identifiers (ticket keys, error codes, ids with digits) get an exact match on `identifiers`,
 * because BM25 would split "XYNE-17198" into "xyne" and "17198" (as the second brain does).
 */
export function identifierTokens(text: string): string[] {
  const toks = text.match(/[A-Za-z0-9][A-Za-z0-9_.:-]*[A-Za-z0-9]/g) ?? [];
  return [...new Set(toks.filter((t) => /\d/.test(t) && /[A-Za-z]/.test(t) && t.length >= 4).map((t) => t.toLowerCase()))].slice(0, 8);
}

/**
 * The lexical half of a brain search, as the second brain writes it: the query's words over the default fieldset
 * (userInput with Vespa's default query grammar, the second brain's userQuery(); the gateway hashes each word), or an
 * exact identifier for each identifier-like token.
 */
export function textMatch(query: string): string {
  return `userInput(@query)${identifierTokens(query).map((t) => ` or identifiers contains "${escapeYqlString(t)}"`).join('')}`;
}

/** Pages per search by default and at most (the second brain's). */
export const SEARCH_LIMIT_DEFAULT = 6;
export const SEARCH_LIMIT_MAX = 20;
/** Sources per search and chunks shown per source (the second brain's, whatever the page limit). */
export const SEARCH_SOURCES = 3;
export const SEARCH_CHUNKS_PER_SOURCE = 2;

/**
 * Hybrid search over the reader's pages and sources, as the second brain searches (two queries: the schemas are
 * searched one at a time): `limit` pages, and the best SEARCH_SOURCES sources with their best chunks. A later page
 * (`offset`) has pages only.
 */
export async function searchBrain(scope: BrainScope, input: BrainSearchInput): Promise<{
  pages: Record<string, unknown>[];
  sources: Record<string, unknown>[];
  /** the `offset` of the next page of pages, or null when there are no more */
  nextOffset: number | null;
}> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? SEARCH_LIMIT_DEFAULT) || SEARCH_LIMIT_DEFAULT, 1), SEARCH_LIMIT_MAX);
  const offset = Math.min(Math.max(Math.trunc(input.offset ?? 0), 0), MAX_SEARCH_OFFSET);
  // The vector half retrieves targetHits candidates, so a deeper page asks for at least as many as it skips and shows.
  const targetHits = Math.max(50, offset + limit);
  const include = input.include?.length ? input.include : ['pages', 'sources'];
  const inFolder = input.folderId ? ` and folderIds contains "${escapeYqlString(input.folderId)}"` : '';
  const common = {
    query: input.query,
    'ranking.profile': 'hybrid',
    // the gateway embeds the query with the brain's own model (EMBED_ROUTES) and rotates it
    'input.query(q_gte)': 'embed(brain-embedder, @query)',
  };
  const [pages, sources] = await Promise.all([
    include.includes('pages')
      ? query({
          ...common,
          hits: limit,
          offset,
          yql: `select * from ${BRAIN_PAGE} where ${scopeFilter(scope)}${inFolder} and ({targetHits:${targetHits}}nearestNeighbor(embedding, q_gte) or ${textMatch(input.query)})`,
          'presentation.summary': 'lean',
        })
      : Promise.resolve<VespaResult>({}),
    include.includes('sources') && offset === 0
      ? query({
          ...common,
          hits: SEARCH_SOURCES,
          yql: `select * from ${BRAIN_SOURCE} where ${scopeFilter(scope)}${inFolder} and ({targetHits:50}nearestNeighbor(chunk_embeddings, q_gte) or ${textMatch(input.query)})`,
          // keeps the per-chunk scores that pick the best passages (the default summary's encrypted copy drops them)
          'presentation.summary': 'hit',
        })
      : Promise.resolve<VespaResult>({}),
  ]);
  // More pages when this page is full and more matched beyond it.
  const full = (pages.root?.children?.length ?? 0) === limit;
  const beyond = (pages.root?.fields?.totalCount ?? Number.POSITIVE_INFINITY) > offset + limit;
  const next = offset + limit;
  return {
    nextOffset: full && beyond && next <= MAX_SEARCH_OFFSET ? next : null,
    pages: (pages.root?.children ?? []).map((h) => ({ ...pick(h.fields, PAGE_HIT_FIELDS), score: h.relevance ?? 0 })),
    sources: (sources.root?.children ?? []).map((h) => {
      const chunks = (h.fields?.chunks as unknown[] | undefined) ?? [];
      const spans = (h.fields?.chunkSpans as string[] | undefined) ?? [];
      const picked = pickChunks((h.fields?.summaryfeatures ?? {}) as Record<string, unknown>, chunks.length, SEARCH_CHUNKS_PER_SOURCE);
      return {
        ...pick(h.fields, ['sourceId', 'title', 'synopsis', 'origin', 'ingestedAt', 'folderIds']),
        passages: picked.map((i) => ({ text: chunks[i] ?? '', span: spans[i] ?? '' })),
        score: h.relevance ?? 0,
      };
    }),
  };
}

const PAGE_FIELDS = [
  'slug', 'title', 'aliases', 'pageType', 'kind', 'identifiers', 'affects', 'participants', 'causedBy', 'supersedes',
  'partOf', 'state', 'date', 'folderIds', 'oneLiner', 'body', 'links', 'sources', 'status', 'updatedAt',
];

/** The pages that link to a page, as search hits (at most this many, as the second brain). */
const LINKED_FROM_MAX = 100;

/**
 * One of the reader's pages by slug, with the pages that link to it ("linked from": every page whose `links` names
 * this slug; the gateway hashes the slug as it hashed the stored links), or null.
 */
export async function getBrainPage(
  scope: BrainScope,
  slug: string,
): Promise<{ page: Record<string, unknown>; linkedFrom: Record<string, unknown>[] } | null> {
  const s = escapeYqlString(slug);
  const [r, back] = await Promise.all([
    query({ yql: `select * from ${BRAIN_PAGE} where ${scopeFilter(scope)} and slug contains "${s}"`, hits: 1 }),
    query({
      yql: `select * from ${BRAIN_PAGE} where ${scopeFilter(scope)} and links.value contains "${s}"`,
      hits: LINKED_FROM_MAX,
      'presentation.summary': 'lean',
    }),
  ]);
  const hit = r.root?.children?.[0];
  if (!hit) return null;
  const linkedFrom = (back.root?.children ?? []).map((h) => pick(h.fields, ['slug', 'title', 'pageType', 'kind', 'date']));
  return { page: pick(hit.fields, PAGE_FIELDS), linkedFrom };
}

/** At most this many lines of a source per read. */
export const SOURCE_LINES_MAX = 400;

const SPAN = /^L(\d+)-(\d+)$/;

/**
 * One of the reader's raw sources (the thread behind a footnote), as the chunks that cover lines `from`..`to`
 * (at most SOURCE_LINES_MAX lines; default from 1). Each chunk is lines `L<a>-<b>` of the source (a long run of
 * lines may be several chunks with the same span, in order); its text stays ciphertext here, so the client numbers
 * and trims the lines once it has decrypted them. Null when the reader has no such source.
 */
export async function readBrainSource(
  scope: BrainScope,
  sourceId: string,
  range: { from?: number; to?: number } = {},
): Promise<{
  source: Record<string, unknown>;
  chunks: { text: unknown; span: string }[];
  from: number;
  to: number;
  total: number;
} | null> {
  const r = await query({
    yql: `select * from ${BRAIN_SOURCE} where ${scopeFilter(scope)} and sourceId contains "${escapeYqlString(sourceId)}"`,
    hits: 1,
  });
  const hit = r.root?.children?.[0];
  if (!hit) return null;
  const texts = (hit.fields?.chunks as unknown[] | undefined) ?? [];
  const spans = ((hit.fields?.chunkSpans as string[] | undefined) ?? []).map((sp) => SPAN.exec(sp ?? ''));
  // The source's last line is its last chunk's (chunks cover the source's lines in order).
  const total = spans.reduce((max, m) => Math.max(max, m ? Number(m[2]) : 0), 0);
  // Lines as the second brain reads them: from (default 1), to (default from + 399), at most 400, within the source.
  const from = Math.max(1, Math.trunc(range.from ?? 0) || 1);
  const to = Math.min(total, Math.trunc(range.to ?? 0) || from + SOURCE_LINES_MAX - 1, from + SOURCE_LINES_MAX - 1);
  const chunks = texts
    .map((text, i) => ({ text, m: spans[i] }))
    .filter(({ m }) => m && Number(m[1]) <= to && Number(m[2]) >= from)
    .map(({ text, m }) => ({ text, span: m![0] }));
  return { source: pick(hit.fields, ['sourceId', 'title', 'origin', 'url', 'ingestedAt']), chunks, from, to, total };
}

/** The caller's folders (at most 400). Their `folderId` is what searchBrain takes. */
export async function listBrainFolders(scope: BrainScope): Promise<Record<string, unknown>[]> {
  const r = await query({ yql: `select * from ${BRAIN_FOLDER} where ${scopeFilter(scope)}`, hits: 400 });
  return (r.root?.children ?? []).map((h) => {
    const f = pick(h.fields, ['docId', 'name', 'path', 'kind', 'parentId', 'ancestorIds', 'createdAt']);
    const { docId, ...rest } = f;
    return { folderId: docId, ...rest };
  });
}

/** How many documents of each kind the caller has. */
export async function brainStats(scope: BrainScope): Promise<{ pages: number; sources: number; folders: number }> {
  const count = async (schema: string) =>
    (await query({ yql: `select * from ${schema} where ${scopeFilter(scope)}`, hits: 0 })).root?.fields?.totalCount ?? 0;
  const [pages, sources, folders] = await Promise.all([count(BRAIN_PAGE), count(BRAIN_SOURCE), count(BRAIN_FOLDER)]);
  return { pages, sources, folders };
}
