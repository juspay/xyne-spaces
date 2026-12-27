import { sealedClawCreate } from '@/services/claw/clawDevice';
import { clawApiRequest } from '@/services/claw/clawRequest';
import type { ScheduledJob } from '@/services/claw/clawScheduledJobsService';

export interface NewScheduledJob {
  agentSlug: string;
  task: string;
  type: 'once' | 'cron';
  delayMs?: number;
  cronExpression?: string;
  label?: string;
}

/** The task and name are sealed here, so claw-auth stores only their markers. */
export async function createScheduledJob(
  userId: string,
  job: NewScheduledJob,
): Promise<ScheduledJob> {
  const sealed = await sealedClawCreate(job, {
    task: ['schedule-task', {}],
    label: ['schedule-label', {}],
  });
  return clawApiRequest<ScheduledJob>('/scheduled-jobs', {
    texts: 'job',
    method: 'POST',
    userId,
    body: JSON.stringify({ userId, ...sealed }),
  });
}

export const MINUTE_MS = 60 * 1000;
