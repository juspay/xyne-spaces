import { CONFIG } from "../config.js";
import {
  streamDispatcher,
  consumeAlreadyOpenStream,
  type ClawStreamHandlers,
  type StreamArtifactContext,
  type ConsumeClawStreamResult,
} from "./consume-claw-stream.js";
import { createLogger } from "../logger.js";
import { serviceAuthHeaders } from "./service-assertion.js";

const log = createLogger("run");

const RUN_RETRY_DELAY_MS = 250;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function collectErrorCodes(err: unknown): string[] {
  const codes: string[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    if (typeof value === "object") {
      const maybe = value as { code?: unknown; cause?: unknown; errors?: unknown };
      if (typeof maybe.code === "string") codes.push(maybe.code);
      visit(maybe.cause);
      if (Array.isArray(maybe.errors)) {
        for (const child of maybe.errors) visit(child);
      }
    }
  };
  visit(err);
  return codes;
}

function isConnectionRefusedClassError(err: unknown): boolean {
  const codes = collectErrorCodes(err);
  return codes.includes("ECONNREFUSED") || codes.includes("EAI_AGAIN");
}

export async function fetchClawRunWithRetry(init: RequestInit, label: string): Promise<globalThis.Response> {
  let retried = false;
  for (;;) {
    try {
      const url = `${CONFIG.xyneClawUrl}/run`;
      const response = await fetch(url, {
        ...init,
        // A fresh service assertion per attempt: each is single use.
        headers: { ...((init.headers ?? {}) as Record<string, string>), ...serviceAuthHeaders("xyne-claw", init.method ?? "POST", url) },
        // `dispatcher` is an undici extension not in the DOM RequestInit type.
        dispatcher: streamDispatcher,
      } as unknown as RequestInit);
      if (response.status === 503 && !retried) {
        retried = true;
        log.warn(`[run] proxy: retrying claw /run once after 503 (${label})`);
        await sleep(RUN_RETRY_DELAY_MS);
        continue;
      }
      return response;
    } catch (err) {
      if (!retried && isConnectionRefusedClassError(err)) {
        retried = true;
        log.warn(
          `[run] proxy: retrying claw /run once after ${collectErrorCodes(err).join(",") || "connection refusal"} (${label})`,
        );
        await sleep(RUN_RETRY_DELAY_MS);
        continue;
      }
      throw err;
    }
  }
}

/**
 * Open claw's SSE for an already-prepared run and consume it, without the
 * loopback through our own /internal/run.
 *
 * Deliberately built on fetchClawRunWithRetry above rather than a bare fetch:
 * the loopback this replaces retried once on a 503 or a refused connection
 * INSIDE the proxy, so going direct would otherwise lose a retry the callers
 * have always had. The status and empty-body errors are thrown in the same shape
 * consumeClawStream throws them, so a caller's existing catch still matches.
 *
 * Auth is NOT the caller's problem: fetchClawRunWithRetry signs a fresh
 * single-use service assertion per attempt.
 */
export async function streamClawRunDirect(opts: {
  /** prepared.forwardBody — what the proxy would have sent on. */
  body: Record<string, unknown>;
  handlers: ClawStreamHandlers;
  label: string;
  signal?: AbortSignal | undefined;
  onSeqGap?: ((expected: number, got: number) => void) | undefined;
  artifactContext?: StreamArtifactContext | undefined;
}): Promise<ConsumeClawStreamResult> {
  const response = await fetchClawRunWithRetry(
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(opts.body),
      ...(opts.signal ? { signal: opts.signal } : {}),
    } as unknown as RequestInit,
    opts.label,
  );
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Claw SSE upstream returned ${response.status}: ${text.slice(0, 500)}`);
  }
  if (!response.body) {
    throw new Error("Claw SSE response has no body");
  }
  return consumeAlreadyOpenStream(
    response.body as ReadableStream<Uint8Array>,
    opts.handlers,
    opts.onSeqGap,
    opts.artifactContext,
  );
}
