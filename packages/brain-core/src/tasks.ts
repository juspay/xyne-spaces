/**
 * Tasks: work someone asked for or took on (must-haves-spec.md §3). One file per task,
 * `Brain/tasks/<taskId>.md`, written only by the build; each change is a new version of that file.
 *
 *   ---
 *   taskId: t_7f3a1c9e2b40
 *   task: Investigate and reproduce the call admit-button failure
 *   owner: Mayank Bansal          who does it
 *   for: Shubham                  who asked for it or receives it
 *   due: null                     YYYY-MM-DD or null
 *   state: committed
 *   track: xyne-spaces-calling    the track (or other thing) it belongs to
 *   ticket: null
 *   createdFrom: s_02c4bc54af96
 *   updatedAt: 2026-08-26
 *   ---
 *   ## History
 *   - 2026-08-26 · committed · <person> agreed to investigate and reproduce it [s_02c4bc54af96]
 *
 * The history lines are the record. The current state is the history line with the latest date,
 * not the last line written (calls can be built after newer threads). Ported from the local test
 * app (apps/second-brain/src/tasks.ts).
 */
import { createHash } from "node:crypto";
import YAML from "yaml";
import { isName, NAME_MAX, normalizeName, SOURCE_ID_RE } from "./ids.js";
import { SLUG_RE } from "./pages.js";

export const TASK_STATES = ["requested", "committed", "done", "dropped", "moved-to-ticket"] as const;
export type TaskState = (typeof TASK_STATES)[number];
export const OPEN_TASK_STATES = new Set<string>(["requested", "committed"]);

export interface TaskEntry {
  date: string;
  state: TaskState;
  note: string;
  sourceId: string;
}

export interface Task {
  taskId: string;
  task: string;
  owner: string;
  for: string;
  due: string;
  state: TaskState;
  track: string;
  ticket: string;
  createdFrom: string;
  updatedAt: string;
  history: TaskEntry[];
  /** What `owner` and `for` are matched by, where the names themselves are sealed (the backend). */
  ownerKey?: string;
  forKey?: string;
}

