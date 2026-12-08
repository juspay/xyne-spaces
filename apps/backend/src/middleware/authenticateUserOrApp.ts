import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { authMiddleware } from './auth';
import { decrypt } from '@/services/encryptionService';
import { repositories } from '@/database/repositories';
import { logger } from '@/utils/logger';
import { UserType } from '@xyne/shared';
import { clawTransitLane, isAgentAppToken, verifyAgentAppToken } from '@/claw/agentApps';

/**
 * Dual-auth middleware: accepts both regular user auth and app auth.
 *
 * Peeks at the Bearer token (decoded without verification) to check for an
 * `appId` claim. If present, performs app JWT verification and sets req.user
 * without mutating req.body. Otherwise falls through to authMiddleware.authenticate.
 */

const TokenPayloadSchema = z.object({
  appId: z.string().min(1).trim(),
  userId: z.string().min(1).trim(),
});

export async function authenticateUserOrApp(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;

  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    if (token) {
      try {
        const decoded = jwt.decode(token);
        if (decoded && typeof decoded === 'object' && 'appId' in decoded) {
          logger.info('[AUTH] App token detected, routing to app auth', {
            method: req.method,
            path: req.path,
          });
          return handleAppAuth(token, decoded, req, res, next);
        }
      } catch {
        // Decode failed — fall through to user auth
      }
    }
  }

  return authMiddleware.authenticate(req, res, next);
}

/**
 * Inline app auth that mirrors authenticateApp logic but does NOT mutate req.body.
 */
async function handleAppAuth(
  token: string,
  decoded: unknown,
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // A Claw agent's 10-minute token (claw/agentApps.ts), or a normal app's JWT.
    let userId: string;
    let appId: string;
    const agent = isAgentAppToken(token) ? await verifyAgentAppToken(token) : undefined;
    if (agent === null) {
      logger.warn('[AUTH] Agent app token rejected');
      res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
      return;
    }
    if (agent) {
      userId = agent.botUserId;
      appId = agent.appId;
    } else {
      const parseResult = TokenPayloadSchema.safeParse(decoded);
      if (!parseResult.success) {
        logger.warn('[AUTH] App token payload structure invalid');
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
        return;
      }

      const installedApp = await repositories.installedApps.findFirst({
        where: { appId: parseResult.data.appId, userId: parseResult.data.userId },
      });

      if (!installedApp) {
        logger.warn('[AUTH] Installed app not found');
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
        return;
      }

      const app = await repositories.apps.findById(parseResult.data.appId);
      if (!app?.signingSecret) {
        logger.warn('[AUTH] App signing secret missing');
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
        return;
      }
      const signingSecret = decrypt(app.signingSecret);

      let verified: unknown;
      try {
        verified = jwt.verify(token, signingSecret, { algorithms: ['HS256'] });
      } catch {
        logger.warn('[AUTH] App JWT verification failed');
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
        return;
      }

      const verifiedResult = TokenPayloadSchema.safeParse(verified);
      if (!verifiedResult.success) {
        logger.warn('[AUTH] Verified app token payload invalid');
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
        return;
      }
      userId = verifiedResult.data.userId;
      appId = verifiedResult.data.appId;
    }

    const user = await repositories.users.findById(userId);
    if (!user) {
      logger.warn('[AUTH] User not found for app token');
      res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
      return;
    }
    // A Claw agent never uses the app's long-lived JWT: only its short-lived Spaces token.
    if (!agent && user.userType === UserType.AGENT) {
      logger.warn('[AUTH] Long-lived app token refused for a Claw agent');
      res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
      return;
    }

    const orgMember = await repositories.orgMembers.findById(user.orgMemberId);

    req.user = {
      id: user.id,
      googleId: user.providerUserId,
      email: user.email,
      name: user.name,
      displayName: user.displayName,
      workspaceId: user.workspaceId,
      memberId: user.orgMemberId,
      role: user.role,
      orgRole: orgMember?.role ?? 'MEMBER',
    };

    if (agent) {
      const lane = clawTransitLane(req);
      if (lane) req.proxyClient = lane;
    }

    logger.info(`[AUTH] App-authenticated user: ${user.email} (${user.id})`, {
      appId,
      method: req.method,
      path: req.path,
    });

    next();
  } catch (error) {
    logger.error('[AUTH] App auth unexpected error:', error);
    res.status(500).json({ error: 'Internal server error', message: 'Authentication failed' });
  }
}
