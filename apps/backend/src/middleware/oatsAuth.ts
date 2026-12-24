import type { NextFunction, Request, Response } from 'express';
import type { IncomingMessage } from 'http';
import type { Socket } from 'net';
import type { AuthenticatedUser } from '@/types/express';
import { isOatsAppEnabled } from '@/services/speechFlags';
import { jwtService } from '@/services/jwtService';
import { authMiddleware } from './auth';
import { bearerToken, isSessionJwt } from './bearerToken';
import { markAnswerTransformed } from './decryptionMiddleware';

const SIGN_OUT_PATH = '/api/auth/app/revoke';

/**
 * The login of the Xyne Oats app: a session JWT as a Bearer, from its own sign-in (api/oats). A cookie
 * is never enough, so no web page can act here with its visitor's session.
 *
 * The app has no transit key: its answers hold nothing stored encrypted, and go out over TLS as
 * they are.
 */
export async function authenticateOatsApp(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = bearerToken(req);
  if (!token || !isSessionJwt(token)) {
    res.status(401).json({ error: { message: 'Sign in again', code: 'TOKEN_MISSING' } });
    return;
  }
  await authMiddleware.authenticateWithBearer(req, res, (error?: unknown) => {
    if (error) return next(error);
    markAnswerTransformed(req);
    next();
  });
}

/**
 * Before the body is read: a recording is large, so a request without a token of ours is refused
 * unread. Whether its session still stands is `authenticateOatsApp`'s to say.
 */
export function requireOatsAppToken(req: Request, res: Response, next: NextFunction): void {
  const token = bearerToken(req);
  try {
    if (token && isSessionJwt(token) && jwtService.verifyToken(token)) return next();
  } catch {
    // Expired or not ours.
  }
  res.status(401).json({ error: { message: 'Sign in again', code: 'TOKEN_MISSING' } });
}

/**
 * Lets on only who has the app's flag (`oats_app_enabled`). The app keeps its sign-in on this 403 and
 * tries again later, so turning the flag back on is enough. Signing out always works.
 */
export async function requireOatsAppEnabled(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.path.endsWith(SIGN_OUT_PATH) || (await isOatsAppEnabled(req.user!))) return next();
  res.status(403).json({ error: { message: 'Xyne Oats is not turned on for you', code: 'OATS_NOT_ENABLED' } });
}

/** The same login for a WebSocket upgrade, which Express never sees. Null when refused. */
export function authenticateOatsAppUpgrade(req: IncomingMessage): Promise<AuthenticatedUser | null> {
  const path = (req.url ?? '/').split('?')[0];
  // Only what the session login reads of a request and a response.
  const request = {
    headers: req.headers,
    cookies: {},
    ip: (req.socket as Socket).remoteAddress ?? 'unknown',
    hostname: (req.headers.host ?? 'unknown').split(':')[0],
    get: (name: string) => req.headers[name.toLowerCase()],
    method: 'GET',
    path,
    originalUrl: path,
    body: {},
  } as unknown as Request;
  return new Promise((resolve) => {
    const response = {
      status: () => ({ json: () => resolve(null) }),
      cookie: () => undefined,
      clearCookie: () => undefined,
      setHeader: () => undefined,
    } as unknown as Response;
    authenticateOatsApp(request, response, (error?: unknown) => resolve(error ? null : (request.user ?? null))).catch(() => resolve(null));
  });
}
