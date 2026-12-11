// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
/*
// /api/sdk: an app guest's Spaces token, or else a Spaces session: from the session cookie, as
// the dashboard sends it, or as `Authorization: Bearer <session JWT>`, which only the SDK API
// accepts (a browser SDK client cannot send a cookie header).
import type { NextFunction, Request, Response } from 'express';
import { SdkApiError } from '@/api/sdk/errors';
import { GuestTokenError, isGuestToken, resolveGuestToken } from '@/apps/core/guestToken';
import { authMiddleware } from './auth';
import { bearerToken } from './bearerToken';

export async function authenticateSdk(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = bearerToken(req);
  if (!token || !isGuestToken(token)) {
    return authMiddleware.authenticateWithBearer(req, res, next);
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
*/
