import { errMsg } from "../errors.js";
import { CommandFailed, commandRefused, type WebhookCommandCtx } from "./context.js";
import { clearSession } from "../run-control.js";
import { commandProof } from "../data-plane.js";

// ── /clear ── wipe this thread's agent session in claw-pod, then ack and
// stop. The agent forgets all prior context; the next message starts fresh.
export async function handleClear(ctx: WebhookCommandCtx): Promise<void> {
  const { agent, payload, log } = ctx;
  let cleared = false;
  let status = 0;
  let refused = "";
  try {
    const r = await clearSession({
      userId: payload.userId,
      conversationId: payload.conversationId,
      agentSlug: agent.slug,
      ...(ctx.signed ? { signed: commandProof(ctx.signed, agent, payload.userId, payload.conversationId) } : {}),
    });
    status = r.status;
    refused = String((r.body as { error?: unknown } | undefined)?.error ?? "");
    cleared = status < 400;
  } catch (err) {
    log.warn("Failed to clear claw session", { error: errMsg(err) });
  }
  if (ctx.signed && status === 403) throw commandRefused(refused);
  await ctx.reply(
    cleared
      ? "Cleared this thread's context — I'll start fresh on your next message."
      : "Couldn't clear the conversation context. Please try again.",
    "Failed to post /clear reply",
  );
  if (ctx.signed && !cleared) throw new CommandFailed(`clear-session: ${status}`);
}
