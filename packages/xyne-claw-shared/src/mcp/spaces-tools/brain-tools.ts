/**
 * The second brain as Spaces tools: the run's user's own wiki (pages compiled from their calls'
 * transcripts and other sources), its raw sources and its folders. The backend's
 * /api/vespaSearch/claw/brain/* routes build every query with the caller's workspace, org and
 * access and answer the stored text encrypted for Claw; under the data plane's call record it
 * arrives opened. These tools only shape it for the model.
 *
 * Every result stays in the conversation for the rest of the run, so results are kept short: long
 * generated sections are trimmed, and a search lists (never reopens) the pages the agent says it
 * has already read (`seen`).
 */
import { spacesFetch } from "../xyne-spaces-client.js";
import { errMsg } from "../errors.js";
import type { ToolDef } from "./xyne-spaces-tools.js";

type ToolResult = Awaited<ReturnType<ToolDef["handler"]>>;

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

const BASE = "/api/vespaSearch/claw/brain";
const DOC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:~-]{0,199}$/;
const SOURCE_ID_RE = /^s_[0-9a-f]{12}$/;

/** A brain route's answer; a refusal keeps the backend's own message. */
export async function brainFetch<T>(path: string, body?: unknown): Promise<T> {
  try {
    const init = body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) };
    return (await spacesFetch(`${BASE}${path}`, init, undefined, { sessionFallback: false })) as T;
  } catch (e) {
    const json = /^Spaces API \d+: (\{.*\})$/s.exec(e instanceof Error ? e.message : "")?.[1];
    let message: unknown;
    try {
      message = json ? (JSON.parse(json) as { error?: unknown }).error : undefined;
    } catch {
      /* a cut-off body keeps the original message */
    }
    throw typeof message === "string" && message ? Object.assign(new Error(message), { status: (e as { status?: unknown }).status }) : e;
  }
}

const notFound = (e: unknown): boolean => (e as { status?: unknown } | null)?.status === 404;

// ── Shapes ───────────────────────────────────────────────────────────────────

interface PageHit {
  docId?: string;
  title?: string;
  oneLiner?: string;
  /** thing | event */
  pageType?: string;
  /** free label: person, ticket, project … / decision, incident, status … */
  kind?: string;
  /** events: epoch ms of the day it happened */
  date?: number;
  state?: string;
  /** epoch ms of the last change */
  updatedAt?: number;
  status?: string;
}

/** A page's references are docIds; a list may arrive as one string. */
type Refs = string | string[];

interface Page extends PageHit {
  body?: string;
  aliases?: Refs;
  identifiers?: Refs;
  /** number -> docId; behind the encryption gateway it arrives as the JSON of that map */
  links?: string | Record<string, string>;
  /** a track's project */
  partOf?: string;
  /** an event's things, causes, the events it replaces, and its people */
  affects?: Refs;
  causedBy?: Refs;
  supersedes?: Refs;
  participants?: Refs;
  /** set on a channel wiki page */
  channelId?: string;
}

/** Enough to name a page: from "Linked from" and the titles route. */
interface PageRef {
  docId?: string;
  title?: string;
  pageType?: string;
  kind?: string;
  date?: number;
}

interface PageRead {
  page: Page;
  linkedFrom: PageRef[];
  linkedFromTotal: number;
}

interface SourceHit {
  sourceId?: string;
  title?: string;
  chunks?: { text: string; span: string }[];
}

interface SourceRead {
  source: { sourceId?: string; title?: string; synopsis?: string; origin?: string; url?: string; ingestedAt?: number };
  chunks: { text: string; span: string }[];
  from: number;
  to: number;
  total: number;
}

// ── Formatting ───────────────────────────────────────────────────────────────

const PASSAGE_CHARS = 900;
/** Entries shown per generated list (Timeline, Logbook, Tickets …) unless full=true. */
const GENERATED_ITEMS = 12;
/** Rows shown of a generated table (a product's Tracks) unless full=true. */
const GENERATED_ROWS = 25;

const day = (ms?: number): string => (ms ? new Date(ms).toISOString().slice(0, 10) : "");

