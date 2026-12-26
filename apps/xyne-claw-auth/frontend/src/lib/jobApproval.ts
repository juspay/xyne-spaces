import type { ScheduledJob } from "./types";

/** A job's task and context as its approval names them. */
export function jobText(task: string, context: string | null | undefined): { task: string; context?: string } {
  const trimmed = context?.trim();
  return { task: task.trim(), ...(trimmed ? { context: trimmed } : {}) };
}

/**
 * What saving a new prompt approves: the job as the card showed it, with the prompt as it was typed.
 * Null when the saved job has another context or label than the card: they are shown first.
 */
export function jobToApprove(shown: ScheduledJob, typed: string, saved: ScheduledJob): ScheduledJob | null {
  return saved.context === shown.context && saved.label === shown.label ? { ...shown, task: typed } : null;
}
