import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import YAML from "yaml";
import { CONFIG } from "./config.js";
import { expandFolderIds, readFolders } from "./folders.js";
import { listSourceIds, readMeta } from "./sources.js";
import { PAGE_TYPES, STATES, ensureBrain, type PageType } from "./store.js";
import { PAGE_SCHEMA, deleteDoc, feedDoc, normalizeName, vespaDocId } from "./vespa.js";

export const DOC_ID_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** `[n]: [[docId|Title]]` on its own line. */
const REF_DEF_RE = /^\[(\d+)\]:\s*\[\[([^\]|]+)(?:\|([^\]]*))?\]\]\s*$/;
/** `[anchor text][n]` in prose. */
const REF_USE_RE = /\[([^\][^]+)\]\[(\d+)\]/g;
/** `[^n]: s_<12 hex> L10-24 · 2026-12-07` on its own line. */
const FOOTNOTE_DEF_RE = /^\[\^(\d+)\]:\s*(s_[0-9a-f]{12})\s+(L\d+(?:-\d+)?)\s*[·\-–]\s*(\d{4}-\d{2}-\d{2})\s*$/;
const FOOTNOTE_DEF_LOOSE_RE = /^\[\^(\d+)\]:/;
/** `[^n]` in prose. */
const FOOTNOTE_USE_RE = /\[\^(\d+)\](?!:)/g;

/** Script-owned sections (Tracks, Logbook, Timeline, Led to) live between these markers. */
export const GEN_START = "<!-- generated: do not edit -->";
export const GEN_END = "<!-- /generated -->";
const GEN_BLOCK_RE = /\n*<!-- generated: do not edit -->[\s\S]*?<!-- \/generated -->\n*/g;

/** Kinds whose page is a short summary over children that point at it with partOf. */
export const CONTAINER_KINDS = new Set(["product", "project"]);
export const CONTAINER_WORD_LIMIT = 400;

/** Titles that name nothing; search can't find them and readers can't tell them apart. */
const GENERIC_TITLE = /^(decision|issue|problem|bug|meeting|meeting notes|notes?|discussion|thread|update|status|summary|misc|untitled|todo|question|idea|call|sync)s?$/i;

export interface SourceRef {
  sourceId: string;
  span: string;
}

export interface Footnote extends SourceRef {
  date: string;
}

export interface Page {
  docId: string;
  title: string;
  type: PageType;
  kind: string;
  aliases: string[];
  oneLiner: string;
  identifiers: string[];
  status: string;
  updatedAt: string;
  // thing
  partOf: string;
  owner: string;
  url: string;
  // event
  date: string;
  affects: string[];
  participants: string[];
  causedBy: string[];
  supersedes: string[];
  state: string;
  /** Full body as on disk, including any generated block. */
  body: string;
  /** Body without the generated block: what the agent wrote. */
  prose: string;
  /** Reference number -> target docId. */
  links: Record<string, string>;
  footnotes: Record<string, Footnote>;
  /** Unique source spans cited by the footnotes. */
  sources: SourceRef[];
  path: string;
  contentHash: string;
}

export interface ParseResult {
  page?: Page;
  errors: string[];
}

function asString(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

function asList(v: unknown): string[] {
  if (v == null || v === "") return [];
  return (Array.isArray(v) ? v : [v]).map(asString).filter(Boolean);
}

export function splitFrontmatter(text: string): { data: unknown; body: string } | null {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n?/g, "\n"));
  if (!m) return null;
  return { data: YAML.parse(m[1]!), body: m[2]! };
}

