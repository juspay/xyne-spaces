import { trackHttpHandler } from '@/utils/httpWork';
/**
 * Notion migration — GET /connect only: Notion's consent + page picker. It stays on Express
 * because its redirect target (api.notion.com) is not an allowed redirect host of the typed
 * framework (framework/redirectTargets.ts). The other routes are typed
 * (api/notion-migration/notion-migration.controller.ts); the jobs and OAuth helpers are in
 * api/notion-migration/notion-migration.jobs.ts.
 */
import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import { authMiddleware } from '@/middleware/auth';
import { NOTION_AUTHORIZE, STATE_TTL_MS, oauthConfig, signState } from '@/api/notion-migration/notion-migration.jobs';

const router = Router();

/** Member: Notion's consent + page picker for the signed-in user (any role). */
router.get('/connect', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler((req: Request, res: Response) => {
  const oauth = oauthConfig();
  if (!oauth) {
    res.status(503).json({ error: 'NOTION_OAUTH_NOT_CONFIGURED', message: 'Notion sign-in is not set up on this server (NOTION_CLIENT_ID / NOTION_CLIENT_SECRET / NOTION_REDIRECT_URI).' });
    return;
  }
  const user = req.user!;
  const state = signState({ u: user.id, w: user.workspaceId!, e: user.email, x: Date.now() + STATE_TTL_MS, n: crypto.randomBytes(8).toString('hex') });
  const url = `${NOTION_AUTHORIZE}?${new URLSearchParams({ client_id: oauth.clientId, response_type: 'code', owner: 'user', redirect_uri: oauth.redirectUri, state })}`;
  if (req.query.format === 'json') res.json({ url });
  else res.redirect(url);
}));

export default router;
