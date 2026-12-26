import { Router, type Request, type Response } from "express";
import { getRequesterId } from "../middleware/agent-acl.js";
import { guard } from "../acl/guard.js";
import { nextPagePanelCall, resolvePagePanelCall, servePagePanelStream } from "../lib/page-panel-calls.js";

const router = Router();

// Each run id and call id is matched to its owner in lib/page-panel-calls.ts.
router.get("/page-calls/next", guard({ who: ["user"] }), async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  if (!userId) {
    res.status(401).json({ success: false, error: "Not signed in" });
    return;
  }
  const raw = typeof req.query["runIds"] === "string" ? req.query["runIds"] : "";
  const runIds = raw.split(",").map((id) => id.trim()).filter(Boolean);
  const panelOpen = req.query["panel"] !== "0";
  const call = runIds.length > 0 ? await nextPagePanelCall(userId, runIds, panelOpen) : null;
  res.json({ success: true, data: { call } });
});

// Under the presence TTL, so the run reads as open for as long as the stream is.
const STREAM_HEARTBEAT_MS = 3_000;
const MAX_STREAMS_PER_PERSON = 10;
/** Open streams on this server, by user. */
const openStreams = new Map<string, number>();

router.get("/page-calls/stream", guard({ who: ["user"] }), async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  if (!userId) {
    res.status(401).json({ success: false, error: "Not signed in" });
    return;
  }
  const raw = typeof req.query["runIds"] === "string" ? req.query["runIds"] : "";
  const runIds = raw.split(",").map((id) => id.trim()).filter(Boolean);
  if (runIds.length === 0) {
    res.status(400).json({ success: false, error: "runIds is required" });
    return;
  }
  if (res.destroyed) return; // The client left during sign-in.
  const open = openStreams.get(userId) ?? 0;
  if (open >= MAX_STREAMS_PER_PERSON) {
    res.status(429).json({ success: false, error: "Too many open page streams. Close another window and try again." });
    return;
  }
  openStreams.set(userId, open + 1);
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no", // disable proxy buffering (istio/nginx)
  });
  let stop: (() => void) | null = null;
  let closed = false;
  res.on("close", () => {
    closed = true;
    const left = (openStreams.get(userId) ?? 1) - 1;
    if (left > 0) openStreams.set(userId, left);
    else openStreams.delete(userId);
    stop?.();
  });
  const started = await servePagePanelStream({
    userId,
    runIds,
    panelOpen: req.query["panel"] !== "0",
    write: (chunk) => {
      if (!res.writableEnded && !res.destroyed) res.write(chunk);
    },
    heartbeatMs: STREAM_HEARTBEAT_MS,
  });
  if (closed) started();
  else stop = started;
});

router.post("/page-calls/:callId/result", guard({ who: ["user"] }), async (req: Request<{ callId: string }>, res: Response) => {
  const userId = getRequesterId(req);
  if (!userId) {
    res.status(401).json({ success: false, error: "Not signed in" });
    return;
  }
  const accepted = await resolvePagePanelCall(userId, req.params.callId, req.body);
  if (!accepted) {
    res.status(404).json({ success: false, error: "Call not found" });
    return;
  }
  res.json({ success: true });
});

export { router as pagePanelRouter };
