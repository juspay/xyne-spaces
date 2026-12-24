/**
 * The build agent's tools for people and tasks (must-haves-spec.md §3, §4):
 *
 *   spaces-brain-note-person   add a note (what someone does, or a position they took) to their person page
 *   spaces-brain-write-person  write a person's description; their notes are kept as they are
 *   spaces-brain-find-task     find tasks (open ones by default) by text, owner, for, track or id
 *   spaces-brain-note-task     create a task, or add a change to one
 *
 * Brain files are sealed and the backend never opens them, so these tools change a file the way the
 * agent would: read its current text (search returns it), change it here, and write it back whole
 * with the version it was read at. A file written moments ago may not be searchable yet, so the last
 * text written for each file is kept here for a short while and used when its version still matches.
 */
import {
  addPersonNote,
  applyTaskChange,
  GEN_END,
  GEN_START,
  newPersonPage,
  OPEN_TASK_STATES,
  pageDigest,
  pageFieldsOf,
  pageNamesOf,
  parsePage,
  parsePersonPage,
  parseTask,
  PERSON_NOTE_TYPES,
  personSlug,
  renderPersonPage,
  renderTask,
  SLUG_RE,
  TASK_STATES,
  taskDigest,
  taskFieldsOf,
  taskNamesOf,
  ticketOf,
  type Page,
  type PersonPage,
  type Task,
  type TaskChange,
} from "@xyne/brain-core";
import { errMsg } from "../errors.js";
import { brainFetch, brainFile, fileText, pageRef } from "./brain-tools.js";
import type { ToolDef } from "./xyne-spaces-tools.js";

type ToolResult = Awaited<ReturnType<ToolDef["handler"]>>;
const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const strArg = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const today = () => new Date().toISOString().slice(0, 10);

/** A page's names as its write sends them: sealed fields beside `fields`, never in it (that is stored readable). */
export function sealedNamesOf(page: Page): { people: string; owner: string } {
  const { people, owner } = pageNamesOf(page);
  return { people: people.join("\n"), owner };
}

// ─── Person pages ──────────────────────────────────────────────────────────

/** The person page as it is saved (null when there is none), with its version. */
async function currentPersonPage(slug: string): Promise<{ page: PersonPage; version: number } | null> {
  const file = await brainFile(slug);
  if (!file) return null;
  if (file.type !== "thing") throw new Error(`${slug} is an event page, not a person`);
  const { page } = parsePage(`thing/${slug}.md`, file.markdown);
  if (!page) throw new Error(`the page ${slug} can't be parsed`);
  if (page.kind !== "person") throw new Error(`${slug} is a ${page.kind} page, not a person`);
  if (page.status === "validated") throw new Error(`${slug} was checked by the brain's owner (status: validated): it isn't changed`);
  return { page: parsePersonPage(page, page.body), version: file.version };
}

/** Write a person page whole, checked against the page rules first. */
async function savePersonPage(page: PersonPage, baseVersion: number | null): Promise<number> {
  const markdown = renderPersonPage(page);
  const { page: parsed, errors } = parsePage(`thing/${page.slug}.md`, markdown);
  if (!parsed || errors.length) throw new Error(`the person page has problems:\n- ${errors.join("\n- ")}`);
  const saved = await brainFetch<{ version: number }>("/page", {
    page: pageDigest(page.slug),
    slug: page.slug,
    type: "thing",
    file: fileText(markdown),
    title: parsed.title,
    oneLiner: parsed.oneLiner,
    ...sealedNamesOf(parsed),
    fields: pageFieldsOf(parsed),
    ...(baseVersion !== null ? { baseVersion } : {}),
  });
  return saved.version;
}

