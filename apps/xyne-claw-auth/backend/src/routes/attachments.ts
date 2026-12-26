/**
 * Spaces → claw attachment-ingestion proxy.
 *
 * The Spaces backend talks to LiteLLM directly and has no document parsers, so
 * it posts document attachments here; we forward them to the xyne-claw runtime's
 * `/internal/attachments/ingest`, which runs the converter pipeline and returns
 * extracted markdown.
 *
 * Mounted under requireAnyService (service assertion; callers: claw-auth's own
 * MCP tools and the runtime). The onward hop to the runtime carries claw-auth's
 * service assertion, same as the other proxies here.
 */

import { Router, type Request, type Response } from "express";
import { CONFIG } from "../config.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { createLogger } from "../logger.js";
import { serviceAuthHeaders } from "../lib/service-assertion.js";
import { guard } from "../acl/guard.js";

const log = createLogger("attachments-ingest");

export const attachmentsInternalRouter = Router();

// Extraction of a large deck / multi-MB PDF can take a while; give the runtime
// generous headroom before we give up and let the caller fall back to text-only.
const INGEST_TIMEOUT_MS = 120_000;

/** Forwards an ingest request to the runtime; also used by the Spaces tools host relay (canvas-internal.ts). */
export async function forwardAttachmentIngest(body: unknown): Promise<{ ok: boolean; status: number; data: unknown }> {
  const ingestUrl = `${CONFIG.xyneClawUrl}/internal/attachments/ingest`;
  const requestBody = JSON.stringify(body ?? {});
  const clawRes = await internalFetch(ingestUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...serviceAuthHeaders("xyne-claw", "POST", ingestUrl, requestBody),
    },
    body: requestBody,
    signal: AbortSignal.timeout(INGEST_TIMEOUT_MS),
  });

  const data = await clawRes
    .json()
    .catch(() => ({ success: false, error: "invalid JSON from ingest service" }));
  return { ok: clawRes.ok, status: clawRes.status, data };
}

// A pure proxy to the runtime's converters: no rows read or written here.
attachmentsInternalRouter.post("/ingest", guard({ who: ["service:xyne-spaces", "service:xyne-claw"] }), async (req: Request, res: Response) => {
  try {
    const { status, data } = await forwardAttachmentIngest(req.body);
    res.status(status).json(data);
  } catch (err) {
    log.error("[attachments] ingest proxy error:", err);
    res.status(502).json({ success: false, error: "Failed to reach attachment ingest service" });
  }
});
