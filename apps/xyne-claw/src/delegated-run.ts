/**
 * delegated-run.ts — records an A2A delegation as a first-class run.
 *
 * A `call-agent` callee runs in-process here, never passing through claw-auth's
 * `startRun`, so without these it leaves no row in the runs panel. Best-effort:
 * bookkeeping must never fail a delegation.
 */

import { SERVER } from "./config.js";
import { createLogger } from "./logger.js";
import type { LatencyMetrics, TokenUsage, ToolInvocation } from "./debug/index.js";
import type { LlmCallStat } from "./llm-turn-stats.js";
import { clawAuthHeaders } from "./run-credentials.js";
import { internalFetch } from "./safe-fetch.js";
import { putTexts, requireRun } from "./data-plane.js";
import { refOf } from "./markers.js";

const log = createLogger("delegated-run");

const REPORT_TIMEOUT_MS = 10_000;

export interface DelegatedRunStart {
  sessionId: string;
  userId: string;
  agentSlug: string;
  task: string;
  /** The callee's OWN thread — never the caller's. Its transcript lives here,
   *  so this is what the runs panel opens. */
  conversationId: string;
  parentSessionId: string;
  parentAgentSlug?: string | undefined;
  parentToolCallId: string;
}

export interface DelegatedRunFinish {
  sessionId: string;
  status: "completed" | "failed" | "cancelled";
  result?: string | undefined;
  error?: string | undefined;
  provider?: string | undefined;
  model?: string | undefined;
  toolsUsed?: string[] | undefined;
  toolInvocations?: ToolInvocation[] | undefined;
  tokenUsage?: TokenUsage | undefined;
  latency?: LatencyMetrics | undefined;
  /** Per-LLM-call series for the callee's own loop. */
  llmCalls?: LlmCallStat[] | undefined;
}

async function post(path: string, body: unknown): Promise<void> {
  const base = SERVER.authServiceUrl.replace(/\/+$/, "");
  const url = `${base}/claw/api/v1/internal/delegated-run/${path}`;
  const res = await internalFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...clawAuthHeaders("POST", url),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/** Opens the child's row as "running" so the panel shows it while it works. */
export async function reportDelegatedRunStart(input: DelegatedRunStart): Promise<void> {
  // The row holds the task as a marker (G4): sealed in the caller's run, which the callee shares.
  const start = async () => post("start", { ...input, task: refOf(input.task) ? input.task : (await putTexts(requireRun(), [input.task]))[0]!.marker });
  await start().catch((err: unknown) => {
    log.warn(`start failed for ${input.agentSlug}: ${err instanceof Error ? err.message : String(err)}`);
  });
}

/** Closes the child's row with the same payload a top-level run reports. */
export async function reportDelegatedRunFinish(input: DelegatedRunFinish): Promise<void> {
  await post("finish", input).catch((err: unknown) => {
    log.warn(`finish failed for ${input.sessionId}: ${err instanceof Error ? err.message : String(err)}`);
  });
}
