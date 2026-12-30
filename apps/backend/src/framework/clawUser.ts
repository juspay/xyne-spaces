import { createHash } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { UserStatus } from '@xyne/shared';
import { loadTokenUserAndOrgMemberData } from '@/bypassAcl/requestAuthServices';
import { config } from '@/config/env';
import { openedClawDoor } from '@/middleware/encryptedRoute';
import { authSessionService } from '@/services/authSessionService';
import { clawUserTokenClaims } from '@/services/clawUserToken';
import { isEmailDomainAllowed } from '@/services/emailDomainPolicy';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';

/**
 * Claw calling as a user. Every Claw route (`/<area>/claw/...` in the API table) is also served at
 * `/internal/claw/user/<area>/...`, by the same controller, with this login instead of the route's
 * own. Claw calls like the dashboard: its JSON body is as sent, with the fields its `claw` manifest
 * rule encrypts as transit ciphertext to its pinned key (the encryption service's `claw` lane).
 * Every call (any method) carries a door in the CLAW_USER_DOOR_HEADER header: transit ciphertext to
 * the same key of `{ jwt, iat, digest }`. `jwt` names the user Claw acts as, `iat` when Claw made
 * the call (ms since the epoch), `digest` the base64url sha256 of `METHOD path\nbody` as sent.
 * The call's one transform-request opens the door and turns the fields into workspace-DEK
 * ciphertext (clawDoorTransform): only Claw's private key makes a door that opens, so one that
 * opens is Claw's call. Its query is sent as it is. A body must be JSON: only its bytes are kept for
 * the digest, so any other body (urlencoded, multipart) is refused.
 */

/** Where every Claw user call sends its door. */
export const CLAW_USER_DOOR_HEADER = 'x-xyne-claw-envelope';

/** Where the Claw user routes are served. */
export const CLAW_USER_PREFIX = '/internal/claw/user';

/** How far ahead of this server's clock an envelope's `iat` may be (clock drift). */
const FUTURE_SKEW_MS = 5_000;

/** How much longer than a door can pass the age check its use is remembered. */
const DOOR_USE_MARGIN_SECONDS = 10;

const CLAW_PATH = /^\/([^/]+)\/claw(\/.*)?$/;

/** A Claw route's address as Claw calls it as a user: `/messages/claw` → `/internal/claw/user/messages`; undefined for any other route. */
export function clawUserPath(path: string): string | undefined {
  const match = CLAW_PATH.exec(path);
  return match ? `${CLAW_USER_PREFIX}/${match[1]}${match[2] ?? ''}` : undefined;
}

function refuse(res: Response, reason: string, req: Request): void {
  logger.warn('[claw-user] call refused', { reason, method: req.method, path: req.path });
  res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
}

/** Whether the request carries a body (any length, or a chunked one). */
function hasBody(req: Request): boolean {
  return req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;
}

/** A route's door step: transform-request with the call's door (clawDoorTransform). */
type DoorTransform = (req: Request, res: Response, next: NextFunction, door: string) => Promise<void>;

/** The digest Claw signs into the door: base64url sha256 of `METHOD path\nbody`, the body as sent ("" for none). */
export function clawCallDigest(method: string, path: string, body: Buffer | undefined): string {
  return createHash('sha256').update(`${method} ${path}\n`).update(body ?? Buffer.alloc(0)).digest('base64url');
}

/**
 * The login of a Claw user route, two steps:
 * 1. the door: one transform-request that opens it and transforms the body (`transform`). Needs
 *    client and DB encryption on: nothing else opens a door.
 * 2. the login: refuses a door older than CLAW_USER_REQUEST_MAX_AGE_SECONDS or whose digest is not
 *    this call's (`rawBody`: the JSON body's bytes as received), verifies its token, accepts the
 *    door once (its use is recorded in Redis; refused if Redis is down), and loads the
 *    token's user with the session login's checks. The answer is encrypted for the Claw lane
 *    (`req.proxyClient`), as the route's encryption steps do for the proxy.
 */
export function clawUserLogin(transform: DoorTransform, rawBody: (req: Request) => Buffer | undefined): RequestHandler[] {
  const openDoor: RequestHandler = function clawUserDoorMiddleware(req, res, next) {
    const header = req.headers[CLAW_USER_DOOR_HEADER];
    const door = typeof header === 'string' && header.length > 0 ? header : undefined;
    if (!door) return refuse(res, 'no door', req);
    if (!config.enc.enableDbEncryption) return refuse(res, 'encryption off', req);
    if (hasBody(req) && !req.is('application/json')) return refuse(res, 'body not JSON', req);
    transform(req, res, next, door).catch(next);
  };

  const login: RequestHandler = async function clawUserLoginMiddleware(req, res, next) {
    try {
      const opened = openedClawDoor(res);
      if (!opened) return refuse(res, 'door not opened', req);

      const now = Date.now();
      if (!Number.isFinite(opened.iat) || opened.iat > now + FUTURE_SKEW_MS || now - opened.iat > config.clawUser.requestMaxAgeSeconds * 1000) {
        return refuse(res, 'door expired', req);
      }
      if (opened.digest !== clawCallDigest(req.method, req.originalUrl, rawBody(req))) return refuse(res, 'digest mismatch', req);
      // Claw's: the door opened with its pinned key; the token inside is checked here (signature, audience, issuer).
      const claims = clawUserTokenClaims(opened.jwt);
      if (!claims) return refuse(res, 'token claims invalid', req);
      // Single use: the same door sent again is refused. If Redis can't answer we refuse rather than accept a possible replay.
      const doorUse = createHash('sha256').update(`${opened.jwt}\n${opened.iat}\n${opened.digest}`).digest('base64url');
      let fresh: boolean;
      try {
        fresh = await redisService.set(
          `claw-user-door:${doorUse}`,
          '1',
          config.clawUser.requestMaxAgeSeconds + Math.ceil(FUTURE_SKEW_MS / 1000) + DOOR_USE_MARGIN_SECONDS,
          true,
        );
      } catch (error) {
        logger.error('[claw-user] replay check unavailable', { error: error instanceof Error ? error.message : String(error) });
        res.status(503).json({ error: 'Service unavailable' });
        return;
      }
      if (!fresh) return refuse(res, 'door replayed', req);
      // The session login's checks (middleware/auth.ts), scoped to the token's workspace like its lookup.
      const [user, orgMember] = await loadTokenUserAndOrgMemberData(claims.sub, claims.workspaceId, claims.memberId);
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
        // An agent run started from this call ends with the same login.
        ...(claims.sid ? { sid: claims.sid } : {}),
      };
      // Asked of the database, as the user just set: the Redis logout mark expires long before this token.
      if (claims.sid && !(await authSessionService.findActiveById(claims.sid, claims.memberId))) {
        return refuse(res, 'session logged out', req);
      }
      // The Claw key that opened the door: the call's later encryption steps (and its answer) name it.
      req.proxyClient = { role: 'claw', version: opened.version };
      next();
    } catch (error) {
      next(error);
    }
  };

  return [openDoor, login];
}
