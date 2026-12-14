import { CONFIG } from "./config.js";

export const PAGE_SCHEMA = "brain_page";
export const SOURCE_SCHEMA = "brain_source";
export const FOLDER_SCHEMA = "brain_folder";

/** Vespa document id for a user's page or source. Unique across users. */
export function vespaDocId(ownerId: string, id: string): string {
  return `${ownerId}~${id}`;
}

function documentUrl(schema: string, docId: string): string {
  const { feedUrl, namespace } = CONFIG.vespa;
  return `${feedUrl}/document/v1/${encodeURIComponent(namespace)}/${schema}/docid/${encodeURIComponent(docId)}`;
}

async function check(res: Response, what: string): Promise<unknown> {
  const text = await res.text();
  if (!res.ok) throw new Error(`Vespa ${what} failed (${res.status}): ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}

export async function feedDoc(schema: string, docId: string, fields: Record<string, unknown>): Promise<void> {
  const res = await fetch(documentUrl(schema, docId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields }),
    signal: AbortSignal.timeout(300_000),
  });
  await check(res, `feed ${schema}/${docId}`);
}

export async function deleteDoc(schema: string, docId: string): Promise<void> {
  const res = await fetch(documentUrl(schema, docId), { method: "DELETE", signal: AbortSignal.timeout(60_000) });
  await check(res, `delete ${schema}/${docId}`);
}

interface VespaHit {
  relevance: number;
  fields: Record<string, unknown> & { summaryfeatures?: Record<string, unknown> };
}

async function query(body: Record<string, unknown>): Promise<VespaHit[]> {
  const res = await fetch(`${CONFIG.vespa.queryUrl}/search/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ timeout: "20s", ...body }),
    signal: AbortSignal.timeout(60_000),
  });
  const json = (await check(res, "query")) as { root?: { children?: VespaHit[]; errors?: unknown[] } };
  if (json.root?.errors?.length) throw new Error(`Vespa query error: ${JSON.stringify(json.root.errors).slice(0, 500)}`);
  return json.root?.children ?? [];
}

