import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { decrypt } from '@/services/encryptionService';
import jwt from 'jsonwebtoken';
import { UserType } from '@xyne/shared';
import { CLAW_TRANSIT_LANE_HEADER, clawTransitLane, isAgentAppToken, verifyAgentAppToken } from '@/claw/agentApps';
import { PUBLIC_ONLY_ROUTES, PUBLIC_READER_ID } from '@/claw/publicOnly';
import {
  findAppForAppTokenData,
  findInstalledAppForAppTokenData,
  findOrgMemberForAppTokenData,
  findUserForAppTokenData,
  getGrantedPermissionsForAppTokenData,
} from '@/bypassAcl/requestAuthServices';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { db } from '@/database/client';

const TokenPayloadSchema = z.object({
  appId: z.string().min(1, 'appId is required').trim(),
  userId: z.string().min(1, 'userId is required').trim(),
});

// Generic error message — don't leak internal details to attackers
const AUTH_ERROR_MSG = 'Authentication failed';

/**
 * Middleware to authenticate external app requests using JWT token from Authorization header.
 *
 * Security flow:
 * 1. Extract JWT from Authorization header
 * 2. Decode header only to get appId (from unverified payload — only used for DB lookup)
 * 3. Look up signing secret from DB
 * 4. Verify JWT signature using the secret — this is where trust is established
 * 5. Validate verified payload structure
 */
