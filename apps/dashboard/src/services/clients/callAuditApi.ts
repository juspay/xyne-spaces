import { apiInstance } from './apiClient';

const BASE = '/call-audit';
const deskPath = (deskId: string): string => `${BASE}/desks/${encodeURIComponent(deskId)}`;
const ruleBookPath = (ruleBookId: string): string =>
  `${BASE}/rule-books/${encodeURIComponent(ruleBookId)}`;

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
  ruleBook: (ruleBookId: string) => ['call-audit-rule-book', ruleBookId] as const,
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

export interface StartedAudit {
  /** Calls being audited. */
  started: number;
  /** Calls that can't be audited any more. */
  skipped: number;
  /** The workflow run that audits them. */
  runId: string;
}

export interface RuleBookSummary {
  id: string;
  name: string;
  description: string | null;
  updatedAt: string;
  ruleCount: number;
}

export interface RuleBook {
  id: string;
  name: string;
  description: string | null;
  /** Sent back with a save: it is refused when someone else saved the book in between. */
  updatedAt: string;
  rules: { id: string; name: string; content: string }[];
}

/** What a save sends: the whole book. A rule without an id is new. */
export interface RuleBookInput {
  name: string;
  description: string;
  rules: { id?: string; name: string; content: string }[];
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

/** Audits the picked calls against the rule book. The results come later, in the workflow run. */
export async function runDeskAudit(
  deskId: string,
  input: { ruleBookId: string; callIds: string[] },
): Promise<StartedAudit> {
  const res = await apiInstance.post<StartedAudit>(`${deskPath(deskId)}/audits`, input);
  return res.data;
}

export async function listRuleBooks(): Promise<RuleBookSummary[]> {
  const res = await apiInstance.get<{ ruleBooks: RuleBookSummary[] }>(`${BASE}/rule-books`);
  return res.data.ruleBooks;
}

export async function getRuleBook(ruleBookId: string): Promise<RuleBook> {
  const res = await apiInstance.get<{ ruleBook: RuleBook }>(ruleBookPath(ruleBookId));
  return res.data.ruleBook;
}

export async function createRuleBook(input: RuleBookInput): Promise<RuleBook> {
  const res = await apiInstance.post<{ ruleBook: RuleBook }>(`${BASE}/rule-books`, input);
  return res.data.ruleBook;
}

/** Saves over `book`, as it was when it was opened. */
export async function updateRuleBook(book: RuleBook, input: RuleBookInput): Promise<RuleBook> {
  const res = await apiInstance.put<{ ruleBook: RuleBook }>(ruleBookPath(book.id), {
    ...input,
    updatedAt: book.updatedAt,
  });
  return res.data.ruleBook;
}

export async function deleteRuleBook(ruleBookId: string): Promise<void> {
  await apiInstance.delete(ruleBookPath(ruleBookId));
}
