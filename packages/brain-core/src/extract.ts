// A Brain file's index data. `plain` is what the backend may read (ids, enums, dates, and digests of page names and
// people's names); `sealed` and `chunks` are the written text. The backend runs this only with client encryption off.
// With it on, the transformer (behind the encryption service) builds the same from the opened file, with its own copy
// of this file and of what it reads with (packages/transform/src/utils/brain), so the backend never reads the file: change
// both together. packages/transform/test/brain-read.test.mjs fails when they read a file differently.
import { isName, nameDigest, normalizeName, pageDigest, SOURCE_ID_RE } from "./ids.js";
import { dayOf, embedText, EVENT_KINDS, isRealDay, parsePage, SLUG_RE, stripGenerated, THING_KINDS, type Page } from "./pages.js";
import { chunkSource, sourceIdentifiers, titleFor } from "./sources.js";
import { parseTask, TASK_ID_RE, TASK_STATES, TICKET_KEY_RE, type Task } from "./tasks.js";

/** The `x-extract-profile` names, one per kind of Brain file (1–32 of `[a-z-]`). */
export const BRAIN_EXTRACT_PROFILES = ["brain-thing", "brain-event", "brain-source", "brain-task"] as const;
export type BrainExtractProfile = (typeof BRAIN_EXTRACT_PROFILES)[number];

/** Values the encryption service seals: a string, or a list of strings. */
export type SealedValues = Record<string, string | string[] | null>;

export interface BrainPagePlain {
  /** pageDigest of its slug, as every page it points at is given. */
  digest: string;
  type: string;
  kind: string;
  date: string;
  partOf: string;
  affects: string[];
  causedBy: string[];
  supersedes: string[];
  /** Digests of the people it names (PageNames.people). */
  people: string[];
  /** Digest of the name it shows (PageNames.owner), "" for none. */
  ownerDigest: string;
  /** Reference number → digest of the page it links to. */
  links: Record<string, string>;
  state: string;
  status: string;
  updatedAt: string;
  footnotes: { sourceId: string; date: string }[];
  sourceIds: string[];
  /** How many rule problems the page has (never their text: a message can quote the page). */
  problems: number;
}

/** What a page's index row (brain_pages) keeps of it, besides its name, type and sealed text. Pages are digests. */
export interface BrainPageFields {
  kind: string;
  date: string;
  partOf: string;
  affects: string[];
  causedBy: string[];
  supersedes: string[];
  /** The pages its links go to, each once. */
  links: string[];
  sourceIds: string[];
  state: string;
  updatedAt: string;
}

/** The names of a page's row. They travel sealed: the backend gets digests to match by, and stores `owner` as ciphertext. */
export interface PageNames {
  /** An event's participants, or a person's own names (their page's name first), each person once. Empty for any other page. */
  people: string[];
  /** The one name shown for it: a track's owner, an event's first participant. "" for none. */
  owner: string;
}

/** `values` that can be a person's name, each person once, at most `limit`. */
function peopleOf(values: string[], limit: number): string[] {
  const byName = new Map<string, string>();
  for (const value of values) {
    const name = isName(value) ? normalizeName(value) : "";
    if (name && !byName.has(name)) byName.set(name, value.trim());
  }
  return [...byName.values()].slice(0, limit);
}

/** A page's names, from the parsed page (the write tools and the file job alike). */
export function pageNamesOf(page: Page): PageNames {
  if (page.type === "event") {
    const people = peopleOf(page.participants, ROW_LIMITS.participants);
    return { people, owner: people[0] ?? "" };
  }
  return { people: page.kind === "person" ? peopleOf([page.slug, ...page.aliases], ROW_LIMITS.aliases + 1) : [], owner: peopleOf([page.owner], 1)[0] ?? "" };
}

/** A task's names: who does it, and who it is for ("" for none). */
export function taskNamesOf(task: Task): { owner: string; for: string } {
  return { owner: peopleOf([task.owner], 1)[0] ?? "", for: peopleOf([task.for], 1)[0] ?? "" };
}

/** The slug of the page a task belongs to, "" for none. A write sends it sealed. */
export function taskTrackOf(task: Task): string {
  return SLUG_RE.test(task.track) ? task.track : "";
}

/** The key of the ticket a task moved to, "" for none or for words in its place (an older file). A key can hold a word, so it is sealed. */
export function ticketOf(task: Task): string {
  return TICKET_KEY_RE.test(task.ticket) ? task.ticket : "";
}

/** A name as the search index stores it (hashed by its gateway): lower-cased and trimmed, as a search asks for it. */
const searchName = (name: string): string => name.trim().toLowerCase();

/**
 * How many entries a row field may have, as the backend's contract (brainPageRowFields in @xyne/spec) and
 * the transformer's packExtract check. The file keeps them all; only its row stops at these.
 */
export const ROW_LIMITS = { refs: 200, participants: 200, aliases: 100, links: 2000, sourceIds: 2000 } as const;

