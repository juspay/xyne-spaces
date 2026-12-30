import { textSlot } from '../../../../../packages/xyne-claw-shared/browser/device';
import { withSealedClawTexts } from './clawDevice';
import { clawRequest, openClawRuns, openClawTexts } from './clawRequest';

export interface ScheduledJob {
  readonly id: string;
  readonly userId: string | null;
  readonly agentSlug: string;
  /** Null (with `context`) for anyone but the job's owner: run text is the person's own. */
  readonly task: string | null;
  readonly context: string | null;
  readonly channelId: string | null;
  readonly conversationId: string | null;
  readonly targetChannelId?: string | null;
  readonly type: 'once' | 'cron';
  readonly delayMs: number | null;
  readonly cronExpression: string | null;
  readonly label: string | null;
  readonly maxRuns: number | null;
  readonly runCount?: number | null;
  readonly runsCount?: number | null;
  readonly replyMode?: string | null;
  readonly status: string;
  readonly nextRunAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ScheduledJobRun {
  readonly id: string;
  readonly scheduledJobId: string;
  readonly sessionId: string | null;
  readonly status: string;
  readonly result: string | null;
  readonly error: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly scheduledJob?: {
    readonly label: string | null;
    readonly task: string | null;
    readonly cronExpression: string | null;
  };
}

export interface ScheduledJobPatch {
  replyMode?: 'thread' | 'channel';
  label?: string | null;
  task?: string;
  context?: string | null;
  targetChannelId?: string | null;
  cronExpression?: string;
  nextRunAt?: string;
}

interface SuccessEnvelope<T> {
  success: boolean;
  data: T;
}

/** Lists scheduled jobs for a single agent. The backend scopes browser users to themselves. */
export async function listScheduledJobsForAgent(
  agentSlug: string,
  userId: string | undefined,
): Promise<ScheduledJob[]> {
  const params = new URLSearchParams({ agentSlug });
  if (userId) params.set('userId', userId);
  const body = await clawRequest<SuccessEnvelope<ScheduledJob[]>>(
    `/api/v1/scheduled-jobs?${params.toString()}`,
  );
  return openClawTexts(body.data, 'job');
}

export async function updateScheduledJob(
  id: string,
  patch: ScheduledJobPatch,
): Promise<ScheduledJob> {
  const body = await clawRequest<SuccessEnvelope<ScheduledJob>>(
    `/api/v1/scheduled-jobs/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(
        await withSealedClawTexts(patch, {
          task: ['schedule-task', { scheduledJobId: id }, textSlot.scheduledJob(id, 'task')],
          context: [
            'schedule-context',
            { scheduledJobId: id },
            textSlot.scheduledJob(id, 'context'),
          ],
          label: ['schedule-label', { scheduledJobId: id }, textSlot.scheduledJob(id, 'label')],
        }),
      ),
    },
  );
  return openClawTexts(body.data, 'job');
}

export async function pauseScheduledJob(id: string): Promise<{ id: string; status: string }> {
  const body = await clawRequest<SuccessEnvelope<{ id: string; status: string }>>(
    `/api/v1/scheduled-jobs/${encodeURIComponent(id)}/pause`,
    { method: 'POST', body: '{}' },
  );
  return body.data;
}

export async function resumeScheduledJob(
  id: string,
): Promise<{ id: string; status: string; nextRunAt?: string }> {
  const body = await clawRequest<
    SuccessEnvelope<{ id: string; status: string; nextRunAt?: string }>
  >(`/api/v1/scheduled-jobs/${encodeURIComponent(id)}/resume`, { method: 'POST', body: '{}' });
  return body.data;
}

export async function deleteScheduledJob(id: string): Promise<void> {
  await clawRequest<unknown>(`/api/v1/scheduled-jobs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function listScheduledJobRuns(agentSlug: string): Promise<ScheduledJobRun[]> {
  const body = await clawRequest<SuccessEnvelope<ScheduledJobRun[]>>(
    `/api/v1/scheduled-jobs/runs?agentSlug=${encodeURIComponent(agentSlug)}`,
  );
  const runs = await openClawTexts(body.data, 'run');
  return openClawRuns(runs.map(run => ({ agentSlug, ...run })));
}
