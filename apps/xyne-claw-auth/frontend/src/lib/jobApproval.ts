import type { ScheduledJob } from "./types";

/** A job's task and context as its approval names them. */
export function jobText(task: string, context: string | null | undefined): { task: string; context?: string } {
  const trimmed = context?.trim();
  return { task: task.trim(), ...(trimmed ? { context: trimmed } : {}) };
}

/** What the passkey approves for a job of `agentId`: its own words for the job's id, texts and workspace. */
export function jobDelegation(agentId: string, job: ScheduledJob & { task: string }) {
  return { agentId, jobId: job.id, ...jobText(job.task, job.context), ...(job.workspaceId ? { workspaceId: job.workspaceId } : {}), ...(job.label ? { label: job.label } : {}) };
}

/** A job with its texts as they are now: an approval known for others doesn't count for it. */
export const approvalKey = ({ id, task, context }: ScheduledJob): string => JSON.stringify([id, task, context ?? null]);

/**
 * What saving a new prompt approves: the job as the card showed it, with the prompt as it was typed.
 * Null when the saved job has another context or label than the card: they are shown first.
 */
export function jobToApprove(shown: ScheduledJob, typed: string, saved: ScheduledJob): ScheduledJob | null {
  return saved.context === shown.context && saved.label === shown.label ? { ...shown, task: typed } : null;
}