export function stripGenerated(body: string): string {
  return body.replace(GEN_BLOCK_RE, "\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Parse a page file and check everything that can be checked without the rest of the wiki. */
export function parsePage(relPath: string, text: string): ParseResult {
  const errors: string[] = [];
  const fileDocId = relPath.split("/").pop()!.replace(/\.md$/, "");
  const folder = relPath.split("/").slice(-2, -1)[0] ?? "";

  let fm: { data: unknown; body: string } | null;
  try {
    fm = splitFrontmatter(text);
  } catch (e) {
    return { errors: [`frontmatter is not valid YAML: ${(e as Error).message.split("\n")[0]}`] };
  }
  if (!fm || typeof fm.data !== "object" || fm.data === null) return { errors: ["missing YAML frontmatter between --- lines"] };
  const d = fm.data as Record<string, unknown>;

  const docId = asString(d.docId);
  const title = asString(d.title);
  const type = asString(d.type) as PageType;
  const kind = asString(d.kind).toLowerCase();
  const oneLiner = asString(d.oneLiner);
  const status = asString(d.status) || "draft";
  const date = asString(d.date);
  const state = asString(d.state).toLowerCase();

  if (!DOC_ID_RE.test(docId)) errors.push(`docId "${docId}" must be lowercase letters, digits and hyphens`);
  if (docId !== fileDocId) errors.push(`docId "${docId}" must equal the file name "${fileDocId}"`);
  if (!PAGE_TYPES.includes(type)) errors.push(`type "${type}" must be one of ${PAGE_TYPES.join(", ")}`);
  else if (folder !== type) errors.push(`page is in folder "${folder}" but type is "${type}"`);
  if (!kind) errors.push("kind is missing (e.g. tool, person, project, track, ticket, document / decision, meeting, incident, status)");
  if (!title) errors.push("title is missing");
  else if (GENERIC_TITLE.test(title)) errors.push(`title "${title}" is generic — name the specific thing or what happened`);
  const oneLinerWords = wordCount(oneLiner);
  if (!oneLiner) errors.push("oneLiner is missing");
  else if (oneLinerWords < 8 || oneLinerWords > 40) errors.push(`oneLiner has ${oneLinerWords} words; write 8–40 words with the key names`);
  if (!["draft", "validated"].includes(status)) errors.push(`status "${status}" must be draft or validated`);

  const affects = asList(d.affects);
  if (type === "event") {
    if (!DATE_RE.test(date)) errors.push(`event date "${date}" must be YYYY-MM-DD`);
    else if (!docId.startsWith(date)) errors.push(`event docId must start with its date (${date}-…)`);
    if (affects.length === 0) errors.push("event must list the things it affects in `affects`");
    if (kind === "status" && !STATES.includes(state as (typeof STATES)[number])) {
      errors.push(`status event needs state: one of ${STATES.join(", ")}`);
    }
  }
  if (type === "thing" && kind === "track" && !asString(d.partOf)) errors.push("a track needs `partOf: <project docId>`");

  // Body: prose written by the agent, plus an optional generated block owned by the script.
  const body = fm.body.trim();
  const prose = stripGenerated(body);
  const links: Record<string, string> = {};
  const footnotes: Record<string, Footnote> = {};
  const textLines: string[] = [];
  for (const raw of prose.split("\n")) {
    const line = raw.trim();
    const def = REF_DEF_RE.exec(line);
    if (def) {
      if (links[def[1]!]) errors.push(`link [${def[1]}] is defined twice`);
      links[def[1]!] = def[2]!.trim();
      continue;
    }
    const fn = FOOTNOTE_DEF_RE.exec(line);
    if (fn) {
      if (footnotes[fn[1]!]) errors.push(`footnote [^${fn[1]}] is defined twice`);
      footnotes[fn[1]!] = { sourceId: fn[2]!, span: fn[3]!, date: fn[4]! };
      continue;
    }
    if (FOOTNOTE_DEF_LOOSE_RE.test(line)) {
      errors.push(`footnote "${line.slice(0, 60)}" must look like "[^1]: s_0123456789ab L10-24 · 2026-12-07"`);
      continue;
    }
    textLines.push(raw);
  }
  const text2 = textLines.join("\n");

  const usedLinks = new Set<string>();
  for (const m of text2.matchAll(REF_USE_RE)) {
    usedLinks.add(m[2]!);
    if (/^(here|this|this page|link|click here)$/i.test(m[1]!.trim())) errors.push(`anchor text "${m[1]}" for [${m[2]}] must describe the target`);
  }
  for (const n of usedLinks) if (!links[n]) errors.push(`link [${n}] is used but has no definition "[${n}]: [[docId|Title]]"`);
  for (const n of Object.keys(links)) if (!usedLinks.has(n)) errors.push(`link [${n}] is defined but never used`);
  if (/\[\[[^\]]+\]\]/.test(text2)) errors.push("[[wikilinks]] are only allowed in the reference definition lines");

  const usedNotes = new Set<string>();
  for (const m of text2.matchAll(FOOTNOTE_USE_RE)) usedNotes.add(m[1]!);
  for (const n of usedNotes) if (!footnotes[n]) errors.push(`footnote [^${n}] is used but not defined`);
  for (const n of Object.keys(footnotes)) if (!usedNotes.has(n)) errors.push(`footnote [^${n}] is defined but never used`);
  // Restructure events are written by the reconcile script after the owner's approval; there is no source to cite.
  if (Object.keys(footnotes).length === 0 && kind !== "restructure") errors.push("cite the sources: add at least one footnote [^1] with its source span");

  const words = wordCount(text2);
  if (words > CONFIG.pageWordLimit) errors.push(`body has ${words} words; the limit is ${CONFIG.pageWordLimit} — split the page by meaning`);
  if (type === "thing" && CONTAINER_KINDS.has(kind) && words > CONTAINER_WORD_LIMIT) {
    errors.push(`a ${kind} page is a short summary: ${words} words, at most ${CONTAINER_WORD_LIMIT} — move detail to its tracks (partOf)`);
  }

  const seen = new Set<string>();
  const sources: SourceRef[] = [];
  for (const f of Object.values(footnotes)) {
    const key = `${f.sourceId} ${f.span}`;
    if (!seen.has(key)) {
      seen.add(key);
      sources.push({ sourceId: f.sourceId, span: f.span });
    }
  }

  const page: Page = {
    docId,
    title,
    type,
    kind,
    aliases: asList(d.aliases),
    oneLiner,
    identifiers: asList(d.identifiers),
    status,
    updatedAt: asString(d.updatedAt),
    partOf: asString(d.partOf),
    owner: asString(d.owner),
    url: asString(d.url),
    date,
    affects,
    participants: asList(d.participants),
    causedBy: asList(d.causedBy),
    supersedes: asList(d.supersedes),
    state,
    body,
    prose,
    links,
    footnotes,
    sources,
    path: relPath,
    contentHash: createHash("sha256").update(text).digest("hex"),
  };
  return { page, errors };
}

export interface WikiScan {
  pages: Map<string, Page>;
  /** relPath -> problems */
  errors: Map<string, string[]>;
}

export function listPageFiles(userId: string): string[] {
  const p = ensureBrain(userId);
  const out: string[] = [];
  for (const t of readdirSync(p.wiki)) {
    const dir = join(p.wiki, t);
    if (!statSync(dir).isDirectory()) continue;
    for (const f of readdirSync(dir)) if (f.endsWith(".md")) out.push(relative(p.root, join(dir, f)));
  }
  // Stray .md files directly under wiki/ are reported by scanWiki.
  for (const f of readdirSync(p.wiki)) if (f.endsWith(".md")) out.push(relative(p.root, join(p.wiki, f)));
  return out.sort();
}

/** Parse and cross-check every page: duplicate ids, link targets, source ids, event references. */
export function scanWiki(userId: string): WikiScan {
  const p = ensureBrain(userId);
  const pages = new Map<string, Page>();
  const errors = new Map<string, string[]>();
  const add = (path: string, msg: string) => errors.set(path, [...(errors.get(path) ?? []), msg]);
  const sourceIds = new Set(listSourceIds(userId));

  for (const rel of listPageFiles(userId)) {
    const { page, errors: errs } = parsePage(rel, readFileSync(join(p.root, rel), "utf8"));
    for (const e of errs) add(rel, e);
    if (!page) continue;
    if (pages.has(page.docId)) add(rel, `docId "${page.docId}" is also used by ${pages.get(page.docId)!.path}`);
    else pages.set(page.docId, page);
  }
  const expect = (page: Page, field: string, ids: string[], type?: PageType) => {
    for (const id of ids) {
      const target = pages.get(id);
      if (!target) add(page.path, `${field}: "${id}" is not a page`);
      else if (type && target.type !== type) add(page.path, `${field}: "${id}" must be a ${type}, not a ${target.type}`);
    }
  };
  for (const page of pages.values()) {
    for (const [n, target] of Object.entries(page.links)) {
      if (!pages.has(target)) add(page.path, `link [${n}] points to "${target}", which is not a page`);
    }
    for (const [n, f] of Object.entries(page.footnotes)) {
      if (!sourceIds.has(f.sourceId)) add(page.path, `footnote [^${n}]: source ${f.sourceId} does not exist in raw/`);
    }
    if (page.type === "event") {
      expect(page, "affects", page.affects, "thing");
      expect(page, "causedBy", page.causedBy, "event");
      expect(page, "supersedes", page.supersedes, "event");
    } else if (page.partOf) {
      expect(page, "partOf", [page.partOf], "thing");
    }
  }
  // partOf must form a tree.
  for (const page of pages.values()) {
    const seen = new Set<string>([page.docId]);
    let cur = page.partOf;
    while (cur) {
      if (seen.has(cur)) {
        add(page.path, `partOf forms a loop through "${cur}"`);
        break;
      }
      seen.add(cur);
      cur = pages.get(cur)?.partOf ?? "";
    }
  }
  return { pages, errors };
}

/** Text used for the page's single embedding: title, one-liner and prose without any link or citation syntax. */
export function embedText(page: Page): string {
  const body = page.prose
    .split("\n")
    .filter((l) => !REF_DEF_RE.test(l.trim()) && !FOOTNOTE_DEF_LOOSE_RE.test(l.trim()))
    .join("\n")
    .replace(REF_USE_RE, "$1")
    .replace(FOOTNOTE_USE_RE, "")
    .replace(/[#*_`>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${page.title}. ${page.oneLiner}\n\n${body}`;
}

/** A page belongs to every folder (and ancestor) of every source it cites. */
export function pageFolderIds(userId: string, page: Page, folders = readFolders(userId)): string[] {
  const direct = new Set<string>();
  for (const s of page.sources) for (const id of readMeta(userId, s.sourceId)?.folderIds ?? []) direct.add(id);
  return expandFolderIds(userId, [...direct], folders);
}

const dayMs = (date: string) => (DATE_RE.test(date) ? Date.parse(`${date}T00:00:00Z`) : 0);

export async function syncPage(userId: string, page: Page): Promise<void> {
  await feedDoc(PAGE_SCHEMA, vespaDocId(userId, page.docId), {
    docId: page.docId,
    ownerId: userId,
    orgId: CONFIG.orgId,
    workspaceId: CONFIG.workspaceId,
    title: page.title,
    aliases: page.aliases,
    nameKeys: [...new Set([page.title, ...page.aliases, page.docId.replace(/-/g, " ")].map(normalizeName).filter(Boolean))],
    pageType: page.type,
    kind: page.kind,
    identifiers: [...new Set(page.identifiers.map((i) => i.toLowerCase()))],
    affects: page.affects,
    participants: page.participants,
    causedBy: page.causedBy,
    supersedes: page.supersedes,
    partOf: page.partOf,
    state: page.state,
    date: dayMs(page.date),
    folderIds: pageFolderIds(userId, page),
    oneLiner: page.oneLiner,
    body: page.body,
    embedText: embedText(page),
    links: page.links,
    sources: page.sources,
    status: page.status,
    path: page.path,
    contentHash: page.contentHash,
    updatedAt: dayMs(page.updatedAt) || Date.now(),
  });
}

export async function unsyncPage(userId: string, docId: string): Promise<void> {
  await deleteDoc(PAGE_SCHEMA, vespaDocId(userId, docId));
}

/** Regenerate index.md: one line per page, grouped by type and kind (mechanical, never written by the LLM). */
export function writeIndex(userId: string, pages: Iterable<Page>): void {
  const p = ensureBrain(userId);
  const all = [...pages];
  const lines = ["# Index", "", "_Generated by the system after every build. Do not edit._", ""];
  for (const t of PAGE_TYPES) {
    const ofType = all.filter((pg) => pg.type === t);
    if (!ofType.length) continue;
    lines.push(`## ${t === "thing" ? "Things" : "Events"} (${ofType.length})`, "");
    const kinds = [...new Set(ofType.map((pg) => pg.kind))].sort();
    for (const k of kinds) {
      lines.push(`### ${k}`, "");
      const list = ofType
        .filter((pg) => pg.kind === k)
        .sort((a, b) => (t === "event" ? b.date.localeCompare(a.date) : a.title.localeCompare(b.title)));
      for (const pg of list) {
        const aka = pg.aliases.length ? ` _(also: ${pg.aliases.join(", ")})_` : "";
        const when = t === "event" ? `${pg.date} · ` : "";
        lines.push(`- ${when}[[${pg.docId}|${pg.title}]] — ${pg.oneLiner}${aka}`);
      }
      lines.push("");
    }
  }
  writeFileSync(p.index, lines.join("\n"));
}

export function readPageFile(userId: string, docId: string): { path: string; text: string } | null {
  if (!DOC_ID_RE.test(docId)) return null;
  const p = ensureBrain(userId);
  for (const t of PAGE_TYPES) {
    const file = join(p.wiki, t, `${docId}.md`);
    if (existsSync(file)) return { path: relative(p.root, file), text: readFileSync(file, "utf8") };
  }
  return null;
}
