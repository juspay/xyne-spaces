import { createFileAccess } from '@xyne/workflow-sdk';
import type { UnreadableString } from '@xyne/spec';
import { createCallAuditsTx, finishCallAuditTx, withResults, type CallToAudit, type NewCallAudits } from '@/bypassAcl/transactions/callAudits';
import { db } from '@/database/client';
import type { DbCallAudit } from '@/database/db';
import { logger } from '@/utils/logger';
import { workflowStorage } from '@/workflowsV2/adapters/storage';
import { TERMINAL_EXECUTION_STATUSES } from '@/workflowsV2/constants';
import { sealWorkspaceText } from '@/workflowsV2/encryption/workflowTransit';
import { findRecording } from './deskCalls';
import { downloadRecording } from './download';
import { auditMethod } from './methods';
import { withRules } from './ruleBooks';
import { PermanentAuditError, type AgentSide, type AuditMethod, type AuditMoment, type RuleCheck, type RulePart, type RuleVoice } from './types';

const TAG = '[CALL-AUDIT]';
const UNFINISHED = ['pending', 'running'];

export const isFinished = (status: string): boolean => !UNFINISHED.includes(status);

/** The method by id, once it can be used. Throws a message for the user when it can't. */
export function usableMethod(id: string): AuditMethod {
  const method = auditMethod(id);
  if (!method) throw new PermanentAuditError(`There is no audit method "${id}"`);
  const problem = method.unavailable();
  if (problem) throw new PermanentAuditError(`${method.name} can't be used: ${problem}`);
  return method;
}

/** Throws a message for the user when the method can't take the recording. */
export function checkRecording({ name, recordings }: AuditMethod, extension: string, bytes: number): void {
  const { extensions, maxBytes } = recordings;
  if (!extensions.includes(extension)) throw new PermanentAuditError(`${name} takes ${extensions.join(', ')} recordings only`);
  if (bytes > maxBytes) throw new PermanentAuditError(`The recording is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB`);
}

/** Creates an audit for each call of a workflow step, or finds those it already created. Returns their ids. */
export async function startCallAudits(asked: NewCallAudits & { ruleBookId: string }, calls: readonly CallToAudit[]): Promise<string[]> {
  const { ruleBookId, ...audits } = asked;
  const { workspaceId, workflowExecutionId, workflowStepName } = audits;
  const existing = await db.callAudit.findMany({
    where: { workflowExecutionId, workflowStepName },
    select: { id: true },
    orderBy: { position: 'asc' },
  });
  if (existing.length > 0) return existing.map(({ id }) => id);
  const book = await db.callAuditRuleBook.findFirst({ where: { id: ruleBookId, workspaceId, archivedAt: null }, include: withRules });
  if (!book) throw new Error('The rule book was not found. It may have been deleted.');
  return createCallAuditsTx(audits, calls, book);
}

type Recorded = Pick<DbCallAudit, 'workspaceId' | 'callId' | 'recordingKey'>;

/** The recording: a desk call's from the phone provider, any other as the workflow stored it. */
async function recordingOf({ workspaceId, callId, recordingKey }: Recorded, method: AuditMethod): Promise<Buffer> {
  if (callId) {
    const call = await findRecording(callId, workspaceId);
    if (!call) throw new PermanentAuditError('The call was not found');
    if (!call.url) throw new PermanentAuditError('The call has no recording');
    const { audio, extension } = await downloadRecording(call.url);
    checkRecording(method, extension, audio.length);
    return audio;
  }
  const ref = { name: '', mimeType: '', handle: recordingKey ?? '' };
  const files = createFileAccess(workflowStorage, { workspaceId });
  if (!(await files.info(ref))) throw new PermanentAuditError('The recording is no longer there');
  return Buffer.from(await files.buffer(ref, { maxBytes: method.recordings.maxBytes }));
}

/** Whether the run that asked for the audit was stopped meanwhile: nobody waits for it any more. */
async function wasStopped(executionId: string): Promise<boolean> {
  const run = await db.workflowExecution.findUnique({ where: { id: executionId }, select: { status: true } });
  return !run || TERMINAL_EXECUTION_STATUSES.some((status) => status === run.status);
}

/**
 * Checks the call and saves what was found. An audit that has finished is left as it is. A failure
 * that trying again won't fix is saved on the audit; any other is thrown, so the queue tries again.
 */
export async function runCallAudit(auditId: string): Promise<void> {
  const audit = await db.callAudit.findUnique({ where: { id: auditId }, include: withResults });
  if (!audit || isFinished(audit.status)) return;
  const { workspaceId } = audit;
  try {
    if (await wasStopped(audit.workflowExecutionId)) throw new PermanentAuditError('The run was stopped before this call was checked');
    const method = usableMethod(audit.method);
    await db.callAudit.update({ where: { id: auditId }, data: { status: 'running', startedAt: new Date() } });
    const findings = await method.check({
      workspaceId,
      audio: await recordingOf(audit, method),
      agentSide: audit.agentSide as AgentSide,
      rules: audit.results.map((rule) => ({
        id: rule.ruleId,
        name: rule.ruleName,
        content: rule.ruleContent as UnreadableString,
        part: rule.rulePart as RulePart,
        checkedIn: rule.ruleCheckedIn as RuleCheck,
        voice: rule.ruleVoice as RuleVoice,
      })),
    });
    if (findings.every(({ result }) => result === 'unchecked')) throw new Error(`${method.name} checked none of the rules`);
    const sealed = (moment: AuditMoment) => (moment.quote ? sealWorkspaceText(moment.quote, workspaceId) : null);
    await finishCallAuditTx(
      { id: auditId, workspaceId },
      await Promise.all(
        findings.map(async (finding) => ({
          ...finding,
          moments: await Promise.all(finding.moments.map(async (moment) => ({ ...moment, quote: await sealed(moment) }))),
        })),
      ),
    );
    logger.info(`${TAG} audit ${auditId} done | method=${method.id} | rules=${audit.results.length}`);
  } catch (error) {
    if (!(error instanceof PermanentAuditError)) throw error;
    logger.warn(`${TAG} audit ${auditId} can't be done: ${error.message}`);
    await failCallAudit(auditId, error.message);
  }
}

/** Ends an unfinished audit as failed. `message` is what the user is told. */
export async function failCallAudit(auditId: string, message: string): Promise<void> {
  await db.callAudit.updateMany({
    where: { id: auditId, status: { in: UNFINISHED } },
    data: { status: 'failed', error: message, finishedAt: new Date() },
  });
}
