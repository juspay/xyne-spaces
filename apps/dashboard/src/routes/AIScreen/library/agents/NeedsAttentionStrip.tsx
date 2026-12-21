import { useMemo, useState, type ReactElement } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { ChevronDown, NotificationBellOn } from '@xyne/icons';
import { logger, Event as LogEvent } from '@/utils/logger';
import { useAuth } from '@/hooks/useAuth';
import { useClawUserId, useIsAgentAdmin } from '@/hooks/useIsAgentAdmin';
import { useRunTasks } from '@/hooks/useRunTasks';
import { hasTaskText } from '@/services/claw/runTaskText';
import { listIncomingCloneRequests } from '@/services/claw/clawAuthAgentsService';
import { listPendingDelegationRequestsForMe } from '@/services/claw/clawDelegationService';
import { listOwnFailedRuns } from '@/services/claw/clawRunsService';
import type { Agent } from '@/services/claw/clawAuthAgentTypes';
import type { AgentRun } from '@/services/claw/clawRunsTypes';
import { listAllPendingReviews } from './detail/knowledge/agentMemoryService';

const STORAGE_KEY = 'xyne-agents-needs-attention-open';
const NO_RUNS: AgentRun[] = [];
const STALE_MS = 60 * 1000;
const FAILED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

interface AttentionRow {
  key: string;
  label: string;
  count: number;
  to: string;
  action: string;
}

