// A Brain file's index data, built next to its plaintext (the transformer, behind the encryption
// service), so the backend that stores and links it never reads the file. `plain` is what the backend
// may read (ids, slugs, links, enums, dates, names); `sealed` is the written text, which the
// encryption service encrypts before the result leaves it, as it does `chunks`.
import { createHash } from "node:crypto";
import { normalizeName } from "./ids.js";
import { embedText, parsePage, stripGenerated, type Footnote, type Page } from "./pages.js";
import { chunkSource, sourceIdentifiers, titleFor } from "./sources.js";
import { parseTask, type Task } from "./tasks.js";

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
  url: string;
  updatedAt: string;
  footnotes: Footnote[];
  sourceIds: string[];
  path: string;
  contentHash: string;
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

/** A page's row fields, from the parsed page (the write tools) or its extract (the file job). */
export function pageFieldsOf(page: Page | BrainPagePlain): BrainPageFields {
  return {
    kind: page.kind,
    date: page.date,
    partOf: page.partOf,
    affects: page.affects,
    causedBy: page.causedBy,
    supersedes: page.supersedes,
    links: [...new Set(Object.values(page.links))],
    sourceIds: page.sourceIds,
    participants: page.participants,
    state: page.state,
    owner: page.owner,
    aliases: page.kind === "person" ? page.aliases : [],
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
  contentHash: string;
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
  contentHash: string;
}

/** A task's row fields, for the write tool and the file job alike. */
export function taskFieldsOf(task: Task): BrainTaskFields {
  const first = task.history[0];
  return {
    owner: task.owner,
    for: task.for,
    due: task.due,
    state: task.state,
    track: task.track,
    ticket: task.ticket,
    createdFrom: task.createdFrom,
    updatedAt: task.updatedAt,
    firstDate: first?.date ?? "",
    firstSourceId: first?.sourceId ?? "",
    lastDate: task.history.at(-1)?.date ?? "",
    sourceIds: [...new Set(task.history.map((entry) => entry.sourceId))],
  };
}

/** taskText, body (the whole task file). */
export interface BrainTaskExtract {
  chunks: string[];
  brain: { plain: BrainTaskPlain; sealed: SealedValues };
}

export type BrainExtract = BrainPageExtract | BrainSourceExtract | BrainTaskExtract;

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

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

  // The names the page is found by: its title, aliases and slug, normalised.
  const nameKeys = [...new Set([page.title, ...page.aliases, page.slug.replace(/-/g, " ")].map(normalizeName).filter(Boolean))];
  const identifiers = [...new Set(page.identifiers.map((identifier) => identifier.toLowerCase()))];

  return {
    chunks: [],
    brain: {
      plain: {
        slug: page.slug,
        type: page.type,
        kind: page.kind,
        date: page.date,
        partOf: page.partOf,
        affects: page.affects,
        causedBy: page.causedBy,
        supersedes: page.supersedes,
        participants: page.participants,
        links: page.links,
        state: page.state,
        status: page.status,
        owner: page.owner,
        aliases: page.kind === "person" ? page.aliases : [],
        url: page.url,
        updatedAt: page.updatedAt,
        footnotes: Object.values(page.footnotes),
        sourceIds: page.sourceIds,
        path: page.path,
        contentHash: page.contentHash,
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
      plain: { chunkSpans: chunks.map((chunk) => chunk.span), contentHash: sha256(text) },
      sealed: { title, identifiers: sourceIdentifiers(text) },
    },
  };
}

function extractTask(text: string): BrainTaskExtract {
  const task = parseTask(text);
  if (!task.taskId) throw new Error("brain: the task file has no taskId");
  return {
    chunks: [],
    brain: {
      plain: {
        taskId: task.taskId,
        ...taskFieldsOf(task),
        contentHash: sha256(text),
      },
      sealed: { taskText: task.task, body: text },
    },
  };
}
