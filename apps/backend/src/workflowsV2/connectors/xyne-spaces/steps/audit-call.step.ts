import path from 'node:path';
import { AttachmentSchema, markAttachmentFields, variableRef } from '@xyne/workflow-sdk';
import type { StepExecutionContext } from '@xyne/workflow-sdk';
import { z } from 'zod/v3';
import { db } from '@/database/client';
import { checkRecording, isFinished, usableMethod, withResults } from '@/services/callAudit/callAuditService';
import type { Checked, ConfigIssue } from '../validation';
import { CallAuditStep, MomentsSchema, auditSettings, auditSettingsIssues, stepOf } from './call-audit-step';

const AuditCallConfigSchema = z.object({
  recording: variableRef(z.union([AttachmentSchema, z.array(AttachmentSchema)])).describe('The recording of the call'),
  ...auditSettings,
});
type AuditCallConfig = z.infer<typeof AuditCallConfigSchema>;

// The rules' texts and the quotes are stored sealed, so they stay out of the output: a later step or a
// page reads them by `auditId`.
const AuditCallOutputSchema = z.object({
  auditId: z.string(),
  brokenCount: z.number().describe('Rules that were broken'),
  uncheckedCount: z.number().describe('Rules without an answer'),
  rules: z.array(
    z.object({
      ruleId: z.string(),
      name: z.string(),
      result: z.string().describe('broken, not_broken or unchecked'),
      probability: z.number().nullable().describe('That the rule was broken, 0 to 1; empty when it was not'),
      moments: MomentsSchema.describe('Where in the call it was broken'),
    }),
  ),
});
type AuditCallOutput = z.infer<typeof AuditCallOutputSchema>;

/** Checks one recording, given as a file, against a rule book. */
export class AuditCallStep extends CallAuditStep<typeof AuditCallConfigSchema, AuditCallOutput> {
  readonly type = 'AUDIT_CALL';
  readonly configSchema = AuditCallConfigSchema;
  readonly outputSchema = AuditCallOutputSchema;
  readonly name = 'Audit call';
  readonly description = 'Checks a call recording against a rule book and shows which rules were broken, and where.';

  override decorateConfigSchema(jsonSchema: Record<string, unknown>): Record<string, unknown> {
    return markAttachmentFields(jsonSchema, ['recording']);
  }

  validateConfig(ctx: Checked<{ ruleBookId?: string; method?: string }>): Promise<ConfigIssue[]> {
    return auditSettingsIssues(ctx);
  }

  async execute(config: AuditCallConfig, ctx: StepExecutionContext): Promise<AuditCallOutput> {
    const method = usableMethod(config.method);
    const recordings = AttachmentSchema.array().parse([config.recording].flat());
    const [recording] = recordings;
    if (!recording || recordings.length > 1) throw new Error('Give exactly one recording');
    const file = await ctx.files.info(recording);
    if (!file) throw new Error('The recording was not found');
    checkRecording(method, path.extname(recording.handle).slice(1).toLowerCase(), file.size);
    const [owner] = await this.activeOwners(ctx);
    if (!owner) throw new Error('The workflow has no active owner');
    return this.checkCalls([{ recordingKey: recording.handle }], config, owner, ctx);
  }

  override async onResume(_row: Record<string, unknown>, _config: AuditCallConfig, ctx: StepExecutionContext): Promise<AuditCallOutput> {
    const audit = await db.callAudit.findFirstOrThrow({ where: stepOf(ctx), include: withResults });
    // Someone let the run go on by hand before the check was done.
    if (!isFinished(audit.status)) return this.wait(ctx);
    if (audit.status === 'failed') throw new Error(audit.error ?? 'The call could not be checked');

    const count = (result: string) => audit.results.filter((rule) => rule.result === result).length;
    return {
      auditId: audit.id,
      brokenCount: count('broken'),
      uncheckedCount: count('unchecked'),
      rules: audit.results.map(({ ruleId, ruleName, result, probability, moments }) => ({
        ruleId,
        name: ruleName,
        result,
        probability,
        moments: moments.map(({ startSeconds, endSeconds }) => ({ startSeconds, endSeconds })),
      })),
    };
  }
}
