import { Router, type NextFunction, type Request, type Response } from "express";
import { twinDeliveryParts } from "xyne-claw-shared";
import { recordTwinApprovalOutcome } from "../services/twinResponseFeedback.js";
import { resolveCanonicalUserIdOrSelf } from "../lib/users-jit.js";
import { createLogger } from "../logger.js";
import { guard } from "../acl/guard.js";
import { enterAs } from "../acl/principal.js";
import { userPrincipal } from "../acl/identity.js";

const log = createLogger("twin-draft");

/**
 * S2S endpoint for the in-thread Digital Twin reply draft. Spaces owns the draft and, when its
 * owner approves, sends the reply itself; it then tells claw-auth what the owner decided
 * (`approved` | `decline`), which is recorded for the Twin's daily learning. Mounted under
 * requireSpacesService, so only Spaces (by its service assertion) reaches it, and the feedback is
 * recorded as the draft's owner.
 */
export const twinDraftInternalRouter = Router();

/** When Spaces names the draft's own owner as the actor, the rest runs as them; else the handler refuses. */
async function actAsDraftOwner(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const body = (req.body ?? {}) as { actorUserId?: unknown; draft?: ForwardedDraft };
    const ownerId = body.draft?.mentionedUserId ?? body.draft?.ownerUserId ?? "";
    if (!ownerId || body.actorUserId !== ownerId) {
      next();
      return;
    }
    const owner = await resolveCanonicalUserIdOrSelf(ownerId, body.draft?.workspaceId);
    enterAs(req, await userPrincipal(owner, undefined, [ownerId]), next);
  } catch (err) {
    next(err);
  }
}

/** The draft shape Spaces forwards (mirrors its TwinReplyDraft). */
interface ForwardedDraft {
  conversationId?: string;
  channelId?: string;
  action?: string;
  message?: string;
  emoji?: string;
  destinationKind?: string;
  destinationChannelId?: string;
  destinationConversationId?: string;
  destinationUserId?: string;
  sourceMessageId?: string;
  mentionedUserId?: string;
  ownerUserId?: string;
  workspaceId?: string;
  senderId?: string;
  channelName?: string;
  incomingTask?: string;
}

twinDraftInternalRouter.post("/action", guard({ who: ["service:xyne-spaces"] }), actAsDraftOwner, async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as {
    action?: unknown;
    actorUserId?: unknown;
    editedMessage?: unknown;
    draft?: ForwardedDraft;
  };
  const action = body.action;
  const actorUserId = typeof body.actorUserId === "string" ? body.actorUserId : "";
  const editedMessage = typeof body.editedMessage === "string" ? body.editedMessage : undefined;
  const draft = body.draft ?? {};

  if (action !== "approved" && action !== "decline") {
    res.status(400).json({ error: "action must be approved | decline" });
    return;
  }
  const ownerId = draft.mentionedUserId ?? draft.ownerUserId ?? "";
  if (!ownerId || !draft.workspaceId || !draft.conversationId || !draft.channelId) {
    res.status(400).json({ error: "draft is missing required fields" });
    return;
  }
  // Defense in depth: the actor must be the draft's owner (Spaces already
  // owner-scoped the read; this fails closed if that ever regresses).
  if (!actorUserId || actorUserId !== ownerId) {
    log.error(`[twin-draft] unauthorized: actor ${actorUserId || "(none)"} != owner ${ownerId}`);
    res.status(403).json({ error: "Unauthorized" });
    return;
  }

  // The row recordTwinApprovalOutcome reads. twinResponseFeedback is Claw-owned and keyed by the
  // CANONICAL Claw user; ownerId is the raw Spaces id from the draft. A draft without a
  // destinationKind records NULL.
  const feedbackData: Record<string, unknown> = {
    mentionedUserId: await resolveCanonicalUserIdOrSelf(ownerId, draft.workspaceId),
    workspaceId: draft.workspaceId,
    targetChannelId: draft.channelId,
    targetConversationId: draft.conversationId,
    sourceMessageId: draft.sourceMessageId,
    messageContent: draft.message,
    deliveryAction: draft.action ?? "reply",
    deliveryEmoji: draft.emoji,
    destinationKind: draft.destinationKind,
    destinationChannelId: draft.destinationChannelId,
    destinationConversationId: draft.destinationConversationId,
    destinationUserId: draft.destinationUserId,
    senderId: draft.senderId,
    channelName: draft.channelName,
    incomingTask: draft.incomingTask,
  };

  if (action === "decline") {
    void recordTwinApprovalOutcome(feedbackData, "declined");
  } else {
    const replied = twinDeliveryParts(feedbackData["deliveryAction"]).message;
    const original = replied ? (draft.message ?? "").trim() : "";
    const final = (replied && editedMessage?.trim()) || original;
    void recordTwinApprovalOutcome(feedbackData, final === original ? "accepted" : "accepted_edited", final);
  }
  log.info(`[twin-draft] ${action} by ${ownerId} (msg ${draft.sourceMessageId ?? "(none)"})`);
  res.json({ ok: true });
});
