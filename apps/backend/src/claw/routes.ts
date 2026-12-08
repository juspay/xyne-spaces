/**
 * /api/claw-agents — Claw agents, which are Spaces apps with an AGENT bot (claw/agentApps.ts).
 *
 * Service routes (claw-auth's signed assertion, claw/serviceAuth.ts):
 *   POST   /service/app-token { appId, workspaceId }   a 10-minute token for the agent's app in that workspace
 *   GET    /service/apps/:appId/installs           the workspaces the agent app is active in
 *   GET    /service/users/:id                      directory: one user (minimal fields)
 *   GET    /service/users?workspaceId=&name= | email= | handle=   mention lookup (≤ 2 active users)
 *   GET    /service/groups?workspaceId=&alias=     mention lookup (≤ 2 active groups)
 *
 * App API for agents (/bot/*, the agent's 10-minute app token only): the same scope-enforced
 * channel, chat, files, ticket, email, calls and workflows routes as /api/apps. /api/apps itself is
 * reachable only through the ingress transit proxy; claw-auth calls Spaces in-cluster.
 *
 * User routes (Spaces session):
 *   POST   /passkey-vouch                           vouch for my first Claw passkey { challenge }
 *   POST   /claw-user-binding            (claw-auth assertion)  bind my Claw user id to me { clawUserId }
 *   GET    /apps                                    the Claw agents in my workspace
 *   POST   /apps                         (admin + claw-auth assertion)
 *                                                  add an agent and approve its scopes { appId?, name, scopes }
 *   POST   /apps/:appId/picture          (admin)    set the agent bot's profile picture (multipart "picture")
 *   DELETE /apps/:appId                  (admin)    disable it here (tokens stop working, no more events)
 */

import { Router, type NextFunction, type Response } from 'express';
import type { Request } from 'express';
import { authenticateApp } from '@/apps/middelware/authenticator';
import channelRoutes from '@/apps/routes/channel';
import chatRoutes from '@/apps/routes/chat';
import fileRoutes from '@/apps/routes/files';
import ticketRoutes from '@/apps/routes/ticket';
import emailRoutes from '@/apps/routes/email';
import callRoutes from '@/apps/routes/calls';
import workflowRoutes from '@/apps/routes/workflows';
import { authMiddleware } from '@/middleware/auth';
import { uploadConfig, uploadMultiple } from '@/middleware/upload';
import { UserManagementService } from '@/services/userManagementService';
import { logger } from '@/utils/logger';
import { authenticateClawService } from './serviceAuth';
import { directoryUser, groupsByAlias, usersByEmail, usersByHandle, usersByName } from './directory';
import { BindBody, bindClawUser, mintPasskeyVouch, VouchBody } from './passkeyVouch';
import { agentInstallsOfApp, ClawAgentError, disableAgentInstall, isAgentAppToken, findAgentInstall, installAgentApp, listAgentInstalls, mintAgentAppToken } from './agentApps';

function fail(res: Response, error: unknown): void {
  if (error instanceof ClawAgentError) {
    res.status(error.status).json({ success: false, error: error.message });
    return;
  }
  logger.error('[ClawAgents] request failed', { error: error instanceof Error ? error.message : String(error) });
  res.status(500).json({ success: false, error: 'Internal error' });
}

const router = Router();

// ── Service routes (claw-auth) ────────────────────────────────────────────────
router.post('/service/app-token', authenticateClawService, async (req, res) => {
  try {
    const body = (req.body ?? {}) as { appId?: unknown; workspaceId?: unknown };
    const appId = String(body.appId ?? '').trim();
    const workspaceId = String(body.workspaceId ?? '').trim();
    if (!appId || !workspaceId) throw new ClawAgentError('appId and workspaceId are required', 400);
    const install = await findAgentInstall(appId, workspaceId);
    if (!install) throw new ClawAgentError('agent not active in this workspace', 404);
    const issued = mintAgentAppToken(install);
    if (!issued) throw new ClawAgentError('Spaces signing key not configured', 503);
    res.json({ success: true, token: issued.token, expiresAt: issued.expiresAt, botUserId: install.botUserId, installedAppId: install.installedAppId });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/service/apps/:appId/installs', authenticateClawService, async (req, res) => {
  try {
    res.json({ success: true, installs: await agentInstallsOfApp(String(req.params.appId ?? '')) });
  } catch (error) {
    fail(res, error);
  }
});

// ── Directory (claw-auth; replaces its direct Spaces DB reads) ───────────────
const q = (req: Request, k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string).trim() : '');

