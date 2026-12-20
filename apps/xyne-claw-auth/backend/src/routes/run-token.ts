/**
 * POST /claw/api/v1/sessions/:sessionId/run-token
 *   the runtime calls it when a queued run starts with too little of its token's 6 h left for
 *   its deadline, and runs with the token returned (lib/session-tokens.ts refreshRunToken).
 *
 * Who may call : only the runtime, with its signed service proof (requireRuntime) and the run's
 * own token (x-session-token), which may have expired while the run was queued.
 *
 * Response { token }, or 401 when the token isn't this run's own 6 h token or is too old to refresh.
 */
import { Router, type Request, type Response } from "express";
import { refreshRunToken } from "../lib/session-tokens.js";
import { requireRuntime } from "../lib/service-assertion.js";
import { guard } from "../acl/guard.js";
import { createLogger } from "../logger.js";

const log = createLogger("run-token");
const router = Router();

// The run's own token is checked against :sessionId by refreshRunToken.
router.post("/:sessionId/run-token", requireRuntime, guard({ who: ["service:xyne-claw", "service:xyne-claw-auth"] }), (req: Request<{ sessionId: string }>, res: Response) => {
  const raw = req.headers["x-session-token"];
  const out = refreshRunToken(typeof raw === "string" ? raw : undefined, req.params.sessionId);
  if ("refused" in out) {
    log.warn(`[run-token] refused session=${JSON.stringify(req.params.sessionId)} reason=${out.refused}`);
    res.status(401).json({ success: false, error: "Invalid or expired session token" });
    return;
  }
  res.json({ success: true, token: out.token });
});

export { router as runTokenRouter };
