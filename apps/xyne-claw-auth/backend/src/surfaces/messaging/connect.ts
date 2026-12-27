/**
 * "Connect" on a messenger: an opaque, expiring link to the connector's page in Xyne Spaces. The
 * person connects there, because their browser signs the start of a sign-in and a chat can't. The
 * link only redirects: it starts nothing and gives no access.
 */
import { randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { CONFIG } from "../../config.js";
import { getWorkspaceIdForUser } from "../../lib/spaces-db.js";
import { htmlPage } from "../../lib/html-page.js";
import { oauthLimiter } from "../../middleware/rate-limiters.js";
import { redisService } from "../../redis.js";
import { connectorDashboard } from "../../lib/oauth-token-endpoint.js";
import { REDIS_PREFIX } from "./const.js";
import { readNote, signNote } from "../../lib/session-note.js";

const CONNECT_TTL_S = 24 * 60 * 60;

export interface ConnectGrant {
  userId: string;
  serverType: string;
  target: { channel: string };
}

function grantKey(token: string): string {
  return `sealed:${REDIS_PREFIX}:connect:${token}`;
}

function routeBase(channel: string, token: string): string {
  return `${CONFIG.selfUrl.replace(/\/+$/, "")}/claw/api/v1/surfaces/${channel}/connect/${token}`;
}

/** A link to the requested connector. */
export async function mintConnectLink(grant: ConnectGrant): Promise<string> {
  const token = randomBytes(16).toString("base64url");
  await redisService.getConnection().set(grantKey(token), signNote(grantKey(token), grant), "EX", CONNECT_TTL_S);
  return routeBase(grant.target.channel, token);
}

async function readGrant(token: string): Promise<ConnectGrant | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  try {
    return readNote<ConnectGrant>(grantKey(token), await redisService.getConnection().get(grantKey(token)));
  } catch {
    return null;
  }
}

export const connectRouter = Router({ mergeParams: true });

connectRouter.get("/connect/:token", oauthLimiter, async (req: Request, res: Response) => {
  const token = typeof req.params["token"] === "string" ? req.params["token"] : "";
  const grant = await readGrant(token);
  if (!grant || grant.target.channel !== req.params["channel"]) {
    htmlPage(res, 410, "This link has expired", "Ask again in the chat and you'll get a fresh one.");
    return;
  }
  const workspaceId = await getWorkspaceIdForUser(grant.userId);
  res.redirect(302, connectorDashboard(grant.serverType, workspaceId));
});

/** Where a sign-in started from an older link still returns. Remove a release after signed connecting is live. */
connectRouter.get("/connect/:token/done", (_req: Request, res: Response) => {
  htmlPage(res, 200, "Head back to the chat", "If you finished signing in, ask again there. If not, ask for a new link.");
});
