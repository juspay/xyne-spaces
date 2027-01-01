// /api/sdk: a Spaces session: from the session cookie, as the dashboard sends it, or as
// `Authorization: Bearer <session JWT>`, which only the SDK API accepts (a browser SDK client cannot
// send a cookie header).
//
// An app guest's Spaces token is refused for now: a guest has no session to register a transit key
// for, so it can neither read nor write encrypted fields, and the SDK API is closed to it until it
// can. To accept guest tokens again, set GUEST_TOKENS_ACCEPTED to true.
import type { NextFunction, Request, Response } from 'express';
import { SdkApiError } from '@/api/sdk/errors';
import { GuestTokenError, resolveGuestToken } from '@/auth/core/tokens/guest';
import { authMiddleware } from '@/auth/core/logins/session';
import { bearerToken, isGuestToken } from '@/auth/core/readToken';

const GUEST_TOKENS_ACCEPTED = false;

export async function authenticateSdk(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = bearerToken(req);
  if (!token || !isGuestToken(token)) {
    return authMiddleware.authenticateWithBearer(req, res, next);
  }

  if (!GUEST_TOKENS_ACCEPTED) {
    // Refused before the token is verified or looked up: no guest request reaches an SDK route.
    return next(
      new SdkApiError('forbidden', 'App guest tokens are not accepted on the SDK API. Sign in as a Spaces user.', {
        reason: 'guest_token_not_accepted',
      }),
    );
  }

  try {
    req.user = await resolveGuestToken(token);
    next();
  } catch (err) {
    next(
      err instanceof GuestTokenError
        ? new SdkApiError('unauthenticated', err.message, { reason: err.reason, cause: err })
        : err,
    );
  }
}
