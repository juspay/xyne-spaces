import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { decrypt } from '@/services/encryptionService';
import { repositories } from '@/database/repositories';
import { logger } from '@/utils/logger';

/**
 * The login of the Claw app routes still on Express (/api/<area>/claw): a Claw agent's app
 * token (`Authorization: Bearer`, an `appId` claim), verified as below. A call without one is
 * refused; Claw calls as a user go to /internal/claw/user/... instead.
 */

const TokenPayloadSchema = z.object({
  appId: z.string().min(1).trim(),
  userId: z.string().min(1).trim(),
});

export async function authenticateClawApp(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7).trim() : '';
  let decoded: unknown = null;
  try {
    decoded = token ? jwt.decode(token) : null;
  } catch {
    // Not a JWT: refused below.
  }
  if (!decoded || typeof decoded !== 'object' || !('appId' in decoded)) {
    res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
    return;
  }
  return handleAppAuth(token, decoded, req, res, next);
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
    const parseResult = TokenPayloadSchema.safeParse(decoded);
    if (!parseResult.success) {
      logger.warn('[AUTH] App token payload structure invalid');
      res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
      return;
    }

    const { appId, userId } = parseResult.data;

    const installedApp = await repositories.installedApps.findFirst({
      where: { appId, userId },
    });

    if (!installedApp) {
      logger.warn('[AUTH] Installed app not found');
      res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
      return;
    }

    const app = await repositories.apps.findById(appId);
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

    const user = await repositories.users.findById(verifiedResult.data.userId);
    if (!user) {
      logger.warn('[AUTH] User not found for app token');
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

    logger.info(`[AUTH] App-authenticated user: ${user.email} (${user.id})`, {
      appId: verifiedResult.data.appId,
      method: req.method,
      path: req.path,
    });

    next();
  } catch (error) {
    logger.error('[AUTH] App auth unexpected error:', error);
    res.status(500).json({ error: 'Internal server error', message: 'Authentication failed' });
  }
}
