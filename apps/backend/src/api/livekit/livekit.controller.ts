import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { livekitWebhookController } from '@/controllers/livekitWebhookController';

/**
 * POST /livekit/webhook (routes/livekitWebhook.ts before): LiveKit's signed webhooks. No login:
 * the LiveKit token in Authorization signs the body exactly as sent, as
 * `express.raw({ type: 'application/webhook+json' })` read it (default 100kb limit).
 */
export const livekitWebhook = controller(api.livekit.webhook, { rawBody: { limit: '100kb' } }, async (input) => {
  const contentType = input.headers['content-type'];
  const mediaType = (contentType ?? '').split(';')[0].trim().toLowerCase();
  // What the raw parser left: the bytes of an `application/webhook+json` request, else nothing.
  const body = mediaType === 'application/webhook+json' ? input.rawBody : undefined;
  const answer = await livekitWebhookController.processWebhook(body, contentType, input.headers.authorization);
  if ('error' in answer.body) throw new ContractError(answer.status, answer.body);
  return answer.body;
});
