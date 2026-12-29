/**
 * Person pages and the notes they are written from (must-haves-spec.md §4; decided 2026-12-17: the
 * notes live on the person page itself, threshold 1: everyone who appears gets a page, except the
 * brain's owner).
 *
 * While building, the agent records what someone does or said with `spaces-brain-note-person`: each
 * note becomes one line of the person page's `## Notes about <name>` section. The first note creates
 * the page as a draft holding only the notes. At the end of the build the agent rewrites the prose
 * of every person noted in that build from their notes (`spaces-brain-write-person`); the notes
 * section is always kept as it is. The page is an ordinary `wiki/thing/<slug>.md` page (`kind: person`).
 *
 *   ---
 *   slug: nikunj-gupta
 *   title: Nikunj Gupta
 *   type: thing
 *   kind: person
 *   oneLiner: …
 *   status: draft
 *   updatedAt: 2026-11-27
 *   ---
 *   # Nikunj Gupta
 *
 *   <prose, written by the people step; empty on a new draft>
 *
 *   ## Notes about Nikunj Gupta
 *   - 2026-11-27 · position · Preferred building the migration checks into the release workflow[^1]
 *
 *   [^1]: s_a9777a76dab9 · 2026-11-27
 */
import { writeHeader } from "./header.js";
import { normalizeName } from "./ids.js";

export const PERSON_NOTE_TYPES = ["does", "position"] as const;
export type PersonNoteType = (typeof PERSON_NOTE_TYPES)[number];

export interface PersonNote {
  date: string;
  type: PersonNoteType;
  text: string;
  sourceId: string;
}

export interface PersonPage {
  slug: string;
  name: string;
  aliases: string[];
  oneLiner: string;
  /** The prose above the notes (empty on a new draft). */
  prose: string;
  notes: PersonNote[];
  updatedAt: string;
}

/** The heading of a person page's notes section. */
export function notesHeading(name: string): string {
  return `## Notes about ${name}`;
}

/** A person's slug from their name: "Nikunj Gupta" → "nikunj-gupta". */
export function personSlug(name: string): string {
  return normalizeName(name).replace(/ /g, "-");
}

/** A new person page that holds only notes. */
export function newPersonPage(name: string, today: string): PersonPage {
  return {
    slug: personSlug(name),
    name: name.trim(),
    aliases: [],
    oneLiner: `${name.trim()} appears in this brain's sources; what they do and the positions they took are noted below.`,
    prose: "",
    notes: [],
    updatedAt: today,
  };
}

/** Add a note, unless the same note (date, type, text, source) is already there. */
export function addPersonNote(page: PersonPage, note: PersonNote): PersonPage {
  const same = (n: PersonNote) => n.date === note.date && n.type === note.type && n.sourceId === note.sourceId && n.text === note.text;
  if (page.notes.some(same)) return page;
  return { ...page, notes: [...page.notes, note], updatedAt: maxDate(page.updatedAt, note.date) };
}

/** The page as its file's text: frontmatter, title, prose, notes section, footnotes (one per source). */
export function renderPersonPage(page: PersonPage): string {
  const frontmatter: Record<string, string | string[]> = {
    slug: page.slug,
    title: page.name,
    type: "thing",
    kind: "person",
    ...(page.aliases.length ? { aliases: page.aliases } : {}),
    oneLiner: page.oneLiner,
    status: "draft",
    updatedAt: page.updatedAt,
  };

  // One footnote per source, numbered in the order the notes first cite them.
  const footnoteBySource = new Map<string, number>();
  const footnoteDate = new Map<string, string>();
  const noteLines: string[] = [];
  for (const note of [...page.notes].sort((a, b) => b.date.localeCompare(a.date))) {
    if (!footnoteBySource.has(note.sourceId)) {
      footnoteBySource.set(note.sourceId, footnoteBySource.size + 1);
      footnoteDate.set(note.sourceId, note.date);
    }
    noteLines.push(`- ${note.date} · ${note.type} · ${oneLine(note.text)}[^${footnoteBySource.get(note.sourceId)}]`);
  }

  // The prose keeps its own footnotes: renumber them after the notes' ones.
  const prose = renumberFootnotes(page.prose, footnoteBySource.size);

  const parts = [`---\n${writeHeader(frontmatter)}\n---`, `# ${page.name}`];
  if (prose.body) parts.push(prose.body);
  parts.push([notesHeading(page.name), ...noteLines].join("\n"));
  const definitions = [
    ...[...footnoteBySource.entries()].map(([sourceId, n]) => `[^${n}]: ${sourceId} · ${footnoteDate.get(sourceId)}`),
    ...prose.definitions,
  ];
  if (definitions.length) parts.push(definitions.join("\n"));
  return `${parts.join("\n\n")}\n`;
}

