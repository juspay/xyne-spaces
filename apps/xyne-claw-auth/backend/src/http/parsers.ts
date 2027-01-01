import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { signedCaller } from "../lib/signed-caller.js";

/** The API's base path; only bodies sent under it are read. */
export const BASE = "/claw/api/v1";

/** Storage values are capped at 64KB AFTER parsing (the authoritative check,
 *  in routes/artifact-app-storage.ts). This guard runs BEFORE the global 50MB
 *  json parser so an oversized body is refused without being buffered at all —
 *  a router-level limit could not do that, because by the time a router runs
 *  the global parser has already consumed the stream. Best-effort: a chunked
 *  request without Content-Length falls through to the post-parse check. */
const STORAGE_PATH = `${BASE}/artifact-app-storage`;
const STORAGE_MAX_BODY_BYTES = 128 * 1024;

function storageBodyGuard(req: Request, res: Response, next: NextFunction): void {
  const length = Number(req.headers["content-length"]);
  if (Number.isFinite(length) && length > STORAGE_MAX_BODY_BYTES) {
    res.status(413).json({ success: false, error: `Request body must be under ${STORAGE_MAX_BODY_BYTES / 1024}KB` });
    return;
  }
  next();
}

/** Keeps the body as sent for the checks of its signature or hash: express.json() uses the stream up. */
function keepRawBody(req: unknown, _res: unknown, buf: Buffer): void {
  if (buf?.length) (req as { rawBody?: Buffer }).rawBody = buf;
}

const jsonUpTo = (limit: string): RequestHandler => express.json({ limit, verify: keepRawBody });
/** A chat turn's inline files, or a run's result. */
const signedJson = jsonUpTo("50mb");
/** From a caller nothing on the request names yet: a Slack event, a sign-in. */
const otherJson = jsonUpTo("1mb");

function jsonBody(req: Request, res: Response, next: NextFunction): void {
  if (signedCaller(req)) return signedJson(req, res, next);
  otherJson(req, res, (err?: unknown) => {
    // The answer to a page whose session ran out: it renews the session and sends again.
    if ((err as { type?: unknown } | undefined)?.type === "entity.too.large") res.status(401).json({ success: false, error: "Authentication required" });
    else next(err);
  });
}

export function installParsers(app: Express): void {
  app.use(STORAGE_PATH, storageBodyGuard);
  app.use(BASE, jsonBody);
  // Slack slash commands POST application/x-www-form-urlencoded; the signature
  // is computed over the raw form body, so capture it the same way.
  app.use(BASE, express.urlencoded({
    extended: false,
    limit: "1mb",
    verify: keepRawBody,
  }));
}
