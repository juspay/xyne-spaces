import { api } from '@xyne/spec';
import type { RouteDefinition } from '@xyne/workflow-sdk';
import { controller } from '@/framework/api';
import { answerWorkflowWebhookInWorkflowWorkspace } from '@/bypassAcl/apiRouteServices';
import { webhookLimiter } from '@/middleware/rateLimiters';
import { packageRoute } from '@/workflowsV2/router';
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

/** GET /workflows-v2/webhooks/:workflowId: a provider's handshake, answered by the trigger. */
export const workflowsWebhookHandshake = controller(contracts.handshake, common, async ({ params, query, body, headers }) =>
  answerWorkflowWebhookInWorkflowWorkspace(params.workflowId, KEYS.handshake, { params, query, body, headers }),
);

/**
 * POST /workflows-v2/webhooks/:workflowId: a provider's delivery. The body as the exact bytes sent
 * (any content type, 10mb as before) is what the trigger verifies its signature over.
 */
export const workflowsWebhookReceive = controller(contracts.receive, { ...common, rawBody: { limit: '10mb' } }, async ({ params, query, rawBody, headers }) =>
  answerWorkflowWebhookInWorkflowWorkspace(params.workflowId, KEYS.receive, { params, query, body: rawBody, headers }),
);