/** The slugs of the pages a page's fields name. Anything else in their place (free text) is left out. */
function refSlugsOf(page: Page) {
  const slugs = (values: string[]): string[] => values.filter((value) => SLUG_RE.test(value)).slice(0, ROW_LIMITS.refs);
  return {
    partOf: slugs([page.partOf])[0] ?? "",
    affects: slugs(page.affects),
    causedBy: slugs(page.causedBy),
    supersedes: slugs(page.supersedes),
  };
}

/** The slugs of the pages a page's text links to, by reference number. */
function linkSlugsOf(page: Page): Record<string, string> {
  return Object.fromEntries(Object.entries(page.links).filter(([, slug]) => SLUG_RE.test(slug)).slice(0, ROW_LIMITS.links));
}

/** The pages a page's fields name, as digests. */
function refsOf(page: Page) {
  const { partOf, ...lists } = refSlugsOf(page);
  return { partOf: partOf && pageDigest(partOf), affects: lists.affects.map(pageDigest), causedBy: lists.causedBy.map(pageDigest), supersedes: lists.supersedes.map(pageDigest) };
}

/** The pages a page's text links to, as digests, by reference number. */
function linkDigestsOf(page: Page): Record<string, string> {
  return Object.fromEntries(Object.entries(linkSlugsOf(page)).map(([n, slug]) => [n, pageDigest(slug)]));
}

/** The pages a page's row names, as a write sends them: slugs, one per line. They travel sealed, and the backend gets their digests. */
export type BrainPageRefs = Record<"partOf" | "affects" | "causedBy" | "supersedes" | "links", string>;

export function pageRefsOf(page: Page): BrainPageRefs {
  const refs = refSlugsOf(page);
  const lines = (slugs: string[]): string => slugs.join("\n");
  return { partOf: refs.partOf, affects: lines(refs.affects), causedBy: lines(refs.causedBy), supersedes: lines(refs.supersedes), links: lines([...new Set(Object.values(linkSlugsOf(page)))]) };
}

/** A page's row fields, from its extract (the file job). */
export function rowFieldsOf(page: Omit<BrainPagePlain, "digest" | "type">): BrainPageFields {
  return {
    partOf: page.partOf,
    affects: page.affects,
    causedBy: page.causedBy,
    supersedes: page.supersedes,
    kind: page.kind,
    date: page.date,
    links: [...new Set(Object.values(page.links))],
    sourceIds: page.sourceIds.slice(0, ROW_LIMITS.sourceIds),
    state: page.state,
    updatedAt: page.updatedAt,
  };
}

/** A page's row fields but the pages it names (pageRefsOf), from the parsed page (the write tools): the same values its file gives later. */
export function pageFieldsOf(page: Page): Omit<BrainPageFields, keyof BrainPageRefs> {
  return { kind: page.kind, date: page.date, sourceIds: page.sourceIds.slice(0, ROW_LIMITS.sourceIds), state: page.state, updatedAt: page.updatedAt };
}

/** What the backend may read of a page. */
function plainOf(page: Page): Omit<BrainPagePlain, "problems"> {
  const names = pageNamesOf(page);
  return {
    ...refsOf(page),
    digest: pageDigest(page.slug),
    type: page.type,
    kind: page.kind,
    date: page.date,
    people: names.people.map(nameDigest),
    ownerDigest: nameDigest(names.owner),
    links: linkDigestsOf(page),
    state: page.state,
    status: page.status === "validated" ? "validated" : "draft",
    updatedAt: page.updatedAt,
    // No line span: it is any two numbers, and pages cite the whole source.
    footnotes: Object.values(page.footnotes)
      .filter((footnote) => isRealDay(footnote.date))
      .map(({ sourceId, date }) => ({ sourceId, date }))
      .slice(0, ROW_LIMITS.sourceIds),
    sourceIds: page.sourceIds.slice(0, ROW_LIMITS.sourceIds),
  };
}

/** slug, title, oneLiner, body (the agent's prose, no generated block), embedText, aliases, identifiers, nameKeys, file (the whole file), and the row's names: owner, people (as searched). */
export interface BrainPageExtract {
  chunks: string[];
  brain: { plain: BrainPagePlain; sealed: SealedValues };
}

export interface BrainSourcePlain {
  chunkSpans: string[];
}

/** title, identifiers. The chunks are the source's text, in `chunks`. */
export interface BrainSourceExtract {
  chunks: string[];
  brain: { plain: BrainSourcePlain; sealed: SealedValues };
}

/** What a task's index row (brain_pages) keeps of it, besides its id and sealed text. */
export interface BrainTaskFields {
  due: string;
  state: string;
  /** Digest of the page it belongs to, "" for none. */
  track: string;
  createdFrom: string;
  updatedAt: string;
  /** The first and last history dates, and the first entry's source. */
  firstDate: string;
  firstSourceId: string;
  lastDate: string;
  sourceIds: string[];
}

