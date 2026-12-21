/**
 * A run's task as a list shows it. Claw may store a typed task as a reference marker: the
 * person who ran it opens it in their browser (listMarkers); anyone else, or a row that names no
 * conversation to open it in, sees `ENCRYPTED_TASK`.
 */
import type { AgentRun } from './clawRunsTypes';
import type { ListMarkerReader, ListMarkerRow } from './listMarkers';
import { fillMarkers, markerIds } from './markerText';

/** Shown for a task this browser cannot open. */
export const ENCRYPTED_TASK = 'Encrypted task';
/** Shown while a task is being opened. */
export const TASK_OPENING = '…';

type RunTaskSource = Pick<AgentRun, 'task' | 'agentSlug' | 'conversationId'>;

/** A run's task for display: its text, and whether that is the task itself. */
export interface RunTaskView {
  /** Null where the server left the task out (another person's run). */
  text: string | null;
  /**
   * 'plain' the task as stored; 'opened' its markers opened here; 'pending' being opened;
   * 'unavailable' it cannot be opened in this browser.
   */
  state: 'plain' | 'opened' | 'pending' | 'unavailable';
}

/** Whether `view` holds the task's own text (so it can be searched, or sent again). */
export function hasTaskText(view: RunTaskView): boolean {
  return view.state === 'plain' || view.state === 'opened';
}

/** What to open for a run whose task holds markers; none for a plain task or no conversation. */
export function runTaskRow(run: RunTaskSource): ListMarkerRow | undefined {
  const ids = markerIds(run.task);
  if (ids.length === 0 || !run.conversationId) return undefined;
  return { slug: run.agentSlug, conversationId: run.conversationId, ids };
}

/** A run's task as `read` has it opened. */
export function runTaskView(run: RunTaskSource, read: ListMarkerReader): RunTaskView {
  const task = run.task;
  const ids = markerIds(task);
  if (task === null || ids.length === 0) return { text: task, state: 'plain' };
  if (!run.conversationId) return { text: ENCRYPTED_TASK, state: 'unavailable' };
  const opened = fillMarkers(task, read.text);
  if (opened !== undefined) return { text: opened, state: 'opened' };
  return ids.some(id => read.state(id) === 'unavailable')
    ? { text: ENCRYPTED_TASK, state: 'unavailable' }
    : { text: TASK_OPENING, state: 'pending' };
}

/** A task shown where its row names no conversation to open it in: markers read as encrypted. */
export function sealedTaskLabel<T extends string | null | undefined>(task: T): T | string {
  return markerIds(task).length > 0 ? ENCRYPTED_TASK : task;
}
