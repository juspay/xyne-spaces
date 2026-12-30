import type { NextFunction, Request, Response } from 'express';
import { runWithJobScope } from '@/services/scopeContext';
import { SCOPE_TOKEN_HEADER, verifyScopeToken } from '@/services/encryption/scopeToken';
import { scopeCompat } from '@/utils/scopeCompat';

/**
 * An internal call's scope token (x-scope-token), for the rest of the request: everything the handler does runs
 * inside `runWithJobScope`, so its own calls to other services pass the same token on, however many hops follow. The
 * token is checked first (verifyScopeToken): this process signs jobs' tokens from the workspace it names, so one that
 * does not check out is never adopted (SCOPE-COMPAT: the request goes on without it). It is never logged. Mount after
 * the caller is authenticated.
 */
export function adoptScopeToken(req: Request, res: Response, next: NextFunction): void {
  const token = req.headers[SCOPE_TOKEN_HEADER];
  if (typeof token !== 'string' || !token) {
    next();
    return;
  }
  if (!verifyScopeToken(token)) {
    // SCOPE-COMPAT: the request goes on with no token.
    try {
      scopeCompat('forwarded-token-rejected', `${req.method} ${req.baseUrl}${req.path}`, () => new Error('Invalid scope token'));
    } catch {
      res.status(401).json({ error: 'Invalid scope token' });
      return;
    }
    next();
    return;
  }
  runWithJobScope({ token, queue: `http:${req.method} ${req.baseUrl}${req.path}` }, () => next());
}
