import type { CallAudit, CallAuditRun } from '@prisma/client';
import type { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { TERMINAL_EXECUTION_STATUSES } from '@/workflowsV2/constants';
import { isFinished, withResults } from './callAuditService';
import { findAuditedCalls, type DeskCall } from './deskCalls';
import { findAuditedRecordings, type AuditedRecording } from './recordings';
import type { AuditMoment, RuleResult } from './types';

// The results on the Call Audit page. An audit there is one press of "Run audit" (call_audit_runs), and
// each of its calls has a row of its own in call_audits, under the same workflow run.

const PAGE_SIZE = 20;

/** `failed`: the workflow run ended before it checked a call. */
type AuditStatus = 'running' | 'done' | 'failed';
type CallStatus = 'pending' | 'running' | 'done' | 'failed';

export interface AuditSummary extends Pick<CallAuditRun, 'id' | 'deskId' | 'requestedBy' | 'createdAt' | 'callCount'> {
  ruleBookNames: string[];
  status: AuditStatus;
  checkedCount: number;
  failedCount: number;
  brokenCount: number;
}

interface AuditedCall {
  id: string;
  status: CallStatus;
  error: string | null;
  /** The desk call. Null for an uploaded recording, and when the call is not on the audit's desk, so its managers may not see it. */
  call: DeskCall | null;
  /** The uploaded recording, when it is one. */
  recording: AuditedRecording | null;
}

export interface AuditedCallSummary extends AuditedCall {
  brokenRules: string[];
  uncheckedCount: number;
}

export interface AuditedCallDetails extends AuditedCall {
  recordingUrl: string | null;
  rules: {
    id: string;
    name: string;
    content: UnreadableString;
    result: RuleResult;
    probability: number | null;
    moments: (Omit<AuditMoment, 'quote'> & { quote: UnreadableString | null })[];
  }[];
}

/**
 * What the audit's calls are, by id: calls of its desk, or for an audit without one, uploads of the person who
 * ran it. Any other is left out, as those who see the audit may not see that one.
 */
async function findAudited({ workspaceId, deskId, requestedBy }: CallAuditRun, rows: readonly Pick<CallAudit, 'callId' | 'recordingId'>[]) {
  const [calls, recordings] = await Promise.all([
    deskId === null ? null : findAuditedCalls({ workspaceId, channelId: deskId }, rows.flatMap(({ callId }) => callId ?? [])),
    deskId === null ? findAuditedRecordings({ workspaceId, userId: requestedBy }, rows.flatMap(({ recordingId }) => recordingId ?? [])) : null,
  ]);
  return rows.map(({ callId, recordingId }) => ({ ofDesk: calls?.get(callId ?? ''), recording: recordings?.get(recordingId ?? '') ?? null }));
}

/** How far each audit is, counted from its calls. */
async function summariesOf(runs: readonly CallAuditRun[]): Promise<AuditSummary[]> {
  if (runs.length === 0) return [];
  const runIds = runs.map(({ id }) => id);
  const ofRuns = { workflowExecutionId: { in: runIds } };
  const [groups, broken, executions] = await Promise.all([
    db.callAudit.groupBy({ by: ['workflowExecutionId', 'ruleBookId', 'status'], where: ofRuns, _count: { _all: true } }),
    db.callAudit.groupBy({
      by: ['workflowExecutionId'],
      where: { ...ofRuns, results: { some: { result: 'broken' } } },
      _count: { _all: true },
    }),
    db.workflowExecution.findMany({ where: { id: { in: runIds } }, select: { id: true, status: true } }),
  ]);
  const bookIds = [...new Set([...runs, ...groups].map(({ ruleBookId }) => ruleBookId))];
  const books = await db.callAuditRuleBook.findMany({ where: { id: { in: bookIds } }, select: { id: true, name: true } });
  const bookNames = new Map(books.map(({ id, name }) => [id, name]));
  const brokenCounts = new Map(broken.map((group) => [group.workflowExecutionId, group._count._all]));
  const executionStatuses = new Map(executions.map(({ id, status }) => [id, status]));

  return runs.map((run) => {
    const { id, deskId, requestedBy, createdAt, callCount } = run;
    const own = groups.filter((group) => group.workflowExecutionId === id);
    const countOf = (counts: (status: string) => boolean) =>
      own.filter(({ status }) => counts(status)).reduce((sum, group) => sum + group._count._all, 0);
    const callsFound = countOf(() => true);

    const execution = executionStatuses.get(id);
    const hasEnded = !execution || TERMINAL_EXECUTION_STATUSES.some((status) => status === execution);
    const status = (): AuditStatus => {
      if (callsFound === 0) return hasEnded ? 'failed' : 'running';
      return countOf(isFinished) === callsFound ? 'done' : 'running';
    };

    // A workflow can check the calls against a book of its own choice, so its calls say which.
    const checkedAgainst = own.length > 0 ? own : [run];
    const names = new Set(checkedAgainst.map(({ ruleBookId }) => bookNames.get(ruleBookId) ?? 'Unknown rule book'));
    return {
      id,
      deskId,
      requestedBy,
      createdAt,
      ruleBookNames: [...names].sort((a, b) => a.localeCompare(b)),
      status: status(),
      // A workflow can also check them more than once.
      callCount: Math.max(callCount, callsFound),
      checkedCount: countOf((one) => one === 'done'),
      failedCount: countOf((one) => one === 'failed'),
      brokenCount: brokenCounts.get(id) ?? 0,
    };
  });
}

/** Whose audits: a desk's, or without one, those a person ran on their own uploads. */
type AuditsOf = { workspaceId: string; deskId: string } | { workspaceId: string; deskId: null; requestedBy: string };

/** The audits, newest first, a page at a time. `cursor` is the `nextCursor` of the page before. */
export async function findAudits(of: AuditsOf, cursor?: string): Promise<{ audits: AuditSummary[]; nextCursor: string | null }> {
  const runs = await db.callAuditRun.findMany({
    where: of,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: PAGE_SIZE + 1,
    ...(cursor && { cursor: { id: cursor }, skip: 1 }),
  });
  const page = runs.slice(0, PAGE_SIZE);
  return { audits: await summariesOf(page), nextCursor: runs.length > PAGE_SIZE ? (page.at(-1)?.id ?? null) : null };
}

/** An audit and each of its calls, as they were picked, with the names of the rules it broke. */
export async function findAudit(run: CallAuditRun): Promise<{ audit: AuditSummary; calls: AuditedCallSummary[] }> {
  const [[audit], rows] = await Promise.all([
    summariesOf([run]),
    db.callAudit.findMany({
      where: { workflowExecutionId: run.id },
      orderBy: [{ workflowStepName: 'asc' }, { position: 'asc' }],
      select: {
        id: true,
        callId: true,
        recordingId: true,
        status: true,
        error: true,
        results: { where: { result: 'broken' }, orderBy: { position: 'asc' }, select: { ruleName: true } },
        _count: { select: { results: { where: { result: 'unchecked' } } } },
      },
    }),
  ]);
  const audited = await findAudited(run, rows);
  return {
    audit,
    calls: rows.map(({ id, status, error, results, _count }, index) => ({
      id,
      status: status as CallStatus,
      error,
      call: audited[index].ofDesk?.call ?? null,
      recording: audited[index].recording,
      brokenRules: results.map(({ ruleName }) => ruleName),
      uncheckedCount: _count.results,
    })),
  };
}

/** One call of the audit, with every rule it was checked against. Null when it is not there, or not one that those who see the audit may see. */
export async function findAuditCall(run: CallAuditRun, callAuditId: string): Promise<AuditedCallDetails | null> {
  const row = await db.callAudit.findFirst({ where: { id: callAuditId, workflowExecutionId: run.id }, include: withResults });
  if (!row) return null;
  const [{ ofDesk, recording }] = await findAudited(run, [row]);
  if (!ofDesk && !recording) return null;
  return {
    id: row.id,
    status: row.status as CallStatus,
    error: row.error,
    call: ofDesk?.call ?? null,
    recordingUrl: ofDesk?.recordingUrl ?? null,
    recording,
    rules: row.results.map(({ ruleId, ruleName, ruleContent, result, probability, moments }) => ({
      id: ruleId,
      name: ruleName,
      content: ruleContent as UnreadableString,
      result: result as RuleResult,
      probability,
      moments: moments.map(({ startSeconds, endSeconds, speaker, quote }) => ({
        startSeconds,
        endSeconds,
        speaker: speaker as AuditMoment['speaker'],
        quote: quote as UnreadableString | null,
      })),
    })),
  };
}
