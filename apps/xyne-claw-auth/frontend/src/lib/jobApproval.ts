import type { ScheduledJob } from "./types";

/**
 * What saving a new prompt approves: the job as its card showed it, with the prompt as it was typed.
 * Null when the saved job has another context or label than the card: they are shown first.
 */
export function jobToApprove(shown: ScheduledJob, typed: string, saved: ScheduledJob): ScheduledJob | null {
  return saved.context === shown.context && saved.label === shown.label ? { ...shown, task: typed } : null;
}