export const spacesBrainNotePerson: ToolDef = {
  name: "spaces-brain-note-person",
  description: [
    "Record one note about a person (never the brain's owner): what they do, own, run or are responsible for (type 'does'), or a position they stated: argued for, objected to, preferred, worried about (type 'position').",
    "One sentence with exact names and ids, the source id and the date it was said. Say what they said, never what you infer.",
    "The note goes on their person page (created on the first note). At the end of the build, rewrite each person you noted with spaces-brain-write-person.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Their full name as the source spells it." },
      type: { type: "string", enum: [...PERSON_NOTE_TYPES] },
      text: { type: "string", description: "One sentence, e.g. 'Preferred <option A> over <option B> for <topic>, because <reason>.'" },
      sourceId: { type: "string", description: "s_ followed by 12 hex characters." },
      date: { type: "string", description: "YYYY-MM-DD: when it was said." },
    },
    required: ["name", "type", "text", "sourceId", "date"],
  },
  userOnly: true,
  async handler(args, ctx) {
    const name = strArg(args["name"]);
    const type = strArg(args["type"]);
    const text = strArg(args["text"]);
    const sourceId = strArg(args["sourceId"]);
    const date = strArg(args["date"]);
    if (!name || !text) return err("spaces-brain-note-person needs a name and the note's text.");
    if (!PERSON_NOTE_TYPES.includes(type as (typeof PERSON_NOTE_TYPES)[number])) return err("type must be 'does' or 'position'.");
    if (!/^s_[0-9a-f]{12}$/.test(sourceId)) return err("sourceId must look like s_0123456789ab.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return err("date must look like 2026-12-07.");

    const slug = personSlug(name);
    try {
      const current = await currentPersonPage(slug);
      const page = current?.page ?? newPersonPage(name, today());
      const noted = addPersonNote(page, { date, type: type as (typeof PERSON_NOTE_TYPES)[number], text, sourceId });
      if (noted === page) return ok(`That note is already on ${slug}.`);
      await savePersonPage(noted, current?.version ?? null);
      return ok(`Noted on ${slug} (${noted.notes.length} note(s)).`);
    } catch (e) {
      return err(`Could not note ${name}: ${errMsg(e)}`);
    }
  },
};

export const spacesBrainWritePerson: ToolDef = {
  name: "spaces-brain-write-person",
  description: [
    "Write the description of a person you noted in this build, from their notes (read the page first with spaces-brain-read-page, edit: true).",
    "prose: who they are now: role and team, the areas they work on (2–3 present-tense sentences, no dates, no one-off tasks), what they own, and a `## Positions` section with what they argued for or objected to, per topic, each with its date. Every sentence footnoted (`[^n]` with definitions `[^n]: s_<id> · <date>` at the bottom). At most 500 words. Don't retell meetings.",
    "Their notes section is kept as it is; don't include it. The page is rewritten from scratch each time.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string" },
      oneLiner: { type: "string", description: "8–40 words: who they are, with their role and main areas." },
      prose: { type: "string", description: "The description, with its footnote definitions at the end." },
      aliases: { type: "array", items: { type: "string" }, description: "Other names people use for them." },
    },
    required: ["name", "oneLiner", "prose"],
  },
  userOnly: true,
  async handler(args, ctx) {
    const name = strArg(args["name"]);
    const oneLiner = strArg(args["oneLiner"]);
    const prose = typeof args["prose"] === "string" ? args["prose"].trim() : "";
    if (!name || !oneLiner || !prose) return err("spaces-brain-write-person needs name, oneLiner and prose.");
    if (prose.includes(GEN_START) || prose.includes(GEN_END)) return err("Don't include the generated sections in the prose.");

    const slug = personSlug(name);
    try {
      const current = await currentPersonPage(slug);
      if (!current) return err(`${slug} has no notes yet: note them with spaces-brain-note-person first.`);
      const aliases = Array.isArray(args["aliases"]) ? args["aliases"].map(strArg).filter(Boolean) : current.page.aliases;
      const page: PersonPage = { ...current.page, oneLiner, prose, aliases, updatedAt: today() };
      const version = await savePersonPage(page, current.version);
      return ok(`Saved ${slug} (version ${version}).`);
    } catch (e) {
      return err(`Could not write ${name}: ${errMsg(e)}`);
    }
  },
};

