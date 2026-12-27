/**
 * An approved call to one of our own write tools (xyne-claw-shared own-write-tools.ts), ready to
 * run. Its card carries free text as `sealed:r_…`; the data plane opens it on the approver's
 * device signature over exactly these params. The opened params stay in memory: cards, logs and
 * stored rows keep the sealed ones.
 */
import { hasSealedText } from "xyne-claw-shared/text-refs";
import { agentRepository } from "../repositories/index.js";
import { DataPlaneError, openOwnToolCall, type HeldOwner } from "./data-plane.js";
import { errMsg } from "./errors.js";
import { createLogger } from "../logger.js";

const log = createLogger("own-tool-call");

/** `madeIn`: the conversation the sealed texts were written in, when there were any. */
export type OpenedCall = { ok: true; params: Record<string, unknown>; madeIn?: HeldOwner } | { ok: false; error: string; reason?: string };

export async function openApprovedCall(call: {
  tool: string;
  params: Record<string, unknown>;
  /** The Claw user the call was made for, and their org. */
  userId: string;
  orgId: string | null | undefined;
  deviceSignature: string | undefined;
  /** What the signature names: the conversation and agent of the call, as its card does. */
  conversation: string | undefined;
  agent: string | undefined;
  subagent?: string | undefined;
}): Promise<OpenedCall> {
  const { tool, params, userId, orgId, deviceSignature, conversation, agent, subagent } = call;
  if (!hasSealedText(params)) return { ok: true, params };
  if (!deviceSignature) return { ok: false, reason: "device-signature-required", error: "Approve this action from a browser that can sign it." };
  const row = agent && orgId ? await agentRepository.findBySlug(agent, orgId) : null;
  if (!row || !conversation) return { ok: false, error: "This action's text can't be opened here. Ask for it again." };
  try {
    const madeIn = { orgId: row.orgId, userId, agentId: row.id, conversationId: conversation };
    return { ok: true, madeIn, params: await openOwnToolCall(madeIn, { tool, params, deviceSignature, conversation, agent, subagent }) };
  } catch (err) {
    const reason = err instanceof DataPlaneError && err.status < 500 ? err.reason : undefined;
    log.warn(`[own-tool-call] ${tool} not opened for ${userId}: ${reason ?? errMsg(err)}`);
    if (reason && /^(device-|signature-)/.test(reason)) return { ok: false, reason, error: "Approve this action from a browser that can sign it." };
    return { ok: false, error: reason ? "This action's text can't be opened any more. Ask for it again." : "Couldn't open this action's text just now. Try again." };
  }
}