function label(h: PageHit): string {
  const type = h.pageType ?? "page";
  const parts = [h.kind ? `${type}/${h.kind}` : type];
  if (h.date) parts.push(day(h.date));
  if (h.state) parts.push(h.state);
  // Things describe the current state; one not updated for 6 months may no longer be true.
  if (h.pageType === "thing" && h.updatedAt && Date.now() - h.updatedAt > 180 * 86_400_000) parts.push(`may be outdated (last updated ${day(h.updatedAt)})`);
  parts.push(h.status === "validated" ? "reviewed by the user" : "unreviewed");
  return parts.join(", ");
}

const wikiLink = (s: string): string => s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2 ($1)").replace(/\[\[([^\]|]+)\]\]/g, "$1");

/**
 * The generated sections (Timeline, Logbook, Tracks, Tickets) list every related event with a
 * one-sentence summary, which is most of a busy page. Keep the newest entries as date + title +
 * docId (the event page holds the rest) and say how many were left out.
 */
export function compactBody(body: string, full: boolean): string {
  const out: string[] = [];
  let inGenerated = false;
  let items = 0;
  let rows = 0;
  let hidden = 0;
  const flush = () => {
    if (hidden) out.push(`- … ${hidden} older not shown (spaces-brain-read-page with full=true lists all)`);
    hidden = 0;
  };
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (/^<!-- generated/.test(line)) {
      inGenerated = true;
      continue;
    }
    if (/^<!-- \/generated/.test(line)) {
      flush();
      inGenerated = false;
      continue;
    }
    // Reference definitions ([n]: [[docId|Title]]) are listed as "Links" below.
    if (/^\[\d+\]:\s*\[\[/.test(line)) continue;
    if (!inGenerated) {
      out.push(raw);
      continue;
    }
    if (line.startsWith("#")) {
      flush();
      items = 0;
      rows = 0;
      out.push(raw);
    } else if (line.startsWith("- ")) {
      if (full || items < GENERATED_ITEMS) out.push(wikiLink(full ? raw : raw.replace(/\]\]\s+—\s+.*$/, "]]")));
      else hidden++;
      items++;
    } else if (line.startsWith("|") && !/^\|[\s|:-]+\|$/.test(line) && rows++ >= GENERATED_ROWS + 1 && !full) {
      hidden++;
    } else {
      out.push(wikiLink(raw));
    }
  }
  flush();
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** A page's link map, from the plain map or from its JSON (how it arrives behind the gateway). */
export function linksOf(links: Page["links"]): Record<string, string> {
  if (links && typeof links === "object") return links;
  if (typeof links !== "string" || !links) return {};
  try {
    const parsed: unknown = JSON.parse(links);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** A list field as a list: absent is empty, one string is one item. */
function refList(value: Refs | undefined): string[] {
  if (Array.isArray(value)) return value.filter((v) => typeof v === "string" && v.trim() !== "");
  return typeof value === "string" && value.trim() ? [value] : [];
}

/** Titles of referenced pages, by docId (from the titles route). */
export type Titles = ReadonlyMap<string, PageRef>;

/** Every page a page refers to: its links, its project, and an event's things, causes, replaced events and people. */
export function referencedIds(page: Page): string[] {
  return [
    ...Object.values(linksOf(page.links)),
    ...refList(page.partOf),
    ...refList(page.affects),
    ...refList(page.causedBy),
    ...refList(page.supersedes),
    ...refList(page.participants),
  ];
}

/** The titles of the pages these pages refer to, in one call. Without them the ids are shown alone. */
async function titlesFor(pages: Page[], scope: string | undefined): Promise<Titles> {
  const ids = [...new Set(pages.flatMap(referencedIds))].filter((id) => DOC_ID_RE.test(id)).slice(0, 100);
  if (!ids.length) return new Map();
  try {
    const res = await brainFetch<{ pages: PageRef[] }>("/titles", { docIds: ids, ...(scope ? { scope } : {}) });
    return new Map(res.pages.filter((p) => p.docId).map((p) => [p.docId!, p]));
  } catch {
    return new Map();
  }
}

/** A page by title and docId ("Vespa (vespa)"), or its docId alone when its title is unknown. */
function named(docId: string, titles: Titles): string {
  const title = titles.get(docId)?.title;
  return title && title !== docId ? `${title} (${docId})` : docId;
}

function refLine(name: string, ids: string[], titles: Titles): string[] {
  return ids.length ? [`${name}: ${ids.map((id) => named(id, titles)).join(", ")}`] : [];
}

/**
 * A page as the model reads it: what it is, its prose with footnotes and trimmed generated
 * sections, then everything it refers to (by title and docId) and the pages linking to it.
 */
export function renderPage(read: PageRead, full: boolean, titles: Titles = new Map()): string {
  const { page } = read;
  const links = Object.entries(linksOf(page.links))
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([n, target]) => `[${n}] ${named(target, titles)}`);
  const linkedFrom = read.linkedFrom.map((p) => (p.title && p.docId ? `${p.title} (${p.docId})` : (p.docId ?? "")));
  const more = read.linkedFromTotal - read.linkedFrom.length;
  const aliases = refList(page.aliases);
  const identifiers = refList(page.identifiers);
  // Footnotes ([^n]: s_… L… · date) already name every source span, so no separate Sources list.
  return [
    `# ${page.title ?? page.docId} (${label(page)})`,
    page.oneLiner ?? "",
    ...(page.channelId ? [`From the channel wiki (channel ${page.channelId}).`] : []),
    ...(aliases.length ? [`Also called: ${aliases.join(", ")}`] : []),
    ...(identifiers.length ? [`Identifiers: ${identifiers.join(", ")}`] : []),
    "",
    compactBody(page.body ?? "", full),
    "",
    `Links: ${links.length ? links.join(", ") : "none"}`,
    ...refLine("Part of", refList(page.partOf), titles),
    ...refLine("Affects", refList(page.affects), titles),
    ...refLine("Caused by", refList(page.causedBy), titles),
    ...refLine("Supersedes", refList(page.supersedes), titles),
    ...refLine("Participants", refList(page.participants), titles),
    `Linked from: ${linkedFrom.join(", ") || "nothing"}${more > 0 ? ` (+${more} more)` : ""}`,
  ].join("\n");
}

/** A source chunk without the "title > heading" header the indexer adds, capped. */
function passage(chunkText: string): string {
  const parts = chunkText.split("\n");
  const body = (parts.length >= 2 && parts[1] === "" ? parts.slice(2).join("\n") : chunkText).trim() || chunkText;
  return body.length > PASSAGE_CHARS ? `${body.slice(0, PASSAGE_CHARS)}…` : body;
}

/**
 * A source's chunks as numbered lines. Each chunk is lines `L<a>-<b>` of the source after a
 * two-line header (the source title with the section path, then a blank line); a long run of lines
 * may be several chunks with the same span (cut by length), joined before the lines are counted
 * from `a`. Only lines `from`..`to` are kept.
 */
export function sourceLines(read: Pick<SourceRead, "chunks" | "from" | "to">): string[] {
  const runs: { start: number; end: number; text: string }[] = [];
  let prev = "";
  for (const c of read.chunks) {
    const m = /^L(\d+)-(\d+)$/.exec(c.span);
    if (!m) continue;
    const parts = c.text.split("\n");
    const body = parts.length >= 2 && parts[1] === "" ? parts.slice(2).join("\n") : c.text;
    if (c.span === prev && runs.length) runs[runs.length - 1]!.text += body;
    else runs.push({ start: Number(m[1]), end: Number(m[2]), text: body });
    prev = c.span;
  }
  const lines: string[] = [];
  for (const run of runs) {
    const texts = run.text.split("\n");
    for (let n = run.start; n <= run.end; n++) if (n >= read.from && n <= read.to) lines.push(`L${n}: ${texts[n - run.start] ?? ""}`);
  }
  return lines;
}

const intArg = (v: unknown): number | undefined => {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};
const strArg = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

// ── Tools ────────────────────────────────────────────────────────────────────

const OPEN_DEFAULT = 3;

/** The `scope` argument: which brains to read. */
const SCOPE_PROPERTY = {
  type: "string",
  enum: ["all", "calls", "channels"],
  description: "Which brain: 'calls' (the user's own, from the calls they were in), 'channels' (the channel wiki of the channels they are in), or 'all' (default).",
} as const;

function scopeArg(args: Record<string, unknown>): "all" | "calls" | "channels" | undefined {
  const v = strArg(args["scope"]).toLowerCase();
  return v === "all" || v === "calls" || v === "channels" ? v : undefined;
}

export const spacesBrainSearch: ToolDef = {
  name: "spaces-brain-search",
  description: [
    "Search the user's second brain: a wiki compiled from the transcripts of the calls they were in, plus the channel wiki of the channels they are in, with the raw sources behind both. `scope` picks one: 'calls', 'channels', or 'all' (default).",
    "Returns matching wiki pages (docId, title, one-line summary), the top few of them already opened in full (prose, footnotes, newest timeline), and the best matching passages from the raw sources, with line spans.",
    "Use it when the user asks about their own work, projects, people, decisions or meetings. Usually the opened pages answer the question: answer from them directly. Product and project overview pages are listed but not opened.",
    "Write two queries for one search: `keywords` are matched word for word (names, ticket keys, error strings, product and feature names as they would appear on a page), `meaning` is one full sentence of what you want to find, matched by meaning (it finds pages that use other words for it). Example: keywords 'XOR', meaning 'what XOR is and which Xyne features use it'.",
    "Results are ranked by match, not by how specific they are: the broad product or component page often comes first, while the detail sits in a narrower page lower down (a how-to, failures, incident or ticket page).",
    "If the opened pages don't answer it, open the listed page whose summary names the exact thing asked with spaces-brain-read-page, or follow a link from an opened page, before searching again: a narrower follow-up search often misses what those pages already link to.",
    "Pass the docIds of the pages you have already read as `seen`: they are listed, not opened again.",
    "The wiki is built from older sources forward, so recent calls may exist only as raw sources: when the answer is in a source passage and no page covers it, read that source with spaces-brain-read-source.",
    "When you answer from it, cite the page titles, and the source spans for exact facts.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      keywords: {
        type: "string",
        description: "Exact words to match: names, ticket keys, error strings, product or feature names, as they would be written on a page. Short, e.g. 'XOR' or 'Zero xyne-sync'.",
      },
      meaning: {
        type: "string",
        description: "One full sentence of what you are looking for, matched by meaning, e.g. 'why the team replaced Zero with its own sync engine and when'.",
      },
      folder: { type: "string", description: "Optional: only this folder and its subfolders, by folder docId or path. See spaces-brain-folders." },
      exact: {
        type: "boolean",
        description: "Optional: exact search, like grep. Only pages and sources containing `keywords` as an exact phrase (case-insensitive); meaning is ignored. Use it for an exact name, error string or quote; combine with folder to search one folder.",
      },
      limit: { type: "number", description: "Max pages to return (default 6, max 20)." },
      offset: { type: "number", description: "Skip this many pages (paging; sources come with the first page only)." },
      open: { type: "number", description: `How many of the top pages to open in full in this same call (default ${OPEN_DEFAULT}, max 5, 0 for the list only).` },
      seen: { type: "array", items: { type: "string" }, description: "docIds of pages already read in this conversation: listed, not opened again." },
      scope: SCOPE_PROPERTY,
    },
    required: ["keywords", "meaning"],
  },
  userOnly: true,
  async handler(args) {
    const meaning = strArg(args["meaning"]);
    const keywords = strArg(args["keywords"]) || meaning;
    if (!keywords) return err("spaces-brain-search needs keywords and a meaning sentence.");
    const folder = strArg(args["folder"]);
    const seen = Array.isArray(args["seen"]) ? (args["seen"] as unknown[]).map((s) => String(s).trim()).filter((s) => DOC_ID_RE.test(s)).slice(0, 100) : [];
    const limit = intArg(args["limit"]);
    const offset = intArg(args["offset"]);
    const open = intArg(args["open"]);
    const scope = scopeArg(args);
    try {
      const res = await brainFetch<{ totalCount: number; pages: PageHit[]; sources: SourceHit[]; opened: PageRead[] }>("/search", {
        keywords: keywords.slice(0, 500),
        ...(meaning && meaning !== keywords ? { meaning: meaning.slice(0, 2000) } : {}),
        ...(folder ? { folder } : {}),
        ...(args["exact"] === true ? { exact: true } : {}),
        ...(limit !== undefined ? { limit: Math.min(Math.max(limit, 1), 20) } : {}),
        ...(offset !== undefined ? { offset: Math.min(Math.max(offset, 0), 200) } : {}),
        ...(open !== undefined ? { open: Math.min(Math.max(open, 0), 5) } : {}),
        ...(seen.length ? { seen } : {}),
        ...(scope ? { scope } : {}),
      });
      const { pages, sources, opened } = res;
      if (!pages.length && !sources.length) return ok(`Nothing in the user's second brain matches "${keywords}"${folder ? ` in folder ${folder}` : ""}.`);
      const openedIds = new Set(opened.map((o) => o.page.docId));
      const seenIds = new Set(seen.map((s) => s.toLowerCase()));
      const lines: string[] = [];
      if (pages.length) {
        lines.push("Wiki pages:");
        for (const h of pages) {
          if (openedIds.has(h.docId)) lines.push(`- ${h.docId} — ${h.title} (${label(h)}): opened below`);
          else if (seenIds.has((h.docId ?? "").toLowerCase())) lines.push(`- ${h.docId} (already read)`);
          else lines.push(`- ${h.docId} — ${h.title} (${label(h)}): ${h.oneLiner ?? ""}`);
        }
        const next = (offset ?? 0) + pages.length;
        if (next < res.totalCount) lines.push(`(more pages: call again with offset=${next})`);
      }
      const passages = sources.flatMap((s) => (s.chunks ?? []).map((c) => ({ s, c })));
      if (passages.length) {
        lines.push("", "Source passages (raw sources; read one in full with spaces-brain-read-source):");
        for (const { s, c } of passages) lines.push(`- ${s.title ?? s.sourceId} [${s.sourceId} ${c.span}]:\n${passage(c.text)}`);
      }
      const titles = await titlesFor(opened.map((o) => o.page), scope);
      for (const o of opened) lines.push("", `=== Opened page: ${o.page.docId} ===`, renderPage(o, false, titles));
      lines.push(
        "",
        opened.length
          ? "The opened pages are complete: answer from them. Call spaces-brain-read-page only for another listed page or a linked page you still need."
          : "Call spaces-brain-read-page with a page docId, or spaces-brain-read-source with a source id (s_…), to read it in full.",
      );
      return ok(lines.join("\n"));
    } catch (e) {
      if (notFound(e) && folder) return err(`${errMsg(e)}`);
      return err(`Second brain search failed: ${errMsg(e)}`);
    }
  },
};