const readOpen = (): boolean => {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// Errors only get logged: a failed side query must never block the library.
const quiet = <T,>(label: string, fn: () => Promise<T[]>): Promise<T[]> =>
  fn().catch((error: unknown) => {
    logger.warn(LogEvent.FRONTEND_ERROR, {
      type: 'needs_attention_query_failed',
      message: `${label}: ${error instanceof Error ? error.message : String(error)}`,
    });
    return [];
  });

export const NeedsAttentionStrip = ({ agents }: { agents: Agent[] }): ReactElement | null => {
  const { workspaceId } = useParams<{ workspaceId?: string }>();
  const prefixWs = (path: string): string => (workspaceId ? `/${workspaceId}${path}` : path);
  const { user } = useAuth();
  const userId = user?.id;
  const clawUserId = useClawUserId();
  const [open, setOpen] = useState(readOpen);
  const admin = useIsAgentAdmin();
  const isAgentAdmin = admin.data === true;

  const ownedSlugs = useMemo(
    () => new Set(agents.filter(a => a.ownerUserId === clawUserId).map(a => a.slug)),
    [agents, clawUserId],
  );
  const ownsAgents = ownedSlugs.size > 0;
  const enabledForOwner = Boolean(userId) && ownsAgents;

  const failed = useQuery({
    queryKey: ['claw-attention', 'failed-runs', userId],
    queryFn: () =>
      quiet('failed runs', () =>
        listOwnFailedRuns(userId!, new Date(Date.now() - FAILED_WINDOW_MS).toISOString()),
      ),
    enabled: enabledForOwner,
    staleTime: STALE_MS,
  });
  const clones = useQuery({
    queryKey: ['claw-attention', 'clone-requests', userId],
    queryFn: () => quiet('clone requests', () => listIncomingCloneRequests(userId!)),
    enabled: enabledForOwner,
    staleTime: STALE_MS,
  });
  const delegations = useQuery({
    queryKey: ['claw-attention', 'delegation-requests', userId],
    queryFn: () => quiet('delegation requests', () => listPendingDelegationRequestsForMe(userId!)),
    enabled: enabledForOwner,
    staleTime: STALE_MS,
  });
  const reviews = useQuery({
    queryKey: ['claw-attention', 'memory-reviews', userId],
    queryFn: () => quiet('memory reviews', () => listAllPendingReviews()),
    enabled: Boolean(userId) && isAgentAdmin,
    staleTime: STALE_MS,
  });

  // The failed runs listed while the strip is open; a task stored as a marker is opened then.
  const recentFailed = useMemo(
    () => (failed.data ?? []).filter(run => ownedSlugs.has(run.agentSlug)).slice(0, 3),
    [failed.data, ownedSlugs],
  );
  const runTask = useRunTasks(open ? recentFailed : NO_RUNS);

  const rows = useMemo<AttentionRow[]>(() => {
    const agentPath = (slug: string, tab: string): string =>
      prefixWs(`/ai/library/agent/${encodeURIComponent(slug)}?tab=${tab}`);
    const out: AttentionRow[] = [];

    const failedRuns = (failed.data ?? []).filter(run => ownedSlugs.has(run.agentSlug));
    if (failedRuns.length > 0) {
      out.push({
        key: 'failed',
        count: failedRuns.length,
        label: `${plural(failedRuns.length, 'failed run', 'failed runs')} in the last 7 days`,
        to: agentPath(failedRuns[0]!.agentSlug, 'activity'),
        action: 'Open',
      });
    }

    const pendingClones = (clones.data ?? []).filter(r => r.status === 'pending');
    if (pendingClones.length > 0) {
      const slug = pendingClones[0]!.agentSlug;
      out.push({
        key: 'clones',
        count: pendingClones.length,
        label: plural(pendingClones.length, 'clone request', 'clone requests'),
        to: slug ? agentPath(slug, 'people') : prefixWs('/ai/admin?tab=requests'),
        action: 'Review',
      });
    }

    const pendingDelegations = (delegations.data ?? []).filter(r => r.status === 'pending');
    if (pendingDelegations.length > 0) {
      const slug = pendingDelegations[0]!.callee?.slug;
      out.push({
        key: 'delegations',
        count: pendingDelegations.length,
        label: plural(pendingDelegations.length, 'delegation request', 'delegation requests'),
        to: slug ? agentPath(slug, 'call-graph') : prefixWs('/ai/admin?tab=requests'),
        action: 'Review',
      });
    }

    const pendingReviews = reviews.data ?? [];
    if (pendingReviews.length > 0) {
      out.push({
        key: 'memory',
        count: pendingReviews.length,
        label: plural(pendingReviews.length, 'memory review', 'memory reviews'),
        to: agentPath(pendingReviews[0]!.agentSlug, 'knowledge'),
        action: 'Review',
      });
    }
    return out;
    // prefixWs is derived from workspaceId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failed.data, clones.data, delegations.data, reviews.data, ownedSlugs, workspaceId]);

  if (rows.length === 0) return null;

  const agentName = (slug: string): string => agents.find(a => a.slug === slug)?.name ?? slug;

  const total = rows.reduce((sum, row) => sum + row.count, 0);

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Storage unavailable: the state just won't persist.
    }
  };

  return (
    <div className='mb-4 rounded-lg border border-border'>
      <button
        type='button'
        onClick={toggle}
        aria-expanded={open}
        data-track-category='AI Library'
        data-track-name='Toggle needs attention'
        className='flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-muted-foreground'
      >
        <NotificationBellOn className='size-4 text-warning' />
        <span className='flex-1'>{plural(total, 'thing needs', 'things need')} you</span>
        <ChevronDown className={`size-4 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul className='flex flex-col border-t border-border'>
          {rows.map(row => (
            <li key={row.key} className='flex flex-col gap-1 px-3 py-2 text-sm'>
              <div className='flex items-center justify-between gap-3'>
                <span className='text-foreground'>{row.label}</span>
                <span className='flex items-center gap-3'>
                  <Link
                    to={row.to}
                    data-track-category='AI Library'
                    data-track-name={`Needs attention: ${row.key}`}
                    className='text-xs font-medium text-muted-foreground hover:text-foreground'
                  >
                    {row.action}
                  </Link>
                </span>
              </div>
              {row.key === 'failed' &&
                recentFailed.map(run => (
                  <div
                    key={run.sessionId}
                    className='flex items-center gap-3 text-xs text-muted-foreground'
                  >
                    <span className='shrink-0 font-medium text-foreground'>
                      {agentName(run.agentSlug)}
                    </span>
                    <span className='min-w-0 flex-1 truncate'>{runTask(run).text}</span>
                    <span className='shrink-0'>
                      {formatDistanceToNow(new Date(run.startedAt), { addSuffix: true })}
                    </span>
                    {hasTaskText(runTask(run)) ? (
                      <Link
                        to={prefixWs('/ai/chat/new')}
                        state={{
                          retry: { agentSlug: run.agentSlug, task: runTask(run).text },
                          trackSource: 'needs_attention_retry',
                        }}
                        data-track-category='AI Library'
                        data-track-name='Needs attention: retry run'
                        className='font-medium hover:text-foreground'
                      >
                        Retry
                      </Link>
                    ) : (
                      // Retry sends the task again: not offered while its text is not here.
                      <span
                        aria-disabled='true'
                        className='cursor-not-allowed font-medium opacity-50'
                      >
                        Retry
                      </span>
                    )}
                    <Link
                      to={prefixWs(
                        `/ai/library/agent/${encodeURIComponent(run.agentSlug)}?tab=activity`,
                      )}
                      data-track-category='AI Library'
                      data-track-name='Needs attention: open run'
                      className='font-medium hover:text-foreground'
                    >
                      Open
                    </Link>
                  </div>
                ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
