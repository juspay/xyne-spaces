/**
 * A desk canvas run's result (POST /internal/desk-canvas/callback/:canvasId), passed on to Spaces, which writes it
 * into the canvas. `runId` is the id Spaces gave the run.
 */
import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { agentRunRepository } from "../repositories/index.js";
import { errMsg } from "./errors.js";
import { HttpError } from "./http.js";
import { internalFetch } from "./safe-fetch.js";
import { serviceAuthHeaders } from "./service-assertion.js";

const log = createLogger("desk-canvas");

export async function handleDeskCanvasCallback(sessionId: string, canvasId: string, payload: Record<string, unknown>, runId: string | undefined): Promise<{ success: true; persisted: boolean }> {
  const url = new URL(`/api/internal/desk-canvas/callback/${encodeURIComponent(canvasId)}`, `${CONFIG.spacesInternalUrl.replace(/\/+$/, "")}/`);
  if (runId) url.searchParams.set("runId", runId);
  const { status, error, result } = payload;
  const res = await internalFetch(
    url.toString(),
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...serviceAuthHeaders("xyne-spaces", "POST", url.pathname) },
      body: JSON.stringify({ status, error, result }),
    },
    { timeoutMs: 30_000 },
  );
  if (!res.ok) throw new HttpError(502, `Spaces answered the desk canvas result with ${res.status}`);
  // Spaces has it: the run has ended (it keeps the text, not the run's row).
  await agentRunRepository
    .endIfRunning(sessionId, status === "completed" ? "completed" : status === "cancelled" ? "cancelled" : "failed")
    .catch((err: unknown) => log.warn(`[desk-canvas] run ${sessionId} not ended: ${errMsg(err)}`));
  return (await res.json()) as { success: true; persisted: boolean };
}
