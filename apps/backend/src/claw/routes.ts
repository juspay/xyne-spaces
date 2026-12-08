/**
 * /api/claw-agents — Claw agents, which are Spaces apps with an AGENT bot (claw/agentApps.ts).
 *
 * Service routes (claw-auth's signed assertion, claw/serviceAuth.ts):
 *   POST   /service/app-token { appId, workspaceId, botUserId }   a 10-minute token for that agent install
 *
 *   GET    /service/users/:id?appId=&workspaceId=&botUserId=      one user of that workspace (minimal fields)
 *   GET    /service/users?appId=&workspaceId=&botUserId=&name= | email= | handle=   mention lookup (≤ 2 active users)
 *   GET    /service/groups?appId=&workspaceId=&botUserId=&alias=  mention lookup (≤ 2 active groups)
 *   claw-auth names the agent install it acts for; Spaces checks it and reads as that bot, so the
 *   answer covers only that workspace.
 *
 * App API for agents (/bot/*, the agent's 10-minute app token only): the same scope-enforced
 * channel, chat, files, ticket, email, calls and workflows routes as /api/apps.
 * /api/apps itself is reachable only through the ingress transit proxy; claw-auth calls Spaces in-cluster.
 *
 * User routes (Spaces session):
 *   POST   /passkey-vouch                           vouch for my first Claw passkey { challenge }
 *   POST   /claw-user-binding            (claw-auth assertion)  bind my Claw user id to me { clawUserId }
 *
 * Adding an agent to a workspace uses the normal app routes (/api/app-management create, permissions,
 * install, upload-picture): installApp makes the bot AGENT when claw-auth says the app is its agent.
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
import { uploadMultiple } from '@/middleware/upload';
import { logger } from '@/utils/logger';
import { authenticateClawService } from './serviceAuth';
import { directoryUser, groupsByAlias, usersByEmail, usersByHandle, usersByName } from './directory';
import { BindBody, bindClawUser, mintPasskeyVouch, VouchBody } from './passkeyVouch';
import { asAgentBot, ClawAgentError, isAgentAppToken, mintAgentAppToken } from './agentApps';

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
    const body = (req.body ?? {}) as { appId?: unknown; workspaceId?: unknown; botUserId?: unknown };
    const [appId, workspaceId, botUserId] = [body.appId, body.workspaceId, body.botUserId].map((v) => String(v ?? '').trim());
    if (!appId || !workspaceId || !botUserId) throw new ClawAgentError('appId, workspaceId and botUserId are required', 400);
    // Read as the agent's bot in that workspace: claw-auth names the install it already knows.
    const install = await asAgentBot({ appId, workspaceId, botUserId: botUserId! }, async (found) => found);
    if (!install) throw new ClawAgentError('agent not active in this workspace', 404);
    const issued = mintAgentAppToken(install);
    if (!issued) throw new ClawAgentError('Spaces signing key not configured', 503);
    res.json({ success: true, token: issued.token, expiresAt: issued.expiresAt, botUserId: install.botUserId, installedAppId: install.installedAppId });
  } catch (error) {
    fail(res, error);
  }
});

// ── Directory (claw-auth; reads run as the agent's bot, in the workspace it names) ──
const q = (req: Request, k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string).trim() : '');

/** The agent install claw-auth acts for: `appId`, `workspaceId`, `botUserId` (query), all required. */
function installClaim(req: Request): { appId: string; workspaceId: string; botUserId: string } {
  const [appId, workspaceId, botUserId] = [q(req, 'appId'), q(req, 'workspaceId'), q(req, 'botUserId')];
  if (!appId || !workspaceId || !botUserId) throw new ClawAgentError('appId, workspaceId and botUserId are required', 400);
  return { appId, workspaceId, botUserId };
}

/** Run a directory read as the named agent bot; 404 when that bot isn't the agent's live install there. */
async function asBot<T>(req: Request, read: () => Promise<T>): Promise<T> {
  const out = await asAgentBot(installClaim(req), async () => ({ value: await read() }));
  if (!out) throw new ClawAgentError('agent not active in this workspace', 404);
  return out.value;
}

router.get('/service/users/:id', authenticateClawService, async (req, res) => {
  try {
    const user = await asBot(req, () => directoryUser(String(req.params.id ?? '')));
    if (!user) throw new ClawAgentError('user not found', 404);
    res.json({ success: true, user });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/service/users', authenticateClawService, async (req, res) => {
  try {
    const [name, email, handle] = [q(req, 'name'), q(req, 'email'), q(req, 'handle')];
    if ([name, email, handle].filter(Boolean).length !== 1) throw new ClawAgentError('give exactly one of name, email, handle', 400);
    const users = await asBot(req, () => (name ? usersByName(name) : email ? usersByEmail(email) : usersByHandle(handle)));
    res.json({ success: true, users });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/service/groups', authenticateClawService, async (req, res) => {
  try {
    const alias = q(req, 'alias');
    if (!alias) throw new ClawAgentError('alias is required', 400);
    res.json({ success: true, groups: await asBot(req, () => groupsByAlias(alias)) });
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

export { router as clawAgentRoutes };
