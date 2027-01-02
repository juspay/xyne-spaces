import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { createLogger } from "xyne-claw-shared";
import { readinessReply } from "./readiness.js";
import { requireSignedCaller } from "./service-assertion.js";

const log = createLogger("http");

/** After every route: an error that none of them answered. */
export function answerError(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  log.error(`[unhandled] ${req.method} ${req.path}:`, err);
  // An answer that had begun ends unfinished, so that its reader sees it failed.
  if (res.headersSent) return void req.socket.destroy();
  const status = Number((err as { status?: unknown } | null)?.status);
  const refused = status >= 400 && status < 500;
  res.status(refused ? status : 500).json({ success: false, error: refused ? "Invalid request" : "Internal server error" });
}

/** The server up to its routes: health answers anyone, everything after it only a signed caller. */
export function createApp(isDraining: () => boolean, activeRuns: () => number): Express {
  const app = express();
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "xyne-claw", uptime: process.uptime() });
  });
  app.get("/healthz/ready", (_req, res) => {
    const { status, body } = readinessReply(isDraining(), activeRuns());
    res.status(status).json(body);
  });
  app.use(requireSignedCaller, express.json({ limit: "50mb" }));
  return app;
}
