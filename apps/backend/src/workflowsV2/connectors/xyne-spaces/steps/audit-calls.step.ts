import { CALL_AUDIT_RUN_LIMITS, ChannelType } from '@xyne/shared';
import { BaseActionStep, GateCategory, variableRef, withOptions } from '@xyne/workflow-sdk';
import type { FieldOptionsContext, FieldOptionsPage, StepExecutionContext } from '@xyne/workflow-sdk';
import { z } from 'zod/v3';
import { getUserIdentityData } from '@/bypassAcl/userServices';
import { db } from '@/database/client';
import { callAuditQueue } from '@/queues/callAuditQueue';
import { isFinished, startCallAudits, usableMethod, type CallToAudit } from '@/services/callAudit/callAuditService';
import { findCallDetails } from '@/services/callAudit/deskCalls';
import { AUDIT_METHODS } from '@/services/callAudit/methods';
import { findRecordingDetails, recordingIdOf, recordingRef } from '@/services/callAudit/recordings';
import { AGENT_SIDES } from '@/services/callAudit/types';
import { listManagedDesks } from '@/utils/channelMembership';
import { WorkflowResourceRole, WorkflowResourceType } from '@/workflowsV2/rolePolicy';
import type { XyneCtx } from '@/workflowsV2/types';
import { workflowIdOf, workspaceOf } from '../context';
import { noOptions, optionsQuery, ruleBookOptions } from '../options';
import { ruleBookIssues } from '../validation';
import type { Checked, ConfigIssue } from '../validation';

const AuditCallsConfigSchema = z.object({
  callIds: variableRef(z.array(z.string().min(1))).describe('The calls, as "When an audit is run" gives them'),
  ruleBookId: withOptions(variableRef(z.string().min(1))).describe('The rules the call is checked against'),
  agentSide: z
    .enum(AGENT_SIDES)
    .describe('The side of the recording the agent is on. Not used when both people are on one track'),
  method: withOptions(z.string().min(1)).default(AUDIT_METHODS[0]!.id).describe('How the call is checked'),
});
type AuditCallsConfig = z.infer<typeof AuditCallsConfigSchema>;

// The rules' texts and the quotes are stored sealed, so they stay out of the output: a page reads them by
// `auditId`. Of the rules only the broken ones, as a run can have 1,000 calls.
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
          moments: z.array(z.object({ startSeconds: z.number(), endSeconds: z.number() })).describe('Where in the call it was broken'),
        }),
      ),
    }),
  ),
});
type AuditCallsOutput = z.infer<typeof AuditCallsOutputSchema>;

/** The step in its run, as its audits are filed. */
const stepOf = ({ runtime }: StepExecutionContext) => ({
  workflowExecutionId: runtime.executionId,
  workflowStepName: runtime.stepName,
});

/**
 * Checks many calls in one run: a desk's own calls, and recordings uploaded on the Call Audit page
 * (`recording:<id>` among the calls). Each is a job of its own in the call audit queue: the step adds the
 * jobs and pauses, and the queue lets the run go on once the last one is done (queues/callAuditQueue.ts).
 * A call that can't be checked is listed with its reason and doesn't stop the others.
 */
export class AuditCallsStep extends BaseActionStep<typeof AuditCallsConfigSchema, AuditCallsOutput> {
  readonly type = 'AUDIT_CALLS';
  readonly configSchema = AuditCallsConfigSchema;
  readonly outputSchema = AuditCallsOutputSchema;
  readonly name = 'Audit calls';
  readonly description = 'Checks many calls of a desk against a rule book and shows which rules were broken, and where.';

  readonly category = 'call';
  readonly icon = 'PhoneCall';

  override async getOptions(ctx: FieldOptionsContext<AuditCallsConfig, Record<string, unknown>, XyneCtx>): Promise<FieldOptionsPage> {
    if (ctx.field === 'ruleBookId') return ruleBookOptions(optionsQuery(ctx));
    if (ctx.field !== 'method') return noOptions;
    return {
      items: AUDIT_METHODS.map(({ id, name, description, unavailable }) => {
        const problem = unavailable();
        return { value: id, label: name, description, ...(problem ? { disabled: true, disabledReason: problem } : {}) };
      }),
    };
  }

  async validateConfig(ctx: Checked<{ ruleBookId?: string; method?: string }>): Promise<ConfigIssue[]> {
    const { ruleBookId, method } = ctx.known;
    const unknown = method !== undefined && !AUDIT_METHODS.some(({ id }) => id === method);
    return [
      ...(await ruleBookIssues(ctx, 'ruleBookId', ruleBookId)),
      ...(unknown ? [{ path: 'method', message: `There is no audit method "${method}"` }] : []),
    ];
  }

  /** The people who own the workflow and can still act in the workspace. */
  private async activeOwners(ctx: StepExecutionContext): Promise<string[]> {
    const workspaceId = workspaceOf(ctx, this.type);
    const owners = await db.workflowResourcePermission.findMany({
      where: { workspaceId, resourceType: WorkflowResourceType.Workflow, resourceId: workflowIdOf(ctx), role: WorkflowResourceRole.Owner },
      select: { userId: true },
      orderBy: { createdAt: 'asc' },
    });
    const identities = await Promise.all(owners.map(({ userId }) => getUserIdentityData(userId, workspaceId)));
    return identities.flatMap((identity) => identity?.id ?? []);
  }

  private wait(ctx: StepExecutionContext): never {
    return ctx.pause('The recordings are being checked', { category: GateCategory.WaitingOnApiCall });
  }

  async execute(config: AuditCallsConfig, ctx: StepExecutionContext): Promise<AuditCallsOutput> {
    const { method, agentSide } = config;
    usableMethod(method);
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
    const desksOf = async (userId: string) => (await listManagedDesks(userId, workspaceId, ChannelType.CALL)).map(({ id }) => id);
    const uploaders = [...new Set([...recordings.values()].map(({ uploadedBy }) => uploadedBy))];
    const [managed, uploaderDesks] = await Promise.all([Promise.all(owners.map(desksOf)), Promise.all(uploaders.map(desksOf))]);
    // The owner has to manage the desk of each call, and for an uploaded recording, a desk together with its uploader.
    const needed = [...[...found.values()].map(({ deskId }) => [deskId]), ...uploaderDesks];
    const owner = owners.find((_, index) => needed.every((deskIds) => deskIds.some((id) => managed[index]!.includes(id))));
    if (!owner) throw new Error("The workflow's owner does not manage the desk of these calls, or one together with the person who uploaded them");
    const calls = refs.map((ref): CallToAudit => {
      const recordingId = recordingIdOf(ref);
      return recordingId === null ? { callId: ref } : { recordingId };
    });
    const auditIds = await startCallAudits({ workspaceId, ruleBookId: config.ruleBookId as string, method, agentSide, ...stepOf(ctx) }, calls);
    // No person stands behind a run, so the calls are checked with the access of the workflow's owner.
    await callAuditQueue.enqueue(auditIds, { workspaceId, userId: owner });
    return this.wait(ctx);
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
