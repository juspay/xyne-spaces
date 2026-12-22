import { Router, type Request, type Response } from "express";
import { guard } from "../acl/guard.js";
import { invoke } from "../acl/policies/agent.js";

const router = Router();

// Kept so clients that warm an agent before a run still get their 202. It no longer lists the
// agent's MCP servers ahead of the run: claw-auth can't list a stored connection outside a run
// (only the data plane opens it, under the run's proof), so the run's own listing does it.
router.post("/:slug", guard({ who: ["user"], params: { slug: invoke } }), (_req: Request<{ slug: string }>, res: Response): void => {
  res.status(202).json({ success: true });
});

export { router as agentWarmRouter };
