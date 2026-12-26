import express, { type Express } from "express";
import { signedJsonBody } from "./middleware/auth.js";

/** The server up to its routes: health answers anyone, everything after it only a signed caller. */
export function createApp(isDraining: () => boolean, active: () => { activeRuns: number; activeSessionIds: string[] }): Express {
  const app = express();
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "xyne-claw", uptime: process.uptime() });
  });
  app.get("/healthz/ready", (_req, res) => {
    const draining = isDraining();
    res.status(draining ? 503 : 200).json({ status: draining ? "draining" : "ready", service: "xyne-claw", ...active() });
  });
  app.use(...signedJsonBody);
  return app;
}
