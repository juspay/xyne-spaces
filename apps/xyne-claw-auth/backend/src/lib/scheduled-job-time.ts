/**
 * When a scheduled job runs: its time as a card shows it, and moving it. Its owner moves it in the
 * agent's schedules (PATCH /scheduled-jobs/:id), or approves on a card the time their agent asks for
 * (POST /:id/reschedule, then routes/flow-action.ts "job-reschedule").
 */
import cronstrue from "cronstrue";
import { prisma } from "../db.js";
import { cancelJob, enqueueCronJob, enqueueDelayedJob, type ScheduledJobData } from "../queue/scheduled-jobs-queue.js";

/** The soonest a one-time job can be moved to, from now. */
export const MIN_ONCE_DELAY_MS = 5_000;

export const ist = (at: Date): string => `${at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST`;

interface JobTime {
  type: string;
  cronExpression: string | null;
  nextRunAt: Date | null;
}

/** A job's time as a card carries it: its cron, or the ISO time of its one run. */
export const timeOf = (job: JobTime): string => (job.type === "cron" ? job.cronExpression : job.nextRunAt?.toISOString()) ?? "";

/** That time in words, to the minute, with its time zone. */
export function timeInWords(type: string, time: string): string {
  if (type !== "cron") return time ? ist(new Date(time)) : "not set";
  try {
    // No words where cronstrue's differ from the scheduler: a start with a step (`1/2`), and a date
    // together with a weekday, which runs on either.
    const [date, , weekday] = time.split(/\s+/).slice(-3);
    if (/(^|[\s,])\w+\//.test(time) || (date !== "*" && weekday !== "*")) return `\`${time}\` (IST)`;
    return `${cronstrue.toString(time)}, IST (\`${time}\`)`;
  } catch {
    return `\`${time}\` (IST)`;
  }
}

/** Puts an active job in the queue at its saved time, in place of the time it had there. */
export async function queueAtSavedTime(job: JobTime & {
  id: string; userId: string; agentSlug: string; channelId: string | null; conversationId: string | null;
  bullJobId: string | null; bullSchedulerId: string | null;
}): Promise<void> {
  const data: ScheduledJobData = {
    scheduledJobId: job.id,
    userId: job.userId,
    agentSlug: job.agentSlug,
    ...(job.channelId ? { channelId: job.channelId } : {}),
    ...(job.conversationId ? { conversationId: job.conversationId } : {}),
  };
  if (job.type === "cron") {
    // Registering the same scheduler again replaces its pattern.
    const bullSchedulerId = job.bullSchedulerId ?? `cron-${job.id}`;
    await enqueueCronJob(bullSchedulerId, data, job.cronExpression!);
    if (!job.bullSchedulerId) await prisma.scheduledJob.update({ where: { id: job.id }, data: { bullSchedulerId } });
    return;
  }
  // Fails when that entry is running. It has to be gone: the queue ignores a second one with its id.
  if (job.bullJobId) await cancelJob(job.bullJobId);
  const bullJobId = await enqueueDelayedJob(data, Math.max(0, job.nextRunAt!.getTime() - Date.now()));
  await prisma.scheduledJob.update({ where: { id: job.id }, data: { bullJobId } });
}

/**
 * Moves a job from time `from` to `to`, only while it still has `from`. A paused job stays paused.
 * Null when it moved, else what to tell the person. Throws when the new time is saved but not
 * queued: the same call again queues it.
 */
export async function moveJob(id: string, from: string, to: string): Promise<string | null> {
  const job = await prisma.scheduledJob.findUnique({ where: { id } });
  if (!job) return "This scheduled job no longer exists.";
  if (job.status !== "active" && job.status !== "paused") return `This job is ${job.status.replace(/_/g, " ")}, so its time wasn't changed.`;
  const changed = "This job's time changed after this card was made, so nothing was changed. Ask the agent again.";
  const now = timeOf(job);
  if (now !== from && now !== to) return changed;

  const once = job.type !== "cron";
  const at = once ? new Date(to) : null;
  if (at && at.getTime() - Date.now() < MIN_ONCE_DELAY_MS) return "The new time has passed or is only seconds away, so nothing was changed. Ask the agent for another time.";
  if (once && job.status === "active" && job.nextRunAt && job.nextRunAt.getTime() <= Date.now()) return "This job's old time has come, so it wasn't changed.";

  const time = at ? { nextRunAt: at, delayMs: BigInt(at.getTime() - Date.now()) } : { cronExpression: to };
  const { count } = await prisma.scheduledJob.updateMany({
    where: { id, status: job.status, ...(once ? { nextRunAt: job.nextRunAt } : { cronExpression: job.cronExpression }) },
    data: time,
  });
  if (!count) {
    // Another click of this card may have moved it just now: this one queues it too, or says it failed.
    const moved = await prisma.scheduledJob.findUnique({ where: { id } });
    return moved && timeOf(moved) === to ? moveJob(id, from, to) : changed;
  }
  if (job.status === "active") await queueAtSavedTime({ ...job, ...time });
  return null;
}
