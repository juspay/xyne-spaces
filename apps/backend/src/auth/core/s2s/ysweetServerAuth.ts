import { Request, Response, NextFunction } from 'express';
import { SERVICE_ASSERTION_HEADER, verifyServiceAssertion } from '@/auth/core/s2s/serviceAssertion';

/** Authenticates y-sweet's own calls (e.g. /internal/ysweet/validate), which have no user session, by its signed service assertion. */
export const requireYSweetServerToken = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const path = (req.originalUrl || req.url).split('?')[0] ?? '';
  // y-sweet asks every 10 s per open canvas, so no Redis claim here.
  const result = await verifyServiceAssertion(req.headers[SERVICE_ASSERTION_HEADER], req.method, path, ['xyne-ysweet'], {
    singleUse: false,
  });
  if (!result.ok) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
};