/**
 * Read a person page back from its text (the file, or the page body as search returns it with its
 * frontmatter fields). Unknown text becomes prose; nothing is dropped except generated sections.
 */
export function parsePersonPage(fields: { slug: string; title: string; aliases?: string[]; oneLiner?: string; updatedAt?: string }, body: string): PersonPage {
  const heading = notesHeading(fields.title);
  const withoutTitle = body.replace(/^# .*\n+/, "");
  const at = withoutTitle.indexOf(heading);
  const proseText = at < 0 ? withoutTitle : withoutTitle.slice(0, at);
  const notesText = at < 0 ? "" : withoutTitle.slice(at + heading.length);

  // Footnote definitions anywhere in the body: number → source and date.
  const definitions = new Map<string, { sourceId: string; date: string }>();
  for (const match of body.matchAll(/^\[\^(\d+)\]:\s*(s_[0-9a-f]{12})\s*·\s*(\d{4}-\d{2}-\d{2})\s*$/gm)) {
    definitions.set(match[1]!, { sourceId: match[2]!, date: match[3]! });
  }

  const notes: PersonNote[] = [];
  for (const match of notesText.matchAll(/^- (\d{4}-\d{2}-\d{2}) · (does|position) · (.*?)\[\^(\d+)\]\s*$/gm)) {
    const source = definitions.get(match[4]!);
    if (source) notes.push({ date: match[1]!, type: match[2] as PersonNoteType, text: match[3]!.trim(), sourceId: source.sourceId });
  }

  // The prose, with the footnote definitions it uses.
  const proseBody = proseText.replace(/^\[\^\d+\]:.*$/gm, "").trim();
  const proseDefinitions = [...proseBody.matchAll(/\[\^(\d+)\]/g)]
    .map((m) => m[1]!)
    .filter((n, i, all) => all.indexOf(n) === i)
    .map((n) => (definitions.has(n) ? `[^${n}]: ${definitions.get(n)!.sourceId} · ${definitions.get(n)!.date}` : ""))
    .filter(Boolean);

  return {
    slug: fields.slug,
    name: fields.title,
    aliases: fields.aliases ?? [],
    oneLiner: fields.oneLiner ?? "",
    prose: proseDefinitions.length ? `${proseBody}\n\n${proseDefinitions.join("\n")}` : proseBody,
    notes,
    updatedAt: fields.updatedAt ?? "",
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function maxDate(a: string, b: string): string {
  return a > b ? a : b;
}

/** Split prose into body and footnote definitions, shifting its footnote numbers up by `offset`. */
function renumberFootnotes(prose: string, offset: number): { body: string; definitions: string[] } {
  const definitions: string[] = [];
  const bodyLines: string[] = [];
  for (const line of prose.split("\n")) {
    if (/^\[\^\d+\]:/.test(line.trim())) definitions.push(line.trim());
    else bodyLines.push(line);
  }
  const shift = (text: string) => text.replace(/\[\^(\d+)\]/g, (_all, n: string) => `[^${Number(n) + offset}]`);
  return { body: shift(bodyLines.join("\n").trim()), definitions: definitions.map(shift) };
}
