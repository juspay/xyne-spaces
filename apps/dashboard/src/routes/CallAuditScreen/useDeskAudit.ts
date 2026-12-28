import { useSearchParams } from 'react-router-dom';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { UNMATCHED_AGENT } from '@xyne/shared';
import { useUsersById } from '@/hooks/useUsers';
import {
  CALL_AUDIT_QUERY_KEYS,
  listAuditAgents,
  listAuditCalls,
  listRuleBooks,
  type AuditCalls,
  type AuditDesk,
  type RuleBookSummary,
} from '@/services/clients/callAuditApi';
import { getUserDisplayName } from '@/utils/userDisplayName';
import { CALL_RANGES, DEFAULT_CALL_RANGE, pickById } from './callAudit.utils';

export interface AuditAgent {
  /** A user id, or UNMATCHED_AGENT. */
  id: string;
  name: string;
}

interface DeskAudit {
  /** The picks. Empty while nothing is picked. */
  deskId: string;
  ruleBookId: string;
  agentIds: string[];
  callRangeKey: string;
  setPicks: (picks: Partial<Record<'desk' | 'ruleBook' | 'agents' | 'calls', string>>) => void;
  ruleBooks: UseQueryResult<RuleBookSummary[]>;
  /** Who took calls on the desk, by name. Calls matched to nobody come last. */
  agents: UseQueryResult<AuditAgent[]>;
  agentName: (agentId: string) => string;
  /** The picked agents' calls. */
  calls: UseQueryResult<AuditCalls>;
}

/**
 * What one audit run takes: a desk's recorded calls, by agent and period, and a rule book.
 * The picks live in the URL, so they survive a reload.
 */
export function useDeskAudit(desks: AuditDesk[]): DeskAudit {
  const [params, setParams] = useSearchParams();
  const usersById = useUsersById();

  const deskId = pickById(desks, params.get('desk'))?.id ?? '';
  const callRange =
    CALL_RANGES.find(option => option.key === params.get('calls')) ?? DEFAULT_CALL_RANGE;

  const ruleBooks = useQuery({
    queryKey: CALL_AUDIT_QUERY_KEYS.ruleBooks,
    queryFn: listRuleBooks,
    // Support admins edit these elsewhere: read them again on every visit.
    staleTime: 0,
  });

  const agentName = (agentId: string): string =>
    agentId === UNMATCHED_AGENT ? 'Unknown agent' : getUserDisplayName(usersById.get(agentId));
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

  const calls = useQuery({
    queryKey: CALL_AUDIT_QUERY_KEYS.deskCalls(deskId, agentIds, callRange.range),
    queryFn: () => listAuditCalls(deskId, agentIds, callRange.range),
    enabled: agentIds.length > 0,
    staleTime: 0,
    // Keep this desk's list on screen while another agent or period loads.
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
    callRangeKey: callRange.key,
    setPicks,
    ruleBooks,
    agents,
    agentName,
    calls,
  };
}
