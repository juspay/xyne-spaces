// A brain page is a markdown file with YAML frontmatter, written by the compile agent. This module
// parses one and checks everything that can be checked without the rest of the brain (parsePage), and
// cross-checks a set of pages (checkPages). Ported from apps/second-brain/src/pages.ts; the only change
// in the format is that a footnote names its source without line numbers.
import { createHash } from "node:crypto";
import { isName, NAME_MAX, PAGE_ID_RE } from "./ids.js";
import { readHeader, type HeaderValue } from "./header.js";

export const PAGE_TYPES = ["thing", "event"] as const;
export type PageType = (typeof PAGE_TYPES)[number];
export const STATES = ["not-started", "in-progress", "blocked", "in-review", "done", "dropped"] as const;

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** `[n]: [[slug|Title]]` on its own line. */
const REF_DEF_RE = /^\[(\d+)\]:\s*\[\[([^\]|]+)(?:\|([^\]]*))?\]\]\s*$/;
/** `[anchor text][n]` in prose. */
const REF_USE_RE = /\[([^\][^]+)\]\[(\d+)\]/g;
/** `[^n]: s_<12 hex> · 2026-12-07`, with an optional line span after the id (`s_… L10-24 · …`). */
const FOOTNOTE_DEF_RE = /^\[\^(\d+)\]:\s*(s_[0-9a-f]{12})(?:\s+(L\d+(?:-\d+)?))?\s*[·\-–]\s*(\d{4}-\d{2}-\d{2})\s*$/;
const FOOTNOTE_DEF_LOOSE_RE = /^\[\^(\d+)\]:/;
/** `[^n]` in prose. */
const FOOTNOTE_USE_RE = /\[\^(\d+)\](?!:)/g;

/** Generated sections (Tracks, Logbook, Timeline, Led to) live between these markers. */
export const GEN_START = "<!-- generated: do not edit -->";
export const GEN_END = "<!-- /generated -->";
/** Kinds whose page is a short summary over children that point at it with partOf. */
export const CONTAINER_KINDS = new Set(["product", "project"]);
export const CONTAINER_WORD_LIMIT = 250;
/** Kinds that describe one area or piece of a product; kept short and split when they grow. */
export const PART_KINDS = new Set(["track", "component", "tool"]);
export const PART_WORD_LIMIT = 600;
export const PAGE_WORD_LIMIT = 1200;

/** The fixed kinds (search filters on them, so the agent never invents one). */
export const THING_KINDS = [
  "product", "project", "track", "component", "ticket", "document", "concept", "tool", "team", "customer", "meeting-series", "person",
] as const;
export const EVENT_KINDS = ["decision", "meeting", "incident", "release", "change", "status", "milestone", "restructure"] as const;

/** A `##` heading with a date in it ("## Rollout (2026-09-04)"): never on a thing page. */
const DATED_HEADING_RE = /^##+\s.*\b\d{4}-\d{2}(-\d{2})?\b/m;

/** Titles that name nothing; search can't find them and readers can't tell them apart. */
const GENERIC_TITLE = /^(decision|issue|problem|bug|meeting|meeting notes|notes?|discussion|thread|update|status|summary|misc|untitled|todo|question|idea|call|sync)s?$/i;

export interface Footnote {
  sourceId: string;
  /** Line span when the footnote gives one; pages cite sources without line numbers. */
  span: string;
  date: string;
}

export interface Page {
  /** The page's slug, as its file says it. The backend, which can't read it, has the page's id here. */
  slug: string;
  /** What a link to the page names, where `slug` is an id: a placeholder for the sealed slug. */
  linkName?: string;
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
  /** What `owner` is matched by, where names are sealed (the backend): then `participants` and a person's `aliases` hold such keys too. */
  ownerKey?: string;
  url: string;
  // event
  date: string;
  affects: string[];
  participants: string[];
  causedBy: string[];
  supersedes: string[];
  state: string;
  /** The whole body, generated block included. */
  body: string;
  /** The body without the generated block: what the agent wrote. */
  prose: string;
  /** Reference number → target slug. */
  links: Record<string, string>;
  footnotes: Record<string, Footnote>;
  /** The sources the footnotes cite, each once. */
  sourceIds: string[];
  /** `<type>/<slug>.md`. */
  path: string;
  contentHash: string;
}