// ─── Tasks ─────────────────────────────────────────────────────────────────

interface TaskHit {
  slug?: string;
  body?: string;
}

/** A task as one listing line. */
function taskLine(task: Task): string {
  const last = task.history.at(-1);
  const parts = [
    task.taskId,
    task.state,
    task.task,
    `owner: ${task.owner || "unassigned"}`,
    ...(task.for ? [`for: ${task.for}`] : []),
    ...(task.due ? [`due: ${task.due}`] : []),
    ...(task.track ? [`track: ${task.track}`] : []),
    ...(last ? [`last: ${last.date} ${last.note}`] : []),
  ];
  return `- ${parts.join(" · ")}`;
}

/** The task as it is saved, with its version (null when it doesn't exist). */
async function currentTask(taskId: string): Promise<{ task: Task; version: number } | null> {
  const file = await brainFile(taskId);
  return file && { task: parseTask(file.markdown), version: file.version };
}

/** The slug of the page a task's track names (its slug, or a docId as search shows it). Throws when it is no thing page. */
async function trackSlug(track: string): Promise<string> {
  let page: { slug: string; type: string } | undefined;
  if (track.startsWith("p_")) {
    const file = await brainFile(track);
    if (file) page = { slug: file.id, type: file.type };
  } else if (SLUG_RE.test(track)) {
    const known = await brainFetch<{ pages: Array<{ type: string }> }>("/pages/versions", { pages: [pageDigest(track)] });
    if (known.pages[0]) page = { slug: track, type: known.pages[0].type };
  }
  if (!page) throw new Error(`there is no page "${track}": use an existing page's slug (spaces-brain-search finds it), write that page first, or leave track out`);
  if (page.type !== "thing") throw new Error(`"${track}" is not a thing page: a task belongs to a track or another thing`);
  return page.slug;
}

export const spacesBrainFindTask: ToolDef = {
  name: "spaces-brain-find-task",
  description: [
    "Find tasks already recorded in the brain: open ones (requested, committed) unless you give a state. Call it before recording a task, so an existing one is updated instead of duplicated.",
    "text matches the task's wording (by meaning and keywords); owner and for match a person's name exactly; track is the track's slug.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string" },
      owner: { type: "string" },
      for: { type: "string" },
      track: { type: "string" },
      state: { type: "string", enum: [...TASK_STATES] },
    },
  },
  userOnly: true,
  async handler(args, ctx) {
    const query: Record<string, string> = {};
    for (const key of ["text", "owner", "for", "track", "state"]) {
      const value = strArg(args[key]);
      if (!value) continue;
      // Sealed after this, so no one later can: names are matched as they were stored, trimmed and in lower case.
      query[key] = key === "track" ? pageRef(value) : key === "owner" || key === "for" ? value.toLowerCase() : value;
    }
    try {
      const found = await brainFetch<{ tasks: TaskHit[] }>("/tasks/search", query);
      const tasks = found.tasks.flatMap((hit) => (hit.body ? [parseTask(hit.body)] : []));
      if (!tasks.length) return ok("No matching task. Record it with spaces-brain-note-task (op: create).");
      return ok([`${tasks.length} task(s):`, ...tasks.map(taskLine)].join("\n"));
    } catch (e) {
      return err(`Could not search tasks: ${errMsg(e)}`);
    }
  },
};

