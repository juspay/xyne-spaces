import { errMsg } from "../errors.js";
import type { WebhookCommandCtx } from "./context.js";
import { clearSession } from "../run-control.js";

// ── /clear ── wipe this thread's agent session in claw-pod, then ack and
// stop. The agent forgets all prior context; the next message starts fresh.
export async function handleClear(ctx: WebhookCommandCtx): Promise<void> {
  const { agent, payload, log } = ctx;
  let cleared = false;
  try {
    const r = await clearSession({ userId: payload.userId, conversationId: payload.conversationId, agentSlug: agent.slug });
    cleared = r.status < 400;
  } catch (err) {
    log.warn("Failed to clear claw session", { error: errMsg(err) });
  }
  await ctx.reply(
    cleared
      ? "Cleared this thread's context — I'll start fresh on your next message."
      : "Couldn't clear the conversation context. Please try again.",
    "Failed to post /clear reply",
  );
}
