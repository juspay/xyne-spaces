/**
 * Server-side replay of one eval turn against an agent.
 *
 * Starts the run in-process (lib/run-control.ts) for the eval's user and reads
 * its event stream to the final `done` event. Returns the agent's answer +
 * reasoning + tool calls for the turn result.
 */
import { revealForDelivery } from "../lib/reveal-answer.js";
import { consumeRunStream } from "../lib/run-control.js";

export interface ReplayResult {
  content: string;
  status: "completed" | "failed" | "cancelled";
  reasoning: string;
  toolInvocations: unknown[];
  sessionId?: string;
}

const REPLAY_TIMEOUT_MS = Number(process.env["EVAL_REPLAY_TIMEOUT_MS"] ?? 600_000);

export async function replayTurn(
  slug: string,
  message: string,
  conversationId: string,
  userId: string,
  providerOverride?: { provider: string; model?: string },
  abortSignal?: AbortSignal,
  switches: { optimizations?: string | undefined } = {},
): Promise<ReplayResult> {
  const timeout = AbortSignal.timeout(REPLAY_TIMEOUT_MS);
  const signal = abortSignal ? AbortSignal.any([timeout, abortSignal]) : timeout;

  let reasoning = "";
  const tools: unknown[] = [];
  let sessionId: string | undefined;
  const streamed = await consumeRunStream(
    {
      task: message,
      agentSlug: slug,
      conversationId,
      ...(providerOverride ? { providerOverride } : {}),
      ...(switches.optimizations ? { optimizations: switches.optimizations } : {}),
    },
    // Called from the eval worker, which has no request: the replay is this person's run.
    { userId, background: true },
    {
      signal,
      handlers: {
        onStarted: (sid) => { sessionId = sid; },
        onReasoning: (_sid, delta) => { reasoning += delta; },
        onInvocation: (_sid, toolInvocation) => { tools.push(toolInvocation); },
      },
    },
  );

  if (!streamed.result) throw new Error(`no reply received from the run (${streamed.errorReason ?? streamed.lastEventName ?? "no events"})`);
  const done = (await revealForDelivery(sessionId, streamed.result)) as { result?: unknown; status?: string };
  const status: ReplayResult["status"] =
    done.status === "completed" ? "completed" : done.status === "cancelled" ? "cancelled" : "failed";
  return {
    content: typeof done.result === "string" ? done.result : "",
    status,
    reasoning,
    toolInvocations: tools,
    ...(sessionId ? { sessionId } : {}),
  };
}
