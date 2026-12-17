import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { encS2sKey } from '@/api/internal/encS2sKey';
import { decideOutboundAccess } from '@/services/encryption/outboundAccessRules';
import { logger } from '@/utils/logger';

/**
 * POST /internal/outbound/verify: the encryption service's access check before it prepares a
 * request with an outbound credential. The backend's rule for `accessRule` (outboundAccessRules)
 * decides, from the backend's own data, whether `resource` may use the credential tied to
 * `accessRef`. Both come from the credential's row in the encryption service, never from a caller.
 * An unknown rule, a refusal or any error is `{ allowed: false }`.
 * Only the encryption service reaches this route (ENC_S2S_KEY, and the Istio policy for its identity).
 */
export const internalOutboundVerify = controller(
  api.internal.outboundVerify,
  { checks: { encS2sKey } },
  async ({ body }, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { allowed, reason } = await decideOutboundAccess(body);
    if (!allowed) {
      // Worth a look; never the request's contents.
      logger.warn('[OUTBOUND] Credential request not allowed', {
        credentialId: body.credentialId,
        accessRule: body.accessRule,
        caller: body.caller,
        purpose: body.purpose,
        resourceType: body.resource.type,
        reason,
      });
    }
    return { allowed };
  },
);
