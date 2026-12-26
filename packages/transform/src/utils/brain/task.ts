// Reads a Brain task: a Markdown file with YAML frontmatter and its history. The reading half of @xyne/brain-core's tasks.ts.
import { readHeader } from './header.js';
import { isRealDay } from './page.js';

export const TASK_STATES = ['requested', 'committed', 'done', 'dropped', 'moved-to-ticket'] as const;

type TaskState = (typeof TASK_STATES)[number];

interface TaskEntry {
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
}

export const TASK_ID_RE = /^t_[0-9a-f]{12}$/;

/** A ticket's key, like XYNE-17198. */
export const TICKET_KEY_RE = /^[A-Za-z][A-Za-z0-9]{0,19}-\d{1,10}$/;

const HISTORY_RE = /^- (\d{4}-\d{2}-\d{2}) · ([a-z-]+) · (.*) \[(s_[0-9a-f]{12})\]$/;

/** The task with its history in date order, and its current state from the latest-dated line. */
function foldTask(task: Task): Task {
  const ordered = task.history
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => a.entry.date.localeCompare(b.entry.date) || a.index - b.index)
    .map((item) => item.entry);
  const latest = ordered.at(-1);
  return { ...task, history: ordered, state: latest?.state ?? task.state, updatedAt: latest?.date ?? task.updatedAt };
}

/** A task file's text as a task. */
export function parseTask(text: string): Task {
  if (!text.startsWith('---\n')) throw new Error('task file has no frontmatter');
  const end = text.indexOf('\n---', 4);
  const data = readHeader(text.slice(4, end));
  const field = (key: string) => String(data[key] ?? '');

  const history: TaskEntry[] = [];
  for (const line of text.slice(end + 4).split('\n')) {
    const match = HISTORY_RE.exec(line.trim());
    if (match && isRealDay(match[1]!)) history.push({ date: match[1]!, state: match[2] as TaskState, note: match[3]!, sourceId: match[4]! });
  }

  return foldTask({
    taskId: field('taskId'),
    task: field('task'),
    owner: field('owner'),
    for: field('for'),
    due: field('due'),
    state: (field('state') || 'requested') as TaskState,
    track: field('track'),
    ticket: field('ticket'),
    createdFrom: field('createdFrom'),
    updatedAt: field('updatedAt'),
    history,
  });
}
