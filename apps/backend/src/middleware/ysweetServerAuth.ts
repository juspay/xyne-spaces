import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { config } from '@/config/env';
import { SERVICE_ASSERTION_HEADER, verifyServiceAssertion } from '@/claw/serviceAuth';

/** TODO: remove with Y_SWEET_SERVER_TOKEN once every y-sweet signs its calls. */
function hasServerToken(req: Request): boolean {
  const expected = Buffer.from(config.ysweet.serverToken, 'utf8');
  const header = req.headers.authorization;
  const provided = Buffer.from(header?.startsWith('Bearer ') ? header.slice(7) : '', 'utf8');
  return expected.length > 0 && expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

/**
 * Authenticates y-sweet's own calls (e.g. /internal/ysweet/validate), which have no user session:
 * y-sweet's signed service assertion, or the old shared token.
 */
export const requireYSweetServerToken = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const assertion = req.headers[SERVICE_ASSERTION_HEADER];
  if (assertion) {
    // y-sweet asks every 10 s per open canvas, so no Redis claim here.
    const path = (req.originalUrl || req.url).split('?')[0] ?? '';
    const result = await verifyServiceAssertion(assertion, req.method, path, ['xyne-ysweet'], { singleUse: false });
    if (result.ok) {
      next();
      return;
    }
  }
  if (hasServerToken(req)) {
    next();
    return;
  }
  res.status(401).json({ error: 'Unauthorized' });
};