export interface ParseResult {
  page?: Page;
  errors: string[];
}

function asString(v: HeaderValue | undefined): string {
  return String(v ?? "").trim();
}

/** Whether `day` is a day of the calendar, YYYY-MM-DD, in this century: dates are stored readable, so only real ones are. */
export function isRealDay(day: string): boolean {
  if (!DATE_RE.test(day) || !day.startsWith("20")) return false;
  const time = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(day);
}

/** The start or end of a code block. */
const FENCE_RE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
/** Code within a line; or what starts none: an escaped character, or backticks with no pair on the line. */
const INLINE_CODE_RE = /\\.|(`{1,3})(?!`).*?(?<!`)\1(?!`)|`+/g;
/** A code block drawn as a diagram, or one whose language is written so that it could be (escaped). */
const DIAGRAM_RE = /mermaid|[\\&]/i;
/** An image or an address in a diagram: drawing it would load them. */
const DIAGRAM_OUTSIDE_RE = /\/\/|\bimg\b|url\(/i;
/** An HTML tag. It may go on over lines, not over an empty one. */
const TAG_RE = /<[a-z!/](?:[^<>\n]|\n(?![ \t]*\n))*>/i;
/** `[name]: address` on a line of its own, also in a list or a quote. */
const LINK_ADDRESS_RE = /^[ \t]*(?:(?:[-+*>]|\d+[.)])[ \t]*)*\[[^[\]]+\]:/m;

/**
 * What a page's text may not have: images, HTML and links that leave the Brain. The text comes from calls and files
 * other people wrote: an image would send its address to another host each time the page is opened, and an outside
 * link could pass for a page of the Brain. Code is left alone, but only what every Markdown viewer reads as code.
 */
export function outsideContent(text: string): string[] {
  const found: string[] = [];
  const prose: string[] = [];
  let fence = "";
  let diagram = false;
  // A backtick with no pair on its line may pair with a later one of its paragraph: nothing there is surely code.
  let unpaired = false;
  for (const line of text.split("\n")) {
    const [, indent = "", mark = "", rest = ""] = FENCE_RE.exec(line) ?? [];
    if (fence) {
      if (/^ {0,3}$/.test(indent) && mark.startsWith(fence) && /^[ \t]*$/.test(rest)) fence = "";
      else if (diagram && DIAGRAM_OUTSIDE_RE.test(line)) found.push("a diagram has no images or addresses: name things in words");
      continue;
    }
    if (mark && !(mark.startsWith("`") && rest.includes("`"))) {
      // An indented one may be in a list, and ends with it.
      if (indent) found.push("a code block starts at the beginning of a line, not indented");
      else fence = mark;
      diagram = DIAGRAM_RE.test(rest);
      prose.push("");
      continue;
    }
    if (/^[ \t]*$/.test(line)) unpaired = false;
    const withoutCode = line.replace(INLINE_CODE_RE, (part: string, code?: string) => {
      if (code) return " ";
      if (part.startsWith("`")) unpaired = true;
      return part;
    });
    prose.push(unpaired ? line : withoutCode);
  }
  const all = prose.join("\n");
  if (all.includes("![")) found.push("a page has no images: describe what it shows");
  if (TAG_RE.test(all)) found.push("a page has no HTML: put anything in <angle brackets> in `backticks`");
  if (/\]\([^)]/.test(all) || LINK_ADDRESS_RE.test(all)) found.push("links go to pages of the brain only, as [anchor][n]: write any other address as `code`");
  return found;
}

/** A date as YYYY-MM-DD, or "" for anything else (a time after it is dropped): these fields are stored readable. */
export function dayOf(value: string): string {
  const day = value.slice(0, 10);
  return isRealDay(day) ? day : "";
}

function asList(v: HeaderValue | undefined): string[] {
  if (!v) return [];
  return (Array.isArray(v) ? v : [v]).map(asString).filter(Boolean);
}

