import { CALL_AUDIT_RUN_LIMITS, ChannelType } from '@xyne/shared';
import { variableRef } from '@xyne/workflow-sdk';
import type { StepExecutionContext } from '@xyne/workflow-sdk';
import { z } from 'zod/v3';
import { db } from '@/database/client';
import { isFinished, usableMethod, type CallToAudit } from '@/services/callAudit/callAuditService';
import { findCallDetails } from '@/services/callAudit/deskCalls';
import { findRecordingDetails, recordingIdOf, recordingRef } from '@/services/callAudit/recordings';
import { listManagedDesks } from '@/utils/channelMembership';
import { workspaceOf } from '../context';
import type { Checked, ConfigIssue } from '../validation';
import { CallAuditStep, MomentsSchema, auditSettings, auditSettingsIssues, stepOf } from './call-audit-step';

const AuditCallsConfigSchema = z.object({
  callIds: variableRef(z.array(z.string().min(1))).describe('The calls, as "When an audit is run" gives them'),
  ...auditSettings,
});
type AuditCallsConfig = z.infer<typeof AuditCallsConfigSchema>;

// As in "Audit call", nothing sealed: a page reads the rules' texts and the quotes by `auditId`. Of the
// rules only the broken ones, as a run can have 100 calls.
const AuditCallsOutputSchema = z.object({
  doneCount: z.number().describe('Calls that were checked'),
  failedCount: z.number().describe('Calls that could not be checked'),
  calls: z.array(
    z.object({
      callId: z.string(),
      auditId: z.string(),
      agentName: z.string(),
      startedAt: z.string().nullable().describe('When the call started'),
      fileName: z.string().nullable().describe('The name of the file, when the call is an uploaded recording'),
      status: z.string().describe('done or failed'),
      error: z.string().nullable().describe('Why it could not be checked'),
      brokenCount: z.number().describe('Rules that were broken'),
      uncheckedCount: z.number().describe('Rules without an answer'),
      brokenRules: z.array(
        z.object({
          ruleId: z.string(),
          name: z.string(),
          probability: z.number().nullable().describe('That the rule was broken, 0 to 1'),
          moments: MomentsSchema.describe('Where in the call it was broken'),
        }),
      ),
    }),
  ),
});
type AuditCallsOutput = z.infer<typeof AuditCallsOutputSchema>;

/**
 * Checks many calls in one run, each as a job of its own in the call audit queue: a desk's own calls, and
 * recordings uploaded for it on the Call Audit page (`recording:<id>` among the calls). A call that
 * can't be checked is listed with its reason and doesn't stop the others.
 */
export class AuditCallsStep extends CallAuditStep<typeof AuditCallsConfigSchema, AuditCallsOutput> {
  readonly type = 'AUDIT_CALLS';
  readonly configSchema = AuditCallsConfigSchema;
  readonly outputSchema = AuditCallsOutputSchema;
  readonly name = 'Audit calls';
  readonly description = 'Checks many calls of a desk against a rule book and shows which rules were broken, and where.';

  validateConfig(ctx: Checked<{ ruleBookId?: string; method?: string }>): Promise<ConfigIssue[]> {
    return auditSettingsIssues(ctx);
  }

  async execute(config: AuditCallsConfig, ctx: StepExecutionContext): Promise<AuditCallsOutput> {
    usableMethod(config.method);
    const workspaceId = workspaceOf(ctx, this.type);
    const refs = [...new Set(z.array(z.string().min(1)).parse(config.callIds))];
    if (refs.length === 0) throw new Error('Give at least one call');
    if (refs.length > CALL_AUDIT_RUN_LIMITS.calls) throw new Error(`A run checks ${CALL_AUDIT_RUN_LIMITS.calls} calls at most`);
    const recordingIds = refs.flatMap((ref) => recordingIdOf(ref) ?? []);
    const callIds = refs.filter((ref) => recordingIdOf(ref) === null);

    const [found, recordings, owners] = await Promise.all([
      findCallDetails(callIds, workspaceId),
      findRecordingDetails(recordingIds, workspaceId),
      this.activeOwners(ctx),
    ]);
    // An uploaded recording is as private as the calls of the desk it was uploaded for.
    const deskIds = [...new Set([...found.values(), ...recordings.values()].map(({ deskId }) => deskId))];
    const managed = await Promise.all(owners.map((userId) => listManagedDesks(userId, workspaceId, ChannelType.CALL)));
    const owner = owners.find((_, index) => deskIds.every((deskId) => managed[index]!.some(({ id }) => id === deskId)));
    if (!owner) throw new Error("The workflow's owner does not manage the desk of these calls");
    const calls = refs.map((ref): CallToAudit => {
      const recordingId = recordingIdOf(ref);
      return recordingId === null ? { callId: ref } : { recordingId };
    });
    return this.checkCalls(calls, config, owner, ctx);
  }

  override async onResume(_row: Record<string, unknown>, _config: AuditCallsConfig, ctx: StepExecutionContext): Promise<AuditCallsOutput> {
    const audits = await db.callAudit.findMany({
      where: stepOf(ctx),
      orderBy: { position: 'asc' },
      select: {
        id: true,
        callId: true,
        recordingId: true,
        status: true,
        error: true,
        results: {
          where: { result: { in: ['broken', 'unchecked'] } },
          orderBy: { position: 'asc' },
          select: {
            ruleId: true,
            ruleName: true,
            result: true,
            probability: true,
            moments: { orderBy: { startSeconds: 'asc' }, select: { startSeconds: true, endSeconds: true } },
          },
        },
      },
    });
    // Someone let the run go on by hand before all the calls were done.
    if (audits.some(({ status }) => !isFinished(status))) return this.wait(ctx);

    const workspaceId = workspaceOf(ctx, this.type);
    const [details, recordings] = await Promise.all([
      findCallDetails(audits.flatMap(({ callId }) => callId ?? []), workspaceId),
      findRecordingDetails(audits.flatMap(({ recordingId }) => recordingId ?? []), workspaceId),
    ]);
    const calls = audits.map(({ id, callId, recordingId, status, error, results }) => {
      const call = details.get(callId ?? '');
      const broken = results.filter(({ result }) => result === 'broken');
      return {
        // As it was given to the step.
        callId: recordingId ? recordingRef(recordingId) : (callId ?? ''),
        auditId: id,
        agentName: call?.agentName ?? 'Unknown agent',
        startedAt: call?.startedAt.toISOString() ?? null,
        fileName: recordings.get(recordingId ?? '')?.fileName ?? null,
        status,
        error,
        brokenCount: broken.length,
        uncheckedCount: results.length - broken.length,
        brokenRules: broken.map(({ ruleId, ruleName, probability, moments }) => ({ ruleId, name: ruleName, probability, moments })),
      };
    });
    const doneCount = calls.filter(({ status }) => status === 'done').length;
    return { doneCount, failedCount: calls.length - doneCount, calls };
  }
}