export const spacesBrainNoteTask: ToolDef = {
  name: "spaces-brain-note-task",
  description: [
    "Record a task (work someone asked for or took on), or a change to one. Find it first with spaces-brain-find-task: op 'update' with its taskId and only what changed; op 'create' for a new one.",
    "task: a standalone line with exact names ('Fix login 403 on spaces.xyne.ai community version'), not 'fix it'. owner: who will do it; for: who asked for it or receives it. Names as the source writes them.",
    "state: requested ('can you look at X?' with no reply), committed ('on it', 'I'll take it'), done (only when someone confirms it), dropped, moved-to-ticket (with the ticket key).",
    "due: YYYY-MM-DD or null (vague deadlines: null, keep the words in task). note: one line on what happened, e.g. '<person> agreed to investigate and reproduce it'.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      op: { type: "string", enum: ["create", "update"] },
      taskId: { type: "string" },
      task: { type: "string" },
      owner: { type: ["string", "null"] },
      for: { type: ["string", "null"] },
      due: { type: ["string", "null"] },
      state: { type: "string", enum: [...TASK_STATES] },
      track: { type: "string", description: "The slug of the track (or other thing) it belongs to: a page that exists." },
      ticket: { type: ["string", "null"] },
      sourceId: { type: "string" },
      date: { type: "string", description: "YYYY-MM-DD: when this happened." },
      note: { type: "string" },
    },
    required: ["op", "state", "sourceId", "date", "note"],
  },
  userOnly: true,
  async handler(args) {
    const op = strArg(args["op"]);
    if (op !== "create" && op !== "update") return err("op must be 'create' or 'update'.");
    const optional = (key: string): string | null | undefined =>
      args[key] === null ? null : typeof args[key] === "string" ? (args[key] as string).trim() : undefined;

    const change: TaskChange = {
      op,
      state: strArg(args["state"]),
      sourceId: strArg(args["sourceId"]),
      date: strArg(args["date"]),
      note: strArg(args["note"]),
      ...(strArg(args["taskId"]) ? { taskId: strArg(args["taskId"]) } : {}),
      ...(strArg(args["task"]) ? { task: strArg(args["task"]) } : {}),
      ...(optional("owner") !== undefined ? { owner: optional("owner")! } : {}),
      ...(optional("for") !== undefined ? { for: optional("for")! } : {}),
      ...(optional("due") !== undefined ? { due: optional("due")! } : {}),
      ...(strArg(args["track"]) ? { track: strArg(args["track"]) } : {}),
      ...(optional("ticket") !== undefined ? { ticket: optional("ticket")! } : {}),
    };

    try {
      if (change.track) change.track = await trackSlug(change.track);
      // The task's id: given for an update; for a new one the backend makes it (a rerun gets the same id).
      if (op === "create" && !change.task) return err("task is required when creating.");
      const taskId = op === "create" ? (await brainFetch<{ taskId: string }>("/tasks/id", { digest: taskDigest(change.sourceId, change.task!) })).taskId : (change.taskId ?? "");
      if (!taskId) return err("op 'update' needs the taskId from spaces-brain-find-task.");

      const current = await currentTask(taskId);
      const next = current ? applyTaskChange(taskId, current.task, { ...change, op: "update" }) : op === "create" ? applyTaskChange(taskId, null, change) : null;
      if (!next) return err(`No task ${taskId}: find it with spaces-brain-find-task, or use op 'create'.`);

      const markdown = renderTask(next);
      // Read back from the file's text, as the file job will.
      const written = parseTask(markdown);
      const saved = await brainFetch<{ version: number }>("/task", {
        taskId,
        file: fileText(markdown),
        taskText: next.task,
        ticket: ticketOf(written),
        ...taskNamesOf(written),
        fields: taskFieldsOf(written),
        ...(current ? { baseVersion: current.version } : {}),
      });
      const verb = current ? "Updated" : "Created";
      const open = OPEN_TASK_STATES.has(next.state) ? "open" : "closed";
      return ok(`${verb} ${taskId} (${next.state}, ${open}): ${next.task}`);
    } catch (e) {
      return err(`Could not record the task: ${errMsg(e)}`);
    }
  },
};

export const brainPeopleTaskTools: readonly ToolDef[] = [
  spacesBrainNotePerson,
  spacesBrainWritePerson,
  spacesBrainFindTask,
  spacesBrainNoteTask,
];