export function splitFrontmatter(text: string): { data: Record<string, HeaderValue>; body: string } | null {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n?/g, "\n"));
  if (!m) return null;
  return { data: readHeader(m[1]!), body: m[2]! };
}

export function stripGenerated(body: string): string {
  let text = "";
  let at = 0;
  for (;;) {
    const start = body.indexOf(GEN_START, at);
    const end = start < 0 ? -1 : body.indexOf(GEN_END, start);
    if (end < 0) break;
    text += `${body.slice(at, start)}\n\n`;
    at = end + GEN_END.length;
  }
  return (text + body.slice(at)).replace(/\n{3,}/g, "\n\n").trim();
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** `<type>/<slug>.md`, the page's path inside the brain's `wiki/` folder. */
export function pagePath(type: PageType, slug: string): string {
  return `${type}/${slug}.md`;
}

/**
 * Parse a page and check everything that can be checked without the rest of the brain.
 * `path` is `<type>/<slug>.md`, or `<type>/<page id>.md` for a stored file (a leading `wiki/` is allowed).
 */
export function parsePage(path: string, text: string): ParseResult {
  const errors: string[] = [];
  const parts = path.replace(/^wiki\//, "").split("/");
  const fileSlug = (parts.pop() ?? "").replace(/\.md$/, "");
  const folder = parts.pop() ?? "";

  let fm: ReturnType<typeof splitFrontmatter>;
  try {
    fm = splitFrontmatter(text);
  } catch (e) {
    return { errors: [`the frontmatter can't be read: ${(e as Error).message}`] };
  }
  if (!fm) return { errors: ["missing YAML frontmatter between --- lines"] };
  const d = fm.data;

  // `docId` is the frontmatter name the local brain used for the slug; `slug` is accepted too.
  const slug = asString(d["slug"]) || asString(d["docId"]);
  const title = asString(d["title"]);
  const type = asString(d["type"]) as PageType;
  const kind = asString(d["kind"]).toLowerCase();
  const oneLiner = asString(d["oneLiner"]);
  const status = asString(d["status"]) || "draft";
  const date = asString(d["date"]);
  const state = asString(d["state"]).toLowerCase();

  if (!SLUG_RE.test(slug)) errors.push(`slug "${slug}" must be lowercase letters, digits and hyphens`);
  // A stored page's file is named by its id (its slug is only inside, sealed).
  if (slug !== fileSlug && !PAGE_ID_RE.test(fileSlug)) errors.push(`slug "${slug}" must equal the file name "${fileSlug}"`);
  if (!PAGE_TYPES.includes(type)) errors.push(`type "${type}" must be one of ${PAGE_TYPES.join(", ")}`);
  else if (folder !== type) errors.push(`page is in folder "${folder}" but type is "${type}"`);
  const allowedKinds: readonly string[] = type === "event" ? EVENT_KINDS : THING_KINDS;
  if (!kind) errors.push(`kind is missing: one of ${allowedKinds.join(", ")}`);
  else if (PAGE_TYPES.includes(type) && !allowedKinds.includes(kind)) {
    errors.push(`kind "${kind}" is not allowed for a ${type}: use one of ${allowedKinds.join(", ")}`);
  }
  if (!title) errors.push("title is missing");
  else if (GENERIC_TITLE.test(title)) errors.push(`title "${title}" is generic — name the specific thing or what happened`);
  const oneLinerWords = wordCount(oneLiner);
  if (!oneLiner) errors.push("oneLiner is missing");
  else if (oneLinerWords < 8 || oneLinerWords > 40) errors.push(`oneLiner has ${oneLinerWords} words; write 8–40 words with the key names`);
  if (!["draft", "validated"].includes(status)) errors.push(`status "${status}" must be draft or validated`);

  const affects = asList(d["affects"]);
  const names = [...asList(d["participants"]), ...asList(d["owner"]), ...(kind === "person" ? asList(d["aliases"]) : [])];
  if (names.some((name) => !isName(name))) errors.push(`participants, owner and a person's aliases are names: at most ${NAME_MAX} characters each`);
  if (type === "event") {
    if (!isRealDay(date)) errors.push(`event date "${date}" must be a real day, YYYY-MM-DD`);
    else if (!slug.startsWith(date)) errors.push(`event slug must start with its date (${date}-…)`);
    if (affects.length === 0) errors.push("event must list the things it affects in `affects`");
    if (kind === "status" && !STATES.includes(state as (typeof STATES)[number])) {
      errors.push(`status event needs state: one of ${STATES.join(", ")}`);
    }
  }
  if (type === "thing" && kind === "track" && !asString(d["partOf"])) errors.push("a track needs `partOf: <project slug>`");

  // Body: prose written by the agent, plus an optional generated block.
  const body = fm.body.trim();
  const prose = stripGenerated(body);
  if (body.includes(GEN_START) || body.includes(GEN_END)) errors.push("leave out the generated sections: they are added when the page is read");
  const links: Record<string, string> = {};
  const linkTitles: string[] = [];
  const footnotes: Record<string, Footnote> = {};
  const textLines: string[] = [];
  for (const raw of prose.split("\n")) {
    const line = raw.trim();
    const def = REF_DEF_RE.exec(line);
    if (def) {
      if (links[def[1]!]) errors.push(`link [${def[1]}] is defined twice`);
      links[def[1]!] = def[2]!.trim();
      linkTitles.push(def[3] ?? "");
      continue;
    }
    const fn = FOOTNOTE_DEF_RE.exec(line);
    if (fn) {
      if (footnotes[fn[1]!]) errors.push(`footnote [^${fn[1]}] is defined twice`);
      footnotes[fn[1]!] = { sourceId: fn[2]!, span: fn[3] ?? "", date: fn[4]! };
      if (!isRealDay(fn[4]!)) errors.push(`footnote [^${fn[1]}] has the date "${fn[4]}", which is no real day`);
      if (fn[3]) errors.push(`footnote [^${fn[1]}] has a line span "${fn[3]}": cite the source alone, "[^${fn[1]}]: ${fn[2]} · ${fn[4]}"`);
      continue;
    }
    if (FOOTNOTE_DEF_LOOSE_RE.test(line)) {
      errors.push(`footnote "${line.slice(0, 60)}" must look like "[^1]: s_0123456789ab · 2026-12-07"`);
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
  for (const n of usedLinks) if (!links[n]) errors.push(`link [${n}] is used but has no definition "[${n}]: [[slug|Title]]"`);
  for (const n of Object.keys(links)) if (!usedLinks.has(n)) errors.push(`link [${n}] is defined but never used`);
  if (/\[\[[^[\]]+\]\]/.test(text2)) errors.push("[[wikilinks]] are only allowed in the reference definition lines");
  errors.push(...new Set([text2, title, oneLiner, ...asList(d["aliases"]), ...linkTitles].flatMap(outsideContent)));

  const usedNotes = new Set<string>();
  for (const m of text2.matchAll(FOOTNOTE_USE_RE)) usedNotes.add(m[1]!);
  for (const n of usedNotes) if (!footnotes[n]) errors.push(`footnote [^${n}] is used but not defined`);
  for (const n of Object.keys(footnotes)) if (!usedNotes.has(n)) errors.push(`footnote [^${n}] is defined but never used`);
  if (Object.keys(footnotes).length === 0 && kind !== "restructure") errors.push("cite the sources: add at least one footnote [^1] naming its source");

  // A person page's notes section is the raw input of its prose and grows with every build: it doesn't count.
  const counted = kind === "person" ? text2.replace(/\n## Notes about [\s\S]*$/, "") : text2;
  const words = wordCount(counted);
  if (words > PAGE_WORD_LIMIT) errors.push(`body has ${words} words; the limit is ${PAGE_WORD_LIMIT} — split the page by meaning`);
  if (type === "thing" && CONTAINER_KINDS.has(kind) && words > CONTAINER_WORD_LIMIT) {
    errors.push(`a ${kind} page is a short summary: ${words} words, at most ${CONTAINER_WORD_LIMIT} — move detail to its tracks (partOf)`);
  }
  if (type === "thing" && PART_KINDS.has(kind) && words > PART_WORD_LIMIT) {
    errors.push(
      `a ${kind} page has ${words} words, at most ${PART_WORD_LIMIT}: replace older details with the current state, or split its largest section into a component (partOf this page)`,
    );
  }
  if (type === "thing" && DATED_HEADING_RE.test(prose)) {
    errors.push("a thing page has a heading with a date in it: a thing page describes the thing now; dated happenings go on event pages");
  }

  const page: Page = {
    slug,
    title,
    type,
    kind,
    aliases: asList(d["aliases"]),
    oneLiner,
    identifiers: asList(d["identifiers"]),
    status,
    updatedAt: dayOf(asString(d["updatedAt"])),
    partOf: asString(d["partOf"]),
    owner: asString(d["owner"]),
    url: asString(d["url"]),
    date: dayOf(date),
    affects,
    participants: asList(d["participants"]),
    causedBy: asList(d["causedBy"]),
    supersedes: asList(d["supersedes"]),
    // One of the fixed states, on a status event only: it is stored readable, so other text never becomes one.
    state: kind === "status" && STATES.includes(state as (typeof STATES)[number]) ? state : "",
    body,
    prose,
    links,
    footnotes,
    sourceIds: [...new Set(Object.values(footnotes).map((f) => f.sourceId))],
    path: `${folder}/${fileSlug}.md`,
    contentHash: createHash("sha256").update(text).digest("hex"),
  };
  return { page, errors };
}

/**
 * Cross-check pages against each other and against the brain's sources: link targets, cited sources,
 * event references and the partOf tree. `known` are slugs that exist outside `pages` (the rest of the
 * brain when only some pages are being checked). Returns problems per page path.
 */
export function checkPages(
  pages: Page[],
  opts: { sourceIds?: Set<string>; known?: Map<string, PageType> } = {},
): Map<string, string[]> {
  const errors = new Map<string, string[]>();
  const add = (path: string, msg: string) => errors.set(path, [...(errors.get(path) ?? []), msg]);
  const bySlug = new Map<string, Page>();
  for (const p of pages) {
    if (bySlug.has(p.slug)) add(p.path, `slug "${p.slug}" is also used by ${bySlug.get(p.slug)!.path}`);
    else bySlug.set(p.slug, p);
  }
  const typeOf = (slug: string): PageType | undefined => bySlug.get(slug)?.type ?? opts.known?.get(slug);
  const expect = (page: Page, field: string, slugs: string[], type?: PageType) => {
    for (const s of slugs) {
      const t = typeOf(s);
      if (!t) add(page.path, `${field}: "${s}" is not a page`);
      else if (type && t !== type) add(page.path, `${field}: "${s}" must be a ${type}, not a ${t}`);
    }
  };
  for (const page of bySlug.values()) {
    for (const [n, target] of Object.entries(page.links)) {
      if (!typeOf(target)) add(page.path, `link [${n}] points to "${target}", which is not a page`);
    }
    if (opts.sourceIds) {
      for (const [n, f] of Object.entries(page.footnotes)) {
        if (!opts.sourceIds.has(f.sourceId)) add(page.path, `footnote [^${n}]: source ${f.sourceId} is not in this brain`);
      }
    }
    if (page.type === "event") {
      expect(page, "affects", page.affects, "thing");
      expect(page, "causedBy", page.causedBy, "event");
      expect(page, "supersedes", page.supersedes, "event");
    } else if (page.partOf) {
      expect(page, "partOf", [page.partOf], "thing");
    }
  }
  // partOf must form a tree (only among the pages given).
  for (const page of bySlug.values()) {
    const seen = new Set<string>([page.slug]);
    let cur = page.partOf;
    while (cur) {
      if (seen.has(cur)) {
        add(page.path, `partOf forms a loop through "${cur}"`);
        break;
      }
      seen.add(cur);
      cur = bySlug.get(cur)?.partOf ?? "";
    }
  }
  return errors;
}

/** Text for the page's one embedding: title, one-liner and prose without link or citation syntax. */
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
