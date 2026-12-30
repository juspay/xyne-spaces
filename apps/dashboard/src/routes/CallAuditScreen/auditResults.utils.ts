import { UNMATCHED_AGENT } from '@xyne/shared';
import type { Audit, AuditCall, AuditedCallSummary } from '@/services/clients/callAuditApi';
import { formatDate, formatTimeAmPm } from '@/utils/dateUtils';
import { pluralize } from './callAudit.utils';

/** The list of audits: a desk's, or for null, those of the user's uploads. */
export const resultsPath = (deskId?: string | null): string => {
  if (deskId === null) return '/call-audit/results?source=uploads';
  return deskId ? `/call-audit/results?desk=${encodeURIComponent(deskId)}` : '/call-audit/results';
};

export const auditResultPath = (auditId: string): string =>
  `/call-audit/results/${encodeURIComponent(auditId)}`;

/** A day and time, as in "Dec 30, 2026, 4:41 PM". */
export const whenText = (iso: string): string => {
  const date = new Date(iso);
  return `${formatDate(date)}, ${formatTimeAmPm(date)}`;
};

/** Which icon a finding gets, and its colour. */
export type Tone = 'waiting' | 'running' | 'broken' | 'clean' | 'failed';
export interface Finding {
  tone: Tone;
  text: string;
}

/** An audit in a few words: how far it is, then what was found. */
export function auditFindings(audit: Audit): Finding[] {
  const { status, callCount, checkedCount, failedCount, brokenCount } = audit;
  if (status === 'failed') return [{ tone: 'failed', text: 'Stopped before any call was checked' }];

  const findings: Finding[] = [];
  if (status === 'running') {
    const doneCount = checkedCount + failedCount;
    findings.push({
      tone: 'running',
      text: doneCount > 0 ? `${doneCount} of ${pluralize(callCount, 'call')} done` : 'Starting',
    });
  }
  if (brokenCount > 0) {
    findings.push({ tone: 'broken', text: `${pluralize(brokenCount, 'call')} with broken rules` });
  } else if (status === 'done' && checkedCount > 0) {
    findings.push({ tone: 'clean', text: 'No broken rules found' });
  }
  if (failedCount > 0) {
    findings.push({
      tone: 'failed',
      text: `${pluralize(failedCount, 'call')} could not be checked`,
    });
  }
  return findings;
}

/** A call in a few words: of the rules it broke, the first. */
export function callFinding(call: AuditedCallSummary): Finding {
  const { status, brokenRules, uncheckedCount } = call;
  if (status === 'pending') return { tone: 'waiting', text: 'Waiting to be checked' };
  if (status === 'running') return { tone: 'running', text: 'Being checked' };
  if (status === 'failed') return { tone: 'failed', text: 'Could not be checked' };
  if (brokenRules[0]) return { tone: 'broken', text: brokenRules[0] };
  // Not simply fine when some of the rules have no answer.
  const left = uncheckedCount > 0 ? `, ${pluralize(uncheckedCount, 'rule')} without an answer` : '';
  return { tone: 'clean', text: `No broken rules found${left}` };
}

/** The calls of one agent. Uploaded recordings have none, and neither have calls that have left the desk. */
export interface AgentCalls {
  key: string;
  agent: Pick<AuditCall, 'agentId' | 'providerAgent'> | null;
  calls: AuditedCallSummary[];
}

/** The calls agent by agent. The agents, and the calls of each, stay in the order they were picked. */
export function groupByAgent(calls: AuditedCallSummary[]): AgentCalls[] {
  const groups = new Map<string, AgentCalls>();
  for (const one of calls) {
    const agent = one.call;
    // Unmatched agents are only told apart by what the provider calls them.
    const provider = agent?.agentId === UNMATCHED_AGENT ? agent.providerAgent : null;
    const key = [agent?.agentId, provider].filter(Boolean).join(' ');
    const group = groups.get(key) ?? { key, agent, calls: [] };
    group.calls.push(one);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** What a call can come out as. */
export const RESULTS = [
  { key: 'broken', label: 'With broken rules' },
  { key: 'clean', label: 'No broken rules' },
  { key: 'failed', label: 'Not checked' },
] as const satisfies { key: Tone; label: string }[];
type Result = (typeof RESULTS)[number]['key'];

/** How many calls have each result. The rest of `total` is still to be checked. */
export type Split = Record<Result | 'total', number>;

export const splitCalls = (calls: AuditedCallSummary[]): Split => {
  const count = (result: Result): number => filterCalls(calls, result).length;
  return {
    broken: count('broken'),
    clean: count('clean'),
    failed: count('failed'),
    total: calls.length,
  };
};

/** Which calls the list shows, as the URL keeps it: all, a result, a rule they broke, or an agent. */
export const ALL_CALLS = 'all';
const RULE = 'rule:';
const AGENT = 'agent:';
export const showRule = (ruleName: string): string => RULE + ruleName;
export const showAgent = (agentKey: string): string => AGENT + agentKey;
export const shownRule = (show: string): string | null =>
  show.startsWith(RULE) ? show.slice(RULE.length) : null;
export const shownAgent = (show: string): string | null =>
  show.startsWith(AGENT) ? show.slice(AGENT.length) : null;

export function filterCalls(calls: AuditedCallSummary[], show: string): AuditedCallSummary[] {
  const rule = shownRule(show);
  if (rule !== null) return calls.filter(({ brokenRules }) => brokenRules.includes(rule));
  const agent = shownAgent(show);
  if (agent !== null) return groupByAgent(calls).find(({ key }) => key === agent)?.calls ?? [];
  return RESULTS.some(({ key }) => key === show)
    ? calls.filter(call => callFinding(call).tone === show)
    : calls;
}

/** The rules that were broken, and in how many calls each, the most often broken first. */
export function countBrokenRules(
  calls: AuditedCallSummary[],
): { ruleName: string; count: number }[] {
  const names = new Set(calls.flatMap(({ brokenRules }) => brokenRules));
  return [...names]
    .map(ruleName => ({ ruleName, count: filterCalls(calls, showRule(ruleName)).length }))
    .sort((a, b) => b.count - a.count || a.ruleName.localeCompare(b.ruleName));
}

/** A time in a recording as players show it: 0:07, 12:45, 1:02:03. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}
