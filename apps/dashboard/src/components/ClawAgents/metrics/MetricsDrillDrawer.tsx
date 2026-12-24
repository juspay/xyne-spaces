import { ReactElement, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { MultipleCrossCancelDefault } from '@xyne/icons';
import { Skeleton } from '@/components/ui/Skeleton';
import { useClawMetricSessions } from '@/hooks/useClawMetrics';
import { useAuth } from '@/hooks/useAuth';
import { RunDetailDialog } from '@/routes/AIScreen/library/agents/detail/activity/RunDetailDialog';
import { getAgentRun } from '@/services/claw/clawRunsService';
import { runErrorLabel, runTaskText } from '@/services/claw/clawRunsTypes';
import type { AdminOrgScope, ClawMetricsDays, DrillKind } from '@/services/claw/clawMetricsTypes';
import { formatMs } from './formatters';

const COPY: Record<DrillKind, { title: string; empty: string }> = {
  failed: { title: 'Failed and cancelled runs', empty: 'No failed runs in this period' },
  slow: { title: 'Slowest runs', empty: 'No completed runs in this period' },
};

export const MetricsDrillDrawer = ({
  kind,
  agentSlug,
  days,
  orgScope,
  canManage,
  onClose,
}: {
  kind: DrillKind;
  agentSlug: string | undefined;
  days: ClawMetricsDays;
  orgScope: AdminOrgScope;
  canManage: boolean;
  onClose: () => void;
}): ReactElement => {
  const { user } = useAuth();
  const [openId, setOpenId] = useState<string | null>(null);
  const query = useClawMetricSessions(kind, agentSlug, days, orgScope);
  const rows = query.data?.pages.flatMap(page => page.rows) ?? [];
  const total = query.data?.pages[0]?.total;
  const run = useQuery({
    queryKey: ['claw-agent-run', openId, user?.id],
    queryFn: () => getAgentRun(user!.id, openId!),
    enabled: !!openId && !!user?.id,
    staleTime: 15 * 1000,
  });

  return (
    <>
      <DialogPrimitive.Root open onOpenChange={open => !open && onClose()}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className='fixed inset-0 z-50 bg-black/40' />
          <DialogPrimitive.Content
            className='fixed inset-y-0 right-0 z-50 flex w-full max-w-lg flex-col border-l border-border bg-background shadow-xl focus:outline-hidden'
            aria-describedby={undefined}
          >
            <div className='flex items-start justify-between gap-3 border-b border-border px-5 py-4'>
              <div className='min-w-0'>
                <DialogPrimitive.Title className='text-base font-semibold text-foreground'>
                  {COPY[kind].title}
                </DialogPrimitive.Title>
                <p className='mt-0.5 text-xs text-muted-foreground'>
                  {agentSlug ?? 'All workspace'} · last {days === 1 ? '24 hours' : `${days} days`}
                  {total ? ` · ${total.value}${total.capped ? '+' : ''} runs` : ''}
                </p>
              </div>
              <DialogPrimitive.Close
                aria-label='Close'
                data-track-category='Claw Agents'
                data-track-name='Close metrics drill drawer'
                className='rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground'
              >
                <MultipleCrossCancelDefault className='size-4' />
              </DialogPrimitive.Close>
            </div>

            <div className='min-h-0 flex-1 overflow-y-auto'>
              {query.isLoading ? (
                <div className='flex flex-col gap-2 p-5'>
                  {[0, 1, 2, 3].map(i => (
                    <Skeleton key={i} className='h-14 w-full' />
                  ))}
                </div>
              ) : query.error ? (
                <div className='m-5 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive'>
                  Failed to load runs: {query.error.message}{' '}
                  <button
                    type='button'
                    onClick={() => void query.refetch()}
                    data-track-category='Claw Agents'
                    data-track-name='Retry metrics drill'
                    className='font-medium underline'
                  >
                    Retry
                  </button>
                </div>
              ) : rows.length === 0 ? (
                <p className='p-5 text-sm text-muted-foreground'>{COPY[kind].empty}</p>
              ) : (
                <ul>
                  {rows.map(row => (
                    <li key={row.sessionId} className='border-b border-border'>
                      <button
                        type='button'
                        onClick={() => setOpenId(row.sessionId)}
                        data-track-category='Claw Agents'
                        data-track-name='Open drilled run'
                        className='flex w-full flex-col gap-1 px-5 py-3 text-left hover:bg-muted/40'
                      >
                        <span className='flex items-center justify-between gap-3 text-xs text-muted-foreground'>
                          <span className='truncate font-medium text-foreground'>
                            {row.agentSlug}
                            {row.userName ? ` · ${row.userName}` : ''}
                          </span>
                          <span className='shrink-0 tabular-nums'>
                            {kind === 'slow' ? formatMs(row.totalMs) : row.status}
                          </span>
                        </span>
                        <span className='line-clamp-2 text-sm text-foreground'>
                          {row.restricted
                            ? 'Private run'
                            : (runTaskText(row.task) ?? 'No task recorded')}
                        </span>
                        {kind === 'failed' && row.error && !row.restricted && (
                          <span className='line-clamp-2 text-xs text-destructive'>
                            {runErrorLabel(row.error)}
                          </span>
                        )}
                        {row.completedAt && (
                          <span className='text-[11px] text-muted-foreground'>
                            {new Date(row.completedAt).toLocaleString()}
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {query.hasNextPage && (
                <div className='p-4'>
                  <button
                    type='button'
                    disabled={query.isFetchingNextPage}
                    onClick={() => void query.fetchNextPage()}
                    data-track-category='Claw Agents'
                    data-track-name='Load more drilled runs'
                    className='w-full rounded-md border border-border py-2 text-sm text-foreground hover:bg-muted disabled:opacity-60'
                  >
                    {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
                  </button>
                </div>
              )}
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      {run.data && (
        <RunDetailDialog run={run.data} canManage={canManage} onClose={() => setOpenId(null)} />
      )}
    </>
  );
};