export const spacesBrainReadPage: ToolDef = {
  name: "spaces-brain-read-page",
  description: [
    "Read one page of the user's second brain in full, by docId (from spaces-brain-search or from another page's links).",
    "Links in the page body look like [anchor text][n]; the 'Links' list maps each n to the page (title and docId) you can read next.",
    "After the body, the page lists everything it refers to by title and docId: Part of (a track's project), Affects (the things an event changed), Caused by, Supersedes, Participants; and Linked from (the pages that link to it). Read any of them by docId.",
    "Facts carry footnotes [^n] whose lines at the bottom give the source and date; quote the date when the fact may have changed (status, owners).",
    "Project pages end with a generated Tracks table (current state of each track, as of a date) and a Logbook (events, newest first).",
    "Broad pages (product, component) are overviews: when the question asks for specifics, follow their links to the narrower pages instead of answering from the overview.",
    "A page titled or summarised as a duplicate or pointer only says where the content lives: read its link once. If that page points back, stop and use spaces-brain-search instead.",
    "Timeline and Logbook show the newest entries by title; read an event's docId for its details, or pass full=true for every entry.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      docId: { type: "string", description: "Page docId, e.g. 'self-attention'." },
      full: { type: "boolean", description: "List every Timeline/Logbook entry with its summary, and every backlink (default false)." },
      scope: SCOPE_PROPERTY,
    },
    required: ["docId"],
  },
  userOnly: true,
  async handler(args) {
    const docId = strArg(args["docId"]);
    const full = args["full"] === true || args["full"] === "true";
    if (SOURCE_ID_RE.test(docId)) return err(`"${docId}" is a source id, not a page: read it with spaces-brain-read-source.`);
    if (!DOC_ID_RE.test(docId)) return err(`"${docId}" is not a valid page docId.`);
    try {
      const scope = scopeArg(args);
      const read = await brainFetch<PageRead>(`/page?docId=${encodeURIComponent(docId)}${full ? "&full=true" : ""}${scope ? `&scope=${scope}` : ""}`);
      return ok(renderPage(read, full, await titlesFor([read.page], scope)));
    } catch (e) {
      if (notFound(e)) return err(`The user's second brain has no page "${docId}".`);
      return err(`Second brain read failed: ${errMsg(e)}`);
    }
  },
};

