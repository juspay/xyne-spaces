import { BaseActionStep, GateCategory, variableRef, withOptions } from '@xyne/workflow-sdk';
import type { FieldOptionsContext, FieldOptionsPage, StepExecutionContext } from '@xyne/workflow-sdk';
import { z } from 'zod/v3';
import { getUserIdentityData } from '@/bypassAcl/userServices';
import { db } from '@/database/client';
import { callAuditQueue } from '@/queues/callAuditQueue';
import { startCallAudits, type CallToAudit } from '@/services/callAudit/callAuditService';
import { AUDIT_METHODS } from '@/services/callAudit/methods';
import { AGENT_SIDES } from '@/services/callAudit/types';
import { WorkflowResourceRole, WorkflowResourceType } from '@/workflowsV2/rolePolicy';
import type { XyneCtx } from '@/workflowsV2/types';
import { workflowIdOf, workspaceOf } from '../context';
import { noOptions, optionsQuery, ruleBookOptions } from '../options';
import { ruleBookIssues } from '../validation';
import type { Checked, ConfigIssue } from '../validation';

/** How calls are checked: the settings "Audit call" and "Audit calls" share. */
export const auditSettings = {
  ruleBookId: withOptions(variableRef(z.string().min(1))).describe('The rules the call is checked against'),
  agentSide: z
    .enum(AGENT_SIDES)
    .describe('The side of the recording the agent is on. Not used when both people are on one track'),
  method: withOptions(z.string().min(1)).default(AUDIT_METHODS[0]!.id).describe('How the call is checked'),
};
const AuditSettingsSchema = z.object(auditSettings);
type AuditSettings = z.infer<typeof AuditSettingsSchema>;

/** What is wrong with them, told while the workflow is edited. */
export async function auditSettingsIssues(ctx: Checked<{ ruleBookId?: string; method?: string }>): Promise<ConfigIssue[]> {
  const { ruleBookId, method } = ctx.known;
  const unknown = method !== undefined && !AUDIT_METHODS.some(({ id }) => id === method);
  return [
    ...(await ruleBookIssues(ctx, 'ruleBookId', ruleBookId)),
    ...(unknown ? [{ path: 'method', message: `There is no audit method "${method}"` }] : []),
  ];
}

/** Where in a call a rule was broken. */
export const MomentsSchema = z.array(z.object({ startSeconds: z.number(), endSeconds: z.number() }));

/**
 * A step that has calls checked. The checks run in their own queue: the step adds a job for each call
 * and pauses, and the queue lets the run go on once the last one is done (queues/callAuditQueue.ts).
 */
export abstract class CallAuditStep<C extends z.ZodType<AuditSettings, z.ZodTypeDef, unknown>, O extends Record<string, unknown>> extends BaseActionStep<C, O> {
  readonly category = 'call';
  readonly icon = 'PhoneCall';

  override async getOptions(ctx: FieldOptionsContext<z.infer<C>, Record<string, unknown>, XyneCtx>): Promise<FieldOptionsPage> {
    if (ctx.field === 'ruleBookId') return ruleBookOptions(optionsQuery(ctx));
    if (ctx.field !== 'method') return noOptions;
    return {
      items: AUDIT_METHODS.map(({ id, name, description, unavailable }) => {
        const problem = unavailable();
        return { value: id, label: name, description, ...(problem ? { disabled: true, disabledReason: problem } : {}) };
      }),
    };
  }

  /** The people who own the workflow and can still act in the workspace. */
  protected async activeOwners(ctx: StepExecutionContext): Promise<string[]> {
    const workspaceId = workspaceOf(ctx, this.type);
    const owners = await db.workflowResourcePermission.findMany({
      where: { workspaceId, resourceType: WorkflowResourceType.Workflow, resourceId: workflowIdOf(ctx), role: WorkflowResourceRole.Owner },
      select: { userId: true },
      orderBy: { createdAt: 'asc' },
    });
    const identities = await Promise.all(owners.map(({ userId }) => getUserIdentityData(userId, workspaceId)));
    return identities.flatMap((identity) => identity?.id ?? []);
  }

  /**
   * Puts the calls in the queue and pauses the run until all of them are done. No person stands behind a
   * run, so they are checked with the access of `userId`, an owner of the workflow.
   */
  protected async checkCalls(
    calls: readonly CallToAudit[],
    { ruleBookId, agentSide, method }: AuditSettings,
    userId: string,
    ctx: StepExecutionContext,
  ): Promise<never> {
    const workspaceId = workspaceOf(ctx, this.type);
    const auditIds = await startCallAudits({ workspaceId, ruleBookId: ruleBookId as string, method, agentSide, ...stepOf(ctx) }, calls);
    await callAuditQueue.enqueue(auditIds, { workspaceId, userId });
    return this.wait(ctx);
  }

  protected wait(ctx: StepExecutionContext): never {
    return ctx.pause('The recordings are being checked', { category: GateCategory.WaitingOnApiCall });
  }
}

/** The step in its run, as its audits are filed. */
export const stepOf = ({ runtime }: StepExecutionContext) => ({
  workflowExecutionId: runtime.executionId,
  workflowStepName: runtime.stepName,
});
