import { WorkflowEventType } from '@xyne/shared';
import { EventTrigger, TriggerCategory, withOptions } from '@xyne/workflow-sdk';
import type { FieldOptionsContext, FieldOptionsPage, TriggerEvent } from '@xyne/workflow-sdk';
import { z } from 'zod/v3';
import type { CallAuditRequest } from '@/services/callAudit/types';
import type { XyneCtx } from '@/workflowsV2/types';
import { callDeskOptions, noOptions, optionsQuery } from '../options';
import { callDeskIssues } from '../validation';
import type { Checked, ConfigIssue } from '../validation';

const CallAuditRequestedConfigSchema = z.object({
  deskIds: withOptions(z.array(z.string()).min(1)).describe('The call desks this workflow audits'),
});
type CallAuditRequestedConfig = z.infer<typeof CallAuditRequestedConfigSchema>;

const CallAuditRequestedOutputSchema = z.object({
  callIds: z.array(z.string()).describe('What was picked on the page: desk calls, or uploaded recordings as recording:<id>'),
  deskId: z.string().describe('The desk of the calls. For uploaded recordings, a desk of the person who uploaded them'),
  ruleBookId: z.string().describe('The rule book picked on the page'),
  requestedBy: z.string().describe('The user who ran the audit'),
});

/** "Run audit" on the Call Audit page: one run with all the picked calls (services/callAudit/deskAudits.ts). */
export class CallAuditRequestedTrigger extends EventTrigger<
  typeof CallAuditRequestedConfigSchema,
  typeof CallAuditRequestedOutputSchema,
  CallAuditRequest
> {
  readonly type = WorkflowEventType.CALL_AUDIT_REQUESTED;
  readonly configSchema = CallAuditRequestedConfigSchema;
  readonly outputSchema = CallAuditRequestedOutputSchema;
  readonly name = 'When an audit is run';
  readonly description = 'Starts when calls are picked on the Call Audit page, once for all of them.';
  readonly category = TriggerCategory.EVENT;
  readonly icon = 'PhoneCall';

  override getOptions(ctx: FieldOptionsContext<CallAuditRequestedConfig, Record<string, unknown>, XyneCtx>): Promise<FieldOptionsPage> {
    return ctx.field === 'deskIds' ? callDeskOptions(optionsQuery(ctx)) : Promise.resolve(noOptions);
  }

  override validateConfig(ctx: Checked<{ deskIds?: string[] }>): Promise<ConfigIssue[]> {
    return callDeskIssues(ctx, 'deskIds', ctx.known.deskIds);
  }

  override accepts(event: TriggerEvent<CallAuditRequest>, config: CallAuditRequestedConfig): boolean {
    return config.deskIds.includes(event.payload.deskId);
  }
}