export const spacesBrainReadSource: ToolDef = {
  name: "spaces-brain-read-source",
  description: [
    "Read a raw source of the user's second brain (a call transcript, a thread, an uploaded document) by its source id (s_ followed by 12 hex characters), as numbered lines.",
    "Source ids appear in spaces-brain-search 'Source passages' and in page footnotes. Use it when no wiki page covers the source yet, or to check a footnote.",
    "Returns up to 400 lines; pass from/to to read another part of a long source.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      sourceId: { type: "string", description: "Source id, e.g. 's_8bc0732b6ef4'." },
      from: { type: "number", description: "First line to read (default 1)." },
      to: { type: "number", description: "Last line to read (default from + 399)." },
      scope: SCOPE_PROPERTY,
    },
    required: ["sourceId"],
  },
  userOnly: true,
  async handler(args) {
    const sourceId = strArg(args["sourceId"]).toLowerCase();
    if (!SOURCE_ID_RE.test(sourceId)) return err(`"${sourceId}" is not a source id (s_ followed by 12 hex characters).`);
    const from = intArg(args["from"]);
    const to = intArg(args["to"]);
    const scope = scopeArg(args);
    const qs = new URLSearchParams({
      sourceId,
      ...(from && from > 0 ? { from: String(from) } : {}),
      ...(to && to > 0 ? { to: String(to) } : {}),
      ...(scope ? { scope } : {}),
    });
    try {
      const read = await brainFetch<SourceRead>(`/source?${qs.toString()}`);
      const { source } = read;
      const out = [
        `# ${source.title ?? source.sourceId}`,
        [source.origin, day(source.ingestedAt), source.url].filter(Boolean).join(" · "),
        ...(source.synopsis ? [`Summary: ${source.synopsis}`] : []),
        `Lines ${read.from}-${read.to} of ${read.total}:`,
        "",
        ...sourceLines(read),
        ...(read.to < read.total ? ["", `(more: call spaces-brain-read-source with from=${read.to + 1})`] : []),
      ];
      return ok(out.join("\n"));
    } catch (e) {
      if (notFound(e)) return err(`The user's second brain has no source "${sourceId}".`);
      return err(`Second brain read failed: ${errMsg(e)}`);
    }
  },
};

export const spacesBrainFolders: ToolDef = {
  name: "spaces-brain-folders",
  description:
    "List the folders in the user's second brain, with their docIds and paths. Pass a folder to spaces-brain-search to search only inside it.",
  inputSchema: { type: "object", properties: { scope: SCOPE_PROPERTY } },
  userOnly: true,
  async handler(args) {
    const scope = scopeArg(args);
    try {
      const { folders } = await brainFetch<{ folders: { folderId?: string; path?: string; name?: string }[] }>(`/folders${scope ? `?scope=${scope}` : ""}`);
      if (!folders.length) return ok("The user's second brain has no folders; everything is at the top level.");
      const sorted = [...folders].sort((a, b) => (a.path ?? a.name ?? "").localeCompare(b.path ?? b.name ?? ""));
      return ok(sorted.map((f) => `- ${f.folderId}  ${f.path ?? f.name ?? ""}`).join("\n"));
    } catch (e) {
      return err(`Listing folders failed: ${errMsg(e)}`);
    }
  },
};

/** The brain tools, in their listing order. */
export const brainTools: readonly ToolDef[] = [spacesBrainSearch, spacesBrainReadPage, spacesBrainReadSource, spacesBrainFolders];

