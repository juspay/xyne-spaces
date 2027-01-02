import { requestPath } from "../lib/request-path.js";
import type { Request, Response, NextFunction } from "express";
import { randomUUID } from "node:crypto";
import { logger, loggerContext, type LogContext } from "../logger.js";

/**
 * Endpoints that are machine-to-machine and fire many times a second, where the
 * access log tells an operator nothing they cannot get from the run itself.
 *
 * `/webhook/progress` is the loud one: claw posts a `stream_rate` telemetry
 * sample once per second for every streaming run, plus one per tool call, so a
 * couple of concurrent runs bury every other line in the log. The requests are
 * still served and still traced — only the start/end pair drops to `debug`.
 *
 * Override with QUIET_REQUEST_PATHS (comma-separated substrings); set it empty
 * to log everything again.
 */
const QUIET_REQUEST_PATHS: readonly string[] = (
  process.env["QUIET_REQUEST_PATHS"] ?? "/webhook/progress"
)
  .split(",")
  .map((entry) => entry.trim())
  .filter((entry) => entry.length > 0);

/** An id from a header, for every line of the request: one that hasn't the shape of an id is left out. */
function headerId(req: Request, name: string): string | undefined {
  const given = req.headers[name];
  return typeof given === "string" && /^[\w.:-]{1,64}$/.test(given) ? given : undefined;
}

function isQuietPath(url: string): boolean {
  return QUIET_REQUEST_PATHS.some((quiet) => url.includes(quiet));
}

/**
 * Establishes an AsyncLocalStorage log context per request so every downstream
 * log line carries `requestId` (and `traceId`/`sessionId` when provided),
 * and emits structured request start/end with duration. Mirrors the xyne
 * backend's requestLogger (backend/src/middleware/requestLogger.ts).
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const context: LogContext = {
    requestId: headerId(req, "x-request-id") ?? randomUUID().slice(0, 8),
  };
  const traceId = headerId(req, "x-trace-id");
  if (traceId) context.traceId = traceId;
  const sessionId = headerId(req, "x-session-id");
  if (sessionId) context.sessionId = sessionId;

  loggerContext.run(context, () => {
    const startedAt = Date.now();
    const url = requestPath(req);
    const level = isQuietPath(url) ? "debug" : "info";
    logger[level]("Request start", {
      component: "http",
      event: "request_start",
      method: req.method,
      url: requestPath(req),
      ip: req.ip,
    });

    res.on("finish", () => {
      logger[level]("Request end", {
        component: "http",
        event: "request_end",
        method: req.method,
        url: requestPath(req),
        statusCode: res.statusCode,
        durationMs: Date.now() - startedAt,
      });
    });

    next();
  });
}