/** Escape a value for a YQL string literal. */
function lit(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Tokens that look like identifiers (ticket keys, error codes, ids with digits) get an exact
 * match on `identifiers`, because BM25 would split "XYNE-17198" into "xyne" and "17198".
 */
export function identifierTokens(text: string): string[] {
  const toks = text.match(/[A-Za-z0-9][A-Za-z0-9_.:-]*[A-Za-z0-9]/g) ?? [];
  return [...new Set(toks.filter((t) => /\d/.test(t) && /[A-Za-z]/.test(t) && t.length >= 4).map((t) => t.toLowerCase()))].slice(0, 8);
}

function identifierClause(text: string): string {
  return identifierTokens(text).map((t) => ` or identifiers contains ${lit(t)}`).join("");
}

/** Extra YQL condition limiting results to a folder (and its subfolders). */
function folderClause(folderId?: string): string {
  return folderId ? ` and folderIds contains ${lit(folderId)}` : "";
}

export interface PageHit {
  docId: string;
  title: string;
  oneLiner: string;
  pageType: string;
  status: string;
  aliases: string[];
  folderIds: string[];
  kind: string;
  date: number;
  state: string;
  updatedAt: number;
  score: number;
}

const toPageHit = (h: VespaHit): PageHit => ({
  docId: String(h.fields.docId ?? ""),
  title: String(h.fields.title ?? ""),
  oneLiner: String(h.fields.oneLiner ?? ""),
  pageType: String(h.fields.pageType ?? ""),
  status: String(h.fields.status ?? ""),
  aliases: (h.fields.aliases as string[] | undefined) ?? [],
  folderIds: (h.fields.folderIds as string[] | undefined) ?? [],
  kind: String(h.fields.kind ?? ""),
  date: Number(h.fields.date ?? 0),
  state: String(h.fields.state ?? ""),
  updatedAt: Number(h.fields.updatedAt ?? 0),
  score: h.relevance,
});

/**
 * The keyword part of a hybrid query matches `text`; the vector part embeds `meaning` when the
 * caller wrote one (a full sentence of what is wanted), else `text` too. A one-word query embeds
 * to a nearly flat score across related pages, so a separate sentence gives the vector something
 * to rank by while the keywords stay exact.
 */
function twoTexts(text: string, meaning?: string): Record<string, string> {
  const sem = meaning?.trim();
  return { query: text, sem: sem || text, "input.query(q)": "embed(brain-embedder, @sem)" };
}

/** Hybrid (BM25 + gte-base vector) search over one user's pages. */
export async function searchPages(ownerId: string, text: string, limit = 8, folderId?: string, meaning?: string): Promise<PageHit[]> {
  const hits = await query({
    yql:
      `select docId, title, oneLiner, pageType, kind, date, state, status, aliases, folderIds, updatedAt from ${PAGE_SCHEMA} ` +
      `where ownerId contains ${lit(ownerId)}${folderClause(folderId)} and ({targetHits:50}nearestNeighbor(embedding, q) or userQuery()${identifierClause(`${text} ${meaning ?? ""}`)})`,
    ...twoTexts(text, meaning),
    "ranking.profile": "hybrid",
    hits: limit,
  });
  return hits.map(toPageHit);
}

/** Exact lookup by title or alias (case-insensitive), for resolving link targets. */
export async function findPagesByName(ownerId: string, name: string): Promise<PageHit[]> {
  const hits = await query({
    yql:
      `select docId, title, oneLiner, pageType, kind, date, state, status, aliases, folderIds, updatedAt from ${PAGE_SCHEMA} ` +
      `where ownerId contains ${lit(ownerId)} and nameKeys contains ${lit(normalizeName(name))}`,
    hits: 10,
  });
  return hits.map(toPageHit);
}

export interface StoredPage extends PageHit {
  body: string;
  links: Record<string, string>;
  sources: { sourceId: string; span: string }[];
  path: string;
  updatedAt: number;
}

export async function getPage(ownerId: string, docId: string): Promise<StoredPage | null> {
  const hits = await query({
    yql:
      `select * from ${PAGE_SCHEMA} where ownerId contains ${lit(ownerId)} and docId contains ${lit(docId)}`,
    hits: 1,
  });
  const h = hits[0];
  if (!h) return null;
  return {
    ...toPageHit(h),
    body: String(h.fields.body ?? ""),
    links: (h.fields.links as Record<string, string> | undefined) ?? {},
    sources: (h.fields.sources as { sourceId: string; span: string }[] | undefined) ?? [],
    path: String(h.fields.path ?? ""),
    updatedAt: Number(h.fields.updatedAt ?? 0),
  };
}

/** Pages whose reference links point at docId ("what links here"). */
export async function backlinks(ownerId: string, docId: string): Promise<PageHit[]> {
  const hits = await query({
    yql:
      `select docId, title, oneLiner, pageType, kind, date, state, status, aliases, folderIds, updatedAt from ${PAGE_SCHEMA} ` +
      `where ownerId contains ${lit(ownerId)} and links.value contains ${lit(docId)}`,
    hits: 100,
  });
  return hits.map(toPageHit);
}

export interface SourceHit {
  sourceId: string;
  title: string;
  origin: string;
  folderIds: string[];
  score: number;
  chunks: { text: string; span: string }[];
}

/** Hybrid search over raw source chunks; returns the best few chunks of each matching source. */
export async function searchSources(
  ownerId: string,
  text: string,
  limit = 5,
  chunksPerSource = 2,
  folderId?: string,
  meaning?: string,
): Promise<SourceHit[]> {
  const hits = await query({
    yql:
      // select * so the default summary carries summaryfeatures (per-chunk scores).
      `select * from ${SOURCE_SCHEMA} ` +
      `where ownerId contains ${lit(ownerId)}${folderClause(folderId)} and ({targetHits:50}nearestNeighbor(chunk_embeddings, q) or userQuery()${identifierClause(`${text} ${meaning ?? ""}`)})`,
    ...twoTexts(text, meaning),
    "ranking.profile": "hybrid",
    hits: limit,
  });
  return hits.map((h) => {
    const chunks = (h.fields.chunks as string[] | undefined) ?? [];
    const spans = (h.fields.chunkSpans as string[] | undefined) ?? [];
    const picked = pickChunks(h.fields.summaryfeatures ?? {}, chunks.length, chunksPerSource);
    return {
      sourceId: String(h.fields.sourceId ?? ""),
      title: String(h.fields.title ?? ""),
      origin: String(h.fields.origin ?? ""),
      folderIds: (h.fields.folderIds as string[] | undefined) ?? [],
      score: h.relevance,
      chunks: picked.map((i) => ({ text: chunks[i] ?? "", span: spans[i] ?? "" })),
    };
  });
}

/** Read cell labels out of a Vespa tensor summary feature in either JSON rendering. */
function tensorCells(value: unknown): { label: string; value: number }[] {
  if (!value || typeof value !== "object") return [];
  const v = value as { cells?: unknown };
  const cells = v.cells ?? value;
  if (Array.isArray(cells)) {
    return cells.map((c: { address?: Record<string, string>; value?: number }) => ({
      label: Object.values(c.address ?? {})[0] ?? "",
      value: Number(c.value ?? 0),
    }));
  }
  if (cells && typeof cells === "object") {
    return Object.entries(cells as Record<string, number>).map(([label, val]) => ({ label, value: Number(val) }));
  }
  return [];
}

export function pickChunks(features: Record<string, unknown>, count: number, want: number): number[] {
  const order: number[] = [];
  const add = (i: number) => {
    if (Number.isInteger(i) && i >= 0 && i < count && !order.includes(i)) order.push(i);
  };
  const featureKey = (name: string) => Object.keys(features).find((k) => k === name || k.startsWith(`${name}`));
  const vecKey = featureKey("chunk_vector");
  const lexKey = featureKey("chunk_lexical");
  for (const c of tensorCells(vecKey ? features[vecKey] : undefined)) if (c.value > 0) add(Number(c.label));
  const lex = tensorCells(lexKey ? features[lexKey] : undefined).sort((a, b) => b.value - a.value);
  for (const c of lex) if (c.value > 0) add(Number(c.label));
  for (let i = 0; order.length < Math.min(want, count) && i < count; i++) add(i);
  return order.slice(0, want);
}

/** List every page or source docId Vespa holds for a user (used by reindex to delete leftovers). */
export async function listIds(schema: string, ownerId: string): Promise<string[]> {
  const field = schema === SOURCE_SCHEMA ? "sourceId" : "docId";
  const hits = await query({
    yql: `select ${field} from ${schema} where ownerId contains ${lit(ownerId)}`,
    hits: 400,
  });
  return hits.map((h) => String(h.fields[field] ?? ""));
}

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
