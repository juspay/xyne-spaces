/**
 * A background job's data as BullMQ keeps it: sealed under its queue and id (lib/session-note.ts), so a
 * worker takes the person, org and task only from what claw-auth queued. These queues' names end in
 * `-sealed`: a pod of the release before doesn't take their jobs, and jobs it queued aren't run.
 */
import { UnrecoverableError, type Job } from "bullmq";
import { readNote, signNote } from "../lib/session-note.js";

export interface SealedJob {
  sealed: string;
}

export const sealJob = (queue: string, id: string, data: unknown): SealedJob => ({ sealed: signNote(`${queue}:${id}`, data) });

/** What `job` was queued with; null when it isn't claw-auth's job of this queue and id. */
export const openJob = <T>(queue: string, job: Pick<Job<SealedJob>, "id" | "data"> | null | undefined): T | null =>
  job?.id ? readNote<T>(`${queue}:${job.id}`, job.data?.sealed) : null;

/** A worker's processor: `run` gets the opened data. A job that doesn't open fails and isn't tried again. */
export const withJobData = <T, R>(queue: string, run: (job: Job<SealedJob>, data: T) => Promise<R>) =>
  async (job: Job<SealedJob>): Promise<R> => {
    const data = openJob<T>(queue, job);
    if (!data) throw new UnrecoverableError("this job can't be read");
    return run(job, data);
  };
