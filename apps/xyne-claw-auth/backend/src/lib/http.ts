import { requestPath } from "./request-path.js";
import { mintUsageScope } from "./session-tokens.js";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";

export { errMsg };

const log = createLogger("http");

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const badRequest = (message = "Bad request", code?: string): HttpError => new HttpError(400, message, code);
export const unauthorized = (message = "Unauthorized", code?: string): HttpError => new HttpError(401, message, code);
export const forbidden = (message = "Forbidden", code?: string): HttpError => new HttpError(403, message, code);
export const notFound = (message = "Not found", code?: string): HttpError => new HttpError(404, message, code);
export const conflict = (message = "Conflict", code?: string): HttpError => new HttpError(409, message, code);

/** G4 (2026-12): memory curation, subagent evals and the local harness read or write sealed texts outside the data plane. */
export const G4_PAUSED: boolean = true;

/** Answers 409 `error` while G4_PAUSED (and `when` holds for the request). */
export function pausedFor(error: string, when: (req: Request) => boolean = () => true): RequestHandler {
  return (req, res, next) => {
    if (G4_PAUSED && when(req)) res.status(409).json({ success: false, error });
    else next();
  };
}

export function ok<T>(res: Response, data?: T, extra?: Record<string, unknown>): void {
  res.json({
    success: true,
    ...(data !== undefined ? { data } : {}),
    ...(extra ?? {}),
  });
}

export function asyncHandler<Req extends Request = Request>(
  fn: (req: Req, res: Response, next?: NextFunction) => unknown | Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as Req, res, next)).catch(next);
  };
}

/**
 * A refusal's status: an HttpError's, or a data plane 4xx (lib/data-plane.ts DataPlaneError, by
 * name: no import cycle). A stored text's write the plane refused (text-changed, a bad device
 * signature) is the caller's to fix.
 */
export function refusalStatus(err: unknown): number | undefined {
  if (err instanceof HttpError) return err.status;
  const plane = err as { name?: unknown; status?: unknown } | null;
  return plane?.name === "DataPlaneError" && typeof plane.status === "number" && plane.status >= 400 && plane.status < 500 ? plane.status : undefined;
}

/**
 * What a failed request answers with: a refusal's own text (an HttpError's message, or the data
 * plane's reason), else `fallback`. The full error goes to the log.
 */
export function publicError(err: unknown, fallback = "Internal server error"): string {
  if (err instanceof HttpError) return err.message;
  if (!refusalStatus(err)) return fallback;
  const { reason } = err as { reason?: unknown };
  return typeof reason === "string" ? reason : "refused";
}

/** The 4xx of a body the parsers refused (http/parsers.ts); body-parser's errors have a `type` like "entity.too.large", or zlib's `code` for a body it can't decompress. */
function refusedBodyStatus(err: unknown): number | undefined {
  const { type, code, status, expose } = (err ?? {}) as { type?: unknown; code?: unknown; status?: unknown; expose?: unknown };
  const refused = /^(entity|encoding|charset|parameters|request)\./.test(String(type)) || (status === 400 && /^(Z_|ERR__)/.test(String(code)));
  return expose === true && refused && typeof status === "number" ? status : undefined;
}

export function errorMiddleware(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) {
    // An answer that had begun ends unfinished, so that its reader sees it failed.
    log.error(`[unhandled] ${req.method} ${requestPath(req)} while answering: ${errMsg(err)}`);
    req.socket.destroy();
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({
      success: false,
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.extra ?? {}),
    });
    return;
  }
  const status = refusalStatus(err);
  if (status) {
    const code = publicError(err);
    res.status(status).json({ success: false, error: code, code });
    return;
  }
  // An upload over its route's multer limits.
  if (err instanceof Error && err.name === "MulterError") {
    const tooLarge = (err as Error & { code?: string }).code === "LIMIT_FILE_SIZE";
    res.status(tooLarge ? 413 : 400).json({ success: false, error: tooLarge ? "A file is too large" : "Too many files" });
    return;
  }
  const bodyStatus = refusedBodyStatus(err);
  if (bodyStatus) {
    res.status(bodyStatus).json({ success: false, error: bodyStatus === 413 ? "Request body too large" : "Invalid request body" });
    return;
  }
  log.error(`[unhandled] ${req.method} ${requestPath(req)}: ${errMsg(err)}`, err instanceof Error ? err.stack : undefined);
  res.status(500).json({ success: false, error: "Internal server error" });
}

export interface UsageScope {
  /** A run the call is for: its row gives the org. */
  runId?: string | undefined;
  userId?: string | undefined;
  agentSlug?: string | undefined;
  conversationId?: string | undefined;
  orgId?: string | undefined;
}

/**
 * Headers xyne-claw reads to attribute LLM calls made inside its S2S helper endpoints. Usage is
 * stored by the signed x-usage-scope alone (lib/llm-usage.ts); the rest are labels.
 */
export function usageHeaders(scope: UsageScope): Record<string, string> {
  const out: Record<string, string> = {};
  if (scope.runId || scope.userId || scope.orgId) out["x-usage-scope"] = mintUsageScope(scope);
  if (scope.runId) out["x-usage-run-id"] = scope.runId;
  if (scope.userId) out["x-usage-user-id"] = scope.userId;
  if (scope.agentSlug) out["x-usage-agent-slug"] = scope.agentSlug;
  if (scope.conversationId) out["x-usage-conversation-id"] = scope.conversationId;
  if (scope.orgId) out["x-usage-org-id"] = scope.orgId;
  return out;
}
