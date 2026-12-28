import { CALL_AUDIT_RUN_LIMITS, ChannelType } from '@xyne/shared';
import { variableRef } from '@xyne/workflow-sdk';
import type { StepExecutionContext } from '@xyne/workflow-sdk';
import { z } from 'zod/v3';
import { db } from '@/database/client';
import { isFinished, usableMethod } from '@/services/callAudit/callAuditService';
import { findCallDetails } from '@/services/callAudit/deskCalls';
import { listManagedDesks } from '@/utils/channelMembership';
import { WorkflowResourceRole, WorkflowResourceType } from '@/workflowsV2/rolePolicy';
import { workflowIdOf, workspaceOf } from '../context';
import type { Checked, ConfigIssue } from '../validation';
import { CallAuditStep, MomentsSchema, auditSettings, auditSettingsIssues, stepOf } from './call-audit-step';

const AuditCallsConfigSchema = z.object({
  callIds: variableRef(z.array(z.string().min(1))).describe('The desk calls, as "When an audit is run" gives them'),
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

/** The desks the workflow's owners manage. No person stands behind a run, so it gets what its owners may hear. */
async function ownersDesks(workflowId: string, workspaceId: string): Promise<Set<string>> {
  const owners = await db.workflowResourcePermission.findMany({
    where: { workspaceId, resourceType: WorkflowResourceType.Workflow, resourceId: workflowId, role: WorkflowResourceRole.Owner },
    select: { userId: true },
  });
  const desks = await Promise.all(owners.map(({ userId }) => listManagedDesks(userId, workspaceId, ChannelType.CALL)));
  return new Set(desks.flat().map(({ id }) => id));
}

/**
 * Checks many desk calls in one run, each as a job of its own in the call audit queue. A call that can't
 * be checked is listed with its reason and doesn't stop the others.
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
    const callIds = [...new Set(z.array(z.string().min(1)).parse(config.callIds))];
    if (callIds.length === 0) throw new Error('Give at least one call');
    if (callIds.length > CALL_AUDIT_RUN_LIMITS.calls) throw new Error(`A run checks ${CALL_AUDIT_RUN_LIMITS.calls} calls at most`);

    const [found, desks] = await Promise.all([findCallDetails(callIds, workspaceId), ownersDesks(workflowIdOf(ctx), workspaceId)]);
    if ([...found.values()].some(({ deskId }) => !desks.has(deskId))) {
      throw new Error("The workflow's owner does not manage the desk of these calls");
    }
    return this.checkCalls(callIds.map((callId) => ({ callId })), config, ctx);
  }

  override async onResume(_row: Record<string, unknown>, _config: AuditCallsConfig, ctx: StepExecutionContext): Promise<AuditCallsOutput> {
    const audits = await db.callAudit.findMany({
      where: stepOf(ctx),
      orderBy: { position: 'asc' },
      select: {
        id: true,
        callId: true,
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

    const details = await findCallDetails(audits.map(({ callId }) => callId ?? ''), workspaceOf(ctx, this.type));
    const calls = audits.map(({ id, callId, status, error, results }) => {
      const call = details.get(callId ?? '');
      const broken = results.filter(({ result }) => result === 'broken');
      return {
        callId: callId ?? '',
        auditId: id,
        agentName: call?.agentName ?? 'Unknown agent',
        startedAt: call?.startedAt.toISOString() ?? null,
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
