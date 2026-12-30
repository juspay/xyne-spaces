/**
 * POST /claw/api/v1/approval-retry  { token, deviceSignature }
 *
 * The sender approved their browser from the agent's "passkey required" reply (lib/approval-retry.ts):
 * start the mention the data plane refused, with the signature their browser just made for its
 * conversation and message, or carry out the control command it signed. Browser sessions only, and only the mention's sender.
 */
import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { returnApprovalRetry, RUN_APPROVAL_REQUIRED, takeApprovalRetry } from "../lib/approval-retry.js";
import { rerun } from "../queue/provider-retry-worker.js";
import { verifiedUser } from "../middleware/require-auth.js";
import { createLogger } from "../logger.js";
import { setSession } from "../lib/session-context.js";
import { errMsg } from "../lib/errors.js";
import { guard } from "../acl/guard.js";
import { isControlCommand, QUEUE_MESSAGE_COMMAND } from "xyne-claw-shared/task-command-names";
import { signedCommand } from "../lib/data-plane.js";
import { claimOrQueue } from "../lib/conversation-gate.js";
import { publishQueueNotice, queueEventFor } from "../lib/queue-notice.js";
import { toResolvedAgent } from "../lib/resolved-agent.js";
import { CommandFailed, CommandNotApproved, CommandUsed } from "../lib/webhook-commands/context.js";
import { agentRepository } from "../repositories/index.js";
import { principalOf, type PersonPrincipal } from "../acl/principal.js";

const log = createLogger("approval-retry");
const router = Router();

const Body = z.object({
  token: z.string().uuid(),
  deviceSignature: z.string().min(1).max(4096),
});

router.post("/", guard({ who: ["user"] }), async (req: Request, res: Response): Promise<void> => {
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
  const { deviceSignature } = body.data;
  const giveBack = () => returnApprovalRetry(body.data.token, kept).catch(() => {});
  const refuse = async (status: number, error: string) => {
    log.warn(`[approval-retry] not started conv=${retry.conversationId}: ${error}`);
    await giveBack();
    res.status(status).json({ success: false, error });
  };
  const row = await agentRepository.findBySlug(retry.agentSlug, retry.orgId);
  const agent = row && (await toResolvedAgent(row, retry.workspaceId));
  if (!agent) return refuse(404, "agent-not-found");
  const { drainNextQueued, runSignedCommand } = await import("./webhook.js");
  const command = signedCommand(deviceSignature);
  if (command && retry.message && isControlCommand(command)) {
    try {
      await runSignedCommand(agent, retry, { command, deviceSignature, message: retry.message }, log);
    } catch (err) {
      if (err instanceof CommandNotApproved) return refuse(403, RUN_APPROVAL_REQUIRED);
      if (err instanceof CommandFailed) return refuse(502, "command-failed");
      if (err instanceof CommandUsed) {
        // Counted by an earlier press, which may not have carried it out.
        res.status(409).json({ success: false, error: "command-used" });
        return;
      }
      await giveBack();
      throw err;
    }
    res.json({ success: true });
    return;
  }
  // The signature names the mention's conversation and message (`retry.message`). As when a message
  // arrives signed, it waits for the run going on in its conversation.
  let slotToken: string | undefined;
  if (retry.message) {
    const { conversationId, channelId, userId, agentSlug, orgId, task, workspaceId } = retry;
    const gate = await claimOrQueue({
      message: {
        // The message itself may have waited in this queue before.
        eventId: randomUUID(),
        runMessage: retry.message,
        runApproval: deviceSignature,
        conversationId,
        channelId,
        userId,
        agentSlug,
        orgId,
        task,
        eventType: retry.eventType ?? "APP_MENTIONED",
        ...(workspaceId ? { workspaceId } : {}),
        ...(context?.senderSpacesUserId ? { spacesUserId: context.senderSpacesUserId } : {}),
        ...(retry.startedByPerson ? { startedByPerson: true } : {}),
        ...(retry.alreadyPersisted ? { alreadyPersisted: true } : {}),
        ...(retry.mode ? { mode: retry.mode } : {}),
        ...(retry.recordingRefs?.length ? { recordingRefs: retry.recordingRefs } : {}),
        ...(retry.runToolLimit ? { runToolLimit: retry.runToolLimit } : {}),
      },
      explicitQueueOnly: command === QUEUE_MESSAGE_COMMAND,
    });
    if (gate.kind === "queued") {
      await publishQueueNotice({ conversationId, agentSlug, channelId, orgId, spacesAppUserId: agent.spacesAppUserId, bot: agent.bot }, queueEventFor(gate.enq, gate.interrupted));
      if (!gate.accepted) return refuse(409, "queue-full");
      res.json({ success: true });
      return;
    }
    slotToken = gate.slotToken;
  }
  const releaseSlot = async () => {
    if (slotToken) await drainNextQueued(retry.conversationId, retry.agentSlug, slotToken).catch(() => {});
  };
  const started = await rerun(retry, deviceSignature).catch(async (err: unknown) => {
    await releaseSlot();
    await giveBack();
    throw err;
  });
  if (!started.ok) {
    await releaseSlot();
    return refuse(started.status || 502, started.error);
  }
  // Where the run's answer goes (the result and progress callbacks look it up by session).
  if (context) {
    await setSession(started.sessionId, {
      ...context,
      runApproval: deviceSignature,
      ...(retry.message ? { runMessage: retry.message } : {}),
    }).catch((err) =>
      log.warn(`[approval-retry] session context not saved session=${started.sessionId}: ${errMsg(err)}`),
    );
  }
  log.info(`[approval-retry] started session=${started.sessionId} conv=${retry.conversationId}`);
  res.json({ success: true, sessionId: started.sessionId });
});

export { router as approvalRetryRouter };
