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
  parsePage,
  parsePersonPage,
  parseTask,
  PERSON_NOTE_TYPES,
  personSlug,
  renderPersonPage,
  renderTask,
  stripGenerated,
  TASK_STATES,
  type PersonPage,
  type Task,
  type TaskChange,
} from "@xyne/brain-core";
import { errMsg } from "../errors.js";
import { brainFetch } from "./brain-tools.js";
import type { ToolDef } from "./xyne-spaces-tools.js";

type ToolResult = Awaited<ReturnType<ToolDef["handler"]>>;
const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const strArg = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const today = () => new Date().toISOString().slice(0, 10);

// ─── Recently written files ────────────────────────────────────────────────

/** How long the text of a file written here is trusted (it is searchable well before this). */
const RECENT_TTL_MS = 30 * 60 * 1000;

interface RecentFile {
  version: number;
  text: string;
  at: number;
}

/** Last text written per user and file ("<userId>:page:<slug>" or "<userId>:task:<taskId>"). */
const recentFiles = new Map<string, RecentFile>();

function rememberWritten(key: string, version: number, text: string): void {
  recentFiles.set(key, { version, text, at: Date.now() });
  for (const [k, file] of recentFiles) {
    if (Date.now() - file.at > RECENT_TTL_MS) recentFiles.delete(k);
  }
}

/** The text written here at `version`, if it is that version and recent. */
function recentText(key: string, version: number): string | null {
  const file = recentFiles.get(key);
  if (!file || file.version !== version || Date.now() - file.at > RECENT_TTL_MS) return null;
  return file.text;
}

// ─── Person pages ──────────────────────────────────────────────────────────

interface PageVersion {
  slug: string;
  type: string;
  version: number;
}

interface PageReadAnswer {
  page: { slug?: string; title?: string; aliases?: string[]; oneLiner?: string; kind?: string; body?: string; updatedAt?: number };
}

/** The person page as it is now (null when there is none), with its version. */
async function currentPersonPage(userId: string, slug: string): Promise<{ page: PersonPage; version: number } | null> {
  const known = await brainFetch<{ pages: PageVersion[] }>("/pages/versions", { slugs: [slug] });
  const current = known.pages.find((p) => p.slug === slug);
  if (!current) return null;
  if (current.type !== "thing") throw new Error(`${slug} is an event page, not a person`);

  // 1. Written here moments ago: use that text.
  const written = recentText(`${userId}:page:${slug}`, current.version);
  if (written) {
    const parsed = parsePage(`thing/${slug}.md`, written).page;
    if (parsed) return { page: parsePersonPage(parsed, parsed.body), version: current.version };
  }

  // 2. Otherwise, as search has it (the generated sections are left out).
  const read = await brainFetch<PageReadAnswer>(`/page?docId=${encodeURIComponent(slug)}`);
  const p = read.page;
  if (p.kind && p.kind !== "person") throw new Error(`${slug} is a ${p.kind} page, not a person`);
  const body = stripGenerated(p.body ?? "");
  const page = parsePersonPage(
    { slug, title: p.title ?? slug, aliases: p.aliases ?? [], oneLiner: p.oneLiner ?? "", updatedAt: today() },
    body,
  );
  return { page, version: current.version };
}

/** Write a person page whole, checked against the page rules first. */
async function savePersonPage(userId: string, page: PersonPage, baseVersion: number | null): Promise<number> {
  const markdown = renderPersonPage(page);
  const { errors } = parsePage(`thing/${page.slug}.md`, markdown);
  if (errors.length) throw new Error(`the person page has problems:\n- ${errors.join("\n- ")}`);
  const saved = await brainFetch<{ version: number }>("/page", {
    slug: page.slug,
    type: "thing",
    markdown,
    ...(baseVersion !== null ? { baseVersion } : {}),
  });
  rememberWritten(`${userId}:page:${page.slug}`, saved.version, markdown);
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
      text: { type: "string", description: "One sentence, e.g. 'Preferred building the migration checks into the existing release workflow.'" },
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
      const current = await currentPersonPage(ctx.userId, slug);
      const page = current?.page ?? newPersonPage(name, today());
      const noted = addPersonNote(page, { date, type: type as (typeof PERSON_NOTE_TYPES)[number], text, sourceId });
      if (noted === page) return ok(`That note is already on ${slug}.`);
      await savePersonPage(ctx.userId, noted, current?.version ?? null);
      return ok(`Noted on ${slug} (${noted.notes.length} note(s)).`);
    } catch (e) {
      return err(`Could not note ${name}: ${errMsg(e)}`);
    }
  },
};

export const spacesBrainWritePerson: ToolDef = {
  name: "spaces-brain-write-person",
  description: [
    "Write the description of a person you noted in this build, from their notes (read the page first with spaces-brain-read-page).",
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
      const current = await currentPersonPage(ctx.userId, slug);
      if (!current) return err(`${slug} has no notes yet: note them with spaces-brain-note-person first.`);
      const aliases = Array.isArray(args["aliases"]) ? args["aliases"].map(strArg).filter(Boolean) : current.page.aliases;
      const page: PersonPage = { ...current.page, oneLiner, prose, aliases, updatedAt: today() };
      const version = await savePersonPage(ctx.userId, page, current.version);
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

/** The task's current text and version (null when it doesn't exist). */
async function currentTask(userId: string, taskId: string): Promise<{ task: Task; version: number } | null> {
  const known = await brainFetch<{ tasks: Array<{ taskId: string; version: number }> }>("/tasks/versions", { taskIds: [taskId] });
  const current = known.tasks.find((t) => t.taskId === taskId);
  if (!current) return null;

  const written = recentText(`${userId}:task:${taskId}`, current.version);
  if (written) return { task: parseTask(written), version: current.version };

  const found = await brainFetch<{ tasks: TaskHit[] }>("/tasks/search", { taskId });
  const body = found.tasks[0]?.body;
  if (!body) throw new Error(`task ${taskId} exists but can't be read yet; try again in a moment`);
  return { task: parseTask(body), version: current.version };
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
      if (value) query[key] = value;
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
      track: { type: "string", description: "The track (or other thing) slug it belongs to." },
      ticket: { type: ["string", "null"] },
      sourceId: { type: "string" },
      date: { type: "string", description: "YYYY-MM-DD: when this happened." },
      note: { type: "string" },
    },
    required: ["op", "state", "sourceId", "date", "note"],
  },
  userOnly: true,
  async handler(args, ctx) {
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
      // The task's id: given for an update; computed for a new one (a rerun computes the same id).
      const fresh = op === "create" ? applyTaskChange(ctx.userId, null, change) : null;
      const taskId = op === "create" ? fresh!.taskId : change.taskId ?? "";
      if (!taskId) return err("op 'update' needs the taskId from spaces-brain-find-task.");

      const current = await currentTask(ctx.userId, taskId);
      const next = current ? applyTaskChange(ctx.userId, current.task, { ...change, op: "update" }) : fresh;
      if (!next) return err(`No task ${taskId}: find it with spaces-brain-find-task, or use op 'create'.`);

      const markdown = renderTask(next);
      const saved = await brainFetch<{ version: number }>("/task", {
        taskId,
        markdown,
        ...(current ? { baseVersion: current.version } : {}),
      });
      rememberWritten(`${ctx.userId}:task:${taskId}`, saved.version, markdown);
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
