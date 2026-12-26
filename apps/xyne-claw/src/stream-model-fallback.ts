import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { createLogger } from "./logger.js";
import { errorCode } from "xyne-claw-shared";
import { metric } from "./metrics.js";

const log = createLogger("model-fallback");

type StreamFn = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

type StreamAgent = { streamFn: StreamFn };

export interface StreamModelFallbackOptions {
  label: string;
  onFallback?: (reason: string) => void;
}

function errorText(event: Extract<AssistantMessageEvent, { type: "error" }>): string {
  return event.error.errorMessage ?? "provider error";
}

function errorMessage(model: Model<Api>, message: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage: message,
    timestamp: Date.now(),
  };
}

/** What failed, as text for onFallback and as it was thrown for the log. */
type PrimaryFailure = { reason: string; error: unknown };

export function installStreamModelFallback(
  agent: StreamAgent,
  primary: Model<Api>,
  fallback: Model<Api>,
  opts: StreamModelFallbackOptions,
): void {
  const base = agent.streamFn;
  let degraded = false;

  const switchToFallback = ({ reason, error }: PrimaryFailure): void => {
    if (degraded) return;
    degraded = true;
    log.warn(`[${opts.label}] ${primary.id} failed before output (${errorCode(error)}) — falling back to ${fallback.id} for the rest of this session`);
    metric.count("subagent_model_fallback", { from: primary.id, to: fallback.id });
    opts.onFallback?.(reason);
  };

  agent.streamFn = (model, context, options) => {
    if (model.id !== primary.id || model.provider !== primary.provider) {
      return base(model, context, options);
    }
    if (degraded) return base(fallback, context, options);

    const out = createAssistantMessageEventStream();

    const drain = async (iterator: AsyncIterator<AssistantMessageEvent>): Promise<void> => {
      for (let next = await iterator.next(); !next.done; next = await iterator.next()) out.push(next.value);
    };

    const tryPrimary = async (): Promise<PrimaryFailure | null> => {
      const held: AssistantMessageEvent[] = [];
      try {
        const iterator = (await base(model, context, options))[Symbol.asyncIterator]();
        for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
          const event = next.value;
          if (event.type === "start") {
            held.push(event);
            continue;
          }
          if (event.type === "error" && event.reason === "error" && !options?.signal?.aborted) {
            const reason = errorText(event);
            return { reason, error: reason };
          }
          for (const h of held) out.push(h);
          out.push(event);
          await drain(iterator);
          return null;
        }
        for (const h of held) out.push(h);
        return null;
      } catch (err) {
        if (options?.signal?.aborted) return null;
        return { reason: err instanceof Error ? err.message : String(err), error: err };
      }
    };

    void (async () => {
      const failure = await tryPrimary();
      if (failure !== null) {
        switchToFallback(failure);
        await drain((await base(fallback, context, options))[Symbol.asyncIterator]());
      }
    })()
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        log.error(`[${opts.label}] fallback stream failed: ${errorCode(err)}`);
        out.push({ type: "error", reason: "error", error: errorMessage(fallback, message) });
      })
      .finally(() => out.end());

    return out;
  };
}
