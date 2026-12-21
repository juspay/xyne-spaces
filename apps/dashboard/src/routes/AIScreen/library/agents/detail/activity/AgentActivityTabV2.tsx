import { useMemo, useRef, useState, type ReactElement } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarClock, Loader2, Workflow } from 'lucide-react';
import { PlusDefault, Refresh, SearchDefault } from '@xyne/icons';
import { useAuth } from '@/hooks/useAuth';
import { useClawAgentRuns, type AgentRunStatusFilter } from '@/hooks/useClawAgentRuns';
import { useRunTasks } from '@/hooks/useRunTasks';
import { hasTaskText } from '@/services/claw/runTaskText';
import { useClawScheduledJobMutations, useClawScheduledJobs } from '@/hooks/useClawScheduledJobs';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  closeLostAgentRuns,
  getAgentRun,
  getAgentRunHealth,
} from '@/services/claw/clawRunsService';
import { RUN_TEXT_HIDDEN, type AgentRunHealth } from '@/services/claw/clawRunsTypes';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { Skeleton } from '@/components/ui/Skeleton';
import { TablePagination } from '@/components/ui/Table/TablePagination';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import { Pill } from '../../../shared/primitives/Pill';
import { BehaviourSelect } from '../behaviour/BehaviourRows';
import { DetailListCard, type DetailListItem } from '../../../shared/primitives/DetailListCard';
import {
  DetailCard,
  DetailEmpty,
  DetailEmptyState,
  DetailSection,
} from '../../../shared/primitives/DetailPrimitives';
import { EditScheduleDialog } from './EditScheduleDialog';
import { ScheduleActions } from './ScheduleActions';
import { describeSchedule, type EditableScheduledJob } from './scheduledJobEdit';
import type { ScheduledJobPatch } from '@/services/claw/clawScheduledJobsService';
import { useAgentChainWorkflows } from './chainWorkflowsService';
import { createScheduledJob, type NewScheduledJob } from './createScheduledJob';
import { CreateScheduleDialog } from './CreateScheduleDialog';
import { RunDetailDialog } from './RunDetailDialog';

const ICON_BUTTON =
  'flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40';

const STATUS_OPTIONS: ReadonlyArray<{ value: AgentRunStatusFilter; label: string }> = [
  { value: 'all', label: 'All runs' },
  { value: 'running', label: 'Running' },
  { value: 'completed', label: 'Completed' },
  { value: 'failed', label: 'Failed' },
  { value: 'cancelled', label: 'Cancelled' },
];

const DATE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '1', label: 'Last 24 hours' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '365', label: 'Last 12 months' },
];

const PAGE_SIZES = [25, 50, 100];
const ALL_USERS = 'all';

const RUN_TONE: Record<string, 'success' | 'neutral' | 'danger'> = {
  completed: 'success',
  running: 'neutral',
  failed: 'danger',
  cancelled: 'neutral',
};