export async function authenticateApp(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // 1. Extract JWT token from Authorization header
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      sendError(res, 401);
      return;
    }

    const jwtToken = authHeader.substring(7);
    if (!jwtToken.trim()) {
      sendError(res, 401);
      return;
    }

    // A Claw agent's 10-minute token (claw/agentApps.ts): signed by Spaces, no app secret involved.
    const agent = isAgentAppToken(jwtToken) ? await verifyAgentAppToken(jwtToken) : undefined;
    if (agent === null) {
      logger.warn('[APP-AUTH] Agent app token rejected');
      sendError(res, 401);
      return;
    }
    if (agent?.publicOnly && !PUBLIC_ONLY_ROUTES.has(req.apiContract)) {
      logger.warn('[APP-AUTH] Public-only agent token refused', { route: req.apiContract?.key });
      res.status(403).json({
        error: 'Forbidden',
        code: 'PERSON_ACCESS_REQUIRED',
        message: "This needs the access of the person who asked, and this run doesn't have it. Ask them to send their message again. If that doesn't help, an admin can check that Claw user access is set up.",
      });
      return;
    }
    // Only an agent may ask for Claw's lane: a bot that sends it is refused, never served as plaintext.
    if (!agent && req.headers[CLAW_TRANSIT_LANE_HEADER] !== undefined) {
      logger.warn('[APP-AUTH] Claw transit lane refused for a non-agent token');
      sendError(res, 401);
      return;
    }

    let appId: string;
    let tokenUserId: string;
    let installedApp: { id: string };
    // The token's lookups run in its user's workspace. No user, no workspace: refused like a bad token.
    let scope: { userId: string; workspaceId: string } | null = null;
    if (agent) {
      appId = agent.appId;
      tokenUserId = agent.botUserId;
      installedApp = { id: agent.installedAppId };
      const workspaceId = await resolveWorkspaceIdFromModel(db, 'user', { id: agent.botUserId }).catch(() => null);
      if (!workspaceId) {
        logger.warn('[APP-AUTH] User not found for app token');
        sendError(res, 401);
        return;
      }
      scope = { userId: agent.botUserId, workspaceId };
    } else {
      // 2. Decode WITHOUT verification — only to extract appId/userId for DB lookup.
      // We don't trust this data yet. It's only used to find the signing secret.
      const decoded = jwt.decode(jwtToken);
      const tokenResult = TokenPayloadSchema.safeParse(decoded);
      if (!tokenResult.success) {
        logger.warn('[APP-AUTH] Token payload structure invalid');
        sendError(res, 401);
        return;
      }

      // The unverified user only picks the workspace the lookups below run in; the JWT check decides.
      const workspaceId = await resolveWorkspaceIdFromModel(db, 'user', { id: tokenResult.data.userId }).catch(() => null);
      if (!workspaceId) {
        // Don't log appId/userId — attacker could be probing
        logger.warn('[APP-AUTH] Installed app not found');
        sendError(res, 401);
        return;
      }
      scope = { userId: tokenResult.data.userId, workspaceId };

      // 3. Look up installed app to get signing secret
      const found = await findInstalledAppForAppTokenData(scope, tokenResult.data.appId, tokenResult.data.userId);

      if (!found) {
        // Don't log appId/userId — attacker could be probing
        logger.warn('[APP-AUTH] Installed app not found');
        sendError(res, 401);
        return;
      }

      // 4. Decrypt the APP-LEVEL signing secret and VERIFY the JWT — this is the actual auth check
      const app = await findAppForAppTokenData(scope, tokenResult.data.appId);
      if (!app?.signingSecret) {
        logger.warn('[APP-AUTH] App signing secret missing');
        sendError(res, 401);
        return;
      }
      const signingSecret = decrypt(app.signingSecret);

      let verified: unknown;
      try {
        verified = jwt.verify(jwtToken, signingSecret, {
          algorithms: ['HS256'],  // Restrict to expected algorithm — prevents algorithm confusion attacks
        });
      } catch (error) {
        logger.warn('[APP-AUTH] JWT verification failed');
        sendError(res, 401);
        return;
      }

      // 5. Validate the VERIFIED payload — now we trust this data
      const verifiedResult = TokenPayloadSchema.safeParse(verified);
      if (!verifiedResult.success) {
        logger.warn('[APP-AUTH] Verified token payload invalid');
        sendError(res, 401);
        return;
      }

      appId = verifiedResult.data.appId;
      tokenUserId = verifiedResult.data.userId;
      installedApp = found;
    }

    // Load permissions by status.
    // approved + delete = currently effective (active).
    // hasPendingChanges = true when any permission is 'new' or 'delete',
    // meaning a reinstall is needed to fully apply the changes.
    const { effectiveNames, hasPendingChanges } =
      await getGrantedPermissionsForAppTokenData(scope, installedApp.id);

    if (hasPendingChanges) {
      logger.warn(
        `[APP-AUTH] Permission changes pending reinstall for installedApp ${installedApp.id}`,
      );
    }

    (req as any).auth = {
      appId,
      permissions: effectiveNames,
      installedAppId: installedApp.id,
      permissionsStale: hasPendingChanges,
    };

    // Fetch user to get workspaceId for downstream controllers that expect req.user.
    // Use the userId from the verified token, not the unverified decode.
    const user = await findUserForAppTokenData(scope, tokenUserId);
    if (!user) {
      logger.warn('[APP-AUTH] User not found for app token');
      sendError(res, 401);
      return;
    }
    // A Claw agent never uses the app's long-lived JWT: only its short-lived Spaces token.
    if (!agent && user.userType === UserType.AGENT) {
      logger.warn('[APP-AUTH] Long-lived app token refused for a Claw agent');
      sendError(res, 401);
      return;
    }

    // Fetch orgMember to get orgRole
    const orgMember = await findOrgMemberForAppTokenData(scope, user.orgMemberId);

    // Set req.user for compatibility with controllers that expect workspaceId
    req.user = {
      id: user.id,
      googleId: user.providerUserId,
      email: user.email,
      name: user.name,
      workspaceId: user.workspaceId,
      memberId: user.orgMemberId,
      role: user.role,
      orgRole: orgMember?.role ?? 'MEMBER',
    };
    // Whatever these routes read, they read as someone who is in no channel, or as the guest it is for, not as the bot.
    if (agent?.publicOnly) {
      req.user = { ...req.user, id: agent.guest ?? PUBLIC_READER_ID, memberId: '', role: agent.guest ? 'GUEST' : 'MEMBER', orgRole: 'MEMBER', publicOnly: true };
    }

    // Only after the JWT verified: which Xyne transit proxy relayed the request. Infra lets only
    // the proxies reach /api/apps, and the proxies drop this header from bot requests.
    // A Claw agent may ask for its data plane's lane instead (claw/agentApps.ts).
    const lane = agent ? clawTransitLane(req) : undefined;
    // Without client encryption nothing opens the lane: the data plane's sealed text would be stored as the text.
    if (lane && !config.enc.enableDbEncryption && req.method !== 'GET') {
      res.status(503).json({ error: 'Service unavailable', code: 'ENC_CLAW_LANE_UNAVAILABLE', message: 'Client encryption is off: a Claw lane request cannot be stored' });
      return;
    }
    const proxyClient = lane ?? parseTransitProxyHeader(req.headers[TRANSIT_PROXY_HEADER]);
    if (proxyClient) {
      req.proxyClient = proxyClient;
    }

    next();
  } catch (error) {
    logger.error('[APP-AUTH] Unexpected error:', error);
    sendError(res, 500);
  }
}

export const TRANSIT_PROXY_HEADER = 'x-xyne-transit-proxy';

/** `ingress;<version>` or `egress;<version>`; anything else is ignored. */
export function parseTransitProxyHeader(value: string | string[] | undefined): Request['proxyClient'] {
  const raw = Array.isArray(value) ? value[0] : value;
  const match = raw?.trim().match(/^(ingress|egress);([1-9]\d{0,8})$/);
  if (!match) return undefined;
  return { role: match[1] as 'ingress' | 'egress', version: Number(match[2]) };
}

function sendError(res: Response, status: number): void {
  res.status(status).json({
    error: status === 500 ? 'Internal server error' : 'Unauthorized',
    message: AUTH_ERROR_MSG,
  });
}
