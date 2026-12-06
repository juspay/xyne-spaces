import { callbackFetch } from "./safe-fetch.js";
import { errMsg } from "./errors.js";
import { agentRunRepository } from "../repositories/index.js";
import { createLogger } from "../logger.js";

const log = createLogger("run");

import { internalServiceHeaders } from "./internal-service-auth.js";

// Spaces' /webhook/progress only consumes toolInvocation / toolLabel /
// sandboxPreviewUrl — text deltas, reasoning deltas, attachments, and debug
// events are silently dropped. Translating them to localhost POSTs anyway
// stalls the SSE consumer serially behind ~thousands of no-op requests during
// long summarization runs. Detect the Spaces sink by URL suffix and skip the
// noise events at the bridge layer.
export function isSpacesWebhookProgressUrl(url: string | undefined): boolean {
  return !!url && /\/webhook\/progress(?:\?|$)/.test(url);
}

export function isScheduledOrAutomationEvent(eventType: unknown): boolean {
  return eventType === "scheduled_job" || eventType === "automation";
}

function scheduledJobIdFromCallback(callbackUrl: string | undefined): string | undefined {
  if (!callbackUrl) return undefined;
  const match = callbackUrl.match(/\/scheduled-jobs\/([^/]+)\/result(?:\?|$)/);
  return match?.[1];
}

/** How long a headless run (bridge lost, runtime presumed alive) gets to
 *  finalize via its own callback before we declare it dead. Generous — long
 *  interactive runs are the norm; the orphan-finalizer remains the deep
 *  backstop if claw-auth restarts and loses this in-process timer. */
const HEADLESS_FINALIZE_CHECK_MS = Number(process.env["HEADLESS_FINALIZE_CHECK_MS"] ?? 30 * 60 * 1000);

/** The headless early-return trusts the runtime to finalize via callback —
 *  correct when only the PIPE died. When the RUNTIME died (OOM/crash), no
 *  callback ever comes and interactive runs register no run-recovery, so the
 *  row would sit "running" until the slow orphan sweep. This bounded check
 *  posts the synthetic failed callback only if the row is still running
 *  after the window. Best-effort in-process timer. */
export function armHeadlessFinalizeCheck(opts: {
  sessionId: string;
  sessionToken: string;
  callbackUrl: string | undefined;
  conversationId?: string | undefined;
  agentSlug?: string | undefined;
  eventType?: string | undefined;
  fastMode?: boolean | undefined;
}): void {
  const timer = setTimeout(async () => {
    try {
      const run = await agentRunRepository.findBySessionId(opts.sessionId);
      if (!run || run.status !== "running") return;
      log.warn(
        `[run] proxy: headless run never finalized after ${HEADLESS_FINALIZE_CHECK_MS}ms — posting synthetic failure (session=${opts.sessionId})`,
      );
      log.warn(
        `[metric] name=inflight_killed kind=count value=1 cause=headless_never_finalized agent=${opts.agentSlug ?? "unknown"} session=${opts.sessionId}`,
      );
      await postBrokenSseTerminalCallback({
        callbackUrl: opts.callbackUrl,
        sessionId: opts.sessionId,
        sessionToken: opts.sessionToken,
        conversationId: opts.conversationId,
        agentSlug: opts.agentSlug,
        eventType: opts.eventType,
        fastMode: opts.fastMode,
        logPrefix: "headless run never finalized",
      });
    } catch (err) {
      log.warn(
        `[run] proxy: headless finalize check failed (session=${opts.sessionId}): ${errMsg(err)}`,
      );
    }
  }, HEADLESS_FINALIZE_CHECK_MS);
  timer.unref?.();
}

export async function postBrokenSseTerminalCallback(opts: {
  callbackUrl: string | undefined;
  sessionId: string;
  sessionToken: string;
  conversationId?: string | undefined;
  agentSlug?: string | undefined;
  eventType?: string | undefined;
  fastMode?: boolean | undefined;
  logPrefix: string;
}): Promise<void> {
  if (opts.eventType === "scheduled_job") {
    log.warn(
      `[metric] name=post_broken_sse_terminal_callback eventType=scheduled_job agent=${opts.agentSlug ?? "unknown"} job=${scheduledJobIdFromCallback(opts.callbackUrl) ?? "unknown"}`,
    );
  }
  const body = {
    ...(opts.conversationId !== undefined ? { conversationId: opts.conversationId } : {}),
    ...(opts.agentSlug !== undefined ? { agentSlug: opts.agentSlug } : {}),
    sessionId: opts.sessionId,
    status: "failed",
    error: "sse stream broken",
    ...(opts.fastMode !== undefined ? { fastMode: opts.fastMode === true } : {}),
  };
  if (!opts.callbackUrl) {
    await agentRunRepository
      .finalize(opts.sessionId, {
        status: "failed",
        error: "sse stream broken",
        result: null,
        ...(opts.fastMode !== undefined ? { fastMode: opts.fastMode === true } : {}),
      })
      .catch((err) =>
        log.warn(
          `[run] proxy: failed to finalize broken SSE without callback (session=${opts.sessionId}): ${errMsg(err)}`,
        ),
      );
    return;
  }

  try {
    const cbRes = await callbackFetch(opts.callbackUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...internalServiceHeaders("POST", opts.callbackUrl),
        ...(opts.sessionToken ? { "x-session-token": opts.sessionToken } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!cbRes.ok) {
      const text = await cbRes.text().catch(() => "");
      throw new Error(`HTTP ${cbRes.status}: ${text.slice(0, 300)}`);
    }
    log.warn(`[run] proxy: ${opts.logPrefix}; posted failed callback (session=${opts.sessionId})`);
  } catch (err) {
    log.warn(
      `[run] proxy: ${opts.logPrefix}; failed callback POST failed (session=${opts.sessionId}): ${errMsg(err)}`,
    );
    await agentRunRepository
      .finalize(opts.sessionId, {
        status: "failed",
        error: "sse stream broken",
        result: null,
        ...(opts.fastMode !== undefined ? { fastMode: opts.fastMode === true } : {}),
      })
      .catch((finalizeErr) =>
        log.warn(
          `[run] proxy: failed direct finalize after broken SSE callback miss (session=${opts.sessionId}): ${errMsg(finalizeErr)}`,
        ),
      );
  }
}
