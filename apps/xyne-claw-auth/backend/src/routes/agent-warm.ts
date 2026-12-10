import { Router, type Request, type Response } from "express";
import { isAgentInvocableBy } from "xyne-claw-shared";
import { getOrgId, getRequesterId } from "../middleware/agent-acl.js";
import { agentRepository } from "../repositories/index.js";

const router = Router();

// Kept so clients that warm an agent before a run still get their 202. It no longer lists the
// agent's MCP servers ahead of the run: claw-auth can't list a stored connection outside a run
// (only the data plane opens it, under the run's proof), so the run's own listing does it.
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
});

export { router as agentWarmRouter };
