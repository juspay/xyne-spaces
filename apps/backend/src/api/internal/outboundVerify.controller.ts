import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { encS2sKey } from '@/api/internal/encS2sKey';
import { outboundPendingRequests } from '@/services/encryption/outboundPendingRequests';
import { verifyOutboundResource } from '@/services/encryption/outboundResourceVerifiers';
import { logger } from '@/utils/logger';

/**
 * POST /internal/outbound/verify: the encryption service's access check before it prepares a
 * request with an outbound credential. Allowed only when:
 * 1. the request is the one this system registered under `requestId` (sendWithCredential),
 *    which is spent here, so it is confirmed once; and
 * 2. the check for `resource.type` (outboundResourceVerifiers) allows that resource, from the
 *    backend's own data. A type with no check is refused.
 * Only the encryption service reaches this route (ENC_S2S_KEY, and the Istio policy for its identity).
 */
export const internalOutboundVerify = controller(
  api.internal.outboundVerify,
  { checks: { encS2sKey } },
  async ({ body }, reply) => {
    reply.header('Cache-Control', 'no-store');
    const registered = await outboundPendingRequests.spend(body);
    const allowed = registered && (await verifyOutboundResource(body));
    if (!allowed) {
      // An unknown, spent, expired or changed request, or a resource that may not use the
      // credential: worth a look, never its contents.
      logger.warn('[OUTBOUND] Credential request not confirmed', {
        credentialId: body.credentialId,
        caller: body.caller,
        purpose: body.purpose,
        resourceType: body.resource.type,
        reason: registered ? 'resource' : 'request',
      });
    }
    return { allowed };
  },
);
