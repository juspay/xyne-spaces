import { Router, type Request, type Response } from "express";
import { isAgentInvocableBy } from "xyne-claw-shared";
import { createLogger } from "../logger.js";
import { errMsg } from "../lib/errors.js";
import { getOrgId, getRequesterId } from "../middleware/agent-acl.js";
import { redisService } from "../redis.js";
import { agentRepository } from "../repositories/index.js";
import { warmMcpToolLists } from "./mcp.js";

const log = createLogger("agent-warm");

const MCP_WARM_INTERVAL_SECONDS = Number(process.env["MCP_WARM_INTERVAL_SECONDS"] ?? 300);

const router = Router();

// The warm-up runs here, after the 202: in this process, not a request back to claw-auth
// (the mesh doesn't let claw-auth call itself).
router.post("/:slug", async (req: Request<{ slug: string }>, res: Response): Promise<void> => {
  const userId = getRequesterId(req);
  if (!userId) {
    res.status(401).json({ success: false, error: "x-user-id header required" });
    return;
  }
  const agent = await agentRepository.findBySlugVisibleTo(req.params.slug, getOrgId(req), userId);
  if (!agent || !isAgentInvocableBy(agent.config as Record<string, unknown> | null, userId)) {
    res.status(404).json({ success: false, error: "Agent not found" });
    return;
  }
  res.status(202).json({ success: true });
  const claimed = await redisService
    .getConnection()
    .set(`claw:mcp-warm:${userId}:${agent.slug}`, "1", "EX", MCP_WARM_INTERVAL_SECONDS, "NX")
    .catch(() => null);
  if (claimed !== "OK") return;
  const startedAt = Date.now();
  await warmMcpToolLists(userId, agent.slug)
    .then((servers) => log.info(`[agent-warm] warmed ${servers} MCP server(s) slug=${agent.slug} in ${Date.now() - startedAt}ms`))
    .catch((err) => log.warn(`[agent-warm] warm failed slug=${agent.slug}: ${errMsg(err)}`));
});

export { router as agentWarmRouter };
