// People: signal accumulates from every source, and the people job writes a person page only
// once there is enough to say (design decision "people-job"). The compile agent never writes
// person pages; it records observations with `note_person`.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runAgent, type AgentEvent } from "./agent.js";
import { deriveAll } from "./derive.js";
import { DOC_ID_RE, scanWiki, syncPage, writeIndex } from "./pages.js";
import { SCHEMA_MD } from "./schema-doc.js";
import { addSource, listSourceIds, readMeta, sourceTime } from "./sources.js";
import { appendLog, ensureBrain, readState, today } from "./store.js";
import { normalizeName } from "./vespa.js";

/** Thresholds for writing a page: enough sources, or a known role and a few sources. */
export const MIN_SOURCES = 5;
export const MIN_SOURCES_WITH_ROLE = 2;
/** At most this many person pages are (re)written per run; the rest wait for the next build. */
export const PAGES_PER_RUN = Number(process.env.BRAIN_PEOPLE_PER_RUN) || 5;

export interface PersonNote {
  /** Spaces user id when known, else "" (matched by name). */
  personId: string;
  name: string;
  text: string;
  sourceId: string;
  span: string;
  date: string;
}

export interface Person {
  id: string;
  name: string;
  /** sourceId -> roles in that source */
  sources: Map<string, string[]>;
  notes: PersonNote[];
  lastDate: string;
}

const notesFile = (userId: string) => join(ensureBrain(userId).root, ".brain", "people-notes.jsonl");
const stateFile = (userId: string) => join(ensureBrain(userId).root, ".brain", "people.json");

/** Record what a source says someone does or owns. The person is matched to the source's people by name. */
export function notePerson(userId: string, note: Omit<PersonNote, "personId">): PersonNote {
  const meta = readMeta(userId, note.sourceId);
  if (!meta) throw new Error(`No source ${note.sourceId}`);
  const key = normalizeName(note.name);
  const match = (meta.people ?? []).find((p) => normalizeName(p.name) === key);
  const full: PersonNote = { ...note, personId: match?.id ?? "", name: match?.name ?? note.name.trim() };
  appendFileSync(notesFile(userId), JSON.stringify(full) + "\n");
  return full;
}

export function readNotes(userId: string): PersonNote[] {
  const f = notesFile(userId);
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as PersonNote);
}

/**
 * Everyone seen in a source, with the sources they appear in and the notes about them.
 * `compiledOnly` counts only sources already built into the wiki, so person pages grow with the
 * wiki instead of from everything imported.
 */
export function accumulatePeople(userId: string, opts: { compiledOnly?: boolean } = {}): Map<string, Person> {
  const people = new Map<string, Person>();
  const byName = new Map<string, string>();
  const state = opts.compiledOnly ? readState(userId) : null;
  for (const sourceId of listSourceIds(userId)) {
    if (state && state.sources[sourceId]?.status !== "compiled") continue;
    const meta = readMeta(userId, sourceId);
    if (!meta?.people?.length || meta.connector === "spaces-profile") continue;
    const date = sourceTime(meta).slice(0, 10);
    for (const p of meta.people) {
      const person: Person = people.get(p.id) ?? { id: p.id, name: p.name, sources: new Map(), notes: [], lastDate: "" };
      person.sources.set(sourceId, p.roles);
      if (date > person.lastDate) person.lastDate = date;
      people.set(p.id, person);
      byName.set(normalizeName(p.name), p.id);
    }
  }
  for (const n of readNotes(userId)) {
    const id = n.personId || byName.get(normalizeName(n.name)) || `name:${normalizeName(n.name)}`;
    const person: Person = people.get(id) ?? { id, name: n.name, sources: new Map(), notes: [], lastDate: "" };
    person.notes.push(n);
    people.set(id, person);
  }
  return people;
}

interface PeopleState {
  /** person id -> what the page was last written from */
  written: Record<string, { docId: string; sources: number; notes: number; profile: string }>;
}

function readPeopleState(userId: string): PeopleState {
  const f = stateFile(userId);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as PeopleState) : { written: {} };
}

function writePeopleState(userId: string, s: PeopleState): void {
  const f = stateFile(userId);
  writeFileSync(`${f}.tmp`, JSON.stringify(s, null, 2));
  renameSync(`${f}.tmp`, f);
}

export function personDocId(name: string, id: string, taken: Set<string>): string {
  // Display names carry emoji and other scripts ("Sumant 月"); a docId keeps only a-z, 0-9 and hyphens.
  const base =
    normalizeName(name)
      .normalize("NFKD")
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/[\s-]+/g, "-")
      .slice(0, 60) || "person";
  const docId = DOC_ID_RE.test(base) && !taken.has(base) ? base : `${base}-${id.slice(-6).toLowerCase()}`;
  return docId;
}

function peoplePrompt(p: Person, docId: string, profileSourceId: string | null, events: { docId: string; title: string; date: string }[]): string {
  const sources = [...p.sources.entries()].map(([sid, roles]) => ({ sid, roles })).slice(-40);
  return [
    `Write the person page \`wiki/thing/${docId}.md\` for ${p.name} (Spaces user id ${p.id}). Today is ${today()}.`,
    `Rewrite it completely if it exists. Use \`type: thing\`, \`kind: person\`, \`docId: ${docId}\`, and put the Spaces user id in \`identifiers\`.`,
    "",
    "Say who they are and what they do: role and team (from the profile), what they own or run, and what they worked on recently.",
    "Only what the sources show; every sentence with a fact footnoted. Describe what they did; call them an owner or go-to person only when a source says so",
    "or several sources show it. Prose, not a list of threads. At most 1,200 words.",
    "Do not edit any other page.",
    "",
    profileSourceId ? `Profile source: raw/${profileSourceId}.md` : "No Spaces profile is available.",
    "",
    `Sources they appear in (${p.sources.size}, most recent last; read the ones you need):`,
    ...sources.map((s) => `- raw/${s.sid}.md — ${s.roles.join(", ")}`),
    "",
    p.notes.length ? "Observations recorded while compiling:" : "",
    ...p.notes.map((n) => `- ${n.text} (${n.sourceId} ${n.span} · ${n.date})`),
    "",
    events.length ? "Events they took part in:" : "",
    ...events.map((e) => `- ${e.date} ${e.docId}: ${e.title}`),
  ]
    .filter((l, i, a) => l !== "" || a[i - 1] !== "")
    .join("\n");
}

