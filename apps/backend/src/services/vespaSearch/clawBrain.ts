import { isCiphertextValue } from '@xyne/shared';
import { hasText, type UnreadableString } from '@xyne/spec';
import { textForIndex } from '@/vespa/indexText';
import { VespaQueryParams } from '@/vespa/src/utils/YqlBuilder';
import { ClawVespaError, guardString, type AnswerPolicy, type Principal, type VespaRequest } from './clawVespa';

/**
 * Second brain search for Claw (the spaces-brain-* tools).
 *
 * This file builds the Vespa queries for the four routes under /vespaSearch/claw/brain and cleans up
 * what Vespa answers. It is pure: no I/O. The controller (claw.controller.ts) runs the queries.
 *
 *   POST /brain/search   -> buildPageSearch + buildSourceSearch (+ buildPagesByDocId for opened pages)
 *   GET  /brain/page     -> buildPagesByDocId + buildLinkedFrom
 *   POST /brain/titles   -> buildPageTitles (the titles of the pages a page refers to)
 *   GET  /brain/source   -> buildSourceRead
 *   GET  /brain/folders  -> buildFolders
 *
 * Two rules hold for every query:
 *
 * 1. Who can read comes from the logged-in caller, never from the request body. Every query starts
 *    with the caller's workspace, org and access filter (see `callerFilter`).
 * 2. Every value the agent sends is a bound parameter (`@name_0`), never pasted into the YQL text.
 *    The encryption gateway hashes bound values the same way it hashed the stored text.
 *
 * What the agent searches for (`keywords`, `meaning`) arrives encrypted with client encryption on: it is
 * passed on as it is, and only the gateway opens it, to hash and embed it (see `matchAny`).
 *
 * Behind the gateway, text fields come back encrypted (their `_enc` copies). So nothing here reads
 * text. Pages, chunks and line ranges are chosen from plain fields and rank scores only, and the MCP
 * tool decrypts and formats the text later.
 */

export const BRAIN_PAGE = 'brain_page';
export const BRAIN_SOURCE = 'brain_source';
export const BRAIN_FOLDER = 'brain_folder';

// ─────────────────────────────────────────────────────────────────────────────
// 1. Who can read what
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The two brains a caller can read:
 *
 * - `calls`:    their own brain, built from the calls they were in. Matched by `ownerId = userId`.
 * - `channels`: the channel wiki. Matched by `permissions` containing the user. `permissions` is
 *               imported from the channel (chat_container) through `channelRef`, so when someone
 *               joins or leaves a channel, their access changes at once.
 */
export type Brain = 'calls' | 'channels';

/** What the caller asks for: one brain, or `all` (both). */
export type BrainScope = 'all' | Brain;

export interface BrainPrincipal extends Principal {
  orgId: string;
  /** The brains this request reads. The access filter allows exactly these. */
  brains: readonly Brain[];
}

/** Turns the request's `scope` into the brains to read. No scope means both. */
export function brainsFor(scope: BrainScope | undefined): Brain[] {
  if (scope === 'calls') return ['calls'];
  if (scope === 'channels') return ['channels'];
  return ['calls', 'channels'];
}

/**
 * The access part of the filter.
 *
 *   calls only:    ownerId contains @permissions_0
 *   channels only: permissions contains @permissions_0
 *   both:          (ownerId contains @permissions_0 or permissions contains @permissions_0)
 *
 * The user id is bound once and used by both, the same way the area routes do it (clawVespa.ts).
 */
function accessFilter(params: VespaQueryParams, principal: BrainPrincipal): string {
  const user = params.bind('permissions', principal.userId);

  const conditions: string[] = [];
  if (principal.brains.includes('calls')) conditions.push(`ownerId contains ${user}`);
  if (principal.brains.includes('channels')) conditions.push(`permissions contains ${user}`);

  if (conditions.length === 0) throw new ClawVespaError(403, 'Forbidden: no brain to read');
  if (conditions.length === 1) return conditions[0]!;
  return `(${conditions.join(' or ')})`;
}

/**
 * The filter every brain query starts with: the caller's workspace, their org, and access.
 *
 *   workspaceId contains @workspaceId_0 and orgId contains @orgId_0 and <accessFilter>
 */
