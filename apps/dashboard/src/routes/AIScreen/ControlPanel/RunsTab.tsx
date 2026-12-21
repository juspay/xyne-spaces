import { useMemo, useState, type ReactElement } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { CopyCopied, CopyDefault } from '@xyne/icons';
import { Table, type ColumnDef } from '@/components/ui/Table';
import { TablePagination } from '@/components/ui/Table/TablePagination';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { useAuth } from '@/hooks/useAuth';
import { CLAW_USAGE_KEY } from '@/hooks/useClawUsage';
import { useClawAuthAgents } from '@/hooks/useClawAuthAgents';
import { useRunTasks } from '@/hooks/useRunTasks';
import { getAgentRun, listAgentRuns } from '@/services/claw/clawRunsService';
import type { AgentRun, AgentRunStatus } from '@/services/claw/clawRunsTypes';
import { copyTextToClipboard } from '@/utils/clipboardUtils';
import { Pill, type PillTone } from '../library/shared/primitives/Pill';
import { RunDetailDialog } from '../library/agents/detail/activity/RunDetailDialog';
import { formatRunDuration } from '@/services/claw/runDetail';
import {
  AgentChip,
  EmptyState,
  ErrorState,
  RUN_PAGE_SIZES,
  RelativeTime,
  TRACK,
  dayRange,
  defaultRange,
  type ControlPanel,
} from './controlPanelShared';

const ANY = '__any__';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_MS = 366 * DAY_MS;

const STATUSES: AgentRunStatus[] = ['running', 'completed', 'failed', 'cancelled'];
const STATUS_TONE: Record<AgentRunStatus, PillTone> = {
  completed: 'success',
  running: 'warning',
  failed: 'danger',
  cancelled: 'neutral',
};

type Row = Record<string, unknown> & AgentRun;