export interface PeopleResult {
  candidates: number;
  written: string[];
  skipped: number;
  /** Candidates left for the next run because of PAGES_PER_RUN. */
  deferred: number;
  failed: { name: string; error: string }[];
}

/** Write or rewrite person pages for everyone with enough signal. Runs after each build. */
export async function runPeopleJob(userId: string, emit: (e: AgentEvent | { kind: "status"; text: string }) => void): Promise<PeopleResult> {
  const paths = ensureBrain(userId);
  const people = [...accumulatePeople(userId, { compiledOnly: true }).values()]
    .filter((p) => p.sources.size + p.notes.length >= MIN_SOURCES_WITH_ROLE)
    .sort((a, b) => b.sources.size + b.notes.length - (a.sources.size + a.notes.length));
  const state = readPeopleState(userId);
  const result: PeopleResult = { candidates: 0, written: [], skipped: 0, deferred: 0, failed: [] };

  // Work profile fields only (role, team, manager) for people with a Spaces id.
  const spacesIds = people.map((p) => p.id).filter((id) => !id.startsWith("name:"));
  let profiles = new Map<string, { role: string; team: string; manager: string }>();
  try {
    // Loaded on demand: the Spaces connector needs the Spaces MCP sign-in, which this brain may not have.
    const { fetchWorkProfiles } = await import("./connectors/spaces.js");
    profiles = await fetchWorkProfiles(spacesIds);
  } catch (e) {
    emit({ kind: "status", text: `Profiles unavailable: ${(e as Error).message}` });
  }

  const scan = scanWiki(userId);
  const taken = new Set(scan.pages.keys());
  const events = [...scan.pages.values()].filter((p) => p.type === "event");

  for (const p of people) {
    const profile = profiles.get(p.id);
    const enough = p.sources.size >= MIN_SOURCES || (Boolean(profile?.role) && p.sources.size >= MIN_SOURCES_WITH_ROLE);
    if (!enough) continue;
    result.candidates++;
    const profileKey = profile ? `${profile.role}|${profile.team}|${profile.manager}` : "";
    const prev = state.written[p.id];
    if (prev && prev.sources === p.sources.size && prev.notes === p.notes.length && prev.profile === profileKey) {
      result.skipped++;
      continue;
    }
    if (result.written.length + result.failed.length >= PAGES_PER_RUN) {
      result.deferred++;
      continue;
    }
    const docId = prev?.docId ?? personDocId(p.name, p.id, taken);
    taken.add(docId);

    let profileSourceId: string | null = null;
    if (profile) {
      const text = [
        `# Spaces profile: ${p.name}`,
        "",
        `${p.name} · role: ${profile.role || "unknown"} · team: ${profile.team || "unknown"}${profile.manager ? ` · manager: ${profile.manager}` : ""}`,
        `As of ${today()} in Xyne Spaces.`,
        "",
      ].join("\n");
      const r = await addSource(userId, `spaces/people/${p.id}.md`, Buffer.from(text), {
        title: `Spaces profile: ${p.name} (${profile.role || "role unknown"}, ${profile.team || "team unknown"})`,
        connector: "spaces-profile",
        externalId: p.id,
        createdAt: new Date().toISOString(),
      });
      profileSourceId = r.sourceId;
    }

    const key = normalizeName(p.name);
    const theirEvents = events
      .filter((e) => e.participants.some((x) => x === docId || normalizeName(x) === key))
      .map((e) => ({ docId: e.docId, title: e.title, date: e.date }));
    emit({ kind: "status", text: `Writing person page for ${p.name} (${p.sources.size} sources, ${p.notes.length} notes)` });
    const r = await runAgent({
      cwd: paths.root,
      userId,
      prompt: peoplePrompt(p, docId, profileSourceId, theirEvents),
      systemPrompt: SCHEMA_MD,
      onEvent: emit,
    });
    if (!r.ok) {
      result.failed.push({ name: p.name, error: r.error ?? "agent failed" });
      continue;
    }
    state.written[p.id] = { docId, sources: p.sources.size, notes: p.notes.length, profile: profileKey };
    result.written.push(docId);
  }
  writePeopleState(userId, state);

  deriveAll(userId);
  const after = scanWiki(userId);
  const valid = [...after.pages.values()].filter((pg) => !after.errors.get(pg.path)?.length);
  for (const docId of result.written) {
    const page = after.pages.get(docId);
    if (page && !after.errors.get(page.path)?.length) await syncPage(userId, page);
    else if (page) emit({ kind: "status", text: `${page.path} not indexed: ${(after.errors.get(page.path) ?? []).join("; ")}` });
  }
  writeIndex(userId, valid);
  appendLog(userId, "people", `${result.written.length} person page(s) written`, [
    `candidates: ${result.candidates}, unchanged: ${result.skipped}`,
    ...result.written.map((d) => `wrote ${d}`),
    ...result.failed.map((f) => `failed ${f.name}: ${f.error.slice(0, 200)}`),
  ]);
  return result;
}
