import type { NextFunction, Request, Response } from 'express';
import { runWithJobScope } from '@/services/scopeContext';
import { SCOPE_TOKEN_HEADER } from '@/services/encryption/scopeToken';

/**
 * An internal call's token (x-scope-token: a scope token, or the user's access token of the request that made the
 * call), for the rest of the request: everything the handler does runs inside
 * `runWithJobScope`, so its own calls to other services pass the same token on, however many hops follow. The token is
 * never checked here (the service it ends at does) and never logged. Mount after the caller is authenticated.
 */
export function adoptScopeToken(req: Request, _res: Response, next: NextFunction): void {
  const token = req.headers[SCOPE_TOKEN_HEADER];
  if (typeof token !== 'string' || !token) {
    next();
    return;
  }
  runWithJobScope({ token, queue: `http:${req.method} ${req.baseUrl}${req.path}` }, () => next());
}
