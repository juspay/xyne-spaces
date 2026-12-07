/**
 * Transit encryption for SDK clients, on the SDK API itself:
 *
 *   GET  /transit/config        whether client encryption is on (and its config)
 *   GET  /transit/server-keys   the encryption service's public keys, after a rotation
 *   POST /transit/register      the client's public key, kept for its session
 *   GET  /encryption-manifest   the client encryption manifest, encrypted for that key
 *
 * The same routes as the dashboard's `/api/transit/*` and `/api/encryption-manifest`, run
 * through their own typed controllers (callTyped), so the two cannot drift. Here they sit
 * behind `authenticateSdk`, which also takes the session as a Bearer header: a browser SDK
 * client, which cannot send the session cookie, registers its key the way it calls the API.
 */

import { Router, type Request, type Response } from 'express';
import { api, type AnyRouteContract } from '@xyne/spec';
import { callTyped, ContractError } from '@/framework/api';
import { transitRegisterLimiter } from '@/api/transit/transit.controller';
import { SdkApiError } from './errors';
import { handle } from './handler';

export function createTransitRouter(): Router {
  const router = Router();
  router.get('/transit/config', handle(serve(api.transit.config)));
  router.get('/transit/server-keys', handle(serve(api.transit.serverKeys)));
  // The dashboard route's limiter: one count per session, whichever path registers.
  router.post('/transit/register', transitRegisterLimiter, handle(serve(api.transit.register)));
  router.get('/encryption-manifest', handle(serve(api.encryptionManifest.get)));
  return router;
}

/** Answer with the typed route's own answer; its refusals in the SDK error envelope. */
function serve(contract: AnyRouteContract) {
  return async (req: Request, res: Response): Promise<void> => {
    let answer;
    try {
      answer = await callTyped(contract, req, { params: req.params, query: req.query, body: req.body });
    } catch (error) {
      if (error instanceof ContractError) throw refusal(error.status, error.body);
      throw error;
    }
    // Only the header these routes set (the manifest's `Cache-Control: no-store`): never a
    // header the answer could carry from the request, such as its Content-Type.
    const cacheControl = answer.headers?.['Cache-Control'];
    if (cacheControl) res.set('Cache-Control', cacheControl);
    res.status(answer.status).json(answer.body);
  };
}

/**
 * A transit route's refusal in the SDK envelope. Its `code` (e.g. `TRANSIT_KEY_REQUIRED`) is kept
 * as the `reason`, which the SDK reads to register its key again.
 */
function refusal(status: number, body: unknown): SdkApiError {
  const payload = body as { error?: unknown; message?: unknown; code?: unknown } | undefined;
  const message =
    (typeof payload?.message === 'string' && payload.message) ||
    (typeof payload?.error === 'string' && payload.error) ||
    'Request failed.';
  const reason = typeof payload?.code === 'string' ? payload.code : undefined;
  const opts = reason ? { reason } : {};
  switch (status) {
    case 400:
      return new SdkApiError('validation_failed', message, opts);
    case 401:
      return new SdkApiError('unauthenticated', message, opts);
    case 404:
      return new SdkApiError('not_found', message, opts);
    case 429:
      return new SdkApiError('rate_limited', message, opts);
    default:
      // 502: the encryption service is unreachable. Logged against the request id.
      return new SdkApiError('internal', 'The encryption service is unavailable.', { ...opts, cause: body });
  }
}
