import { useSearchParams } from 'react-router-dom';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { endOfDay, isValid, parseISO, startOfDay, subDays } from 'date-fns';
import { UNMATCHED_AGENT } from '@xyne/shared';
import type { DateRangeValue } from '@/components/ui/DateRangeFilter';
import {
  CALL_AUDIT_QUERY_KEYS,
  listAuditAgents,
  listAuditCalls,
  listRuleBooks,
  type AuditCalls,
  type AuditDesk,
  type CallRange,
  type RuleBookSummary,
} from '@/services/clients/callAuditApi';
import { CALLS_PER_AGENT, pickById } from './callAudit.utils';
import { useAgentName } from './useAgentName';

/** What an audit takes: a desk's calls, or recordings the user uploads. */
export type AuditSource = 'calls' | 'uploads';

/** Which of the desk's calls: the latest ones of each agent, or all those of some days. */
export type CallsBy = 'latest' | 'date';

export interface AuditAgent {
  /** A user id, or UNMATCHED_AGENT. */
  id: string;
  name: string;
}

export interface DeskAudit {
  /** The picks. Empty while nothing is picked. */
  deskId: string;
  ruleBookId: string;
  agentIds: string[];
  callsBy: CallsBy;
  /** One of CALLS_PER_AGENT. */
  callsPerAgent: string;
  dates: DateRangeValue;
  source: AuditSource;
  setPicks: (
    picks: Partial<
      Record<'desk' | 'ruleBook' | 'agents' | 'by' | 'perAgent' | 'from' | 'to' | 'source', string>
    >,
  ) => void;
  ruleBooks: UseQueryResult<RuleBookSummary[]>;
  /** Who took calls on the desk, by name. Calls matched to nobody come last. */
  agents: UseQueryResult<AuditAgent[]>;
  agentName: (agentId: string) => string;
  /** The picked agents' calls. */
  calls: UseQueryResult<AuditCalls>;
}

/** The days in the URL, `from` and `to`. Without them: the last 7. */
function pickedDates(params: URLSearchParams): DateRangeValue {
  const from = parseISO(params.get('from') ?? '');
  const to = parseISO(params.get('to') ?? '');
  if (isValid(from) && isValid(to)) return { startDate: startOfDay(from), endDate: endOfDay(to) };
  const today = new Date();
  return { startDate: startOfDay(subDays(today, 6)), endDate: endOfDay(today) };
}

/**
 * What one audit run takes: a desk's recorded calls, the latest of each agent or those of some days,
 * or the user's uploads (useUploadedRecordings), and a rule book.
 * The picks live in the URL, so they survive a reload.
 */
export function useDeskAudit(desks: AuditDesk[]): DeskAudit {
  const [params, setParams] = useSearchParams();
  const agentName = useAgentName();

  const deskId = pickById(desks, params.get('desk'))?.id ?? '';
  const source: AuditSource = params.get('source') === 'uploads' ? 'uploads' : 'calls';
  const callsBy: CallsBy = params.get('by') === 'date' ? 'date' : 'latest';
  const callsPerAgent =
    CALLS_PER_AGENT.find(count => count === params.get('perAgent')) ?? CALLS_PER_AGENT[0];
  const dates = pickedDates(params);

  const ruleBooks = useQuery({
    queryKey: CALL_AUDIT_QUERY_KEYS.ruleBooks,
    queryFn: listRuleBooks,
    // Any Support admin can change these: read them again on every visit.
    staleTime: 0,
  });

  const agents = useQuery({
    queryKey: CALL_AUDIT_QUERY_KEYS.deskAgents(deskId),
    queryFn: () => listAuditAgents(deskId),
    enabled: !!deskId,
    select: ids =>
      ids
        .map(id => ({ id, name: agentName(id) }))
        .sort(
          (a, b) =>
            Number(a.id === UNMATCHED_AGENT) - Number(b.id === UNMATCHED_AGENT) ||
            a.name.localeCompare(b.name),
        ),
  });
  const requestedAgentIds = deskId ? (params.get('agents')?.split(',').filter(Boolean) ?? []) : [];
  // Until the desk's agents are here, the URL is taken at its word.
  const agentIds = requestedAgentIds.filter(
    id => !agents.data || agents.data.some(agent => agent.id === id),
  );

  const range: CallRange =
    callsBy === 'date'
      ? { from: dates.startDate.toISOString(), to: dates.endDate.toISOString() }
      : { maxPerAgent: Number(callsPerAgent) };
  const calls = useQuery({
    queryKey: CALL_AUDIT_QUERY_KEYS.deskCalls(deskId, agentIds, range),
    queryFn: () => listAuditCalls(deskId, agentIds, range),
    enabled: source === 'calls' && agentIds.length > 0,
    staleTime: 0,
    // Keep this desk's list on screen while other agents or dates load.
    placeholderData: (previous, query) =>
      agentIds.length > 0 && query?.queryKey[1] === deskId ? previous : undefined,
  });

  const setPicks: DeskAudit['setPicks'] = picks =>
    setParams(
      previous => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(picks)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );

  return {
    deskId,
    ruleBookId: pickById(ruleBooks.data, params.get('ruleBook'))?.id ?? '',
    agentIds,
    callsBy,
    callsPerAgent,
    dates,
    source,
    setPicks,
    ruleBooks,
    agents,
    agentName,
    calls,
  };
}
