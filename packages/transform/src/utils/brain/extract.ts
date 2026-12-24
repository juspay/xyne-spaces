// A Brain file's index data, built next to its plaintext, so the backend that stores and links it never reads the
// file. `plain` is what the backend may read (ids, enums, dates, and digests of page names and people's names), and
// only in those shapes: packExtract (answer.ts) refuses anything else. `sealed` and `chunks` are the written text,
// which the encryption service encrypts.
//
// The transformer (apps/transformer, /extract-file) runs this folder. It is a copy of the reading half of
// @xyne/brain-core, so that everything the transformer runs on plaintext is in this package. The backend and Claw's
// tools read the same files with @xyne/brain-core: change both together. test/brain-read.test.mjs fails when they read
// a file differently.
import { isName, nameDigest, normalizeName, pageDigest, SOURCE_ID_RE } from './ids.js';
import { dayOf, embedText, EVENT_KINDS, isRealDay, parsePage, SLUG_RE, stripGenerated, THING_KINDS, type Page } from './page.js';
import { chunkSource, sourceIdentifiers, titleFor } from './source.js';
import { parseTask, TASK_ID_RE, TASK_STATES, TICKET_KEY_RE, type Task } from './task.js';

/** The `x-extract-profile` names, one per kind of Brain file (1–32 of `[a-z-]`). */
export const BRAIN_EXTRACT_PROFILES = ['brain-thing', 'brain-event', 'brain-source', 'brain-task'] as const;
export type BrainExtractProfile = (typeof BRAIN_EXTRACT_PROFILES)[number];

export function isBrainExtractProfile(profile: unknown): profile is BrainExtractProfile {
  return typeof profile === 'string' && (BRAIN_EXTRACT_PROFILES as readonly string[]).includes(profile);
}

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

/** The names of a page's row. They travel sealed: the backend gets digests to match by, and stores `owner` as ciphertext. */
export interface PageNames {
  /** An event's participants, or a person's own names (their page's name first), each person once. Empty for any other page. */
  people: string[];
  /** The one name shown for it: a track's owner, an event's first participant. "" for none. */
  owner: string;
}

/** `values` that can be a person's name, each person once, at most `limit`. */
function peopleOf(values: string[], limit: number): string[] {
  const byDigest = new Map<string, string>();
  for (const value of values) {
    const digest = isName(value) ? nameDigest(value) : '';
    if (digest && !byDigest.has(digest)) byDigest.set(digest, value.trim());
  }
  return [...byDigest.values()].slice(0, limit);
}

/** A page's names. */
function pageNamesOf(page: Page): PageNames {
  if (page.type === 'event') {
    const people = peopleOf(page.participants, ROW_LIMITS.participants);
    return { people, owner: people[0] ?? '' };
  }
  return { people: page.kind === 'person' ? peopleOf([page.slug, ...page.aliases], ROW_LIMITS.aliases + 1) : [], owner: peopleOf([page.owner], 1)[0] ?? '' };
}

/** A task's names: who does it, and who it is for ("" for none). */
function taskNamesOf(task: Task): { owner: string; for: string } {
  return { owner: peopleOf([task.owner], 1)[0] ?? '', for: peopleOf([task.for], 1)[0] ?? '' };
}

/** The key of the ticket a task moved to, '' for none or for words in its place (an older file). A key can hold a word, so it is sealed. */
function ticketOf(task: Task): string {
  return TICKET_KEY_RE.test(task.ticket) ? task.ticket : '';
}

/** A name as the search index stores it (hashed by its gateway): lower-cased and trimmed, as a search asks for it. */
const searchName = (name: string): string => name.trim().toLowerCase();

/**
 * How many entries a row field may have, as the backend's contract (brainPageRowFields in @xyne/spec) and
 * packExtract check. The file keeps them all; only its row stops at these.
 */
export const ROW_LIMITS = { refs: 200, participants: 200, aliases: 100, links: 2000, sourceIds: 2000 } as const;

/** The pages a page's fields name, as digests. Anything else in their place (free text) is left out. */
function refsOf(page: Page) {
  const digests = (slugs: string[]): string[] =>
    slugs
      .filter((slug) => SLUG_RE.test(slug))
      .slice(0, ROW_LIMITS.refs)
      .map(pageDigest);
  return {
    partOf: digests([page.partOf])[0] ?? '',
    affects: digests(page.affects),
    causedBy: digests(page.causedBy),
    supersedes: digests(page.supersedes),
  };
}

/** The pages a page's text links to, as digests, by reference number. */
function linkDigestsOf(page: Page): Record<string, string> {
  const links = Object.entries(page.links)
    .filter(([, slug]) => SLUG_RE.test(slug))
    .slice(0, ROW_LIMITS.links);
  return Object.fromEntries(links.map(([n, slug]) => [n, pageDigest(slug)]));
}

/** What the backend may read of a page. */
function plainOf(page: Page): Omit<BrainPagePlain, 'problems'> {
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
    status: page.status === 'validated' ? 'validated' : 'draft',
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
 * A task's row fields. They are stored readable, so a field that
 * isn't what it should be (an older file with words for a ticket) is left empty: the file still has it, sealed.
 */
function taskFieldsOf(task: Task): BrainTaskFields {
  const first = task.history[0];
  const only = (pattern: RegExp, value: string): string => (pattern.test(value) ? value : '');
  return {
    due: dayOf(task.due),
    state: TASK_STATES.includes(task.state) ? task.state : 'requested',
    track: SLUG_RE.test(task.track) ? pageDigest(task.track) : '',
    createdFrom: only(SOURCE_ID_RE, task.createdFrom),
    updatedAt: dayOf(task.updatedAt),
    firstDate: first?.date ?? '',
    firstSourceId: first?.sourceId ?? '',
    lastDate: task.history.at(-1)?.date ?? '',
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
    case 'brain-thing':
    case 'brain-event':
      return extractPage(profile === 'brain-thing' ? 'thing' : 'event', fileName, text);
    case 'brain-source':
      return extractSource(fileName, text);
    case 'brain-task':
      return extractTask(text);
  }
}

function extractPage(folder: 'thing' | 'event', fileName: string, text: string): BrainPageExtract {
  const { page, errors } = parsePage(`wiki/${folder}/${fileName}`, text);
  if (!page) throw new Error('brain: the page does not parse');
  // The caller names the profile: another Markdown file with a header block is not a Brain page.
  const kinds: readonly string[] = folder === 'event' ? EVENT_KINDS : THING_KINDS;
  if (!SLUG_RE.test(page.slug) || page.type !== folder || !kinds.includes(page.kind)) throw new Error('brain: the file is not a Brain page');

  // The names the page is found by: its title, aliases and slug, normalised.
  const nameKeys = [...new Set([page.title, ...page.aliases, page.slug.replace(/-/g, ' ')].map(normalizeName).filter(Boolean))];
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
  if (!TASK_ID_RE.test(task.taskId)) throw new Error('brain: the file is not a task');
  const names = taskNamesOf(task);
  return {
    chunks: [],
    brain: {
      plain: {
        taskId: task.taskId,
        ...taskFieldsOf(task),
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