/** One change the build agent makes to a task (spaces-brain-note-task). */
export interface TaskChange {
  op: "create" | "update";
  taskId?: string;
  task?: string;
  owner?: string | null;
  for?: string | null;
  due?: string | null;
  state: string;
  track?: string;
  ticket?: string | null;
  sourceId: string;
  date: string;
  /** One line: what happened, e.g. "<person> agreed to investigate and reproduce it". */
  note: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TASK_ID_RE = /^t_[0-9a-f]{12}$/;
/** A ticket's key, like XYNE-17198. */
export const TICKET_KEY_RE = /^[A-Za-z][A-Za-z0-9]{0,19}-\d{1,10}$/;
const HISTORY_RE = /^- (\d{4}-\d{2}-\d{2}) · ([a-z-]+) · (.*) \[(s_[0-9a-f]{12})\]$/;

/** The folder tasks live in, under the Brain root. */
export const TASKS_FOLDER = "tasks";

/** A task's file name. */
export function taskFileName(taskId: string): string {
  return `${taskId}.md`;
}

/** The task's id: the same task text from the same source always gets the same id, so a rerun updates it. */
export function taskIdFor(ownerId: string, sourceId: string, text: string): string {
  const key = `${ownerId}\n${sourceId}\n${normalizeName(text)}`;
  return `t_${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
}

/** The task with its history in date order, and its current state from the latest-dated line. */
export function foldTask(task: Task): Task {
  const ordered = task.history
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => a.entry.date.localeCompare(b.entry.date) || a.index - b.index)
    .map((item) => item.entry);
  const latest = ordered.at(-1);
  return { ...task, history: ordered, state: latest?.state ?? task.state, updatedAt: latest?.date ?? task.updatedAt };
}

/** A task file's text as a task. */
export function parseTask(text: string): Task {
  if (!text.startsWith("---\n")) throw new Error("task file has no frontmatter");
  const end = text.indexOf("\n---", 4);
  const data = (YAML.parse(text.slice(4, end)) ?? {}) as Record<string, unknown>;
  const field = (key: string) => (data[key] == null ? "" : String(data[key]));

  const history: TaskEntry[] = [];
  for (const line of text.slice(end + 4).split("\n")) {
    const match = HISTORY_RE.exec(line.trim());
    if (match) history.push({ date: match[1]!, state: match[2] as TaskState, note: match[3]!, sourceId: match[4]! });
  }

  return foldTask({
    taskId: field("taskId"),
    task: field("task"),
    owner: field("owner"),
    for: field("for"),
    due: field("due"),
    state: (field("state") || "requested") as TaskState,
    track: field("track"),
    ticket: field("ticket"),
    createdFrom: field("createdFrom"),
    updatedAt: field("updatedAt"),
    history,
  });
}

/** A task as its file's text. */
export function renderTask(task: Task): string {
  const frontmatter = {
    taskId: task.taskId,
    task: task.task,
    owner: task.owner || null,
    for: task.for || null,
    due: task.due || null,
    state: task.state,
    track: task.track || null,
    ticket: task.ticket || null,
    createdFrom: task.createdFrom,
    updatedAt: task.updatedAt,
  };
  const lines = task.history.map(
    (entry) => `- ${entry.date} · ${entry.state} · ${entry.note.replace(/\s+/g, " ").trim()} [${entry.sourceId}]`,
  );
  return `---\n${YAML.stringify(frontmatter).trimEnd()}\n---\n## History\n${lines.join("\n")}\n`;
}

/**
 * Apply one change to a task (`current` is null for a new one). Throws with a message the agent can
 * act on. The same source, state and date again replaces that history line instead of adding one.
 */
export function applyTaskChange(ownerId: string, current: Task | null, change: TaskChange): Task {
  // 1. Check the change.
  if (!TASK_STATES.includes(change.state as TaskState)) throw new Error(`state must be one of ${TASK_STATES.join(", ")}`);
  if (!DATE_RE.test(change.date)) throw new Error("date must look like 2026-12-07");
  if (change.due && !DATE_RE.test(change.due)) throw new Error("due must be YYYY-MM-DD or null");
  if ([change.owner, change.for].some((name) => name && !isName(name))) throw new Error(`owner and for are names: at most ${NAME_MAX} characters each`);
  if (change.ticket && !TICKET_KEY_RE.test(change.ticket)) throw new Error("ticket must be the ticket's key, like XYNE-17198, or null (say anything else about it in the note)");
  if (change.track && !SLUG_RE.test(change.track)) throw new Error("track must be the page's slug (lowercase letters, digits and hyphens)");
  if (!SOURCE_ID_RE.test(change.sourceId)) throw new Error("sourceId must look like s_0123456789ab");
  if (!change.note?.trim()) throw new Error("note is required: one line saying what happened");
  if (change.op === "create" && !change.task?.trim()) throw new Error("task is required when creating");
  if (change.op === "update" && !current) throw new Error("this task doesn't exist: find it with spaces-brain-find-task, or create it");

  // 2. Start from the current task, or a new one.
  const previous: Task = current ?? {
    taskId: taskIdFor(ownerId, change.sourceId, change.task ?? ""),
    task: "",
    owner: "",
    for: "",
    due: "",
    state: "requested",
    track: "",
    ticket: "",
    createdFrom: change.sourceId,
    updatedAt: change.date,
    history: [],
  };

  // 3. Change only the fields given; add (or replace) the history line.
  const sameLine = (entry: TaskEntry) =>
    entry.sourceId === change.sourceId && entry.state === change.state && entry.date === change.date;
  const next: Task = {
    ...previous,
    task: change.task?.trim() || previous.task,
    owner: change.owner === undefined ? previous.owner : (change.owner ?? ""),
    for: change.for === undefined ? previous.for : (change.for ?? ""),
    due: change.due === undefined ? previous.due : (change.due ?? ""),
    track: change.track ?? previous.track,
    ticket: change.ticket === undefined ? previous.ticket : (change.ticket ?? ""),
    history: [
      ...previous.history.filter((entry) => !sameLine(entry)),
      { date: change.date, state: change.state as TaskState, note: change.note.trim(), sourceId: change.sourceId },
    ],
  };
  return foldTask(next);
}
