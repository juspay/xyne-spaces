import { apiInstance } from './apiClient';

const BASE = '/call-audit';
const deskPath = (deskId: string): string => `${BASE}/desks/${encodeURIComponent(deskId)}`;

/** The last N calls of each agent, or every call of the last N days. */
export interface CallRange {
  last: number;
  unit: 'calls' | 'days';
}

export const CALL_AUDIT_QUERY_KEYS = {
  desks: ['call-audit-desks'] as const,
  deskAgents: (deskId: string) => ['call-audit-desk-agents', deskId] as const,
  deskCalls: (deskId: string, agentIds: string[], range: CallRange) =>
    ['call-audit-desk-calls', deskId, agentIds, range] as const,
  ruleBooks: ['call-audit-rule-books'] as const,
};

export interface AuditDesk {
  id: string;
  name: string;
}

export interface AuditCall {
  id: string;
  /** A user id, or UNMATCHED_AGENT. */
  agentId: string;
  /** The agent as the telephony provider names them. */
  providerAgent: string | null;
  customerNumber: string | null;
  startedAt: string;
  /** HH:MM:SS */
  duration: string | null;
}

export interface AuditCalls {
  /** Answered calls with a recording, newest first. */
  calls: AuditCall[];
  /** Calls passed over: missed, or without a recording. */
  skipped: number;
  /** There are more calls than one run takes; these are the newest. */
  hasMore: boolean;
}

export interface RuleBookSummary {
  id: string;
  name: string;
  description: string | null;
  updatedAt: string;
  ruleCount: number;
}

/** The call desks the user manages. */
export async function listAuditDesks(): Promise<AuditDesk[]> {
  const res = await apiInstance.get<{ desks: AuditDesk[] }>(`${BASE}/desks`);
  return res.data.desks;
}

/** Who took calls on the desk lately: user ids, and UNMATCHED_AGENT. */
export async function listAuditAgents(deskId: string): Promise<string[]> {
  const res = await apiInstance.get<{ agentIds: string[] }>(`${deskPath(deskId)}/agents`);
  return res.data.agentIds;
}

export async function listAuditCalls(
  deskId: string,
  agentIds: string[],
  range: CallRange,
): Promise<AuditCalls> {
  const res = await apiInstance.get<AuditCalls>(`${deskPath(deskId)}/calls`, {
    params: { agentIds: agentIds.join(','), ...range },
  });
  return res.data;
}

export async function listRuleBooks(): Promise<RuleBookSummary[]> {
  const res = await apiInstance.get<{ ruleBooks: RuleBookSummary[] }>(`${BASE}/rule-books`);
  return res.data.ruleBooks;
}
