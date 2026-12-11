/**
 * POST /claw/api/v1/approval-retry  { token, deviceSignature }
 *
 * The sender approved their browser from the agent's "passkey required" reply (lib/approval-retry.ts):
 * start the mention the data plane refused, with the signature their browser just made for its
 * conversation. Browser sessions only, and only the mention's sender.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { returnApprovalRetry, takeApprovalRetry } from "../lib/approval-retry.js";
import { resumeXyneAiContinuation } from "../lib/xyne-ai-continuation.js";
import { rerun } from "../queue/provider-retry-worker.js";
import { verifiedUser } from "../middleware/require-auth.js";
import { createLogger } from "../logger.js";
import { setSession } from "../lib/session-context.js";
import { errMsg } from "../lib/errors.js";

const log = createLogger("approval-retry");
const router = Router();

const Body = z.object({
  token: z.string().uuid(),
  deviceSignature: z.string().min(1).max(4096),
});

router.post("/", async (req: Request, res: Response) => {
  const user = verifiedUser(req);
  if (!user) {
    res.status(401).json({ success: false, error: "Authentication required" });
    return;
  }
  if (user.via !== "session") {
    res.status(403).json({ success: false, error: "browser-session-required" });
    return;
  }
  const body = Body.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ success: false, error: "invalid-body" });
    return;
  }
  const kept = await takeApprovalRetry(body.data.token, user.userId);
  if (!kept) {
    res.status(404).json({ success: false, error: "not-found" });
    return;
  }
  const { retry, context } = kept;
  const started = await rerun({ ...retry, runApproval: body.data.deviceSignature });
  if (!started.ok) {
    log.warn(`[approval-retry] refused conv=${retry.conversationId}: ${started.error}`);
    await returnApprovalRetry(body.data.token, kept).catch(() => {});
    res.status(started.status || 502).json({ success: false, error: started.error });
    return;
  }
  // Where the run's answer goes (the result and progress callbacks look it up by session).
  if (context) {
    await setSession(started.sessionId, { ...context, runApproval: body.data.deviceSignature }).catch((err) =>
      log.warn(`[approval-retry] session context not saved session=${started.sessionId}: ${errMsg(err)}`),
    );
  }
  log.info(`[approval-retry] started session=${started.sessionId} conv=${retry.conversationId}`);
  res.json({ success: true, sessionId: started.sessionId });
});

/**
 * POST /claw/api/v1/approval-retry/ai-continuation  { assistantMessageId, deviceSignature }
 *
 * The /ai counterpart of the route above. A card's answers are continued by a run the
 * server starts, which carries no browser signature, so the data plane refuses it
 * (lib/xyne-ai-continuation.ts parks it). The user's browser signs for the conversation and
 * resumes it here, onto the same assistant row. Browser sessions only, and only its owner.
 */
const ContinuationBody = z.object({
  assistantMessageId: z.string().min(1).max(128),
  deviceSignature: z.string().min(1).max(4096),
});

router.post("/ai-continuation", async (req: Request, res: Response) => {
  const user = verifiedUser(req);
  if (!user) {
    res.status(401).json({ success: false, error: "Authentication required" });
    return;
  }
  if (user.via !== "session") {
    res.status(403).json({ success: false, error: "browser-session-required" });
    return;
  }
  const body = ContinuationBody.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ success: false, error: "invalid-body" });
    return;
  }
  const resumed = await resumeXyneAiContinuation({
    assistantMessageId: body.data.assistantMessageId,
    userId: user.userId,
    deviceSignature: body.data.deviceSignature,
  });
  if (!resumed.ok) {
    res.status(resumed.status).json({ success: false, error: resumed.error });
    return;
  }
  log.info(`[approval-retry] ai continuation resumed message=${body.data.assistantMessageId}`);
  res.json({ success: true });
});

export { router as approvalRetryRouter };
