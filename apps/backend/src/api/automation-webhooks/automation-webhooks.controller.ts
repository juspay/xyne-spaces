import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { findWorkspacesWhere } from '@/bypassAcl/tenantUtils';
import { findActiveWebhookWorkflowBySeries, triggerAutomationWebhookInWorkspace } from '@/bypassAcl/apiRouteServices';
import { webhookLimiter } from '@/middleware/rateLimiters';
import { logger } from '@/utils/logger';

/**
 * Automation webhook triggers (automations/routes/webhook-trigger.handler.ts before). No login:
 * the URL's secret is checked against the series' stored one.
 */

/** POST /automation-webhooks/:seriesId/:secret: starts a run of the series' active webhook automation (202). */
export const automationWebhookTrigger = controller(api.automationWebhooks.trigger, { rateLimit: webhookLimiter }, async (input, reply) => {
  const { seriesId, secret } = input.params;
  try {
    // The URL carries only the series id, which is not tied to a tenant: find the workspace that owns
    // it one workspace at a time, then do the work as the service in that workspace.
    const findWorkflow = async () => await findActiveWebhookWorkflowBySeries(seriesId);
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
    const { executionId } = await triggerAutomationWebhookInWorkspace({
      workspaceId: workspaceIds[0],
      seriesId,
      secret,
      body: input.body,
      headers: input.headers,
    });
    reply.status(202);
    return { success: true as const, executionId };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[webhook-trigger] failed', {
      seriesId,
      error: err instanceof Error ? err.message : String(err),
    });
    throw new ContractError(500, { success: false, error: 'Webhook processing failed' });
  }
});