function callerFilter(params: VespaQueryParams, principal: BrainPrincipal): string {
  if (!principal.userId?.trim()) throw new ClawVespaError(401, 'Unauthorized');
  if (!principal.workspaceId?.trim()) throw new ClawVespaError(403, 'Forbidden: workspace context required');
  if (!principal.orgId?.trim()) throw new ClawVespaError(403, 'Forbidden: organization context required');

  const workspace = `workspaceId contains ${params.bind('workspaceId', principal.workspaceId)}`;
  const org = `orgId contains ${params.bind('orgId', principal.orgId)}`;
  return `${workspace} and ${org} and ${accessFilter(params, principal)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Turning a WHERE clause into a Vespa request
// ─────────────────────────────────────────────────────────────────────────────

interface RequestOptions {
  hits: number;
  offset?: number;
  /** Vespa document summary to answer with (`lean` for lists, `hit` for source passages). */
  summary?: string;
  /** Set for searches: ranks with the `hybrid` profile and embeds `meaning`. */
  meaning?: string;
  /** The parameters the gateway splits identifiers from (IDENTIFIER_TERMS), when the search's words are encrypted. */
  identifierTerms?: string;
}

function vespaRequest(schema: string, where: string, params: VespaQueryParams, options: RequestOptions): VespaRequest {
  const yql = `select * from ${schema} where ${where}`;

  const payload: Record<string, unknown> = {
    // The bound values go first, so no agent value can overwrite the keys set below.
    ...params.toRequestProperties(),
    yql,
    hits: options.hits,
    timeout: '10s',
  };
  if (options.offset) payload['offset'] = options.offset;
  if (options.summary) payload['presentation.summary'] = options.summary;

  if (options.meaning === undefined) {
    payload['ranking.profile'] = 'unranked';
  } else {
    // The gateway always embeds the request's `query` with the brain's model, so the meaning
    // sentence goes in `query`. The keywords are matched separately, as a bound @keywords.
    payload['query'] = options.meaning;
    payload['ranking.profile'] = 'hybrid';
    payload['input.query(q_gte)'] = 'embed(brain-embedder, @query)';
  }
  if (options.identifierTerms) payload[IDENTIFIER_TERMS] = options.identifierTerms;

  return { yql, source: schema, payload };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Search (POST /brain/search)
// ─────────────────────────────────────────────────────────────────────────────

export const SEARCH_LIMIT_DEFAULT = 6;
export const SEARCH_SOURCES = 3;
export const SEARCH_CHUNKS_PER_SOURCE = 2;
export const OPEN_DEFAULT = 3;
export const LINKED_FROM_SHOWN = 8;
export const LINKED_FROM_FULL = 100;

/** Overview pages rarely hold the specific answer: they are listed, but not opened. */
const OVERVIEW_KINDS = new Set(['product', 'project']);

export interface BrainSearchInput {
  /** Words to match exactly: names, ticket keys, error strings. */
  keywords: UnreadableString;
  /** One sentence of what is wanted, matched by meaning (vector search). Defaults to the keywords. */
  meaning?: UnreadableString;
  /**
   * Exact search ("grep"): only pages and sources that contain `keywords` as an exact phrase (or one
   * of its identifiers), with no search by meaning.
   */
  exact?: boolean;
  /** Page kinds to keep, e.g. ["decision", "meeting"]. */
  kind?: string[];
  /** Events on or after this day (YYYY-MM-DD, UTC). */
  after?: string;
  /** Events before this day, exclusive (YYYY-MM-DD, UTC). */
  before?: string;
  /** A person's name as written in events (lower case): only events they took part in. */
  participant?: UnreadableString;
  /** "relevance" (default) or "newest" (by date). */
  order?: 'relevance' | 'newest';
  limit?: number;
  offset?: number;
}

/** Whether the search has a filter (kind, dates or participant), so it may run without keywords. */
export function hasSearchFilters(input: BrainSearchInput): boolean {
  return Boolean(input.kind?.length || input.after || input.before || input.participant);
}

/**
 * Pages only: brain_page also holds tasks (pageType "task"), which must never come back as pages
 * (must-haves-spec.md §3). Every page query adds this.
 */
function pagesOnly(params: VespaQueryParams): string {
  return ` and (pageType contains ${params.bind('pageType', 'thing')} or pageType contains ${params.bind('pageType', 'event')})`;
}

/** Epoch ms at 00:00 UTC of a YYYY-MM-DD day; refuses anything else. */
function dayToMs(day: string, name: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ClawVespaError(400, `${name} must be a date like 2026-12-07`);
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(ms)) throw new ClawVespaError(400, `${name} must be a date like 2026-12-07`);
  return ms;
}

/** The search's filters: kinds (bound), a date range on `dateField` (validated integers) and a participant (bound). */
function searchFilters(params: VespaQueryParams, input: BrainSearchInput, dateField: string): string {
  let where = '';
  if (input.kind?.length) {
    const kinds = input.kind.map((kind) => `kind contains ${params.bind('kind', kind.trim().toLowerCase())}`);
    where += ` and (${kinds.join(' or ')})`;
  }
  if (input.after) where += ` and ${dateField} >= ${dayToMs(input.after, 'after')}`;
  if (input.before) where += ` and ${dateField} < ${dayToMs(input.before, 'before')}`;
  if (input.participant) {
    where += ` and participants contains ${params.bind('participants', nameTermOf(input.participant))}`;
  }
  return where;
}

/**
 * Words that look like identifiers (ticket keys, error codes: letters and digits, 4+ characters).
 * They get an exact match on `identifiers`, because word search would split "XYNE-17198" into
 * "xyne" and "17198". At most 8, lowercased. Encrypted words are split the same way by the gateway
 * (vespa-encryption-gateway SealedSearch): keep in step.
 */
export function identifierTokens(text: string): string[] {
  const words = text.match(/[A-Za-z0-9][A-Za-z0-9_.:-]*[A-Za-z0-9]/g) ?? [];
  const identifiers = words
    .filter((word) => /\d/.test(word) && /[A-Za-z]/.test(word) && word.length >= 4)
    .map((word) => word.toLowerCase());
  return [...new Set(identifiers)].slice(0, 8);
}

/**
 * The request parameter that has the gateway split the identifiers, for words the backend cannot read. It names the
 * parameters that hold them; `identifiers contains @identifierTerms` in the YQL becomes one condition per identifier.
 */
const IDENTIFIER_TERMS = 'identifierTerms';

/** A search's words as the request carries them: plain text without client encryption, else ciphertext. */
interface SearchWords {
  keywords: string;
  meaning: string;
  encrypted: boolean;
}

/** Null for a search without words: its filters alone select. */
function searchWordsOf(input: { keywords?: UnreadableString | undefined; meaning?: UnreadableString | undefined }): SearchWords | null {
  if (!input.keywords || !hasText(input.keywords)) return null;
  const keywords = textForIndex(input.keywords);
  const meaning = input.meaning && hasText(input.meaning) ? textForIndex(input.meaning) : keywords;
  return { keywords, meaning, encrypted: isCiphertextValue(keywords) || isCiphertextValue(meaning) };
}

/**
 * A person's name as its hash was stored: lower-cased and trimmed. An encrypted one is already so (the Claw tools
 * write it that way before it is sealed).
 */
function nameTermOf(name: UnreadableString): string {
  const term = textForIndex(name);
  const encrypted: boolean = isCiphertextValue(term);
  return encrypted ? term : term.trim().toLowerCase();
}

/** One exact match per identifier in `text`; for encrypted words, the condition the gateway writes them into. */
function identifierConditions(params: VespaQueryParams, words: SearchWords, text: string): string[] {
  if (words.encrypted) return [`identifiers contains @${IDENTIFIER_TERMS}`];
  return identifierTokens(text).map((identifier) => `identifiers contains ${params.bind('identifiers', identifier)}`);
}

/**
 * The matching part of a search: a document matches if any of these hold.
 *
 *   ({targetHits:N}nearestNeighbor(<vectorField>, q_gte))   close in meaning
 *   or userInput(@keywords_0)                               contains the keywords
 *   or identifiers contains @identifiers_0 ...              has an exact identifier
 *
 * The identifiers of encrypted words are the gateway's to find (IDENTIFIER_TERMS).
 */
function matchAny(params: VespaQueryParams, words: SearchWords, vectorField: string, targetHits: number): string {
  const conditions = [
    `({targetHits:${targetHits}}nearestNeighbor(${vectorField}, q_gte))`,
    `userInput(${params.bind('keywords', words.keywords)})`,
    ...identifierConditions(params, words, `${words.keywords} ${words.meaning}`),
  ];
  return `(${conditions.join(' or ')})`;
}

/**
 * The matching part of an exact search: the keywords as one phrase in the searchable text (title,
 * aliases, one-liner and body of a page; title, synopsis and text of a source), or an identifier in
 * them. No search by meaning, so nothing merely similar comes back.
 *
 *   ({grammar:"phrase"}userInput(@keywords_0))   contains the exact phrase (case and word forms aside)
 *   or identifiers contains @identifiers_0 ...    has an exact identifier
 */
function matchExact(params: VespaQueryParams, words: SearchWords): string {
  const conditions = [`({grammar:"phrase"}userInput(${params.bind('keywords', words.keywords)}))`, ...identifierConditions(params, words, words.keywords)];
  return `(${conditions.join(' or ')})`;
}

/** The ranking part of a search: the meaning to embed, and for encrypted words where the identifiers are. */
function rankBy(words: SearchWords, exact = false): Pick<RequestOptions, 'meaning' | 'identifierTerms'> {
  return { meaning: words.meaning, ...(words.encrypted ? { identifierTerms: exact ? 'keywords_0' : 'keywords_0,query' } : {}) };
}

function folderFilter(params: VespaQueryParams, folderId: string | null): string {
  if (!folderId) return '';
  return ` and folderIds contains ${params.bind('folderIds', folderId)}`;
}

/** Finds a folder by its docId or by its exact path (paths are hashed, so only exact matches work). */
export function buildFolderLookup(folder: string, principal: BrainPrincipal): VespaRequest {
  const params = new VespaQueryParams();
  const byIdOrPath = `(docId contains ${params.bind('docId', folder)} or path contains ${params.bind('path', folder)})`;
  return vespaRequest(BRAIN_FOLDER, `${callerFilter(params, principal)} and ${byIdOrPath}`, params, { hits: 1 });
}

/** Pages, best first: `limit` (default 6, max 20) starting at `offset` (max 200). */
export function buildPageSearch(input: BrainSearchInput, principal: BrainPrincipal, folderId: string | null): VespaRequest {
  const params = new VespaQueryParams();
  const words = searchWordsOf(input);
  const limit = clampInt(input.limit, { min: 1, max: 20, fallback: SEARCH_LIMIT_DEFAULT });
  const offset = clampInt(input.offset, { min: 0, max: 200, fallback: 0 });
  // The vector search must find enough candidates to fill the requested page.
  const targetHits = Math.max(50, offset + limit);

  let where = `${callerFilter(params, principal)}${pagesOnly(params)}${folderFilter(params, folderId)}`;
  where += searchFilters(params, input, 'date');
  // With filters, keywords are optional: the filters alone select ("my decisions this week").
  if (words) where += ` and ${input.exact ? matchExact(params, words) : matchAny(params, words, 'embedding', targetHits)}`;
  // Newest: events by when they happened, thing pages by their newest cited source.
  if (input.order === 'newest') where += ' order by date desc, lastSourceAt desc';

  return vespaRequest(BRAIN_PAGE, where, params, { hits: limit, offset, summary: 'lean', ...(words ? rankBy(words, input.exact) : {}) });
}

/**
 * The best raw sources. The `hit` summary carries per-chunk scores (summaryfeatures), which
 * `pickChunks` uses to choose each source's best passages.
 */
export function buildSourceSearch(input: BrainSearchInput, principal: BrainPrincipal, folderId: string | null): VespaRequest {
  const params = new VespaQueryParams();
  const words = searchWordsOf(input);
  let where = `${callerFilter(params, principal)}${folderFilter(params, folderId)}`;
  // Sources have no kind or participants; a date range filters on when the call or thread happened.
  if (input.after) where += ` and occurredAt >= ${dayToMs(input.after, 'after')}`;
  if (input.before) where += ` and occurredAt < ${dayToMs(input.before, 'before')}`;
  if (words) where += ` and ${input.exact ? matchExact(params, words) : matchAny(params, words, 'chunk_embeddings', 50)}`;
  if (input.order === 'newest') where += ' order by occurredAt desc';

  return vespaRequest(BRAIN_SOURCE, where, params, { hits: SEARCH_SOURCES, summary: 'hit', ...(words ? rankBy(words, input.exact) : {}) });
}

/** What find-task looks for (must-haves-spec.md §3). Open tasks unless `state` says otherwise. */
export interface TaskSearchInput {
  /** One task by id, whatever its state. */
  taskId?: string;
  text?: UnreadableString;
  /** Names as written in the tasks, in lower case. */
  owner?: UnreadableString;
  for?: UnreadableString;
  /** The track: its digest or docId. */
  track?: string;
  state?: string;
  limit?: number;
}

/** The brain's tasks (brain_page, pageType "task") matching the text and filters, with their whole file. */
export function buildTaskSearch(input: TaskSearchInput, principal: BrainPrincipal, trackDocId: string | null): VespaRequest {
  const params = new VespaQueryParams();
  const limit = clampInt(input.limit, { min: 1, max: 20, fallback: 8 });

  let where = `${callerFilter(params, principal)} and pageType contains ${params.bind('pageType', 'task')}`;
  if (input.taskId) {
    where += ` and slug contains ${params.bind('slug', input.taskId)}`;
    return vespaRequest(BRAIN_PAGE, where, params, { hits: 1 });
  }
  if (input.state) {
    where += ` and state contains ${params.bind('state', input.state)}`;
  } else {
    where += ` and (state contains ${params.bind('state', 'requested')} or state contains ${params.bind('state', 'committed')})`;
  }
  if (input.owner) where += ` and owner contains ${params.bind('owner', nameTermOf(input.owner))}`;
  if (input.for) where += ` and for contains ${params.bind('for', nameTermOf(input.for))}`;
  if (trackDocId) where += ` and partOf contains ${params.bind('partOf', trackDocId)}`;

  const words = searchWordsOf({ keywords: input.text });
  if (words) where += ` and ${matchAny(params, words, 'embedding', 50)}`;
  return vespaRequest(BRAIN_PAGE, where, params, { hits: limit, ...(words ? rankBy(words) : {}) });
}

/**
 * Which of the listed pages to open in full: the first `open` (default 3, max 5) that the caller
 * has not seen yet and that are not overview pages.
 */
export function pagesToOpen(pages: Array<{ docId?: string; kind?: string }>, open: number | undefined, seen: readonly string[] = []): string[] {
  const howMany = clampInt(open, { min: 0, max: 5, fallback: OPEN_DEFAULT });
  const alreadySeen = new Set(seen.map((docId) => docId.trim().toLowerCase()));

  const docIds: string[] = [];
  for (const page of pages) {
    if (docIds.length >= howMany) break;
    if (!page.docId) continue;
    if (alreadySeen.has(page.docId.toLowerCase())) continue;
    if (OVERVIEW_KINDS.has(page.kind ?? '')) continue;
    docIds.push(page.docId);
  }
  return docIds;
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Reading one page, source or the folder list
// ─────────────────────────────────────────────────────────────────────────────

/** Pages by docId or slug (a link may name either), with every field. */
export function buildPagesByDocId(docIds: readonly string[], principal: BrainPrincipal): VespaRequest {
  if (docIds.length === 0) throw new ClawVespaError(400, 'No page to read.');
  const params = new VespaQueryParams();
  const matches = docIds.map((id) => `docId contains ${params.bind('docId', id)} or slug contains ${params.bind('slug', id)}`);
  return vespaRequest(BRAIN_PAGE, `${callerFilter(params, principal)}${pagesOnly(params)} and (${matches.join(' or ')})`, params, { hits: docIds.length });
}

/** At most this many docIds per titles request. */
export const TITLES_MAX = 100;

/**
 * The title, type and date of pages by docId or slug, for the pages a page refers to (its links,
 * `partOf`, `affects`, `causedBy`, `supersedes`, `participants`). Those references are encrypted
 * in the answer, so only the MCP tool can read them: it asks for their titles with this.
 */
export function buildPageTitles(docIds: readonly string[], principal: BrainPrincipal): VespaRequest {
  if (docIds.length === 0) throw new ClawVespaError(400, 'No page to look up.');
  const params = new VespaQueryParams();
  const matches = docIds.map((id) => `docId contains ${params.bind('docId', id)} or slug contains ${params.bind('slug', id)}`);
  // A slug can match in both brains, so allow two hits per id.
  const hits = Math.min(docIds.length * 2, TITLES_MAX * 2);
  return vespaRequest(BRAIN_PAGE, `${callerFilter(params, principal)}${pagesOnly(params)} and (${matches.join(' or ')})`, params, { hits, summary: 'lean' });
}

/** "Linked from": the pages whose links point at `docId`. */
export function buildLinkedFrom(docId: string, principal: BrainPrincipal, hits: number): VespaRequest {
  const params = new VespaQueryParams();
  const where = `${callerFilter(params, principal)}${pagesOnly(params)} and links.value contains ${params.bind('links', docId)}`;
  return vespaRequest(BRAIN_PAGE, where, params, { hits, summary: 'lean' });
}

/** At most this many source lines per read. */
export const SOURCE_LINES_MAX = 400;

export function buildSourceRead(sourceId: string, principal: BrainPrincipal): VespaRequest {
  const params = new VespaQueryParams();
  const where = `${callerFilter(params, principal)} and sourceId contains ${params.bind('sourceId', sourceId)}`;
  return vespaRequest(BRAIN_SOURCE, where, params, { hits: 1 });
}

export const FOLDERS_MAX = 400;

export function buildFolders(principal: BrainPrincipal): VespaRequest {
  const params = new VespaQueryParams();
  return vespaRequest(BRAIN_FOLDER, callerFilter(params, principal), params, { hits: FOLDERS_MAX });
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Cleaning up Vespa's answers
// ─────────────────────────────────────────────────────────────────────────────

/** What an answer may hold (AnswerPolicy), and whose Brain it is read for. */
export interface BrainAnswerPolicy extends AnswerPolicy {
  ownerId: string;
}

type Fields = Record<string, unknown>;

interface VespaHit {
  relevance?: unknown;
  fields?: Fields;
}

interface VespaAnswer {
  root?: {
    fields?: { totalCount?: number };
    children?: VespaHit[];
    errors?: Array<{ message?: string }>;
  };
}

/** The hits and total count of a Vespa answer. A Vespa error becomes the route's 502. */
export function hitsOf(raw: unknown): { totalCount: number; hits: VespaHit[] } {
  const root = (raw as VespaAnswer | null | undefined)?.root;
  if (root?.errors?.length) {
    const messages = root.errors.map((e) => e.message ?? 'error').join('; ');
    throw new ClawVespaError(502, `Vespa search failed: ${messages.slice(0, 300)}`);
  }
  const hits = (root?.children ?? []).filter((child) => child && typeof child === 'object' && 'fields' in child);
  return { totalCount: Number(root?.fields?.totalCount ?? 0), hits };
}

/** The fields each kind of answer may carry. Anything else Vespa returns is dropped. */
const PAGE_LIST_FIELDS = ['docId', 'slug', 'title', 'aliases', 'pageType', 'kind', 'date', 'state', 'folderIds', 'oneLiner', 'status', 'path', 'updatedAt'];
/**
 * A page in full: the list fields, its text (`body`; its generated sections are added by the route, brainGenerated.ts), and everything it refers to:
 * - `links`: the pages its text links to (number -> docId);
 * - `sources`: the source spans its facts cite;
 * - `partOf`: the project a track belongs to;
 * - `affects`, `causedBy`, `supersedes`, `participants`: an event's things, causes, the events it
 *   replaces, and its people;
 * - `identifiers`: exact strings (ticket keys, error codes);
 * - `channelId`: set on a channel wiki page, empty on a page of the caller's call brain.
 */
const PAGE_FULL_FIELDS = [
  ...PAGE_LIST_FIELDS,
  'body',
  'links',
  'sources',
  'partOf',
  'affects',
  'causedBy',
  'supersedes',
  'participants',
  'identifiers',
  'channelId',
];
/** `synopsis` is the source's one-paragraph summary; `channelId` is set on a channel wiki source. */
const SOURCE_FIELDS = ['sourceId', 'title', 'synopsis', 'origin', 'url', 'folderIds', 'ingestedAt', 'channelId'];
const FOLDER_FIELDS = ['name', 'path', 'kind', 'parentId', 'ancestorIds', 'createdAt'];

function fieldsOf(hit: VespaHit): Fields {
  return hit.fields ?? {};
}

function relevanceOf(hit: VespaHit): number {
  return typeof hit.relevance === 'number' ? hit.relevance : 0;
}

/**
 * A hit that isn't the caller's is never answered (the query's filter is the real check; this is a second one): of another
 * workspace, or a page, source or folder of a person's own Brain that is someone else's. A channel wiki's names its channel, and
 * who may read it is that channel's access. A hit that doesn't say whose it is counts as not theirs.
 */
function isNotTheirs(fields: Fields, policy: BrainAnswerPolicy): boolean {
  if (fields['workspaceId'] !== policy.workspaceId) return true;
  return !fields['channelId'] && fields['ownerId'] !== policy.ownerId;
}

/**
 * Checks one string with `guardString`: on the encrypted path a text field must still be
 * ciphertext (else the route fails closed with 502); undefined means "drop it".
 */
function checkedString(field: string, value: unknown, policy: BrainAnswerPolicy): string | undefined {
  return typeof value === 'string' ? guardString(field, value, policy) : undefined;
}

/**
 * Checks every string value of an object (a struct, or the plain `links` map), dropping the rest.
 * `nameOf(key)` is the field name each value is checked under.
 */
function checkedObject(value: Fields, policy: BrainAnswerPolicy, nameOf: (key: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, inner] of Object.entries(value)) {
    const checked = checkedString(nameOf(key), inner, policy);
    if (checked !== undefined) out[key] = checked;
  }
  return out;
}

/** One field's value, checked. Strings, arrays of strings or structs, and maps are supported. */
function checkedValue(field: string, value: unknown, policy: BrainAnswerPolicy): unknown {
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return checkedString(field, value, policy);

  if (Array.isArray(value)) {
    const kept: Array<string | Record<string, string>> = [];
    for (const item of value) {
      if (typeof item === 'string') {
        const checked = checkedString(field, item, policy);
        if (checked !== undefined) kept.push(checked);
      } else if (item && typeof item === 'object') {
        // A struct, e.g. one of a page's `sources` ({ sourceId, span }).
        const struct = checkedObject(item as Fields, policy, (key) => `${field}.${key}`);
        if (Object.keys(struct).length > 0) kept.push(struct);
      }
    }
    return kept;
  }

  // On plain Vespa, `links` is a map (number -> docId). Behind the gateway it is one ciphertext string.
  if (value && typeof value === 'object') return checkedObject(value as Fields, policy, () => field);
  return undefined;
}

/** Only the allowed fields of a hit, each checked. */
function allowedFields(fields: Fields, allowed: readonly string[], policy: BrainAnswerPolicy): Fields {
  const out: Fields = {};
  for (const name of allowed) {
    if (!(name in fields)) continue;
    const value = checkedValue(name, fields[name], policy);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** Pages from a search (`full` false: list fields plus relevance) or a page read (`full` true: every field). */
export function pageHitsOf(raw: unknown, policy: BrainAnswerPolicy, full = false): { totalCount: number; pages: Fields[] } {
  const { totalCount, hits } = hitsOf(raw);
  const pages: Fields[] = [];
  for (const hit of hits) {
    const fields = fieldsOf(hit);
    if (isNotTheirs(fields, policy)) continue;
    if (full) pages.push(allowedFields(fields, PAGE_FULL_FIELDS, policy));
    else pages.push({ relevance: relevanceOf(hit), ...allowedFields(fields, PAGE_LIST_FIELDS, policy) });
  }
  return { totalCount, pages };
}

/** The fields that name a page (for "Linked from" and the titles of referenced pages). */
const PAGE_REF_FIELDS = ['docId', 'title', 'pageType', 'kind', 'date'];

/** A page hit cut down to the fields that name it. */
export function pageRefOf(page: Fields): Fields {
  const ref: Fields = {};
  for (const name of PAGE_REF_FIELDS) {
    if (name in page) ref[name] = page[name];
  }
  return ref;
}

/**
 * The cells of a tensor rank score as (label, value) pairs. Vespa renders tensors in two JSON
 * shapes: `{ cells: [{ address: { chunk: "3" }, value }] }` or `{ "3": value }`.
 */
function tensorCells(tensor: unknown): Array<{ label: string; value: number }> {
  if (!tensor || typeof tensor !== 'object') return [];
  const cells = (tensor as { cells?: unknown }).cells ?? tensor;

  if (Array.isArray(cells)) {
    return cells.map((cell: { address?: Record<string, string>; value?: number }) => ({
      label: Object.values(cell.address ?? {})[0] ?? '',
      value: Number(cell.value ?? 0),
    }));
  }
  if (cells && typeof cells === 'object') {
    return Object.entries(cells as Record<string, number>).map(([label, value]) => ({ label, value: Number(value) }));
  }
  return [];
}

/**
 * The indexes of a source's best `want` chunks, from its per-chunk rank scores:
 * first the chunks the vector search found, then the best by keyword score, then the first chunks.
 */
export function pickChunks(features: Fields, count: number, want: number): number[] {
  const picked: number[] = [];
  const add = (index: number) => {
    const valid = Number.isInteger(index) && index >= 0 && index < count;
    if (valid && !picked.includes(index)) picked.push(index);
  };
  // Rank feature names may carry a suffix, e.g. "chunk_vector(...)".
  const featureNamed = (name: string) => {
    const key = Object.keys(features).find((k) => k === name || k.startsWith(name));
    return key ? features[key] : undefined;
  };

  for (const cell of tensorCells(featureNamed('chunk_vector'))) {
    if (cell.value > 0) add(Number(cell.label));
  }
  const byKeywordScore = tensorCells(featureNamed('chunk_lexical')).sort((a, b) => b.value - a.value);
  for (const cell of byKeywordScore) {
    if (cell.value > 0) add(Number(cell.label));
  }
  for (let index = 0; picked.length < Math.min(want, count) && index < count; index++) add(index);

  return picked.slice(0, want);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Sources from a search, each with only its best chunks (text still encrypted, span plain). */
export function sourceHitsOf(raw: unknown, policy: BrainAnswerPolicy): Fields[] {
  const sources: Fields[] = [];
  for (const hit of hitsOf(raw).hits) {
    const fields = fieldsOf(hit);
    if (isNotTheirs(fields, policy)) continue;

    const texts = asArray(fields['chunks']);
    const spans = asArray(fields['chunkSpans']);
    const best = pickChunks((fields['summaryfeatures'] ?? {}) as Fields, texts.length, SEARCH_CHUNKS_PER_SOURCE);

    const chunks: Array<{ text: string; span: string }> = [];
    for (const index of best) {
      const text = checkedString('chunks', texts[index], policy);
      const span = typeof spans[index] === 'string' ? (spans[index] as string) : '';
      if (text !== undefined) chunks.push({ text, span });
    }
    sources.push({ relevance: relevanceOf(hit), ...allowedFields(fields, SOURCE_FIELDS, policy), chunks });
  }
  return sources;
}

/** A chunk's line span, e.g. "L12-40". */
const SPAN = /^L(\d+)-(\d+)$/;

/**
 * The chunks of one source that cover lines `from`..`to`.
 *
 * - `from` defaults to 1. `to` defaults to `from + 399` and is capped at SOURCE_LINES_MAX lines and at
 *   the source's last line.
 * - Each chunk covers lines `L<a>-<b>`; a chunk is kept if its span overlaps the range.
 * - Returns null when the caller has no such source.
 */
export function sourceReadOf(
  raw: unknown,
  range: { from?: number; to?: number },
  policy: BrainAnswerPolicy,
): { source: Fields; chunks: Array<{ text: string; span: string }>; from: number; to: number; total: number } | null {
  const hit = hitsOf(raw).hits[0];
  if (!hit) return null;
  const fields = fieldsOf(hit);
  if (isNotTheirs(fields, policy)) return null;

  const texts = asArray(fields['chunks']);
  const spans = asArray(fields['chunkSpans']).map((span) => (typeof span === 'string' ? SPAN.exec(span) : null));
  const lastLine = spans.reduce((max, span) => Math.max(max, span ? Number(span[2]) : 0), 0);

  const from = Math.max(1, Math.trunc(range.from ?? 0) || 1);
  const maxTo = from + SOURCE_LINES_MAX - 1;
  const requestedTo = Math.trunc(range.to ?? 0) || maxTo;
  const to = Math.max(from, Math.min(lastLine, requestedTo, maxTo));

  const chunks: Array<{ text: string; span: string }> = [];
  texts.forEach((text, index) => {
    const span = spans[index];
    if (!span) return;
    const [, startLine, endLine] = span;
    const overlaps = Number(startLine) <= to && Number(endLine) >= from;
    if (!overlaps) return;
    const checked = checkedString('chunks', text, policy);
    if (checked !== undefined) chunks.push({ text: checked, span: span[0] });
  });

  return { source: allowedFields(fields, SOURCE_FIELDS, policy), chunks, from, to, total: lastLine };
}

/** The folder list: each folder's docId (as `folderId`) and its allowed fields. */
export function foldersOf(raw: unknown, policy: BrainAnswerPolicy): Fields[] {
  const folders: Fields[] = [];
  for (const hit of hitsOf(raw).hits) {
    const fields = fieldsOf(hit);
    if (isNotTheirs(fields, policy)) continue;
    const folderId = typeof fields['docId'] === 'string' ? { folderId: fields['docId'] } : {};
    folders.push({ ...folderId, ...allowedFields(fields, FOLDER_FIELDS, policy) });
  }
  return folders;
}

/** The docId of the first folder in a lookup answer, or null when there is none. */
export function folderIdOf(raw: unknown): string | null {
  const first = hitsOf(raw).hits[0];
  const docId = first ? fieldsOf(first)['docId'] : undefined;
  return typeof docId === 'string' && docId ? docId : null;
}

/** A whole number within [min, max]; `fallback` when the value is missing or not a number. */
function clampInt(value: unknown, { min, max, fallback }: { min: number; max: number; fallback: number }): number {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
