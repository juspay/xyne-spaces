import type { Request } from 'express';
import { api, internalApi } from '@xyne/spec';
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
export const internalTransitProxyVerifyToken = controller(api.internal.transitProxy.verifyToken, { parent: { kind: 'workspace' } }, async ({ app, user }, reply) => {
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
  reply.header('Cache-Control', 'no-store');
  return relayClientManifest(tag, proxyClient);
});

/** `claw;<version>`: the Claw key the manifest is encrypted to. */
function clawManifestCaller(value: string | string[] | undefined): Request['proxyClient'] {
  const raw = Array.isArray(value) ? value[0] : value;
  const match = raw?.trim().match(/^claw;([1-9]\d{0,8})$/);
  return match ? { role: 'claw', version: Number(match[1]) } : undefined;
}

/**
 * GET /internal/claw/user/client-manifest: Claw's `claw` manifest, encrypted by the encryption
 * service to the Claw key `x-xyne-transit-proxy: claw;<version>` names. Claw's tool fetches it and
 * its data plane opens it (it encrypts a user call's fields by these rules); the backend relays
 * ciphertext it cannot read or change.
 */
export const clawClientManifest = controller(internalApi.claw.clientManifest, async ({ headers }, reply) => {
  const proxyClient = clawManifestCaller(headers[TRANSIT_PROXY_HEADER]);
  if (!proxyClient) {
    throw new ContractError(400, { error: 'Bad request', message: `${TRANSIT_PROXY_HEADER} (claw;<version>) is required` });
  }
  reply.header('Cache-Control', 'no-store');
  return relayClientManifest('claw', proxyClient);
});

/** The encryption service's manifest for `tag`, encrypted to the pinned client `proxyClient`. */
async function relayClientManifest(tag: string, proxyClient: NonNullable<Request['proxyClient']>): Promise<{ clientManifest: string }> {
  if (!config.enc.enableDbEncryption) {
    throw new ContractError(503, { error: 'Encryption is not enabled' });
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
  return { clientManifest: result.clientManifest };
}
