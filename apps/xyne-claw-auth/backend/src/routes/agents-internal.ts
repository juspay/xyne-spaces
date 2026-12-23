/**
 * Spaces → claw: "is this Spaces app a Claw agent?"
 *
 * Spaces decides a new app user's `userType` (AGENT vs APP) at install time and
 * cannot tell on its own — only claw-auth records which app an agent is
 * published as (`Agent.spacesAppId`, unique). This answers from that link alone.
 *
 * Deliberately NOT the `/agents` list: that one applies visibility (global only
 * for S2S), org scope and the `enabled` filter, so personal/cloned and disabled
 * agents would read as "not an agent" and be stamped APP permanently.
 *
 * GET /installed below is the agent list for Spaces callers acting in a workspace with no person.
 *
 * Mounted under requireSpacesService — the caller is the Spaces backend,
 * proven by its signed service assertion.
 */

import { Router, type Request, type Response } from "express";
import { isAgentInvocableBy } from "xyne-claw-shared";
import { prisma } from "../db.js";
import { agentRepository } from "../repositories/index.js";
import { createLogger } from "../logger.js";
import { checked, guard, type Verdict } from "../acl/guard.js";
import type { Principal } from "../acl/principal.js";
import { resolveWorkspaceOrg, spacesWorkspaceFacts, type WorkspaceOrg } from "../lib/spaces-mapping.js";
import { resolveProactivityConfig } from "../agent-proactivity/config.js";

const log = createLogger("agents-internal");

export const agentsInternalRouter = Router();

/** /installed's answer for a workspace with no Claw org: Spaces reads it as "no agents"; any other 404 is an error. */
const WORKSPACE_UNMAPPED = "workspace_unmapped";

agentsInternalRouter.get("/by-spaces-app/:spacesAppId", guard({ who: ["service:xyne-spaces"] }), async (req: Request<{ spacesAppId: string }>, res: Response) => {
  const spacesAppId = req.params.spacesAppId.trim();
  if (!spacesAppId) {
    res.status(400).json({ success: false, error: "spacesAppId required" });
    return;
  }
  try {
    const agent = await agentRepository.findBySpacesAppId(spacesAppId);
    res.json({ success: true, data: { isAgent: agent !== null } });
  } catch (err) {
    // Fail loudly: the caller must not read an error as "not an agent".
    log.error(`[agents-internal] by-spaces-app lookup failed spacesAppId=${spacesAppId}:`, err);
    res.status(500).json({ success: false, error: "Agent lookup failed" });
  }
});

/**
 * The policy on `workspaceId`: Spaces names its own workspaces, so any; its mapping is registered
 * or confirmed from what Spaces sends with it, signed (`spacesOrgId`, `workspaceStatus`,
 * `spacesOrgName`), and passed to the handler. A workspace mapped to another org refuses (409).
 */
async function spacesWorkspace(_p: Principal, workspaceId: string, req: Request): Promise<Verdict<WorkspaceOrg>> {
  return { ok: true, value: await resolveWorkspaceOrg(workspaceId, spacesWorkspaceFacts(req)) };
}

/**
 * The agents added to one Spaces workspace, for Spaces callers that act in it with no person
 * (automation dispatch and pickers, workflows, proactivity, the email auto-draft picker). Only the
 * workspace's org's enabled global agents that have an install there, each with its app and bot
 * in that workspace. The user-facing `/agents` list stays person-only.
 * With `slug`, only that agent, whatever its scope or `enabled`: Spaces is about to run it.
 *   GET /internal/agents/installed?workspaceId=…&spacesOrgId=…&workspaceStatus=…[&slug=…]
 *     → { success, data: [{ id, slug, name, … }] }; an INACTIVE workspace has none;
 *     a workspace with no Claw org → 404 { error: "workspace_unmapped" }
 */
agentsInternalRouter.get(
  "/installed",
  guard({ who: ["service:xyne-spaces"], query: { workspaceId: spacesWorkspace }, required: ["workspaceId"] }),
  async (req: Request, res: Response) => {
    const workspaceId = String(req.query["workspaceId"]);
    const mapping = checked<WorkspaceOrg>(req, "workspaceId");
    if (mapping.kind === "unmapped") {
      res.status(404).json({ success: false, error: WORKSPACE_UNMAPPED });
      return;
    }
    if (mapping.kind === "inactive") {
      res.json({ success: true, data: [] });
      return;
    }
    const orgId = mapping.orgId;
    const slug = typeof req.query["slug"] === "string" ? req.query["slug"] : undefined;
    try {
      const installs = await prisma.agentSpacesInstall.findMany({
        where: { workspaceId },
        select: { agentId: true, appId: true, botUserId: true },
      });
      const installByAgent = new Map(installs.map((install) => [install.agentId, install]));
      const agents = installByAgent.size === 0 ? [] : await prisma.agent.findMany({
        where: { id: { in: [...installByAgent.keys()] }, orgId, ...(slug ? { slug } : { scope: "global", enabled: true }) },
        orderBy: { name: "asc" },
      });
      res.json({
        success: true,
        data: agents.map((agent) => {
          const install = installByAgent.get(agent.id)!;
          const config = agent.config as Record<string, unknown> | null;
          return {
            id: agent.id,
            slug: agent.slug,
            name: agent.name,
            description: agent.description,
            color: agent.color,
            enabled: agent.enabled,
            isDefault: agent.isDefault,
            // What proactivity routing matches against; only an agent anyone may call answers unprompted.
            proactivity: isAgentInvocableBy(config, null) ? resolveProactivityConfig(config) : { description: "" },
            // The app and bot of this workspace's install, not the agent's first one.
            spacesAppId: install.appId,
            spacesAppUserId: install.botUserId,
          };
        }),
      });
    } catch (err) {
      log.error(`[agents-internal] installed lookup failed workspaceId=${workspaceId}:`, err);
      res.status(500).json({ success: false, error: "Agent lookup failed" });
    }
  },
);
