/**
 * A Claw agent's Spaces bot: its 10-minute app token (lib/spaces-agent-client.ts; nothing
 * long-lived is stored) and /api/apps URLs. Posts, updates and uploads carry text, so they go
 * through the data plane (surfaces/spaces/client.ts spacesBot); only the zero-text routes (DMs,
 * channel info, progress) and downloads call /api/apps directly, through the ingress transit proxy.
 *
 * An agent's app is installed in each Spaces workspace separately. Pass the workspace when the
 * caller knows it; otherwise the agent's only workspace is used, and an agent in several
 * workspaces is refused.
 */

import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { findAgentInstall, findAgentInstalls, getAgentAuth } from "./spaces-agent-client.js";

const log = createLogger("spaces-bot");

/** Spaces' app API for agents (the /api/apps routes, reachable in-cluster), relative to the Spaces base URL. */
export const SPACES_BOT_API_PATH = "/api/apps";

/** Full URL of an app API endpoint, e.g. spacesBotUrl("/chat/postMessage"). */
export function spacesBotUrl(path: string, base: string = CONFIG.spacesInternalUrl): string {
  return `${base.replace(/\/+$/, "")}${SPACES_BOT_API_PATH}${path}`;
}

export interface AgentBotAuth {
  /** Bearer token for the app API (10 minutes). */
  token: string;
  /** The agent's bot user in this workspace: the sender of its messages. */
  botUserId: string;
  appId: string;
  workspaceId: string;
}

/**
 * A bot token for a Claw agent, or null when the agent is not active in the
 * workspace (or the workspace is ambiguous). Never falls back to a stored token.
 */
export async function getAgentBotAuth(clawAgentId: string | undefined | null, workspaceId?: string | null): Promise<AgentBotAuth | null> {
  if (!clawAgentId) return null;
  try {
    let install;
    if (workspaceId) {
      install = await findAgentInstall(clawAgentId, workspaceId);
    } else {
      const all = await findAgentInstalls(clawAgentId);
      if (all.length > 1) {
        log.warn(`[spaces-bot] agent=${clawAgentId} is in ${all.length} workspaces and no workspace was given; not posting`);
        return null;
      }
      install = all[0] ?? null;
    }
    if (!install) {
      log.warn(`[spaces-bot] agent=${clawAgentId} is not added to ${workspaceId ? `workspace ${workspaceId}` : "any workspace"}; not posting`);
      return null;
    }
    const auth = await getAgentAuth(install);
    return { token: auth.agentToken, botUserId: install.botUserId, appId: install.appId, workspaceId: install.workspaceId };
  } catch (err) {
    log.warn(`[spaces-bot] bot token failed agent=${clawAgentId}:`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** Which agent is posting, and where. Callers hold this, not a token: tokens are fetched per call. */
export interface BotRef {
  clawAgentId: string;
  workspaceId?: string | null | undefined;
}

export class AgentNotInWorkspaceError extends Error {
  constructor(readonly ref: BotRef) {
    super(`Claw agent ${ref.clawAgentId} is not added to ${ref.workspaceId ? `Spaces workspace ${ref.workspaceId}` : "a single Spaces workspace"}`);
    this.name = "AgentNotInWorkspaceError";
  }
}

/** A current bot token for `ref` (cached until shortly before it expires). Throws when the agent can't post there. */
export async function botBearer(ref: BotRef): Promise<string> {
  const auth = await getAgentBotAuth(ref.clawAgentId, ref.workspaceId);
  if (!auth) throw new AgentNotInWorkspaceError(ref);
  return auth.token;
}

/** The agent's bot user id for `ref`, or "" when the agent can't post there. */
export async function botUserIdFor(ref: BotRef): Promise<string> {
  return (await getAgentBotAuth(ref.clawAgentId, ref.workspaceId))?.botUserId ?? "";
}
