// A Brain file's index data, built next to its plaintext (the transformer, behind the encryption
// service), so the backend that stores and links it never reads the file. `plain` is what the backend
// may read (ids, slugs, links, enums, dates, names), and only in those shapes: the encryption service refuses
// an answer with anything else in it (apps/encryption-rust brain_plain.rs, which must know the same fields); `sealed` is the written text, which the
// encryption service encrypts before the result leaves it, as it does `chunks`.
import { isName, normalizeName, SOURCE_ID_RE } from "./ids.js";
import { dayOf, embedText, EVENT_KINDS, parsePage, SLUG_RE, stripGenerated, THING_KINDS, type Footnote, type Page } from "./pages.js";
import { chunkSource, sourceIdentifiers, titleFor } from "./sources.js";
import { parseTask, TASK_ID_RE, TASK_STATES, TICKET_KEY_RE, type Task } from "./tasks.js";

/** The `x-extract-profile` names, one per kind of Brain file (1–32 of `[a-z-]`). */
export const BRAIN_EXTRACT_PROFILES = ["brain-thing", "brain-event", "brain-source", "brain-task"] as const;
export type BrainExtractProfile = (typeof BRAIN_EXTRACT_PROFILES)[number];

export function isBrainExtractProfile(profile: unknown): profile is BrainExtractProfile {
  return typeof profile === "string" && (BRAIN_EXTRACT_PROFILES as readonly string[]).includes(profile);
}

/** Values the encryption service seals: a string, or a list of strings. */
export type SealedValues = Record<string, string | string[]>;

export interface BrainPagePlain {
  slug: string;
  type: string;
  kind: string;
  date: string;
  partOf: string;
  affects: string[];
  causedBy: string[];
  supersedes: string[];
  participants: string[];
  /** Reference number → target slug. */
  links: Record<string, string>;
  state: string;
  status: string;
  owner: string;
  aliases: string[];
  updatedAt: string;
  footnotes: Footnote[];
  sourceIds: string[];
  path: string;
  /** How many rule problems the page has (never their text: a message can quote the page). */
  problems: number;
}

/** What a page's index row (brain_pages) keeps of it, besides its slug, type and sealed text. */
export interface BrainPageFields {
  kind: string;
  date: string;
  partOf: string;
  affects: string[];
  causedBy: string[];
  supersedes: string[];
  /** The slugs its links go to, each once. */
  links: string[];
  sourceIds: string[];
  participants: string[];
  state: string;
  owner: string;
  /** A person's other names, to match them in events and tasks. Empty for any other page: there they are titles. */
  aliases: string[];
  updatedAt: string;
}

/**
 * How many entries a row field may have, as the backend's contract (brainPageRowFields in @xyne/spec) and the
 * encryption service (brain_plain.rs) check. The file keeps them all; only its row stops at these.
 */
export const ROW_LIMITS = { refs: 200, participants: 200, aliases: 100, links: 2000, sourceIds: 2000 } as const;

/** The names and slugs of a page that may be readable: anything else in their place (free text) is left out. */
function readableOf(page: Page | BrainPagePlain) {
  const slugs = (values: string[]): string[] => values.filter((value) => SLUG_RE.test(value)).slice(0, ROW_LIMITS.refs);
  return {
    partOf: SLUG_RE.test(page.partOf) ? page.partOf : "",
    affects: slugs(page.affects),
    causedBy: slugs(page.causedBy),
    supersedes: slugs(page.supersedes),
    participants: page.participants.filter(isName).slice(0, ROW_LIMITS.participants),
    owner: isName(page.owner) ? page.owner : "",
    aliases: page.kind === "person" ? page.aliases.filter(isName).slice(0, ROW_LIMITS.aliases) : [],
  };
}

/** A page's row fields, from the parsed page (the write tools) or its extract (the file job). */
export function pageFieldsOf(page: Page | BrainPagePlain): BrainPageFields {
  return {
    ...readableOf(page),
    kind: page.kind,
    date: page.date,
    links: [...new Set(Object.values(page.links))].filter((slug) => SLUG_RE.test(slug)).slice(0, ROW_LIMITS.links),
    sourceIds: page.sourceIds.slice(0, ROW_LIMITS.sourceIds),
    state: page.state,
    updatedAt: page.updatedAt,
  };
}

/** title, oneLiner, body (the agent's prose, no generated block), embedText, aliases, identifiers, nameKeys, file (the whole file). */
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
  owner: string;
  for: string;
  due: string;
  state: string;
  track: string;
  ticket: string;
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
}

/**
 * A task's row fields, for the write tool and the file job alike. They are stored readable, so a field that
 * isn't what it should be (an older file with words for a ticket) is left empty: the file still has it, sealed.
 */
export function taskFieldsOf(task: Task): BrainTaskFields {
  const first = task.history[0];
  const only = (pattern: RegExp, value: string): string => (pattern.test(value) ? value : "");
  return {
    owner: isName(task.owner) ? task.owner : "",
    for: isName(task.for) ? task.for : "",
    due: dayOf(task.due),
    state: TASK_STATES.includes(task.state) ? task.state : "requested",
    track: only(SLUG_RE, task.track),
    ticket: only(TICKET_KEY_RE, task.ticket),
    createdFrom: only(SOURCE_ID_RE, task.createdFrom),
    updatedAt: dayOf(task.updatedAt),
    firstDate: first?.date ?? "",
    firstSourceId: first?.sourceId ?? "",
    lastDate: task.history.at(-1)?.date ?? "",
    sourceIds: [...new Set(task.history.map((entry) => entry.sourceId))].slice(0, ROW_LIMITS.sourceIds),
  };
}

/** taskText, body (the whole task file). */
export interface BrainTaskExtract {
  chunks: string[];
  brain: { plain: BrainTaskPlain; sealed: SealedValues };
}

export type BrainExtract = BrainPageExtract | BrainSourceExtract | BrainTaskExtract;

/**
 * A Brain file's index data for `profile`. `fileName` is the file's name (a page's slug + `.md`);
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

  return {
    chunks: [],
    brain: {
      plain: {
        ...readableOf(page),
        slug: page.slug,
        type: page.type,
        kind: page.kind,
        date: page.date,
        links: Object.fromEntries(Object.entries(page.links).filter(([, slug]) => SLUG_RE.test(slug)).slice(0, ROW_LIMITS.links)),
        state: page.state,
        status: page.status === "validated" ? "validated" : "draft",
        updatedAt: page.updatedAt,
        footnotes: Object.values(page.footnotes).slice(0, ROW_LIMITS.sourceIds),
        sourceIds: page.sourceIds.slice(0, ROW_LIMITS.sourceIds),
        path: `${page.type}/${page.slug}.md`,
        problems: errors.length,
      },
      sealed: {
        title: page.title,
        oneLiner: page.oneLiner,
        body: stripGenerated(page.body),
        embedText: embedText(page),
        aliases: page.aliases,
        identifiers,
        nameKeys,
        file: text,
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
  return {
    chunks: [],
    brain: {
      plain: {
        taskId: task.taskId,
        ...taskFieldsOf(task),
      },
      sealed: { taskText: task.task, body: text },
    },
  };
}