const FilterSelect = ({
  label,
  value,
  onChange,
  options,
  trackName,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
  trackName: string;
}): ReactElement => (
  <Select value={value || ANY} onValueChange={v => onChange(v === ANY ? '' : v)}>
    <SelectTrigger
      size='sm'
      aria-label={label}
      className='w-auto min-w-36 max-w-56'
      data-track-category={TRACK}
      data-track-name={trackName}
    >
      <SelectValue />
    </SelectTrigger>
    <SelectContent>
      {options.map(o => (
        <SelectItem key={o.value} value={o.value}>
          {o.label}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);

const SessionId = ({ id }: { id: string }): ReactElement => {
  const [copied, setCopied] = useState(false);
  const Icon = copied ? CopyCopied : CopyDefault;
  return (
    <button
      type='button'
      aria-label='Copy session id'
      title={id}
      onClick={e => {
        e.stopPropagation();
        void copyTextToClipboard(id).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
      data-track-category={TRACK}
      data-track-name='copy-run-session-id'
      className='inline-flex items-center gap-1 rounded px-1 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
    >
      {id.slice(0, 8)}
      <Icon className='size-3' aria-hidden />
    </button>
  );
};

/** A run's task; one stored as a marker is opened in this browser once its row is on screen. */
const RunTask = ({ run }: { run: Row }): ReactElement => {
  const shown = useMemo(() => [run], [run]);
  const task = useRunTasks(shown)(run);
  return <>{(task.state === 'plain' ? String(run.task) : task.text) || 'Untitled run'}</>;
};

const COLUMNS: ColumnDef<Row>[] = [
  {
    field: 'status',
    header: 'Status',
    renderCell: v => <Pill tone={STATUS_TONE[v as AgentRunStatus] ?? 'neutral'}>{String(v)}</Pill>,
  },
  {
    field: 'agentSlug',
    header: 'Agent',
    minWidth: '10rem',
    renderCell: v => <AgentChip slug={String(v)} />,
  },
  {
    field: 'task',
    header: 'Task',
    minWidth: '16rem',
    renderCell: (_v, r) => (
      <div className='max-w-[26rem]'>
        <div className='truncate text-foreground'>
          <RunTask run={r} />
        </div>
        {(r.userName || r.userEmail) && (
          <div className='truncate text-[11px] text-muted-foreground'>
            {r.userName || r.userEmail}
          </div>
        )}
      </div>
    ),
  },
  { field: 'triggerSource', header: 'Trigger', className: 'whitespace-nowrap capitalize' },
  {
    field: 'totalMs',
    header: 'Duration',
    className: 'whitespace-nowrap tabular-nums',
    renderCell: v => formatRunDuration(v as number | null),
  },
  {
    field: 'startedAt',
    header: 'Started',
    renderCell: v => <RelativeTime iso={String(v)} />,
  },
  {
    field: 'sessionId',
    header: 'Session',
    renderCell: v => <SessionId id={String(v)} />,
  },
];

export default function RunsTab({
  cp,
  isAdmin,
}: {
  cp: ControlPanel;
  isAdmin: boolean;
}): ReactElement {
  const { user } = useAuth();
  const { view, update } = cp;
  const [openId, setOpenId] = useState<string | null>(null);
  const agents = useClawAuthAgents();

  const { from, to } = view.from && view.to ? { from: view.from, to: view.to } : defaultRange();
  const range = useMemo(() => {
    const r = dayRange(from, to);
    const end = Math.min(r.endDate.getTime(), Date.now());
    // The endpoint rejects windows over 366 days.
    return {
      from: new Date(Math.max(r.startDate.getTime(), end - MAX_WINDOW_MS + 1000)).toISOString(),
      to: new Date(end).toISOString(),
    };
  }, [from, to]);

  const runs = useQuery({
    queryKey: [
      CLAW_USAGE_KEY,
      'runs',
      user?.id,
      isAdmin,
      view.runAgent,
      view.runStatus,
      view.runUser,
      range,
      view.page,
      view.size,
    ],
    queryFn: () =>
      listAgentRuns(user!.id, view.runAgent || undefined, {
        ...(view.runStatus ? { status: view.runStatus as AgentRunStatus } : {}),
        ...(isAdmin && view.runUser ? { userId: view.runUser } : {}),
        allUsers: isAdmin,
        ...range,
        limit: view.size,
        offset: (view.page - 1) * view.size,
      }),
    enabled: !!user?.id,
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  });

  const rows = useMemo(() => (runs.data?.rows ?? []) as Row[], [runs.data]);
  const total = runs.data?.total ?? 0;
  const filtered = !!(view.runAgent || view.runStatus || view.runUser || view.from);

  const listed = openId ? rows.find(r => r.sessionId === openId) : undefined;
  // List rows are the light shape; the dialog needs the full run.
  const full = useQuery({
    queryKey: ['claw-agent-run', openId, user?.id],
    queryFn: () => getAgentRun(user!.id, openId!),
    enabled: !!openId && !!user?.id,
    staleTime: 15_000,
  });
  const openRun = full.data ?? listed;

  const agentOptions = [
    { value: ANY, label: 'All agents' },
    ...(agents.data ?? []).map(a => ({ value: a.slug, label: a.name || a.slug })),
  ];
  const userOptions = [
    { value: ANY, label: 'All users' },
    ...(runs.data?.users ?? []).map(u => ({
      value: u.userId,
      label: u.name || u.email || u.userId,
    })),
  ];
  const statusOptions = [
    { value: ANY, label: 'All statuses' },
    ...STATUSES.map(s => ({ value: s, label: s[0]!.toUpperCase() + s.slice(1) })),
  ];

  return (
    <div className='flex flex-col gap-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <FilterSelect
          label='Filter runs by agent'
          value={view.runAgent}
          onChange={runAgent => update({ runAgent })}
          options={agentOptions}
          trackName='runs-filter-agent'
        />
        <FilterSelect
          label='Filter runs by status'
          value={view.runStatus}
          onChange={runStatus => update({ runStatus })}
          options={statusOptions}
          trackName='runs-filter-status'
        />
        {isAdmin && (
          <FilterSelect
            label='Filter runs by user'
            value={view.runUser}
            onChange={runUser => update({ runUser })}
            options={userOptions}
            trackName='runs-filter-user'
          />
        )}
        {!isAdmin && <span className='text-xs text-muted-foreground'>Showing your own runs</span>}
      </div>
      <div className={runs.isPlaceholderData ? 'opacity-60' : undefined}>
        <Table<Row>
          data={rows}
          columns={COLUMNS}
          idField='id'
          size='sm'
          onRowClick={r => setOpenId(r.sessionId)}
          isLoading={runs.data === undefined && !runs.isError}
          skeletonRowCount={8}
          {...(runs.isError && !runs.data
            ? {
                errorState: (
                  <ErrorState what='runs' error={runs.error} onRetry={() => void runs.refetch()} />
                ),
              }
            : {})}
          emptyState={
            <EmptyState
              title={filtered ? 'No runs match these filters' : 'No runs in this range'}
              onClear={filtered ? cp.clearFilters : undefined}
            />
          }
        />
      </div>
      {total > RUN_PAGE_SIZES[0]! && (
        <TablePagination
          currentPage={view.page}
          totalPages={Math.max(1, Math.ceil(total / view.size))}
          pageSize={view.size}
          totalRows={total}
          pageSizeOptions={RUN_PAGE_SIZES}
          onPageChange={page => update({ page })}
          onPageSizeChange={size => update({ size })}
        />
      )}
      {openRun && (
        <RunDetailDialog run={openRun} canManage={isAdmin} onClose={() => setOpenId(null)} />
      )}
    </div>
  );
}