function relativeTime(value: string | null): string {
  if (!value) return '';
  const parsed = new Date(value).getTime();
  if (Number.isNaN(parsed)) return '';
  const minutes = Math.floor((Date.now() - parsed) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days < 14 ? `${days}d ago` : new Date(parsed).toLocaleDateString();
}

const SCHEDULE_TONE: Record<string, 'success' | 'warning' | 'neutral'> = {
  active: 'success',
  paused: 'warning',
};

const formatDuration = (ms: number | null): string =>
  ms === null
    ? '-'
    : ms < 1000
      ? `${ms}ms`
      : ms < 60000
        ? `${(ms / 1000).toFixed(1)}s`
        : `${Math.round(ms / 60000)}m`;

// Viewers who can't open the monitor endpoint (owner/admin only) never mount this.
function AgentHealthStrip({
  agentSlug,
  days,
  onPickFailed,
}: {
  agentSlug: string;
  days: number;
  onPickFailed: () => void;
}): ReactElement {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  // The monitor endpoint caps its window at 90 days.
  const window = Math.min(days, 90);
  const windowLabel = window === 1 ? 'last 24 hours' : `last ${window} days`;
  const key = ['claw-agent-health', agentSlug, user?.id, window];
  const health = useQuery({
    queryKey: key,
    queryFn: () => getAgentRunHealth(user!.id, agentSlug, window),
    enabled: !!user?.id,
    staleTime: 30 * 1000,
  });

  if (health.isLoading) return <Skeleton className='h-14 w-full rounded-xl' />;
  if (health.isError || !health.data) {
    return (
      <div className='flex items-center gap-2 text-sm text-muted-foreground'>
        Run health unavailable.
        <button
          type='button'
          onClick={() => void health.refetch()}
          data-track-category='Claw Agents'
          data-track-name='Agent detail v2: retry run health'
          className='flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-muted hover:text-foreground'
        >
          <Refresh className='size-3.5' aria-hidden />
          Retry
        </button>
      </div>
    );
  }

  const all = health.data.sources.find(s => s.id === 'all');
  const lostIds = health.data.inflight.filter(r => r.state === 'lost').map(r => r.sessionId);
  const inflight = health.data.inflight.length - lostIds.length;
  if (!all?.runs && health.data.inflight.length === 0) {
    return <p className='text-sm text-muted-foreground'>No runs in the {windowLabel}</p>;
  }

  const finished = (all?.completed ?? 0) + (all?.failed ?? 0) + (all?.lost ?? 0);
  const success = finished ? Math.round(((all?.completed ?? 0) / finished) * 100) : null;
  const failures = all?.failed ?? 0;
  // Tint only the worst metric: lost runs outrank failures, failures outrank a weak success rate.
  const worst = lostIds.length
    ? 'lost'
    : failures
      ? 'failures'
      : success !== null && success < 90
        ? 'success'
        : '';
  const tint = (id: string): string =>
    worst !== id ? 'text-muted-foreground' : id === 'success' ? 'text-warning' : 'text-destructive';
  const stats: Array<{ id: string; label: string; value: string }> = [
    { id: 'success', label: 'success', value: success === null ? '-' : `${success}%` },
    { id: 'failures', label: 'failures', value: String(failures) },
    { id: 'p50', label: 'p50', value: formatDuration(all?.p50Ms ?? null) },
    { id: 'lost', label: 'in flight / lost', value: `${inflight} / ${lostIds.length}` },
  ];

  const closeLost = async (): Promise<void> => {
    if (!user?.id || closing) return;
    setClosing(true);
    try {
      const result = await closeLostAgentRuns(user.id, agentSlug, lostIds);
      // Optimistic: drop the closed runs now, then reconcile with the server.
      queryClient.setQueryData<AgentRunHealth>(
        key,
        old =>
          old && {
            ...old,
            inflight: old.inflight.filter(r => !result.closed.includes(r.sessionId)),
          },
      );
      toast.success(
        `Closed ${result.closed.length} lost run${result.closed.length === 1 ? '' : 's'}`,
      );
      setConfirmOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['claw-agent-health', agentSlug] });
      void queryClient.invalidateQueries({ queryKey: ['claw-agent-runs', agentSlug] });
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not close lost runs'));
    } finally {
      setClosing(false);
    }
  };

  return (
    <div className='flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3'>
      <div className='flex flex-wrap items-center gap-x-6 gap-y-1 text-sm'>
        {stats.map(stat => (
          <span key={stat.id} className={`flex items-baseline gap-1.5 ${tint(stat.id)}`}>
            <span className='font-medium'>{stat.value}</span>
            <span className='text-xs text-muted-foreground'>{stat.label}</span>
          </span>
        ))}
        <span className='text-xs text-muted-foreground'>{windowLabel}</span>
        {lostIds.length > 0 && (
          <span className='ml-auto flex items-center gap-1.5 text-xs text-destructive'>
            {lostIds.length} lost run{lostIds.length === 1 ? '' : 's'} ·
            <button
              type='button'
              onClick={() => setConfirmOpen(true)}
              data-track-category='Claw Agents'
              data-track-name='Agent detail v2: close lost runs'
              className='font-medium underline-offset-2 hover:underline'
            >
              Close
            </button>
          </span>
        )}
      </div>
      {health.data.reasons.length > 0 && (
        <div className='flex flex-col gap-0.5'>
          {health.data.reasons.slice(0, 3).map(reason => (
            <button
              type='button'
              key={reason.error}
              onClick={onPickFailed}
              data-track-category='Claw Agents'
              data-track-name='Agent detail v2: filter failed runs'
              className='flex items-center gap-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground'
            >
              <span className='shrink-0 tabular-nums'>{reason.count}x</span>
              <span className='truncate'>{reason.error}</span>
            </button>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title='Close lost runs?'
        description={`${lostIds.length} run${lostIds.length === 1 ? '' : 's'} no longer held by any pod will be marked failed.`}
        confirmLabel='Close as failed'
        danger
        loading={closing}
        onConfirm={() => void closeLost()}
      />
    </div>
  );
}

export function AgentActivityTabV2({
  agent,
  canEdit,
  canManageRuns,
}: {
  agent: Agent;
  canEdit: boolean;
  canManageRuns: boolean;
}): ReactElement {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [scheduleQuery, setScheduleQuery] = useState('');
  const [scheduleSearchOpen, setScheduleSearchOpen] = useState(false);
  const [editingJob, setEditingJob] = useState<EditableScheduledJob | null>(null);
  const [runQuery, setRunQuery] = useState('');
  const [runSearchOpen, setRunSearchOpen] = useState(false);
  const [runStatus, setRunStatus] = useState<AgentRunStatusFilter>('all');
  const [runDays, setRunDays] = useState('30');
  const [runUser, setRunUser] = useState(ALL_USERS);
  const [runPage, setRunPage] = useState(1);
  const [runPageSize, setRunPageSize] = useState(25);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const scheduleSearchRef = useRef<HTMLInputElement>(null);
  const runSearchRef = useRef<HTMLInputElement>(null);

  const jobs = useClawScheduledJobs(agent.slug);
  const jobMutations = useClawScheduledJobMutations(agent.slug);
  const workflows = useAgentChainWorkflows(agent.slug);
  // The backend serves everyone's runs only to admins, the owner and contributors.
  const seeAllRuns = canEdit || canManageRuns;
  const runs = useClawAgentRuns(agent.slug, {
    status: runStatus,
    allUsers: seeAllRuns,
    days: Number(runDays),
    userId: runUser === ALL_USERS ? '' : runUser,
    page: runPage,
    pageSize: runPageSize,
  });
  // Facets ignore the user filter, so the options survive picking one.
  const userOptions = useMemo(
    () => [
      { value: ALL_USERS, label: 'All users' },
      ...(runs.data?.users ?? []).map(u => ({
        value: u.userId,
        label: u.name || u.email || u.userId,
      })),
    ],
    [runs.data?.users],
  );
  const runsTotal = runs.data?.total ?? 0;
  const filtered = runStatus !== 'all' || runDays !== '30' || runUser !== ALL_USERS;
  const changeFilter = (apply: () => void): void => {
    apply();
    setRunPage(1);
  };
  const clearFilters = (): void => {
    setRunStatus('all');
    setRunDays('30');
    setRunUser(ALL_USERS);
    setRunPage(1);
  };

  const pauseSchedule = (id: string, name: string): void => {
    jobMutations.pause.mutate(id, {
      onSuccess: () => toast.success(`${name} paused`),
      onError: err => toast.error(clawErrorText(err, 'Could not pause that schedule')),
    });
  };

  const resumeSchedule = (id: string, name: string): void => {
    jobMutations.resume.mutate(id, {
      onSuccess: () => toast.success(`${name} resumed`),
      onError: err => toast.error(clawErrorText(err, 'Could not resume that schedule')),
    });
  };

  const scheduleJobs = useMemo(() => {
    const q = scheduleQuery.trim().toLowerCase();
    return (jobs.data ?? []).filter(
      job => !q || (job.label || job.task || '').toLowerCase().includes(q),
    );
  }, [jobs.data, scheduleQuery]);

  const scheduleBusy = jobMutations.pause.isPending || jobMutations.resume.isPending;
  const scheduleItems: DetailListItem[] = scheduleJobs.map(job => {
    const name = job.label || job.task || RUN_TEXT_HIDDEN;
    // Only the job's owner gets its task back, and only they can edit it.
    const editable: EditableScheduledJob | null =
      job.task === null ? null : { ...job, task: job.task };
    return {
      key: job.id,
      name,
      description: describeSchedule(job),
      badge: <Pill tone={SCHEDULE_TONE[job.status] ?? 'neutral'}>{job.status}</Pill>,
      ...(job.runsCount || job.runCount ? { meta: `${job.runsCount ?? job.runCount} runs` } : {}),
      ...(canEdit && editable
        ? {
            actions: (
              <ScheduleActions
                job={editable}
                busy={scheduleBusy}
                onEdit={() => setEditingJob(editable)}
                onPause={() => pauseSchedule(job.id, name)}
                onResume={() => resumeSchedule(job.id, name)}
              />
            ),
          }
        : {}),
    };
  });

  const workflowItems = useMemo<DetailListItem[]>(
    () =>
      (workflows.data ?? []).map(workflow => ({
        key: workflow.id,
        name: workflow.name,
        description: `${(workflow.definition?.nodes ?? []).length} step${
          (workflow.definition?.nodes ?? []).length === 1 ? '' : 's'
        }`,
        badge: (
          <Pill tone={workflow.isPublished ? 'success' : 'neutral'}>
            {workflow.isPublished ? 'Published' : 'Draft'}
          </Pill>
        ),
      })),
    [workflows.data],
  );

  // A task stored as a marker is opened in this browser; the search reads the opened text.
  const listedRuns = useMemo(() => runs.data?.rows ?? [], [runs.data]);
  const runTask = useRunTasks(listedRuns);
  const runItems = useMemo(() => {
    const q = runQuery.trim().toLowerCase();
    return listedRuns.filter(run => {
      if (!q) return true;
      const task = runTask(run);
      return (
        (hasTaskText(task) && (task.text ?? '').toLowerCase().includes(q)) ||
        (run.userName ?? '').toLowerCase().includes(q)
      );
    });
  }, [listedRuns, runQuery, runTask]);

  const listedRun = openRunId
    ? runs.data?.rows.find(run => run.sessionId === openRunId)
    : undefined;
  // List rows are the light shape; the dialog needs the full run (tokens, tool calls).
  const fullRun = useQuery({
    queryKey: ['claw-agent-run', openRunId, user?.id],
    queryFn: () => getAgentRun(user!.id, openRunId!),
    enabled: !!openRunId && !!user?.id,
    staleTime: 15 * 1000,
  });
  const openRun = fullRun.data ?? listedRun;

  const createSchedule = async (job: NewScheduledJob): Promise<void> => {
    if (!user?.id || creating) return;
    setCreating(true);
    try {
      await createScheduledJob(user.id, job);
      void queryClient.invalidateQueries({
        queryKey: ['claw-scheduled-jobs', agent.slug, user.id],
      });
      toast.success('Schedule created');
      setScheduleOpen(false);
    } catch (err) {
      toast.error(clawErrorText(err, 'Could not create that schedule'));
    } finally {
      setCreating(false);
    }
  };

  const saveSchedule = (job: { id: string }, patch: ScheduledJobPatch): void => {
    jobMutations.update.mutate(
      { id: job.id, patch },
      {
        onSuccess: () => {
          toast.success('Schedule updated');
          setEditingJob(null);
        },
        onError: err => toast.error(clawErrorText(err, 'Could not update that schedule')),
      },
    );
  };

  const removeSchedule = (id: string, name: string): void => {
    jobMutations.remove.mutate(id, {
      onSuccess: () => toast.success(`${name} removed`),
      onError: err => toast.error(clawErrorText(err, 'Could not remove that schedule')),
    });
  };

  const toggle = (
    open: boolean,
    setOpen: (next: boolean) => void,
    setQuery: (next: string) => void,
    ref: React.RefObject<HTMLInputElement | null>,
  ): void => {
    if (open) {
      setQuery('');
      setOpen(false);
      return;
    }
    setOpen(true);
    setTimeout(() => ref.current?.focus(), 0);
  };

  const searchButton = (
    open: boolean,
    onClick: () => void,
    label: string,
    trackName: string,
  ): ReactElement => (
    <button
      type='button'
      onClick={onClick}
      aria-label={label}
      aria-expanded={open}
      data-track-category='Claw Agents'
      data-track-name={trackName}
      className={ICON_BUTTON}
    >
      <SearchDefault className='size-4' aria-hidden />
    </button>
  );

  return (
    <div className='flex w-full flex-col gap-8'>
      {canManageRuns && (
        <AgentHealthStrip
          agentSlug={agent.slug}
          days={Number(runDays)}
          onPickFailed={() => changeFilter(() => setRunStatus('failed'))}
        />
      )}
      <DetailSection
        label='Schedules'
        info='Runs this agent starts on its own'
        trailing={searchButton(
          scheduleSearchOpen,
          () =>
            toggle(scheduleSearchOpen, setScheduleSearchOpen, setScheduleQuery, scheduleSearchRef),
          'Search schedules',
          'Agent detail v2: toggle schedule search',
        )}
        trailingAlign='end'
      >
        {jobs.isLoading || scheduleItems.length > 0 || scheduleQuery.trim() ? (
          <DetailListCard
            items={scheduleItems}
            loading={jobs.isLoading}
            emptyLabel='No schedules matched that search.'
            canEdit={canEdit && !jobMutations.remove.isPending}
            removeLabel={item => `Remove ${item.name}`}
            onRemove={item => removeSchedule(item.key, item.name)}
          >
            {scheduleSearchOpen && (
              <div className='border-b border-border p-3'>
                <input
                  ref={scheduleSearchRef}
                  value={scheduleQuery}
                  onChange={e => setScheduleQuery(e.target.value)}
                  placeholder='Filter schedules'
                  aria-label='Filter schedules'
                  data-track-category='Claw Agents'
                  data-track-name='Agent detail v2: filter schedules'
                  className='h-9 w-full rounded-[10px] border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-ring'
                />
              </div>
            )}
          </DetailListCard>
        ) : (
          <DetailCard>
            <DetailEmptyState
              icon={<CalendarClock className='size-6' aria-hidden />}
              title='No Schedules'
              description='This agent only runs when someone asks it to'
              action={
                canEdit ? (
                  <button
                    type='button'
                    onClick={() => setScheduleOpen(true)}
                    data-track-category='Claw Agents'
                    data-track-name='Agent detail v2: open create schedule'
                    className='flex items-center gap-1.5 rounded-md bg-muted px-2 py-1.5 text-sm leading-5 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground'
                  >
                    <PlusDefault className='size-4' aria-hidden />
                    Create Schedule
                  </button>
                ) : undefined
              }
            />
          </DetailCard>
        )}
      </DetailSection>

      <DetailSection label='Workflows' info='Multi-agent chains that include this agent'>
        {workflows.isLoading || workflowItems.length > 0 ? (
          <DetailListCard
            items={workflowItems}
            loading={workflows.isLoading}
            emptyLabel='No workflows use this agent.'
            canEdit={false}
            removeLabel={item => `Remove ${item.name}`}
            onRemove={() => undefined}
          />
        ) : (
          <DetailCard>
            <DetailEmptyState
              icon={<Workflow className='size-6' aria-hidden />}
              title='No workflow yet'
              description='Start by creating workflow to show them here'
            />
          </DetailCard>
        )}
      </DetailSection>

      <DetailSection
        label='Recent runs'
        info='Every time this agent has been asked to do something'
        trailing={
          <span className='flex items-center gap-1'>
            {searchButton(
              runSearchOpen,
              () => toggle(runSearchOpen, setRunSearchOpen, setRunQuery, runSearchRef),
              'Search runs',
              'Agent detail v2: toggle run search',
            )}
            {seeAllRuns && (
              <BehaviourSelect
                value={runUser}
                options={userOptions}
                editable
                label='Filter runs by user'
                trackName='Agent detail v2: filter runs by user'
                onChange={next => changeFilter(() => setRunUser(next))}
              />
            )}
            <BehaviourSelect
              value={runDays}
              options={DATE_OPTIONS}
              editable
              label='Filter runs by date'
              trackName='Agent detail v2: filter runs by date'
              onChange={next => changeFilter(() => setRunDays(next))}
            />
            <BehaviourSelect
              value={runStatus}
              options={STATUS_OPTIONS}
              editable
              label='Filter runs by status'
              trackName='Agent detail v2: filter runs'
              onChange={next => changeFilter(() => setRunStatus(next as AgentRunStatusFilter))}
            />
          </span>
        }
        trailingAlign='end'
      >
        <DetailCard>
          {runSearchOpen && (
            <div className='border-b border-border p-3'>
              <input
                ref={runSearchRef}
                value={runQuery}
                onChange={e => setRunQuery(e.target.value)}
                placeholder='Filter runs'
                aria-label='Filter runs'
                data-track-category='Claw Agents'
                data-track-name='Agent detail v2: filter runs input'
                className='h-9 w-full rounded-[10px] border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-ring'
              />
            </div>
          )}

          {runs.isLoading ? (
            <DetailEmpty>Loading runs…</DetailEmpty>
          ) : runs.isError ? (
            <DetailEmpty>{clawErrorText(runs.error, 'Could not load runs')}</DetailEmpty>
          ) : runItems.length === 0 ? (
            <DetailEmpty>
              {runQuery.trim() || filtered ? (
                <span className='flex flex-col items-center gap-2'>
                  No runs match these filters
                  <button
                    type='button'
                    onClick={() => {
                      clearFilters();
                      setRunQuery('');
                    }}
                    data-track-category='Claw Agents'
                    data-track-name='Agent detail v2: clear run filters'
                    className='rounded-md bg-muted px-2 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground'
                  >
                    Clear filters
                  </button>
                </span>
              ) : (
                'This agent hasn’t run yet.'
              )}
            </DetailEmpty>
          ) : (
            runItems.map(run => (
              <button
                type='button'
                key={run.id}
                onClick={() => setOpenRunId(run.sessionId)}
                data-testid='agent-run-row'
                data-track-category='Claw Agents'
                data-track-name='Agent detail v2: open run detail'
                className='flex w-full items-center gap-3 border-b border-border p-4 text-left transition-colors last:border-b-0 hover:bg-muted/50'
              >
                <div className='flex min-w-0 flex-1 flex-col gap-0.5 overflow-hidden'>
                  <span className='flex min-w-0 items-center gap-1.5'>
                    <span className='truncate text-sm font-medium leading-[22px] text-foreground'>
                      {run.task === null ? RUN_TEXT_HIDDEN : runTask(run).text || 'Untitled run'}
                    </span>
                    <Pill tone={RUN_TONE[run.status] ?? 'neutral'}>{run.status}</Pill>
                  </span>
                  <span className='truncate text-sm leading-5 text-foreground/60'>
                    {[run.userName || run.userEmail, run.triggerSource, relativeTime(run.startedAt)]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                {run.status === 'running' && (
                  <Loader2
                    className='size-3.5 shrink-0 animate-spin text-muted-foreground'
                    aria-hidden
                  />
                )}
              </button>
            ))
          )}

          {runsTotal > PAGE_SIZES[0]! && (
            <div className='border-t border-border px-4 py-3'>
              <TablePagination
                currentPage={runPage}
                totalPages={Math.max(1, Math.ceil(runsTotal / runPageSize))}
                pageSize={runPageSize}
                totalRows={runsTotal}
                pageSizeOptions={PAGE_SIZES}
                onPageChange={setRunPage}
                onPageSizeChange={size => {
                  setRunPageSize(size);
                  setRunPage(1);
                }}
              />
            </div>
          )}
        </DetailCard>
      </DetailSection>

      {openRun && (
        <RunDetailDialog
          run={openRun}
          canManage={canManageRuns}
          onClose={() => setOpenRunId(null)}
        />
      )}

      <CreateScheduleDialog
        open={scheduleOpen}
        onOpenChange={setScheduleOpen}
        agentSlug={agent.slug}
        saving={creating}
        onCreate={job => void createSchedule(job)}
      />

      <EditScheduleDialog
        job={editingJob}
        saving={jobMutations.update.isPending}
        onOpenChange={open => {
          if (!open) setEditingJob(null);
        }}
        onSave={saveSchedule}
      />
    </div>
  );
}
