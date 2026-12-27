/**
 * A desk canvas run's result (POST /internal/desk-canvas/callback/:canvasId), passed on to Spaces, which writes it
 * into the canvas. `runId` is the id Spaces gave the run.
 */
import { CONFIG } from "../config.js";
import { HttpError } from "./http.js";
import { internalFetch } from "./safe-fetch.js";
import { serviceAuthHeaders } from "./service-assertion.js";

export async function handleDeskCanvasCallback(canvasId: string, payload: Record<string, unknown>, runId: string | undefined): Promise<{ success: true; persisted: boolean }> {
  const url = new URL(`/api/internal/desk-canvas/callback/${encodeURIComponent(canvasId)}`, `${CONFIG.spacesInternalUrl.replace(/\/+$/, "")}/`);
  if (runId) url.searchParams.set("runId", runId);
  const { status, error, result } = payload;
  const requestBody = JSON.stringify({ status, error, result });
  const res = await internalFetch(
    url.toString(),
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...serviceAuthHeaders("xyne-spaces", "POST", url.pathname, requestBody) },
      body: requestBody,
    },
    { timeoutMs: 30_000 },
  );
  if (!res.ok) throw new HttpError(502, `Spaces answered the desk canvas result with ${res.status}`);
  return (await res.json()) as { success: true; persisted: boolean };
}
