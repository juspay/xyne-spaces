import { api } from '@xyne/shared';
import { config } from '@/config/env';
import { TRANSIT_PROXY_HEADER, parseTransitProxyHeader } from '@/apps/middelware/authenticator';
import { ContractError, controller } from '@/framework/api';
import { getEncryptionProvider } from '@/services/encryption';
import { logger } from '@/utils/logger';

// ─── The Xyne transit proxy's routes (/internal/transit-proxy/...). Infra allows only the ──────
// ─── proxies' service accounts to reach them (Istio AuthorizationPolicy); never routed from the edge.

/**
 * POST /internal/transit-proxy/verify-token: the proxy's pre-check, before it encrypts anything.
 * The bot's own `Authorization: Bearer <app JWT>` is forwarded unchanged and verified by the
 * same authenticateApp every app route uses (the `app` login). 200 with who the token is for, or 401.
 */
export const internalTransitProxyVerifyToken = controller(api.internal.transitProxy.verifyToken, async ({ app, user }, reply) => {
  reply.header('Cache-Control', 'no-store');
  return {
    appId: app?.appId,
    installedAppId: app?.installedAppId,
    userId: user?.id,
    workspaceId: user?.workspaceId,
  };
});

/**
 * GET /internal/transit-proxy/client-manifest?tag=: the manifest for a proxy, encrypted by the
 * encryption service to the proxy key named by `x-xyne-transit-proxy`. The backend relays
 * ciphertext it cannot read or change.
 */
export const internalTransitProxyClientManifest = controller(api.internal.transitProxy.clientManifest, async ({ query, headers }, reply) => {
  const proxyClient = parseTransitProxyHeader(headers[TRANSIT_PROXY_HEADER]);
  const tag = typeof query.tag === 'string' ? query.tag : '';
  if (!proxyClient || !tag) {
    throw new ContractError(400, { error: 'Bad request', message: `${TRANSIT_PROXY_HEADER} and tag are required` });
  }
  if (!config.enc.apiClientEncryptionEnabled) {
    throw new ContractError(503, { error: 'API client encryption is not enabled' });
  }
  let result: Awaited<ReturnType<ReturnType<typeof getEncryptionProvider>['getTransitClientManifest']>>;
  try {
    result = await getEncryptionProvider().getTransitClientManifest({ tag, proxyClient });
  } catch (err) {
    logger.error('[transit-proxy] failed to fetch client manifest', {
      tag,
      error: err instanceof Error ? err.message : String(err),
    });
    throw new ContractError(502, { error: 'Encryption service unavailable' });
  }
  if (!result) {
    throw new ContractError(404, { error: 'Not found', message: 'No client encryption manifest for this tag' });
  }
  reply.header('Cache-Control', 'no-store');
  return { clientManifest: result.clientManifest };
});
