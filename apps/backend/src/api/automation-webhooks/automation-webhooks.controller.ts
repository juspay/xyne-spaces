import type { IncomingHttpHeaders } from 'node:http';
import { WorkflowEventType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { db } from '@/database/client';
import { asService } from '@/bypassAcl/base';
import { findWorkspacesWhere } from '@/bypassAcl/tenantUtils';
import { createAutomationExecutionForWebhook } from '@/bypassAcl/automationServices';
import { webhookLimiter } from '@/middleware/rateLimiters';
import { logger } from '@/utils/logger';
import { automationQueue } from '@/automations/queue/automation.queue';
import { storedSecretMatches } from '@/automations/services/webhook-secret.service';
import { assertMatchesSchema } from '@/automations/engine/declared-schema';
import { isSensitiveHeader } from '@/automations/engine/webhook-step-encryption';
import { AutomationStatus } from '@/automations/types/status';
import {
  AUTOMATION_WORKFLOW_TYPE,
  parseAutomationConfig,
  parseAutomationMetadata,
} from '@/automations/types/workflow-adapter';
import { WEBHOOK_EVENT } from '@/automations/triggers/webhook.trigger';

/**
 * Automation webhook triggers (automations/routes/webhook-trigger.handler.ts before). No login:
 * the URL's secret is checked against the series' stored one.
 */

const DROPPED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'forwarded',
  'x-real-ip',
  'x-client-ip',
]);
const DROPPED_HEADER_PREFIXES = ['x-forwarded-', 'x-envoy-', 'x-b3-', 'x-cloud-trace', 'x-goog-'];
const SECRET_LIKE_HEADER = /(token|secret|signature|key|auth|session|password|credential)/i;

function collectHeaders(requestHeaders: Readonly<IncomingHttpHeaders>, marked: string[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(requestHeaders)) {
    const lower = k.toLowerCase();
    if (DROPPED_HEADERS.has(lower)) continue;
    if (DROPPED_HEADER_PREFIXES.some((p) => lower.startsWith(p))) continue;
    out[k] = isSensitiveHeader(k, marked) || SECRET_LIKE_HEADER.test(lower) ? '[REDACTED]' : v;
  }
  return out;
}

/** POST /automation-webhooks/:seriesId/:secret: starts a run of the series' active webhook automation (202). */
export const automationWebhookTrigger = controller(api.automationWebhooks.trigger, { rateLimit: webhookLimiter }, async (input, reply) => {
  const { seriesId, secret } = input.params;
  try {
    // The URL carries only the series id, which is not tied to a tenant: find the workspace that owns
    // it one workspace at a time, then do the work as the service in that workspace.
    const findWorkflow = async () =>
      await db.workflow.findFirst({
        where: {
          automationSeriesId: seriesId,
          workflowType: AUTOMATION_WORKFLOW_TYPE,
          eventType: WorkflowEventType.WEBHOOK,
          status: AutomationStatus.ACTIVE,
        },
      });
    const workspaceIds = await findWorkspacesWhere(
      ['Workflow'],
      'automation webhook: find the workspace owning the series',
      'automation-webhook',
      findWorkflow,
    );
    // Same answer for an unknown series and a wrong secret, so the URL is not an oracle.
    if (workspaceIds.length === 0) {
      throw new ContractError(401, { success: false, error: 'Invalid webhook URL' });
    }
    return await asService(
      ['Workflow', 'WorkflowMapping', 'WorkflowExecution'],
      'automation webhook: trigger the series in its workspace',
      'automation-webhook',
      workspaceIds[0],
      async () => {
        const workflow = await findWorkflow();
      // Same answer for an unknown series and a wrong secret, so the URL is not an oracle.
      const secretOk = await storedSecretMatches(seriesId, secret);
      if (!workflow || !secretOk) {
        throw new ContractError(401, { success: false, error: 'Invalid webhook URL' });
      }

      const config = parseAutomationConfig(workflow.context);
      const triggerConfig = (config.trigger.config ?? {}) as {
        bodySchema?: Record<string, unknown>;
        headerSchema?: Record<string, unknown>;
      };
      const headerSchema = triggerConfig.headerSchema ?? {};
      const markedSecretHeaders = Object.keys(headerSchema).filter(
        (k) => headerSchema[k] === 'secret'
      );

      const body =
        input.body && typeof input.body === 'object' && !Array.isArray(input.body)
          ? (input.body as Record<string, unknown>)
          : {};
      const headers = collectHeaders(input.headers, markedSecretHeaders);

      try {
        assertMatchesSchema(body, triggerConfig.bodySchema ?? {});
        assertMatchesSchema(input.headers as Record<string, unknown>, lowercaseKeys(headerSchema));
      } catch (err) {
        throw new ContractError(400, {
          success: false,
          error: `Payload does not match the declared schema: ${err instanceof Error ? err.message : String(err)}`,
        });
      }

      const metadata = parseAutomationMetadata(workflow.metadata);
      const payload = { body, headers, receivedAt: new Date().toISOString() };
      const initialContext = {
        automation: {
          id: workflow.id,
          workspaceId: workflow.workspaceId,
          createdById: metadata.createdById,
        },
        trigger: { type: WEBHOOK_EVENT, ...payload, data: payload },
        steps: {},
        __meta: { error: null, chain: [] },
      };

      // Unauthenticated webhook — no HTTP session to derive the tenant from, so open
      // a tenant scope explicitly off the workflow's workspaceId. This stamps
      // workspaceId onto the execution rows (and the downstream job's step writes).
      const execution = await createAutomationExecutionForWebhook({
        workspaceId: workflow.workspaceId,
        workflowId: workflow.id,
        initialContext,
      });

      await automationQueue.enqueueRun(
        { executionId: execution.id },
        metadata.priority ? { priority: 1 } : {}
      );
      logger.info(`[webhook-trigger] automation=${workflow.id} execution=${execution.id} accepted`);

      reply.status(202);
      return { success: true as const, executionId: execution.id };
      },
    );
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[webhook-trigger] failed', {
      seriesId,
      error: err instanceof Error ? err.message : String(err),
    });
    throw new ContractError(500, { success: false, error: 'Webhook processing failed' });
  }
});

function lowercaseKeys(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) out[k.toLowerCase()] = v;
  return out;
}
