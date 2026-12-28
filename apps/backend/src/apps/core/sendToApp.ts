import { db } from '@/database/client';
import { prepareAppWebhookDispatch } from '@/apps/core/appUrlResolver';
import { signWebhookPayload } from '@/apps/core/eventSubscriptionUtils';
import { externalBody, isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import { decrypt } from '@/services/encryptionService';
import { safeWebhookFetch } from '@/utils/ssrfGuard';

export interface AppRequest {
  /** The app being called: its signing secret signs the request. */
  appId: string;
  webhookUrl: string;
  /** Sent as `X-Xyne-Event` on a direct request. */
  event: string;
  payload: unknown;
  workspaceId?: string;
  timeoutMs: number;
  /** For logs and metrics only. */
  operation: string;
  /** Send an http URL, which the egress gateway never calls, directly instead of failing. */
  httpDirect?: boolean;
}

/**
 * Sends one signed request (`X-Xyne-Signature`) to an app's webhook, so that no sender can leave the
 * signature out. External apps go through the egress gateway when it is on, where the encryption
 * service signs; otherwise the request is signed here, over the exact bytes sent.
 */
export async function sendToApp(request: AppRequest): Promise<{ status: number; errorBody: string }> {
  const app = await db.apps.findUnique({ where: { id: request.appId }, select: { signingSecret: true } });
  if (!app?.signingSecret) throw new Error('App has no signing secret');
  const signingSecret = decrypt(app.signingSecret);

  const { url, headers, isInternal } = await prepareAppWebhookDispatch(request.webhookUrl, {
    'Content-Type': 'application/json',
    'X-Xyne-Event': request.event,
  });

  const direct = isInternal || !isEgressGatewayOn() || (request.httpDirect === true && new URL(url).protocol !== 'https:');
  if (!direct) {
    const delivered = await sendExternal({
      target: { type: 'webhook', url, signingSecret },
      direct: { url, headers },
      body: request.payload,
      workspaceId: request.workspaceId,
      timeoutMs: request.timeoutMs,
      operation: request.operation,
    });
    // The app's answer comes back encrypted for the backend's lane: only its status is read.
    return { status: delivered.status, errorBody: '' };
  }

  const body = externalBody(request.payload);
  const init: RequestInit = {
    method: 'POST',
    headers: { ...headers, 'X-Xyne-Signature': signWebhookPayload(body, signingSecret), 'X-Source': 'XyneSpaces' },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(request.timeoutMs),
  };
  // Internal = trusted-config pod URL (plain client); external = user-supplied, so validate + pin the connection.
  const response = isInternal ? await fetch(url, init) : await safeWebhookFetch(url, init);
  return { status: response.status, errorBody: response.ok ? '' : await response.text().catch(() => 'unknown error') };
}