router.get('/service/users/:id', authenticateClawService, async (req, res) => {
  try {
    const user = await directoryUser(String(req.params.id ?? ''));
    if (!user) throw new ClawAgentError('user not found', 404);
    res.json({ success: true, user });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/service/users', authenticateClawService, async (req, res) => {
  try {
    const workspaceId = q(req, 'workspaceId') || undefined;
    const [name, email, handle] = [q(req, 'name'), q(req, 'email'), q(req, 'handle')];
    if ([name, email, handle].filter(Boolean).length !== 1) throw new ClawAgentError('give exactly one of name, email, handle', 400);
    const users = name ? await usersByName(name, workspaceId) : email ? await usersByEmail(email, workspaceId) : await usersByHandle(handle, workspaceId);
    res.json({ success: true, users });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/service/groups', authenticateClawService, async (req, res) => {
  try {
    const alias = q(req, 'alias');
    if (!alias) throw new ClawAgentError('alias is required', 400);
    res.json({ success: true, groups: await groupsByAlias(alias, q(req, 'workspaceId') || undefined) });
  } catch (error) {
    fail(res, error);
  }
});

// ── App API for agents (agent app tokens only) — before the user-session middleware ──
/** Only a Claw agent's app token comes in this way; authenticateApp then verifies it in full. */
function agentAppTokenOnly(req: Request, res: Response, next: NextFunction): void {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ') && isAgentAppToken(auth.slice(7).trim())) {
    next();
    return;
  }
  res.status(401).json({ error: 'Unauthorized', message: 'Authentication failed' });
}
const agentAppApi = Router();
agentAppApi.use(agentAppTokenOnly);
agentAppApi.use('/channel', authenticateApp, channelRoutes);
agentAppApi.use('/chat', authenticateApp, chatRoutes);
agentAppApi.use('/files', authenticateApp, uploadMultiple, fileRoutes);
agentAppApi.use('/ticket', authenticateApp, ticketRoutes);
agentAppApi.use('/email', authenticateApp, emailRoutes);
agentAppApi.use('/calls', authenticateApp, callRoutes);
agentAppApi.use('/workflows', authenticateApp, workflowRoutes);
router.use('/bot', agentAppApi);

// ── User routes (Spaces session) ──────────────────────────────────────────────
router.use(authMiddleware.authenticate);

/**
 * Spaces' vouch for the user's first Claw passkey (claw/passkeyVouch.ts), for the
 * data plane's register challenge. Only within minutes of signing in: otherwise
 * 403 "sign-in-again" and the browser sends the user through sign-in first.
 */
router.post('/passkey-vouch', async (req, res) => {
  try {
    const body = VouchBody.safeParse(req.body ?? {});
    if (!body.success) throw new ClawAgentError('challenge is required', 400);
    const out = await mintPasskeyVouch(req.user!, body.data.challenge);
    if (!out.ok) {
      res.status(out.status).json({ success: false, error: out.error });
      return;
    }
    logger.info('[ClawAgents] passkey vouch issued', { userId: req.user!.id });
    res.json({ success: true, spacesVouch: out.spacesVouch });
  } catch (error) {
    fail(res, error);
  }
});

/**
 * Bind the user's Claw user id to them, once (claw/passkeyVouch.ts), so their first-passkey
 * vouch names it. claw-auth calls it on the user's own session, signed as claw-auth: a browser
 * alone can't bind an id to itself. An id bound to someone else is refused with 409.
 */
router.post('/claw-user-binding', authenticateClawService, async (req, res) => {
  try {
    const body = BindBody.safeParse(req.body ?? {});
    if (!body.success) throw new ClawAgentError('clawUserId is required', 400);
    const out = await bindClawUser(req.user!, body.data.clawUserId);
    if (!out.ok) {
      logger.warn('[ClawAgents] claw user binding refused', { userId: req.user!.id, clawUserId: body.data.clawUserId, error: out.error });
      res.status(out.status).json({ success: false, error: out.error });
      return;
    }
    res.json({ success: true });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/apps', async (req, res) => {
  try {
    res.json({ success: true, agents: await listAgentInstalls(req.user!.workspaceId) });
  } catch (error) {
    fail(res, error);
  }
});

/**
 * Add a Claw agent to the admin's workspace. Needs a workspace admin's session AND claw-auth's
 * signed assertion, which claw-auth only sends after checking the caller owns or administers that
 * agent: an admin can't make an arbitrary app an agent, and claw-auth can't add one alone.
 */
router.post('/apps', authMiddleware.requireAdminOrOwner, authenticateClawService, async (req, res) => {
  try {
    const body = (req.body ?? {}) as { appId?: unknown; name?: unknown; scopes?: unknown };
    const out = await installAgentApp({
      ...(typeof body.appId === 'string' && body.appId.trim() ? { appId: body.appId } : {}),
      name: String(body.name ?? ''),
      workspaceId: req.user!.workspaceId,
      adminUserId: req.user!.id,
      scopes: Array.isArray(body.scopes) ? body.scopes.map(String) : [],
    });
    res.status(201).json({ success: true, agent: out, granted: out.granted, skipped: out.skipped });
  } catch (error) {
    fail(res, error);
  }
});

const PICTURE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PICTURE_MAX_BYTES = 5 * 1024 * 1024;

router.post('/apps/:appId/picture', authMiddleware.requireAdminOrOwner, uploadConfig.single('picture'), async (req, res) => {
  try {
    const install = await findAgentInstall(String(req.params.appId ?? ''), req.user!.workspaceId);
    if (!install) throw new ClawAgentError('agent not found in this workspace', 404);
    const file = req.file;
    if (!file) throw new ClawAgentError('No file provided', 400);
    if (!PICTURE_TYPES.has(file.mimetype)) throw new ClawAgentError('Only JPG, PNG and WebP images are allowed', 400);
    if (file.size > PICTURE_MAX_BYTES) throw new ClawAgentError('Image is larger than 5 MB', 413);
    const picture = await UserManagementService.getInstance().uploadProfilePicture(install.botUserId, file);
    res.json({ success: true, picture });
  } catch (error) {
    fail(res, error);
  }
});

router.delete('/apps/:appId', authMiddleware.requireAdminOrOwner, async (req, res) => {
  try {
    await disableAgentInstall(String(req.params.appId ?? ''), req.user!.workspaceId, req.user!.id);
    res.json({ success: true });
  } catch (error) {
    fail(res, error);
  }
});

export { router as clawAgentRoutes };
