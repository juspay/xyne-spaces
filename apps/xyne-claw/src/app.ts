import express, { type Express } from "express";
import { readinessReply } from "./readiness.js";
import { requireSignedCaller } from "./service-assertion.js";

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