export interface BrainTaskPlain extends BrainTaskFields {
  taskId: string;
  /** Digests of who does it and who it is for, "" for none. */
  ownerDigest: string;
  forDigest: string;
}

/**
 * A task's row fields, for the write tool and the file job alike. They are stored readable, so a field that
 * isn't what it should be (an older file with words for a ticket) is left empty: the file still has it, sealed.
 */
export function taskFieldsOf(task: Task): Omit<BrainTaskFields, "track"> {
  const first = task.history[0];
  const only = (pattern: RegExp, value: string): string => (pattern.test(value) ? value : "");
  return {
    due: dayOf(task.due),
    state: TASK_STATES.includes(task.state) ? task.state : "requested",
    createdFrom: only(SOURCE_ID_RE, task.createdFrom),
    updatedAt: dayOf(task.updatedAt),
    firstDate: first?.date ?? "",
    firstSourceId: first?.sourceId ?? "",
    lastDate: task.history.at(-1)?.date ?? "",
    sourceIds: [...new Set(task.history.map((entry) => entry.sourceId))].slice(0, ROW_LIMITS.sourceIds),
  };
}

/** taskText, body (the whole task file), owner, for and ticket as written, identifiers, ownerName and forName as searched. */
export interface BrainTaskExtract {
  chunks: string[];
  brain: { plain: BrainTaskPlain; sealed: SealedValues };
}

export type BrainExtract = BrainPageExtract | BrainSourceExtract | BrainTaskExtract;

/**
 * A Brain file's index data for `profile`. `fileName` is the file's name (a page's id or slug + `.md`);
 * `text` its content. Throws when the file is not what the profile says (a page that doesn't parse,
 * a task with no id); the message never quotes the file.
 */
export function brainExtract(profile: BrainExtractProfile, fileName: string, text: string): BrainExtract {
  switch (profile) {
    case "brain-thing":
    case "brain-event":
      return extractPage(profile === "brain-thing" ? "thing" : "event", fileName, text);
    case "brain-source":
      return extractSource(fileName, text);
    case "brain-task":
      return extractTask(text);
  }
}

function extractPage(folder: "thing" | "event", fileName: string, text: string): BrainPageExtract {
  const { page, errors } = parsePage(`wiki/${folder}/${fileName}`, text);
  if (!page) throw new Error("brain: the page does not parse");
  // The caller names the profile: another Markdown file with a header block is not a Brain page.
  const kinds: readonly string[] = folder === "event" ? EVENT_KINDS : THING_KINDS;
  if (!SLUG_RE.test(page.slug) || page.type !== folder || !kinds.includes(page.kind)) throw new Error("brain: the file is not a Brain page");

  // The names the page is found by: its title, aliases and slug, normalised.
  const nameKeys = [...new Set([page.title, ...page.aliases, page.slug.replace(/-/g, " ")].map(normalizeName).filter(Boolean))];
  const identifiers = [...new Set(page.identifiers.map((identifier) => identifier.toLowerCase()))];
  const names = pageNamesOf(page);

  return {
    chunks: [],
    brain: {
      plain: { ...plainOf(page), problems: errors.length },
      sealed: {
        slug: page.slug,
        title: page.title,
        oneLiner: page.oneLiner,
        body: stripGenerated(page.body),
        embedText: embedText(page),
        aliases: page.aliases,
        identifiers,
        nameKeys,
        file: text,
        owner: names.owner || null,
        people: names.people.map(searchName),
      },
    },
  };
}

function extractSource(fileName: string, text: string): BrainSourceExtract {
  const title = titleFor(text, fileName);
  const chunks = chunkSource(text, title);
  return {
    chunks: chunks.map((chunk) => chunk.text),
    brain: {
      plain: { chunkSpans: chunks.map((chunk) => chunk.span) },
      sealed: { title, identifiers: sourceIdentifiers(text) },
    },
  };
}

function extractTask(text: string): BrainTaskExtract {
  const task = parseTask(text);
  if (!TASK_ID_RE.test(task.taskId)) throw new Error("brain: the file is not a task");
  const names = taskNamesOf(task);
  return {
    chunks: [],
    brain: {
      plain: {
        taskId: task.taskId,
        ...taskFieldsOf(task),
        track: taskTrackOf(task) && pageDigest(taskTrackOf(task)),
        ownerDigest: nameDigest(names.owner),
        forDigest: nameDigest(names.for),
      },
      sealed: {
        taskText: task.task,
        body: text,
        owner: names.owner || null,
        for: names.for || null,
        ticket: ticketOf(task) || null,
        // The ticket's key as search asks for it.
        identifiers: ticketOf(task) ? [ticketOf(task).toLowerCase()] : [],
        // As the search index stores them.
        ownerName: searchName(names.owner) || null,
        forName: searchName(names.for) || null,
      },
    },
  };
}
