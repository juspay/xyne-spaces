import { clearQueue, peekQueue, queueDepth } from "../message-queue.js";
import { refreshQueueNotice } from "../queue-notice.js";
import type { WebhookCommandCtx } from "./context.js";
import { notice, pluralize, systemNote } from "../notice-format.js";
import { hasAnyMarker } from "xyne-claw-shared/text-refs";

// ── /queue ── show messages waiting behind the active run, then stop.
export async function handleQueueShow(ctx: WebhookCommandCtx): Promise<void> {
  const { agent, payload } = ctx;
  const convId = payload.conversationId;
  const depth = convId ? await queueDepth(convId, agent.slug) : 0;
  const waiting = convId ? await peekQueue(convId, agent.slug) : [];
  const lines =
    depth === 0
      ? [systemNote("**Message queue** — nothing is waiting behind the current run.")]
      : [
          notice("Message queue.", `${pluralize(depth, "message")} waiting behind the active run.`),
          "",
          ...waiting.map((m, i) => {
            // A queued run's task (an automation's, a recovered run's) is a marker: it has no preview.
            if (hasAnyMarker(m.task)) return `${i + 1}. (queued task)`;
            const preview = m.task.replace(/\s+/g, " ").slice(0, 80);
            return `${i + 1}. ${preview}${m.task.length > 80 ? "…" : ""}`;
          }),
        ];
  await ctx.reply(lines.join("\n"), "Failed to post /queue reply");
}

// ── /queue clear ── drop the messages waiting behind the active run. Does
// NOT stop the current run (that's /stop) — the active run keeps going and
// will simply have nothing to drain when it finishes.
export async function handleQueueClear(ctx: WebhookCommandCtx): Promise<void> {
  const { agent, payload } = ctx;
  const convId = payload.conversationId;
  const dropped = convId ? await clearQueue(convId, agent.slug) : [];
  if (dropped.some((m) => m.resultForwardUrl)) {
    const { failQueuedAutomations } = await import("../../routes/webhook.js");
    await failQueuedAutomations(dropped, "removed from the queue");
  }
  const discarded = dropped.length;
  if (convId) await refreshQueueNotice({ conversationId: convId, agentSlug: agent.slug }, { kind: "cleared", discarded });
  const reply =
    discarded > 0
      ? notice(
          "Queue cleared.",
          `Dropped ${pluralize(discarded, "waiting message")}. The current run continues.`,
        )
      : systemNote("The queue is already empty.");
  await ctx.reply(reply, "Failed to post /queue clear reply");
}
