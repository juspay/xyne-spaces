import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { encS2sKey } from '@/api/internal/encS2sKey';
import { outboundPendingRequests } from '@/services/encryption/outboundPendingRequests';
import { logger } from '@/utils/logger';

/**
 * POST /internal/outbound/verify: the encryption service's access check before it prepares a
 * request with an outbound credential. Allowed only when the request is the one this system
 * registered under `requestId` (sendWithCredential), which is spent here. Only the encryption
 * service reaches this route (ENC_S2S_KEY, and the Istio policy for its identity).
 */
export const internalOutboundVerify = controller(
  api.internal.outboundVerify,
  { checks: { encS2sKey } },
  async ({ body }, reply) => {
    reply.header('Cache-Control', 'no-store');
    const allowed = await outboundPendingRequests.spend(body);
    if (!allowed) {
      // An unknown, spent, expired or changed request: worth a look, never its contents.
      logger.warn('[OUTBOUND] Credential request not confirmed', { credentialId: body.credentialId, caller: body.caller, purpose: body.purpose });
    }
    return { allowed };
  },
);
