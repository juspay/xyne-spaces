import { trackHttpHandler } from '@/utils/httpWork';
/**
 * The Xyne Spaces public SDK API.
 *
 * A thin authenticated surface over machinery that already exists. It owns
 * exactly five concerns:
 *
 *   v1/          the operation map, argument parsers and version router every version builds on
 *   v3/          the live surface: v1's operations plus the Claw product API (claw/), for
 *                clients that speak transit encryption; v1 and v2 are retired (retired.ts)
 *   query.ts     run one catalog query
 *   mutation.ts  run one catalog mutator
 *   direct.ts    call the product controllers behind the catalog gaps
 *   handler.ts   request id and one error envelope
 *
 * Authentication is handled by `authMiddleware.authenticate` (same as dashboard),
 * passed in where this router is mounted — see `app.ts`.
 *
 * Everything else — ACL, Vespa indexing, side effects, sequence allocation — is
 * reached through code the app itself uses, never reimplemented here.
 */

import { Router, type Request, type Response } from 'express';
import { callLog, errorHandler, notFound, requestId } from './handler';
import { readsAvailable } from './query';
import { createSdkV3Router } from './v3';

/**
 * Unauthenticated service endpoints, mounted before the authenticated router
 * so a probe can tell "the API is misconfigured" from "your session is bad".
 *
 * `requestId` and `callLog` live here rather than in both routers: each is
 * `router.use()` with no path, so it runs for every request to `/api/sdk/*`
 * regardless of which of the two routers ultimately serves it — mounting order
 * in `app.ts` guarantees this one sees the request first. That is also why a
 * request the auth middleware rejects still gets its call log line.
 */
export function createSdkPublicRouter(): Router {
  const router = Router();

  router.use(requestId);
  router.use(callLog);

  router.get('/version', trackHttpHandler((_req: Request, res: Response) => {
    res.json({ version: 'v3', versions: ['v3'], service: 'xyne-spaces-api' });
  }));

  router.get('/health', trackHttpHandler((_req: Request, res: Response) => {
    const reads = readsAvailable();
    res.status(reads ? 200 : 503).json({
      status: reads ? 'ok' : 'degraded',
      reads: reads
        ? { available: true }
        : {
            available: false,
            reason:
              'No read replica configured (DATABASE_READ_REPLICA_POOL_URL) and this is a production deployment, ' +
              'which does not fall back to the primary pool.',
          },
    });
  }));

  return router;
}

/**
 * The authenticated part of the API. `app.ts` mounts this behind
 * `authMiddleware.authenticate`, passed explicitly rather than applied inside — see that file.
 */
export function createSdkRouter(): Router {
  const router = Router();

  router.use('/v3', createSdkV3Router());

  router.use(notFound);
  router.use(errorHandler);

  return router;
}
