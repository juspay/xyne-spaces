/**
 * POST /claw/api/v1/approval-retry  { token, deviceSignature }
 *
 * The sender approved their browser from the agent's "passkey required" reply (lib/approval-retry.ts):
 * start the mention the data plane refused, with the signature their browser just made for its
 * conversation and message. Browser sessions only, and only the mention's sender.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { returnApprovalRetry, takeApprovalRetry } from "../lib/approval-retry.js";
import { rerun } from "../queue/provider-retry-worker.js";
import { verifiedUser } from "../middleware/require-auth.js";
import { createLogger } from "../logger.js";
import { setSession } from "../lib/session-context.js";
import { errMsg } from "../lib/errors.js";
import { guard } from "../acl/guard.js";
import { principalOf, type PersonPrincipal } from "../acl/principal.js";

const log = createLogger("approval-retry");
const router = Router();

const Body = z.object({
  token: z.string().uuid(),
  deviceSignature: z.string().min(1).max(4096),
});

router.post("/", guard({ who: ["user"] }), async (req: Request, res: Response) => {
  if (verifiedUser(req)?.via !== "session") {
    res.status(403).json({ success: false, error: "browser-session-required" });
    return;
  }
  const body = Body.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ success: false, error: "invalid-body" });
    return;
  }
  // The token is the sender's alone: anyone else's call finds nothing.
  const kept = await takeApprovalRetry(body.data.token, (principalOf(req) as PersonPrincipal).ids);
  if (!kept) {
    res.status(404).json({ success: false, error: "not-found" });
    return;
  }
  const { retry, context } = kept;
  // The signature names the mention's conversation and message (`retry.message`).
  const started = await rerun(retry, body.data.deviceSignature);
  if (!started.ok) {
    log.warn(`[approval-retry] refused conv=${retry.conversationId}: ${started.error}`);
    await returnApprovalRetry(body.data.token, kept).catch(() => {});
    res.status(started.status || 502).json({ success: false, error: started.error });
    return;
  }
  // Where the run's answer goes (the result and progress callbacks look it up by session).
  if (context) {
    await setSession(started.sessionId, {
      ...context,
      runApproval: body.data.deviceSignature,
      ...(retry.message ? { runMessage: retry.message } : {}),
    }).catch((err) =>
      log.warn(`[approval-retry] session context not saved session=${started.sessionId}: ${errMsg(err)}`),
    );
  }
  log.info(`[approval-retry] started session=${started.sessionId} conv=${retry.conversationId}`);
  res.json({ success: true, sessionId: started.sessionId });
});

export { router as approvalRetryRouter };
