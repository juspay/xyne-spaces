/**
 * Claude ties each thinking block to what came before it: the system prompt, the tool list and
 * the messages. A run changes those on purpose: `load-tools` adds tools, compaction rewrites
 * older messages, and a follow-up turn has its own system prompt. By default Claude may then
 * refuse the whole request; `prefix_mismatch_behavior: "drop_block"` has it leave out the
 * thinking that no longer fits and answer. With nothing changed, nothing is dropped.
 *
 * Needs the beta header, and adaptive thinking on the request: with thinking off the setting is a 400.
 * https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
 */

import type { Api, AssistantMessageEventStream, Context, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { ANTHROPIC_USER_PROVIDER, withAnthropicBeta } from "./model-speed.js";

export const THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01";

/** Models that check their thinking against what came before it: Fable and Mythos from 5.1, the others from 5.5. */
export function checksEarlierThinking(modelId: string | undefined): boolean {
  const m = /^claude-(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec((modelId ?? "").trim());
  if (!m) return false;
  const major = Number(m[2]);
  const minor = Number(m[3] ?? 0);
  return major > 5 || (major === 5 && minor >= (/^(fable|mythos)$/i.test(m[1]!) ? 1 : 5));
}

type StreamAgent = {
  streamFn: (model: Model<Api>, context: Context, options?: SimpleStreamOptions) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;
};

/** Wrap the session's streamFn; the model is checked on every call, as a run can switch models. */
export function dropOutdatedThinking(agent: StreamAgent): void {
  const baseStreamFn = agent.streamFn;
  agent.streamFn = (model, context, options) => {
    if (model.api !== "anthropic-messages" || model.provider !== ANTHROPIC_USER_PROVIDER || !checksEarlierThinking(model.id)) {
      return baseStreamFn(model, context, options);
    }
    const baseOnPayload = options?.onPayload;
    return baseStreamFn(model, context, {
      ...options,
      headers: { ...options?.headers, "anthropic-beta": withAnthropicBeta(options?.headers?.["anthropic-beta"], options?.apiKey, THINKING_BINDING_BETA) },
      onPayload: async (payload, payloadModel) => {
        const next = ((await baseOnPayload?.(payload, payloadModel)) ?? payload) as { thinking?: { type?: string } };
        if (next.thinking?.type !== "adaptive") return next;
        return { ...next, thinking: { ...next.thinking, block_binding: { prefix_mismatch_behavior: "drop_block" } } };
      },
    });
  };
}
