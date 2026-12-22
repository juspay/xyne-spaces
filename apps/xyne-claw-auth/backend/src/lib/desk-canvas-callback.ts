/**
 * A desk canvas run's result (POST /internal/desk-canvas/callback/:canvasId): the canvas filled
 * with the run's markdown, or marked failed, and its status reported to Spaces.
 */
import { createLogger } from "../logger.js";
import { CanvasFailure, fillDeskCanvas, reportDeskCanvasStatus } from "../services/canvasContent.js";

const log = createLogger("canvas-internal");

export async function handleDeskCanvasCallback(canvasId: string, payload: Record<string, unknown>): Promise<{ success: true; persisted: boolean }> {
  const status = typeof payload["status"] === "string" ? payload["status"] : undefined;
  const error = typeof payload["error"] === "string" && payload["error"] ? payload["error"] : undefined;
  const failed = (status !== undefined && status !== "completed") || !!error;
  const markdown = !failed && typeof payload["result"] === "string" ? payload["result"].trim() : "";

  // claw always gets a 200 once the run's fate is recorded, so it never retries a deterministic failure.
  let persisted = false;
  try {
    if (!markdown) throw new CanvasFailure(error ?? (failed ? `Agent run ${status}` : "The agent returned no canvas content"));
    persisted = (await fillDeskCanvas(canvasId, markdown)).persisted;
  } catch (err) {
    const reason = err instanceof CanvasFailure ? err.message : "Unexpected persistence failure";
    log.warn("[desk-canvas] marking failed", { canvasId, status, error: err instanceof Error ? err.message : String(err) });
    await fillDeskCanvas(canvasId, `Couldn't generate this canvas from the ticket thread: ${reason}`).catch((markErr) =>
      log.error("[desk-canvas] failed even to mark FAILED", { canvasId, error: markErr instanceof Error ? markErr.message : String(markErr) }),
    );
  }
  await reportDeskCanvasStatus(canvasId, { ...(status ? { status } : {}), ...(error ? { error } : {}) }).catch((err) =>
    log.warn("[desk-canvas] status report to Spaces failed", { canvasId, error: err instanceof Error ? err.message : String(err) }),
  );
  return { success: true, persisted };
}
