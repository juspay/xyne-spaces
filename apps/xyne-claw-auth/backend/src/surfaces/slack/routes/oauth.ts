/**
 * Slack OAuth installs of per-agent apps. /oauth/callback takes Slack's redirect; the install itself
 * runs at the finish step (lib/oauth-state.ts), as the signed-in admin who started it: it exchanges
 * the code, encrypts the bot token and records the install.
 */
import { Router } from "express";
import { guard } from "../../../acl/guard.js";
import { prisma } from "../../../db.js";
import { oauthCallback, onOAuthFinish, type FinishResult } from "../../../lib/oauth-state.js";
import { createLogger } from "../../../logger.js";
import { isOrgAdmin } from "../../../middleware/agent-acl.js";
import { encryptSurfaceSecret, decryptSurfaceSecret } from "../../../lib/surface-resolver.js";
import { slackClientWithoutToken, slackErrorCode } from "../api.js";
import { SLACK_OAUTH_TYPE } from "../const.js";
import { slackCallbackUri } from "../manifest.js";
import { objectPayload } from "./shared.js";
import { getSlackSurface, listConnectionsForTeam, recordInstall } from "../store.js";

const log = createLogger("slack-oauth");
export const oauthRouter = Router();

interface SlackOAuthResponse {
  ok?: boolean;
  error?: string;
  access_token?: string;
  bot_user_id?: string;
  app_id?: string;
  team?: { id?: string; name?: string };
}

const refused = (error: string): FinishResult => ({ ok: false, error });

// Slack redirects the browser here; the code is parked for the finish step.
oauthRouter.get("/oauth/callback", guard({ who: ["public"] }), oauthCallback(SLACK_OAUTH_TYPE));

onOAuthFinish(SLACK_OAUTH_TYPE, async (userId, code, surfaceAgentId) => {
  try {
    return await finishInstall(userId, code, surfaceAgentId);
  } catch (err) {
    log.error("[surfaces-slack] OAuth install failed", {
      errorType: err instanceof Error ? err.name : "UnknownError",
    });
    return refused("connection_failed");
  }
});

async function finishInstall(userId: string, code: string, surfaceAgentId: string): Promise<FinishResult> {
  // Installs are always per-agent-app: credentials come from the app's
  // SurfaceAgent row (minted via apps.manifest.create), never from env.
  const perAgent = await prisma.surfaceAgent.findUnique({
    where: { id: surfaceAgentId },
    include: { agent: { select: { orgId: true, slug: true } } },
  });
  const orgId = perAgent?.agent?.orgId;
  if (!perAgent || !orgId || !perAgent.clientId || !perAgent.encryptedClientSecret) {
    return refused("invalid_surface_agent");
  }
  // As when the install was started: an admin of the agent's org.
  if (!(await isOrgAdmin(userId, orgId))) return refused("requires_organization_admin");

  let tokens: SlackOAuthResponse;
  try {
    tokens = (await slackClientWithoutToken().oauth.v2.access({
      client_id: perAgent.clientId,
      client_secret: decryptSurfaceSecret(perAgent.encryptedClientSecret, "Slack client secret"),
      code,
      redirect_uri: slackCallbackUri(),
    })) as SlackOAuthResponse;
  } catch (error) {
    const slackError = slackErrorCode(error);
    if (slackError === undefined) throw error;
    log.warn(`[surfaces-slack] Slack token exchange failed: ${slackError}`);
    return refused(slackError);
  }

  const teamId = tokens.team?.id?.trim() ?? "";
  const teamName = tokens.team?.name?.trim() ?? "";
  const accessToken = tokens.access_token?.trim() ?? "";
  const botUserId = tokens.bot_user_id?.trim() ?? "";
  const appId = tokens.app_id?.trim() ?? "";
  if (!teamId || !teamName || !accessToken.startsWith("xoxb-") || !botUserId || !appId) {
    return refused("invalid_oauth_response");
  }

  const surface = await getSlackSurface();
  if (!surface) {
    log.error("[surfaces-slack] Slack Surface catalog row is missing");
    return refused("slack_surface_not_initialized");
  }

  const workspaceConnections = await listConnectionsForTeam(surface.id, teamId);
  if (workspaceConnections.some((connection) => connection.orgId !== orgId)) {
    log.warn(`[surfaces-slack] rejected workspace ${teamId}: owned by another organization`);
    return refused("workspace_connected_to_another_organization");
  }

  await recordInstall({
    orgId,
    surfaceId: surface.id,
    surfaceTenantId: teamId,
    tenantName: teamName,
    workspaceConfig: objectPayload(workspaceConnections[0]?.config) ?? {},
    surfaceAgentId: perAgent.id,
    externalAppId: appId,
    encryptedBotToken: encryptSurfaceSecret(accessToken),
    botUserId,
    installedByUserId: userId,
  });
  log.info(`[surfaces-slack] installed per-agent app ${appId} for org ${orgId}`);
  return { ok: true };
}
