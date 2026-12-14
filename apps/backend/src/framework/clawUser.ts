import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { UserStatus } from '@xyne/shared';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { getEncryptionProvider } from '@/services/encryption';
import { clawUserTokenClaims } from '@/services/clawUserToken';
import { isEmailDomainAllowed } from '@/services/emailDomainPolicy';
import { logger } from '@/utils/logger';

/**
 * Claw calling as a user. Every Claw route (`/<area>/claw/...` in the API table) is also served at
 * `/internal/claw/user/<area>/...`, by the same controller, with this login instead of the route's
 * own. Claw sends each call as one transit ciphertext encrypted to its pinned key (the encryption
 * service's `claw` lane) of `{ jwt, iat, payload }`:
 * - a call with a body sends `{ "envelope": "<ciphertext>" }` as its JSON body;
 * - a call without one (GET, multipart uploads) sends `{ jwt, iat }` in the CLAW_USER_ENVELOPE_HEADER
 *   header; its query and file parts are sent as they are (no contract encrypts them).
 * `jwt` names the user Claw acts as, `iat` when Claw made the call (ms since the epoch). The
 * encryption service opens the envelope with Claw's pinned key: only Claw's private key makes one
 * that opens, so an envelope that opens is Claw's call. The
 * contract's encrypted fields come back sealed for the Claw lane, so the backend never holds them
 * as plaintext, and the route's encryption steps turn them into workspace-DEK ciphertext.
 */

/** Where a call without a body sends its envelope. */
export const CLAW_USER_ENVELOPE_HEADER = 'x-xyne-claw-envelope';

/** Where the Claw user routes are served. */
export const CLAW_USER_PREFIX = '/internal/claw/user';

/** How far ahead of this server's clock an envelope's `iat` may be (clock drift). */
const FUTURE_SKEW_MS = 5_000;

const CLAW_PATH = /^\/([^/]+)\/claw(\/.*)?$/;

/** A Claw route's address as Claw calls it as a user: `/messages/claw` → `/internal/claw/user/messages`; undefined for any other route. */
export function clawUserPath(path: string): string | undefined {
  const match = CLAW_PATH.exec(path);
  return match ? `${CLAW_USER_PREFIX}/${match[1]}${match[2] ?? ''}` : undefined;
}

/**
 * The app route's address of a Claw user call (`/internal/claw/user/messages?x` → `/api/messages/claw?x`):
 * the encryption service's rules name the Claw routes by it.
 */
export function clawAppAddress(originalUrl: string): string {
  return originalUrl.replace(/^\/internal\/claw\/user\/([^/?]+)/, '/api/$1/claw');
}

function refuse(res: Response, reason: string, req: Request): void {
  logger.warn('[claw-user] call refused', { reason, method: req.method, path: req.path });
  res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
}

/**
 * The login of a Claw user route: has the encryption service open the envelope, refuses one older
 * than CLAW_USER_REQUEST_MAX_AGE_SECONDS, and loads the token's user with
 * the session login's checks. The answer is
 * encrypted for the Claw lane (`req.proxyClient`), as the route's encryption steps do for the proxy.
 */
export function clawUserLogin(encryptFields: readonly string[]): RequestHandler {
  return async function clawUserLoginMiddleware(req: Request, res: Response, next: NextFunction) {
    try {
      const header = req.headers[CLAW_USER_ENVELOPE_HEADER];
      const fromHeader = typeof header === 'string' && header.length > 0 ? header : undefined;
      const sent = req.body as { envelope?: unknown } | undefined;
      const envelope = fromHeader ?? (typeof sent?.envelope === 'string' && sent.envelope ? sent.envelope : undefined);
      if (!envelope) return refuse(res, 'no envelope', req);

      let opened: Awaited<ReturnType<ReturnType<typeof getEncryptionProvider>['openClawUserEnvelope']>>;
      try {
        // With API client encryption off the route takes plaintext, as transformRequest leaves it.
        const fields = config.enc.apiClientEncryptionEnabled ? [...encryptFields] : [];
        opened = await getEncryptionProvider().openClawUserEnvelope({ envelope, encryptFields: fields });
      } catch (error) {
        logger.warn('[claw-user] envelope could not be opened', { error: error instanceof Error ? error.message : String(error) });
        return refuse(res, 'envelope not opened', req);
      }

      const now = Date.now();
      if (!Number.isFinite(opened.iat) || opened.iat > now + FUTURE_SKEW_MS || now - opened.iat > config.clawUser.requestMaxAgeSeconds * 1000) {
        return refuse(res, 'envelope expired', req);
      }
      // Claw's: the envelope opened with its pinned key; the token inside is checked here (signature, audience, issuer).
      const claims = clawUserTokenClaims(opened.jwt);
      if (!claims) return refuse(res, 'token claims invalid', req);

      // The session login's checks (middleware/auth.ts).
      const [user, orgMember] = await Promise.all([
        db.user.findUnique({
          where: { id: claims.sub },
          select: { id: true, role: true, email: true, name: true, displayName: true, status: true, leftAt: true, workspaceId: true, orgMemberId: true, providerUserId: true, authProvider: true },
        }),
        db.orgMember.findUnique({ where: { memberId: claims.memberId }, select: { role: true, leftAt: true } }),
      ]);
      if (!user || !orgMember || user.workspaceId !== claims.workspaceId || user.orgMemberId !== claims.memberId) {
        return refuse(res, 'user not found', req);
      }
      if (user.leftAt || user.status === UserStatus.INACTIVE || orgMember.leftAt) return refuse(res, 'user removed', req);
      if (!isEmailDomainAllowed(user.email)) return refuse(res, 'email domain not allowed', req);

      req.user = {
        id: user.id,
        googleId: user.providerUserId,
        email: user.email,
        name: user.name,
        displayName: user.displayName,
        workspaceId: claims.workspaceId,
        role: user.role,
        orgRole: orgMember.role,
        memberId: claims.memberId,
        authProvider: user.authProvider,
      };
      // The Claw key that opened the envelope: the call's later encryption steps (and its answer) name it.
      req.proxyClient = { role: 'claw', version: opened.version };
      if (!fromHeader) req.body = opened.body ?? {};
      next();
    } catch (error) {
      next(error);
    }
  };
}
