import { Router, type Request } from "express";
import { asyncHandler } from "../lib/http.js";
import { requireResultToken } from "../middleware/require-auth.js";
import { guard } from "../acl/guard.js";
import { canvasRun } from "../acl/policies/runtime.js";
import { handleDeskCanvasCallback } from "../lib/desk-canvas-callback.js";

/** `${BASE}/internal/desk-canvas`, called by xyne-claw sendCallback with the run's token: only the run generating this canvas fills it. */
export const deskCanvasCallbackRouter = Router();

deskCanvasCallbackRouter.post(
  "/callback/:canvasId",
  requireResultToken((req) => (req.body as { sessionId?: string } | undefined)?.sessionId),
  guard({ who: ["run"], params: { canvasId: canvasRun } }),
  asyncHandler(async (req: Request<{ canvasId: string }>, res) => {
    res.json(await handleDeskCanvasCallback(req.params.canvasId, (req.body ?? {}) as Record<string, unknown>, typeof req.query["runId"] === "string" ? req.query["runId"] : undefined));
  }),
);
