import { Router, type Request, type Response } from "express";
import { callSurfaceTool, isSurfaceTool } from "../lib/surface-calls.js";
import { guard } from "../acl/guard.js";

const router = Router();

router.post("/call", guard({ who: ["run"] }), async (req: Request, res: Response) => {
  const body = req.body as {
    toolName?: unknown;
    params?: unknown;
  } | null;

  // The run's user and run, from its token (requireAgentRun), never the body.
  const userId = req.session?.userId ?? "";
  const toolName = typeof body?.toolName === "string" ? body.toolName.trim() : "";
  if (!userId || !toolName) {
    res.status(400).json({ success: false, error: "toolName is required" });
    return;
  }
  if (!isSurfaceTool(toolName)) {
    res.status(400).json({ success: false, error: "Unknown app tool" });
    return;
  }

  const params =
    body?.params && typeof body.params === "object" && !Array.isArray(body.params)
      ? (body.params as Record<string, unknown>)
      : {};

  const result = await callSurfaceTool({
    userId,
    sessionId: req.session?.sessionId ?? null,
    toolName,
    args: params,
  });

  res.json({ success: true, data: result });
});

export { router as surfaceInternalRouter };
