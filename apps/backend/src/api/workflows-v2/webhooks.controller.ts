import { api } from '@xyne/spec';
import type { RouteDefinition, RouteRequest, RouteResponse } from '@xyne/workflow-sdk';
import { ContractError, controller, stream, type StreamAnswer } from '@/framework/api';
import { asService, type TableName } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { db } from '@/database/client';
import { webhookLimiter } from '@/middleware/rateLimiters';
import { buildRouteRequest, packageRoute, routeFailure, sendRouteResponse } from '@/workflowsV2/router';
import type { XyneCtx } from '@/workflowsV2/types';
import { invalidRequest } from './settings.controller';

// ─── Workflow webhooks (/workflows-v2/webhooks/:workflowId). No login ─────────────────────────────
// A workflow's webhook trigger (was workflowsV2/router.ts's public mount, `workflowsPublicRouter`
// behind webhookLimiter). No session: the trigger's own verify authenticates the sender, over the
// body exactly as sent (the POST keeps the raw bytes; the package refuses a parsed body). The
// answer is the trigger's own, written as the mount wrote it (sendRouteResponse): any status, its
// headers, and a JSON, text or empty body; a failure before the trigger replies is `{ error }`.

const contracts = api.workflowsV2.webhooks;

const KEYS = {
  handshake: 'GET /webhooks/:workflowId',
  receive: 'POST /webhooks/:workflowId',
} as const;
type Key = (typeof KEYS)[keyof typeof KEYS];
const routes: Record<Key, RouteDefinition<XyneCtx>> = {
  [KEYS.handshake]: packageRoute(KEYS.handshake),
  [KEYS.receive]: packageRoute(KEYS.receive),
};

// Re-check on an SDK bump: both are provider routes (no session), and only the delivery reads the raw body.
if (routes[KEYS.handshake].access !== 'provider' || routes[KEYS.receive].access !== 'provider' || routes[KEYS.receive].rawBody !== true || routes[KEYS.handshake].rawBody === true) {
  throw new Error('[workflows] @xyne/workflow-sdk changed its webhook routes (access or rawBody); re-check their typed routes');
}

/** What the mount allowed per caller (5000 per 5 minutes), and its own 429 answer. */
const common = { rateLimit: webhookLimiter, invalidRequest };

/**
 * The package route's answer, as nobody (no ctx), written as it is. What it throws before the
 * answer is a ContractError (routeFailure: its own status below 500, else a logged 500 `Internal error`).
 */
async function answer(key: Key, parts: { params: Record<string, string>; query: Record<string, unknown>; body: unknown; headers: Readonly<Record<string, string | string[] | undefined>> }): Promise<StreamAnswer> {
  const route = routes[key];
  let response: RouteResponse;
  try {
    const request = buildRouteRequest(
      { params: parts.params, query: parts.query as RouteRequest['query'], body: parts.body, headers: { ...parts.headers }, files: undefined },
      route.rawBody === true,
    );
    response = await route.handler(request, null);
  } catch (error) {
    const failure = routeFailure(error, key);
    throw new ContractError(failure.status, failure.body);
  }
  return stream((res) => sendRouteResponse(res, response, route.path, 'download'));
}

/** The tables a workflow webhook's trigger reads and writes (the workflow and its runs). */
const WORKFLOW_WEBHOOK_TABLES: TableName[] = ['Workflow', 'WorkflowExecution', 'WorkflowExecutionState', 'WorkflowMapping'];

/**
 * Runs `run` in the workspace of the workflow the URL names. No such workflow: the SDK's own
 * answer for it (its handleWebhook's 404 `Webhook not found`), so the call never runs unscoped.
 */
async function inWorkflowWorkspace(workflowId: string, run: () => Promise<StreamAnswer>): Promise<StreamAnswer> {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'workflow', { id: workflowId }).catch(() => null);
  if (!workspaceId) throw new ContractError(404, { error: 'Webhook not found' });
  return await asService(WORKFLOW_WEBHOOK_TABLES, 'workflow webhook: in the workspace of the workflow named in the URL', 'workflow-webhook', workspaceId, async () => await run());
}

/** GET /workflows-v2/webhooks/:workflowId: a provider's handshake, answered by the trigger. */
export const workflowsWebhookHandshake = controller(contracts.handshake, common, async ({ params, query, body, headers }) =>
  inWorkflowWorkspace(params.workflowId, async () => await answer(KEYS.handshake, { params, query, body, headers })),
);

/**
 * POST /workflows-v2/webhooks/:workflowId: a provider's delivery. The body as the exact bytes sent
 * (any content type, 10mb as before) is what the trigger verifies its signature over.
 */
export const workflowsWebhookReceive = controller(contracts.receive, { ...common, rawBody: { limit: '10mb' } }, async ({ params, query, rawBody, headers }) =>
  inWorkflowWorkspace(params.workflowId, async () => await answer(KEYS.receive, { params, query, body: rawBody, headers })),
);
