import { Router, type Request, type Response } from "express";
import { getRequesterId } from "../middleware/agent-acl.js";
import { guard } from "../acl/guard.js";
import { serveArtifactStream } from "../lib/artifact-stream.js";

const router = Router();

const STREAM_HEARTBEAT_MS = 3_000;

// Each run id is matched to its owner in lib/artifact-stream.ts.
router.get("/artifacts/stream", guard({ who: ["user"] }), async (req: Request, res: Response) => {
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
    stop?.();
  });
  const started = await serveArtifactStream({
    userId,
    runIds,
    write: (chunk) => {
      if (!res.writableEnded && !res.destroyed) res.write(chunk);
    },
    heartbeatMs: STREAM_HEARTBEAT_MS,
  });
  if (closed) started();
  else stop = started;
});

export { router as artifactStreamRouter };
