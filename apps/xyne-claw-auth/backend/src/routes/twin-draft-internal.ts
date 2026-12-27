import { Router, type NextFunction, type Request, type Response } from "express";
import { twinDeliveryParts } from "xyne-claw-shared";
import { recordTwinApprovalOutcome } from "../services/twinResponseFeedback.js";
import { resolveCanonicalUserIdOrSelf } from "../lib/users-jit.js";
import { createLogger } from "../logger.js";
import { guard } from "../acl/guard.js";
import { enterAs } from "../acl/principal.js";
import { userPrincipal } from "../acl/identity.js";
import { delegatedPerson } from "../middleware/require-auth.js";

const log = createLogger("twin-draft");

/**
 * S2S endpoint for the in-thread Digital Twin reply draft. Spaces owns the draft and, when its
 * owner approves, sends the reply itself; it then tells claw-auth what the owner decided
 * (`approved` | `decline`), which is recorded for the Twin's daily learning. Mounted under
 * requireSpacesService, so only Spaces (by its service assertion) reaches it. Who decided comes from
 * Spaces' delegation token, must be the draft's owner, and the feedback is recorded as them.
 */
export const twinDraftInternalRouter = Router();

/** The person Spaces' delegation names must be the draft's owner (in its workspace, when the token names one); the rest runs as them. */
async function actAsDraftOwner(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const person = await delegatedPerson(req);
    if (typeof person === "string") {
      if (person === "unavailable") res.status(503).json({ error: "Service authentication unavailable" });
      else res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const draft = ((req.body ?? {}) as { draft?: ForwardedDraft }).draft;
    const ownerId = draft?.mentionedUserId ?? draft?.ownerUserId ?? "";
    if (!ownerId) {
      next(); // the handler answers the incomplete draft
      return;
    }
    if (person.spacesUserId !== ownerId || (person.workspaceId && person.workspaceId !== draft?.workspaceId)) {
      log.error(`[twin-draft] unauthorized: actor ${person.spacesUserId} != owner ${ownerId}`);
      res.status(403).json({ error: "Unauthorized" });
      return;
    }
    const owner = await resolveCanonicalUserIdOrSelf(ownerId, draft?.workspaceId);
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
  sourceMessageId?: string;
  mentionedUserId?: string;
  ownerUserId?: string;
  workspaceId?: string;
  channelName?: string;
  incomingTask?: string;
  agentSlug?: string;
}

twinDraftInternalRouter.post("/action", guard({ who: ["service:xyne-spaces"] }), actAsDraftOwner, async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as {
    action?: unknown;
    editedMessage?: unknown;
    draft?: ForwardedDraft;
  };
  const action = body.action;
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

  // The row recordTwinApprovalOutcome reads. twinResponseFeedback is Claw-owned and keyed by the
  // CANONICAL Claw user; ownerId is the raw Spaces id from the draft. A draft without a
  // destinationKind records NULL.
  const feedbackData: Record<string, unknown> = {
    mentionedUserId: await resolveCanonicalUserIdOrSelf(ownerId, draft.workspaceId),
    targetChannelId: draft.channelId,
    targetConversationId: draft.conversationId,
    sourceMessageId: draft.sourceMessageId,
    messageContent: draft.message,
    deliveryAction: draft.action ?? "reply",
    deliveryEmoji: draft.emoji,
    destinationKind: draft.destinationKind,
    channelName: draft.channelName,
    incomingTask: draft.incomingTask,
    agentSlug: draft.agentSlug,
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
